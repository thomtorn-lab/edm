import { Client } from "pg";
import { beginReadOnlyTransaction } from "./readOnlyTransaction";
import { buildSlashArtistsReport, SLASH_ARTISTS_SQL, SLASH_LINEUP_EVENTS_SQL, type SlashArtistRow, type SlashLineupEventRow } from "./slashLineupArtists";
import { getSourceHealth, describeSourceHealth } from "@/lib/sourceHealth";
import { resolveVenue } from "@/lib/normalize";
import { findBestDuplicateMatch, decideDuplicateAction, type DuplicateCandidate } from "@/lib/dedup";
import { isDiscoveryRowCurrent, classifyVenueBlock } from "@/lib/sync";
import { buildApiKeypairHeader } from "@/lib/adapters/billettoAdapter";
import { isPastEvent, getCopenhagenParts } from "@/lib/datetime";
import { isTrustedElectronicSource } from "@/lib/data/sources";
import { classifyEdition, isSameNight, matchEdition, sourceReusesEventUrls } from "@/lib/reusedSourceUrl";
import { runIngestionPipeline } from "@/lib/adapters/pipeline";
import { createKultunautAdapter, KULTUNAUT_SOURCE_ID } from "@/lib/adapters/kultunautAdapter";
import { createAliceAdapter, ALICE_SOURCE_ID } from "@/lib/adapters/aliceAdapter";
import { createBillettoAdapter, BILLETTO_SOURCE_ID } from "@/lib/adapters/billettoAdapter";
import { createCultureBoxAdapter, CULTURE_BOX_SOURCE_ID } from "@/lib/adapters/cultureBoxAdapter";
import { createGravityAdapter, GRAVITY_SOURCE_ID } from "@/lib/adapters/gravityAdapter";
import { createHangarenAdapter, HANGAREN_SOURCE_ID } from "@/lib/adapters/hangarenAdapter";
import { createPoolenAdapter, POOLEN_SOURCE_ID } from "@/lib/adapters/poolenAdapter";
import { createPumpehusetAdapter, PUMPEHUSET_SOURCE_ID } from "@/lib/adapters/pumpehusetAdapter";
import { createHvaderpaaAdapter, HVADERPAA_SOURCE_ID } from "@/lib/adapters/hvaderpaaAdapter";
import { createPylonenAdapter, PYLONEN_SOURCE_ID } from "@/lib/adapters/pylonenAdapter";
import type { RawCandidateEvent, SourceAdapter } from "@/lib/adapters/types";
import type { Source, Venue } from "@/lib/types";
import type { GenreSlug } from "@/lib/taxonomy";
import type { PublishDecision } from "@/lib/classification";
import type { HoldReason } from "@/lib/adapters/pipeline";
import { classifyAdminQueueRow, type AdminQueueCategory, ADMIN_QUEUE_CATEGORY_LABELS } from "@/lib/adminQueue";
import { cleanArtistDisplayName, normalizeArtistName } from "@/lib/enrichment/genreEnrichment";
import { buildSeriesIndex, type SeriesHistoryEvent } from "@/lib/seriesMemory";
import {
  buildReviewPriorityList,
  groupReviewList,
  prioritizeNotInSource,
  splitPastStale,
  splitVisibleReviewRows,
  REVIEW_PRIORITY_DEFAULT_VISIBLE,
  type GroupedReviewList,
  type ReviewPriorityContext,
  type ReviewPriorityInput,
} from "@/lib/reviewPriority";
import { hasNonElectronicGenreSignal, hasPopOrRnbSignal } from "@/lib/relevance";
import { databaseConfig, describeEncryption } from "./databaseConnection";

/**
 * Permanent, parameterized, READ-ONLY source diagnostic tool (source
 * onboarding factory, Phase 2.1). Replaces the old pattern of hand-writing
 * a fresh one-off GitHub Actions workflow (verify-db-readonly.yml,
 * verify-discogs-reachability.yml, monitor-source-health.yml's bespoke
 * script) every time someone needed to look at a source's state. Every mode
 * here is invoked the same way, scoped to one source id, and never mutates
 * anything.
 *
 * Usage:
 *   node --env-file=.env.local --import tsx src/db/inspectSource.ts \
 *     --mode=<inventory|discovery-queue|source-links|health|lock-status|dedup-simulate|reachability|snapshot|venues|venue-events|discovery-queue-venues|venue-blocks|event-integrity|text-leakage-audit|cancellation-audit|link-role-audit|db-integrity|adapter-dry-run|admin-queue-audit|youtube-preview-dry-run|youtube-preview-backfill-plan|youtube-preview-backlog-projection> \
 *     [--source=<sourceId>] [--limit=20] [--endpoint=<url>] [--with-credentials]
 *     [--title=... --artists="A, B" --venue=... --start=<ISO> --url=<officialEventUrl>]  (dedup-simulate only)
 *     [--artists="Artist One, Artist Two, ..."]  (youtube-preview-dry-run only — runs the REAL Rule A
 *      matcher against each name, no DB/cache involved; requires YOUTUBE_API_KEY)
 *     [--table=<venues|sources|events|discovery_queue|source_event_links|sync_locks>]  (db-integrity only, optional)
 *     [--detail-category=<needs_review|venue_blocked|insufficient|rejected|past_stale>
 *      --detail-source=<sourceId> --detail-limit=<n> --detail-offset=<n>]  (admin-queue-audit only, optional —
 *      prints the full per-row field set, not just id/title/sourceId, for every row in one category;
 *      diagnostic-only, never changes classification or writes anything)
 *
 * Also runnable via: npm run db:inspect-source -- --mode=... [...]
 *
 * Safety, matching the existing verify-db-readonly.yml / snapshot.cjs
 * convention used by this repo's preview-verification workflows:
 *   - Every DB-touching mode opens exactly ONE dedicated pg connection,
 *     opens a genuinely read-only transaction (BEGIN READ ONLY, verified via
 *     SHOW transaction_read_only before any query runs — see
 *     src/db/readOnlyTransaction.ts; Postgres itself rejects any write),
 *     issues only SELECT statements, always ROLLBACKs, then closes the
 *     connection. No migration, seed, sync, or write path is ever reached
 *     from this file.
 *   - DATABASE_URL is read only from the environment — never echoed,
 *     logged, or written to a file by this script.
 *   - "reachability" mode never prints a credential value, only whether one
 *     was configured and the HTTP status a request using it returned.
 *   - Every mode is scoped to a single source id where meaningful ("all
 *     sources" is only ever a deliberate, explicit choice for `inventory`
 *     and `lock-status` with no --source given).
 */

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (const raw of argv) {
    if (!raw.startsWith("--")) continue;
    const body = raw.slice(2);
    const eq = body.indexOf("=");
    if (eq === -1) out[body] = true;
    else out[body.slice(0, eq)] = body.slice(eq + 1);
  }
  return out;
}

/** "2026-11-06 23:00 (UTC+1)" — an instant's Europe/Copenhagen wall clock and its offset, for time audits. */
function formatCopenhagenWallClock(iso: string): string {
  const d = new Date(iso);
  const p = getCopenhagenParts(d);
  const offsetHours = Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(d.getTime() / 60_000) * 60_000) / 3_600_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)} (UTC+${offsetHours})`;
}

function section(title: string) {
  console.log(`\n=== ${title} ===`);
}

async function withReadOnlyTx<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error(
      "DATABASE_URL is not set. Copy .env.example to .env.local, or set the DATABASE_URL repository secret for the inspect-source.yml workflow.",
    );
  }
  const client = new Client(databaseConfig(connectionString));
  await client.connect();
  console.error(describeEncryption(client)); // stderr: some modes' output is read by other steps
  try {
    await beginReadOnlyTransaction(client);
    await client.query("SET LOCAL statement_timeout = '20s'");
    const result = await fn(client);
    await client.query("ROLLBACK");
    return result;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      /* connection may already be broken — nothing more to do */
    }
    throw err;
  } finally {
    await client.end();
  }
}

// ---- row -> app-shape mapping (mirrors src/db/mappers.ts field names, no DB import needed) ----

function rowToSource(r: Record<string, unknown>): Source {
  return {
    id: r.id as string,
    sourceName: r.source_name as string,
    sourceType: r.source_type as Source["sourceType"],
    baseUrl: r.base_url as string,
    roles: r.roles as Source["roles"],
    adapter: r.adapter as string | null,
    trustLevel: r.trust_level as Source["trustLevel"],
    autoPublish: r.auto_publish as boolean,
    cancellationPolicy: r.cancellation_policy as Source["cancellationPolicy"],
    syncFrequency: r.sync_frequency as string,
    active: r.active as boolean,
    lastSuccessfulSync: r.last_successful_sync ? new Date(r.last_successful_sync as string).toISOString() : null,
    lastAttemptedSync: r.last_attempted_sync ? new Date(r.last_attempted_sync as string).toISOString() : null,
    lastError: r.last_error as string | null,
    eventsFound: r.events_found as number,
    eventsUpdated: r.events_updated as number,
    integrationNote: r.integration_note as string,
    lastCompleteSyncAt: r.last_complete_sync_at ? new Date(r.last_complete_sync_at as string).toISOString() : null,
  };
}

function rowToVenue(r: Record<string, unknown>): Venue {
  return {
    id: r.id as string,
    slug: r.slug as string,
    name: r.name as string,
    aliases: r.aliases as string[],
    rooms: (r.rooms as Venue["rooms"]) ?? [],
    address: r.address as string,
    city: r.city as Venue["city"],
    postalCode: r.postal_code as string,
    websiteUrl: r.website_url as string | null,
    description: r.description as string,
    shortDescription: (r.short_description as string | null) ?? null,
    venueProfile: (r.venue_profile as string | null) ?? null,
  };
}

function requireSource(args: Record<string, string | boolean>): string {
  const source = args.source;
  if (typeof source !== "string" || !/^src-[a-z0-9-]+$/.test(source)) {
    throw new Error("--source=<sourceId> is required for this mode and must match src-[a-z0-9-]+ (e.g. src-hangaren).");
  }
  return source;
}

// ---- modes ----

async function modeInventory(client: Client, args: Record<string, string | boolean>) {
  const source = typeof args.source === "string" ? args.source : null;
  section(source ? `Source inventory: ${source}` : "Source inventory: all sources");
  const rows = source
    ? (await client.query("SELECT * FROM sources WHERE id = $1", [source])).rows
    : (await client.query("SELECT * FROM sources ORDER BY source_name")).rows;
  if (rows.length === 0) {
    console.log(source ? `No source row found for "${source}".` : "No sources found.");
    return;
  }
  const now = new Date();
  for (const row of rows) {
    const src = rowToSource(row);
    const health = getSourceHealth(src, now);
    const reason = describeSourceHealth(src, now);
    const eventCount = await client.query("SELECT count(*)::int AS n FROM events WHERE canonical_source_id = $1", [src.id]);
    console.log(
      JSON.stringify(
        {
          id: src.id,
          sourceName: src.sourceName,
          adapter: src.adapter,
          active: src.active,
          autoPublish: src.autoPublish,
          syncFrequency: src.syncFrequency,
          health,
          reason,
          lastSuccessfulSync: src.lastSuccessfulSync,
          lastAttemptedSync: src.lastAttemptedSync,
          lastError: src.lastError,
          eventsFound: src.eventsFound,
          eventsUpdated: src.eventsUpdated,
          canonicalEventsInProduction: eventCount.rows[0].n,
        },
        null,
        2,
      ),
    );
  }
}

async function modeHealth(client: Client, args: Record<string, string | boolean>) {
  const sourceId = requireSource(args);
  const res = await client.query("SELECT * FROM sources WHERE id = $1", [sourceId]);
  if (res.rows.length === 0) {
    console.log(`::error::No source row found for "${sourceId}" — it may not be registered yet (see src/lib/data/sources.ts and npm run db:seed:production).`);
    process.exitCode = 1;
    return;
  }
  const src = rowToSource(res.rows[0]);
  const now = new Date();
  const health = getSourceHealth(src, now);
  const reason = describeSourceHealth(src, now);
  section(`Source health: ${sourceId}`);
  console.log(JSON.stringify({ id: src.id, sourceName: src.sourceName, health, reason }, null, 2));
  if (health === "degraded" || health === "stale") {
    console.log(`::error::${src.sourceName} (${src.id}) is ${health}: ${reason}`);
    process.exitCode = 1;
  }
}

async function modeDiscoveryQueue(client: Client, args: Record<string, string | boolean>) {
  const sourceId = requireSource(args);
  const limit = typeof args.limit === "string" ? Number(args.limit) : 20;
  section(`discovery_queue for ${sourceId}: grouped by status + confidence`);
  const grouped = await client.query(
    `SELECT status, overall_confidence, count(*)::int AS n FROM discovery_queue WHERE source_id = $1 GROUP BY status, overall_confidence ORDER BY status, overall_confidence`,
    [sourceId],
  );
  console.log(JSON.stringify(grouped.rows, null, 2));

  // Freshness/event-time context (KultuNaut discovery-queue-triage work
  // package, 2026-09-05) — the source's own lastCompleteSyncAt, needed to
  // classify each row current-vs-stale below via the exact same
  // isDiscoveryRowCurrent function modeVenueBlocks already uses, never a
  // hand-rolled timestamp comparison.
  const srcRow = await client.query("SELECT last_complete_sync_at FROM sources WHERE id = $1", [sourceId]);
  const lastCompleteSyncAt = srcRow.rows[0]?.last_complete_sync_at ? new Date(srcRow.rows[0].last_complete_sync_at as string) : null;
  const now = new Date();

  section(`discovery_queue for ${sourceId}: most recent ${limit} rows`);
  const rows = await client.query(
    `SELECT id, probable_title, probable_start, probable_end, probable_venue_name, probable_sub_venue, probable_ticket_url, status, predicted_genre,
            genre_confidence, overall_confidence, venue_resolved_decision, venue_resolved_hold_reason,
            suspected_duplicate_of_event_id, missing_fields, source_url, last_seen_at, created_at
     FROM discovery_queue WHERE source_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [sourceId, limit],
  );
  // Per-row freshness (current vs. stale upstream) and event-time (upcoming
  // vs. past) — same two dimensions, same underlying functions, as
  // modeVenueBlocks' own ACTIVE/STALE/CURRENT_BUT_PAST buckets, but reported
  // per-row here for a full single-source audit rather than bucketed across
  // every source's venue-only blockers. Never conflated with each other or
  // with the pipeline's own decision — purely additive context alongside
  // every field this mode already printed.
  const enriched = rows.rows.map((r) => {
    const lastSeenAt = r.last_seen_at ? new Date(r.last_seen_at as string) : null;
    const probableStart = r.probable_start as string | null;
    const isPast = probableStart ? isPastEvent({ startDatetime: probableStart, endDatetime: r.probable_end as string | null }, now) : null;
    return {
      ...r,
      isCurrentUpstream: isDiscoveryRowCurrent(lastSeenAt, lastCompleteSyncAt),
      isPastEvent: isPast,
      isUpcoming: probableStart ? !isPast : null,
    };
  });
  console.log(JSON.stringify(enriched, null, 2));
}

async function modeSourceLinks(client: Client, args: Record<string, string | boolean>) {
  const sourceId = requireSource(args);
  const limit = typeof args.limit === "string" ? Number(args.limit) : 20;
  section(`source_event_links for ${sourceId}`);
  const count = await client.query("SELECT count(*)::int AS n FROM source_event_links WHERE source_id = $1", [sourceId]);
  console.log(`Total links: ${count.rows[0].n}`);
  const rows = await client.query(
    `SELECT event_id, source_id, source_url, role, first_seen_at
     FROM source_event_links WHERE source_id = $1 ORDER BY first_seen_at DESC LIMIT $2`,
    [sourceId, limit],
  );
  console.log(JSON.stringify(rows.rows, null, 2));
}

async function modeLockStatus(client: Client, args: Record<string, string | boolean>) {
  const sourceId = typeof args.source === "string" ? args.source : null;
  section(sourceId ? `sync_locks: ${sourceId}` : "sync_locks: all sources");
  const rows = sourceId
    ? (await client.query("SELECT * FROM sync_locks WHERE source_id = $1", [sourceId])).rows
    : (await client.query("SELECT * FROM sync_locks ORDER BY source_id")).rows;
  if (rows.length === 0) {
    console.log("No lock rows found (no sync currently in flight, or none ever taken for this source).");
    return;
  }
  const now = Date.now();
  for (const row of rows) {
    const expiresAt = new Date(row.expires_at as string);
    console.log(
      JSON.stringify(
        {
          sourceId: row.source_id,
          lockedAt: row.locked_at,
          expiresAt: row.expires_at,
          expired: expiresAt.getTime() <= now,
          note: expiresAt.getTime() <= now
            ? "Lease has expired — the next sync attempt will acquire it normally, no manual cleanup needed."
            : "Lease still active — a sync for this source is currently believed to be in flight (or a crashed run hasn't hit its 5-minute TTL yet).",
        },
        null,
        2,
      ),
    );
  }
}

async function modeDedupSimulate(client: Client, args: Record<string, string | boolean>) {
  const sourceId = requireSource(args);
  const title = typeof args.title === "string" ? args.title : "";
  if (!title) throw new Error("dedup-simulate requires --title=<candidate title>");
  const artists = typeof args.artists === "string" ? args.artists.split(",").map((s) => s.trim()).filter(Boolean) : [];
  const venueName = typeof args.venue === "string" ? args.venue : null;
  const startDatetime = typeof args.start === "string" ? args.start : null;
  if (!startDatetime) throw new Error("dedup-simulate requires --start=<ISO datetime>");
  const officialEventUrl = typeof args.url === "string" ? args.url : null;

  const venueRows = await client.query("SELECT * FROM venues");
  const venues = venueRows.rows.map(rowToVenue);
  const resolvedVenue = venueName ? resolveVenue(venueName, venues) : undefined;

  const eventRows = await client.query(
    `SELECT id, title, artists, venue_id, sub_venue, start_datetime, canonical_source_id, official_event_url, ticket_url, resident_advisor_url
     FROM events`,
  );
  const existing = eventRows.rows.map((r) => ({
    id: r.id as string,
    title: r.title as string,
    artists: r.artists as string[],
    venueId: r.venue_id as string | null,
    subVenue: r.sub_venue as string | null,
    startDatetime: new Date(r.start_datetime as string).toISOString(),
    sourceId: r.canonical_source_id as string | null,
    officialEventUrl: r.official_event_url as string | null,
    ticketUrl: r.ticket_url as string | null,
    residentAdvisorUrl: r.resident_advisor_url as string | null,
  }));

  // Optional --subvenue override lets a dry-run prove the structural
  // subVenue-conflict veto (generalized sub-venue model, 2026-09-06) even
  // when the given --venue text resolves to a bare parent (e.g. proving a
  // "Store VEGA" candidate against an existing "Lille VEGA" row without
  // needing a real pending candidate naming the room verbatim).
  const subVenueOverride = typeof args.subvenue === "string" ? args.subvenue : null;

  const candidate: DuplicateCandidate = {
    title,
    artists,
    venueId: resolvedVenue?.venue.id ?? null,
    subVenue: subVenueOverride ?? resolvedVenue?.subVenue ?? null,
    startDatetime: new Date(startDatetime).toISOString(),
    sourceId,
    officialEventUrl,
    ticketUrl: null,
    residentAdvisorUrl: null,
  };

  section(`Dedup simulation for candidate "${title}" (${sourceId})`);
  console.log(
    `Resolved venue: ${
      resolvedVenue
        ? `${resolvedVenue.venue.name} (${resolvedVenue.venue.id})${resolvedVenue.subVenue ? `, room: ${resolvedVenue.subVenue}` : ""}`
        : venueName
          ? `UNRESOLVED ("${venueName}" not in venues registry)`
          : "(none given)"
    }`,
  );
  console.log(`Existing events checked: ${existing.length}`);

  const best = findBestDuplicateMatch(candidate, existing);
  if (!best) {
    console.log(JSON.stringify({ result: "no_duplicate_candidate_found", action: "keep_separate" }, null, 2));
    return;
  }
  console.log(
    JSON.stringify(
      {
        result: "candidate_match_found",
        matchedEventId: best.match.id,
        matchedEventTitle: best.match.title,
        confidence: best.assessment.confidence,
        action: decideDuplicateAction(best.assessment.confidence),
        reasons: best.assessment.reasons,
        titleSimilarity: best.assessment.titleSimilarity,
        artistOverlap: best.assessment.artistOverlap,
        sameVenue: best.assessment.sameVenue,
        sameNight: best.assessment.sameNight,
      },
      null,
      2,
    ),
  );
}

/**
 * Adapter dry-run registry (KultuNaut discovery-only implementation,
 * 2026-09-05) — deliberately a small, local map rather than importing
 * src/app/api/sync/[source]/route.ts's own ADAPTERS: that file is a Next.js
 * route module (imports NextRequest/NextResponse), and this script runs
 * standalone under plain Node/tsx — keeping the two registries separate
 * avoids coupling a diagnostic script's behavior to Next's route-module
 * resolution. Extend this map (one line) for any future in-code adapter
 * that needs a pre-merge dry run — same shape as route.ts's own map.
 */
const DRY_RUN_ADAPTERS: Record<string, () => SourceAdapter> = {
  [KULTUNAUT_SOURCE_ID]: createKultunautAdapter,
  // Admin Discovery Queue cleanup quality audit, 2026-09-06: registered so
  // the relevance-pipeline fix (computeDecision now also consulting
  // assessRelevance for a "review_queue" decision, not just "auto_publish")
  // could be validated against ALICE's real live candidate set — the
  // source most of the audit's flagged Needs Review rows came from —
  // without any live sync/write.
  [ALICE_SOURCE_ID]: createAliceAdapter,
  // Round 3 final focused pass (instrumentation-vs-genre distinction,
  // 2026-09-06): the user explicitly required verifying this fix against
  // EVERY active ingestion source, not just the ones it directly touched —
  // registering the remaining first-party adapters so a full read-only
  // before/after dry-run comparison is possible across the whole queue,
  // the same permanent tool every prior source audit already used.
  [BILLETTO_SOURCE_ID]: createBillettoAdapter,
  [CULTURE_BOX_SOURCE_ID]: createCultureBoxAdapter,
  [GRAVITY_SOURCE_ID]: createGravityAdapter,
  [HANGAREN_SOURCE_ID]: createHangarenAdapter,
  [POOLEN_SOURCE_ID]: createPoolenAdapter,
  [PUMPEHUSET_SOURCE_ID]: createPumpehusetAdapter,
  // HvadErPå shared gap-filler (Phase 1, 2026-09-11): registered so Section
  // 13's required pre-enable read-only dry-run (fetch/accept/reject counts,
  // dedup, link-role classification) can run against LIVE HvadErPå data and
  // the real Production DB's existing venues/events, compared against the
  // 21-incremental-event probe baseline, before the source is ever enabled.
  [HVADERPAA_SOURCE_ID]: createHvaderpaaAdapter,
  // Pylonen discovery-only source (Pylonen source-gap audit, 2026-09-13):
  // registered so the required pre-merge read-only dry-run can run against
  // LIVE pylonen.horse data and the real Production DB's existing venues/
  // events (venue resolution, dedup, decision/hold-reason breakdown) before
  // the source is ever enabled.
  [PYLONEN_SOURCE_ID]: createPylonenAdapter,
};

/**
 * Pre-merge production-readiness check (source onboarding factory,
 * KultuNaut discovery-only implementation, 2026-09-05 — SOURCE_ONBOARDING.md's
 * VALIDATE step, read-only variant): runs a real adapter's fetchCandidates()
 * against the LIVE source (genuine network fetch, same as `reachability`
 * mode) and the shared ingestion pipeline against the LIVE database's real
 * venues/existing-events (read-only — see withReadOnlyTx), but NEVER calls
 * createEvent/insertDiscoveryItem or any other write path. This is
 * deliberately NOT the same thing as validate-source.yml's `run_live_sync`
 * phase, which performs a REAL sync (real writes) against a Preview
 * deployment — this mode exists for exactly the case where a source must be
 * proven safe against current live data BEFORE it's registered/merged at
 * all (so no Preview deployment carrying the new adapter can exist yet).
 */
/**
 * READ-ONLY: what a sync would make of every candidate whose URL is already
 * known with another date, using the same matchEdition the sync uses
 * (src/lib/reusedSourceUrl.ts).
 */
async function reportReusedUrls(client: Client, sourceId: string, candidates: RawCandidateEvent[]) {
  const now = new Date();
  const iso = (value: unknown) => (value ? new Date(value as string).toISOString() : null);
  const linked = await client.query(
    `SELECT l.source_url, e.id, e.title, e.start_datetime, e.end_datetime, e.resident_advisor_url, e.postponed
     FROM source_event_links l JOIN events e ON e.id = l.event_id WHERE l.source_id = $1`,
    [sourceId],
  );
  const queued = await client.query(
    `SELECT source_url, id, status, probable_title AS title, probable_start AS start_datetime,
            probable_end AS end_datetime, probable_resident_advisor_url AS resident_advisor_url
     FROM discovery_queue WHERE source_url = ANY($1) AND status IN ('pending', 'ignored')`,
    [candidates.map((c) => c.sourceUrl)],
  );
  const toEdition = (r: Record<string, unknown>) => ({
    title: r.title as string,
    startDatetime: iso(r.start_datetime),
    endDatetime: iso(r.end_datetime),
    residentAdvisorUrl: r.resident_advisor_url as string | null,
    postponed: r.postponed === true,
  });
  const report = candidates.flatMap((raw) => {
    const url = raw.sourceLinkUrl ?? raw.sourceUrl;
    const describe = (r: Record<string, unknown>) => ({
      id: r.id,
      status: r.status,
      title: r.title,
      start: iso(r.start_datetime),
      verdict: classifyEdition(raw, toEdition(r), now),
    });
    const events = linked.rows.filter((r) => r.source_url === url);
    const rows = queued.rows.filter((r) => r.source_url === raw.sourceUrl);
    const match = matchEdition(raw, events, toEdition, now);
    const known = [...events, ...rows];
    if (known.every((r) => isSameNight(iso(r.start_datetime), raw.startDatetime))) return [];
    return [
      {
        title: raw.title,
        sourceUrl: url,
        start: raw.startDatetime,
        residentAdvisorUrl: raw.residentAdvisorUrl,
        linkedMatch: match.same?.id ?? null,
        uncertainEditionOf: match.uncertain?.id ?? null,
        linkedEvents: events.map(describe),
        queueRows: rows.map(describe),
      },
    ];
  });
  section(`Reused URLs — candidates whose URL is known with another date (${report.length})`);
  console.log(JSON.stringify(report, null, 2));
}

async function modeAdapterDryRun(client: Client, args: Record<string, string | boolean>) {
  const sourceId = requireSource(args);
  const createAdapter = DRY_RUN_ADAPTERS[sourceId];
  if (!createAdapter) {
    throw new Error(`adapter-dry-run has no registered adapter for "${sourceId}". Known: ${Object.keys(DRY_RUN_ADAPTERS).join(", ")}`);
  }

  section(`Adapter dry run (READ-ONLY, no writes): ${sourceId}`);
  const trustedElectronicSource = isTrustedElectronicSource(sourceId);

  const venueRows = await client.query("SELECT * FROM venues");
  const venues = venueRows.rows.map(rowToVenue);

  const eventRows = await client.query(
    `SELECT id, title, artists, venue_id, start_datetime, canonical_source_id, official_event_url, ticket_url, resident_advisor_url, admin_unpublish_reason
     FROM events`,
  );
  const existingEvents = eventRows.rows.map((r) => ({
    id: r.id as string,
    title: r.title as string,
    artists: r.artists as string[],
    venueId: r.venue_id as string | null,
    startDatetime: new Date(r.start_datetime as string).toISOString(),
    sourceId: r.canonical_source_id as string | null,
    officialEventUrl: r.official_event_url as string | null,
    ticketUrl: r.ticket_url as string | null,
    residentAdvisorUrl: r.resident_advisor_url as string | null,
    adminUnpublished: r.admin_unpublish_reason != null,
  }));
  console.log(`Existing events loaded (read-only, for dedup comparison): ${existingEvents.length}`);

  const adapter = createAdapter();
  const startedAt = Date.now();
  const candidates = await adapter.fetchCandidates();
  const fetchMs = Date.now() - startedAt;
  const complete = adapter.lastFetchWasComplete?.() ?? true;

  const arrIds = new Set(candidates.map((c) => c.sourceUrl));
  console.log(`Candidates fetched: ${candidates.length} (unique sourceUrl: ${arrIds.size}) in ${fetchMs}ms — lastFetchWasComplete: ${complete}`);

  const decisions: Record<string, number> = {};
  const holdReasons: Record<string, number> = {};
  const unresolvedVenues = new Map<string, number>();
  const duplicates: { title: string; confidence: string; matchedTitle: string }[] = [];
  const autoPublishQuality: { title: string; venue: string | null; genre: string | null }[] = [];
  // Admin Discovery Queue cleanup quality audit, 2026-09-06: the aggregate
  // decision/hold-reason counts above tell you HOW MANY review_queue
  // candidates a source produced, but not WHICH ones or why — exactly what a
  // Needs Review quality audit needs to check per row (title, genre,
  // relevance verdict, duplicate flag) against real live data. Generalizing
  // the existing autoPublishQuality bucket's shape rather than adding a
  // one-off script, since any future source audit needs the same thing.
  const reviewQueueCandidates: { title: string; venue: string | null; genre: string | null; genreConfidence: string; relevance: string; duplicateOfEventId: string | null }[] = [];
  // Round 3 part 3 (human-verdict reconciliation, 2026-09-06): a title
  // filter that dumps the FULL evidence text (description, artists, hints)
  // plus the pipeline's verdict for every matching candidate, regardless of
  // its decision bucket — the review-queue/hold summaries above only ever
  // show title+genre+relevance, never the actual source text a human
  // verdict has to be checked against. Extending this permanent diagnostic
  // rather than writing a one-off script, per AGENTS.md/SOURCE_ONBOARDING.md.
  const titleFilter = typeof args.title === "string" && args.title.length > 0 ? args.title.toLowerCase() : null;
  const matchAllTitles = titleFilter === "*";
  const evidenceDetail: Record<string, unknown>[] = [];

  for (const raw of candidates) {
    const result = runIngestionPipeline(raw, { venues, existingEvents, trustedElectronicSource });
    if (titleFilter && (matchAllTitles || raw.title.toLowerCase().includes(titleFilter))) {
      evidenceDetail.push({
        title: raw.title,
        sourceUrl: raw.sourceUrl,
        // Timing as the adapter produced it (UTC instant) plus its
        // Europe/Copenhagen wall-clock reading — the two values a
        // source-vs-ElectronicCPH time comparison needs (MODULE/Den Anden
        // Side time-shift audit, 2026-11-06).
        startDatetime: raw.startDatetime,
        startCopenhagen: raw.startDatetime ? formatCopenhagenWallClock(raw.startDatetime) : null,
        endDatetime: raw.endDatetime,
        endCopenhagen: raw.endDatetime ? formatCopenhagenWallClock(raw.endDatetime) : null,
        residentAdvisorUrl: raw.residentAdvisorUrl ?? null,
        resolvedVenueId: result.resolvedVenueId,
        duplicateOfEventId: result.duplicateOfEventId,
        duplicateConfidence: result.duplicateConfidence,
        venue: raw.venueName,
        artists: raw.artists,
        genreHint: raw.genreHint,
        genreConfidenceHint: raw.genreConfidenceHint,
        // Omitted for the "*" (every candidate) dump so a large source's
        // full time/queue audit still fits in one job log.
        description: matchAllTitles ? undefined : raw.description,
        decision: result.decision,
        holdReason: result.holdReason,
        genre: result.genre,
        genreConfidence: result.genreConfidence,
        relevance: result.relevance,
      });
    }
    decisions[result.decision] = (decisions[result.decision] ?? 0) + 1;
    if (result.holdReason) holdReasons[result.holdReason] = (holdReasons[result.holdReason] ?? 0) + 1;
    if (raw.venueName && !result.resolvedVenueId) {
      unresolvedVenues.set(raw.venueName, (unresolvedVenues.get(raw.venueName) ?? 0) + 1);
    }
    if (result.duplicateOfEventId) {
      const matched = existingEvents.find((e) => e.id === result.duplicateOfEventId);
      duplicates.push({ title: raw.title, confidence: result.duplicateConfidence, matchedTitle: matched?.title ?? "(unknown)" });
    }
    if (result.decision === "auto_publish") {
      autoPublishQuality.push({ title: raw.title, venue: raw.venueName, genre: result.genre });
    }
    if (result.decision === "review_queue") {
      reviewQueueCandidates.push({
        title: raw.title,
        venue: raw.venueName,
        genre: result.genre,
        genreConfidence: result.genreConfidence,
        relevance: result.relevance,
        duplicateOfEventId: result.duplicateOfEventId,
      });
    }
  }

  if (sourceReusesEventUrls(sourceId)) await reportReusedUrls(client, sourceId, candidates);

  // Source-driven cancellation safety live audit (2026-09-07, Section 14):
  // cancelledHint/soldOutHint are already fetched onto every raw candidate
  // above — this never re-fetches or re-classifies, just tallies what THIS
  // run's real live source data reports, generalized across any adapter
  // (most report null for every candidate; only billetto/poolen/pumpehuset
  // are known to ever report true as of this writing). Answers "explicit
  // vs ambiguous signal counts" for not-yet-existing candidates the way
  // modeCancellationAudit's DB query answers it for canonical events —
  // discovery_queue itself persists no cancellation signal at all today
  // (see that column's absence in schema.ts), so a live fetch is the only
  // way to see a pending candidate's real current signal.
  const cancellationSignalCounts = { true: 0, false: 0, null: 0 };
  const soldOutSignalCounts = { true: 0, false: 0, null: 0 };
  const cancelledCandidates: { title: string; sourceUrl: string; officialEventUrl: string | null; startDatetime: string | null }[] = [];
  for (const raw of candidates) {
    cancellationSignalCounts[raw.cancelledHint === true ? "true" : raw.cancelledHint === false ? "false" : "null"]++;
    soldOutSignalCounts[raw.soldOutHint === true ? "true" : raw.soldOutHint === false ? "false" : "null"]++;
    if (raw.cancelledHint === true) {
      cancelledCandidates.push({
        title: raw.title,
        sourceUrl: raw.sourceUrl,
        officialEventUrl: raw.officialEventUrl ?? null,
        startDatetime: raw.startDatetime ?? null,
      });
    }
  }
  section(`Cancellation/sold-out signal audit — LIVE fetch, ${candidates.length} candidates this run`);
  console.log(JSON.stringify({ cancelledHint: cancellationSignalCounts, soldOutHint: soldOutSignalCounts }, null, 2));
  section(`Candidates this source currently, explicitly reports as cancelled (${cancelledCandidates.length})`);
  console.log(JSON.stringify(cancelledCandidates, null, 2));

  section("Decision breakdown (pipeline-level — NOT what would actually be written; see source's own autoPublish policy)");
  console.log(JSON.stringify(decisions, null, 2));
  section("Hold reasons");
  console.log(JSON.stringify(holdReasons, null, 2));
  section(`Auto-publish-quality candidates (${autoPublishQuality.length}) — held to Discovery Queue only if this source's autoPublish is false`);
  console.log(JSON.stringify(autoPublishQuality, null, 2));
  section(`Review-queue candidates (${reviewQueueCandidates.length}) — the actual Needs Review titles this source would produce under current code`);
  console.log(JSON.stringify(reviewQueueCandidates, null, 2));
  section(`Duplicate matches against real existing events (${duplicates.length})`);
  console.log(JSON.stringify(duplicates, null, 2));
  section(`Unresolved venues (${unresolvedVenues.size} distinct)`);
  console.log(JSON.stringify([...unresolvedVenues.entries()].map(([venue, count]) => ({ venue, count })), null, 2));
  if (titleFilter) {
    // What ElectronicCPH already holds for each matching candidate (any
    // status): its Discovery Queue row (first registered = created_at) and,
    // via source_event_links, the canonical event's stored times and which
    // fields an admin has locked — so "never discovered / pending / ignored /
    // published / manually corrected" can be read off one run.
    const urls = evidenceDetail.map((d) => d.sourceUrl as string);
    if (urls.length > 0) {
      const dq = await client.query(
        `SELECT source_url, status, hold_reason, overall_confidence, predicted_genre, probable_start, probable_end, created_at, last_seen_at, resolved_at
         FROM discovery_queue WHERE source_url = ANY($1)`,
        [urls],
      );
      const links = await client.query(
        `SELECT l.source_url, e.id, e.title, e.start_datetime, e.end_datetime, e.published, e.overridden_fields, e.created_at
         FROM source_event_links l JOIN events e ON e.id = l.event_id WHERE l.source_url = ANY($1)`,
        [urls],
      );
      const dupIds = evidenceDetail.map((d) => d.duplicateOfEventId).filter((id): id is string => typeof id === "string");
      const dupEvents = await client.query(
        `SELECT id, title, start_datetime, end_datetime, published, overridden_fields FROM events WHERE id = ANY($1)`,
        [dupIds],
      );
      for (const d of evidenceDetail) {
        const dup = dupEvents.rows.find((r) => r.id === d.duplicateOfEventId);
        d.matchedEvent = dup
          ? {
              id: dup.id,
              published: dup.published,
              startCopenhagen: formatCopenhagenWallClock(new Date(dup.start_datetime as string).toISOString()),
              endCopenhagen: dup.end_datetime ? formatCopenhagenWallClock(new Date(dup.end_datetime as string).toISOString()) : null,
              overriddenFields: dup.overridden_fields,
            }
          : null;
        const row = dq.rows.find((r) => r.source_url === d.sourceUrl);
        d.discoveryQueue = row
          ? {
              status: row.status,
              holdReason: row.hold_reason,
              overallConfidence: row.overall_confidence,
              predictedGenre: row.predicted_genre,
              probableStartCopenhagen: row.probable_start ? formatCopenhagenWallClock(new Date(row.probable_start as string).toISOString()) : null,
              firstRegisteredAt: row.created_at ? new Date(row.created_at as string).toISOString() : null,
              lastSeenAt: row.last_seen_at ? new Date(row.last_seen_at as string).toISOString() : null,
              resolvedAt: row.resolved_at ? new Date(row.resolved_at as string).toISOString() : null,
            }
          : null;
        d.linkedEvents = links.rows
          .filter((r) => r.source_url === d.sourceUrl)
          .map((r) => ({
            id: r.id,
            title: r.title,
            published: r.published,
            startCopenhagen: formatCopenhagenWallClock(new Date(r.start_datetime as string).toISOString()),
            endCopenhagen: r.end_datetime ? formatCopenhagenWallClock(new Date(r.end_datetime as string).toISOString()) : null,
            overriddenFields: r.overridden_fields,
            createdAt: new Date(r.created_at as string).toISOString(),
          }));
      }
    }
    section(`Evidence detail for --title="${args.title}" (${evidenceDetail.length} matches) — full source text + verdict, any decision bucket`);
    console.log(JSON.stringify(evidenceDetail, null, 2));
  }
}

/**
 * Decodes a fetch Response body using the ACTUAL charset it was served
 * with, rather than `res.text()`'s blind UTF-8 assumption. Real bug found
 * capturing KultuNaut fixtures (2026-09-05): that site serves
 * `Content-Type: text/html` with no charset param, but its bytes are
 * iso-8859-1 — every non-ASCII byte (æøå etc.) is a value invalid as a
 * lone UTF-8 sequence, so `res.text()` silently replaces each one with
 * U+FFFD, permanently destroying the character (not recoverable by
 * re-decoding afterward, unlike ordinary mojibake). This diagnostic tool
 * exists precisely to capture byte-accurate real pages for fixture/DIAGNOSE
 * use, so it must get the charset right for ANY future source, not just
 * this one: prefer the header's declared charset, fall back to sniffing a
 * `<meta charset>`/`<meta http-equiv=Content-Type ... charset=...>` tag
 * (read via iso-8859-1, which is ASCII-safe for the tag's own characters
 * regardless of the body's real encoding), and only default to utf-8 if
 * neither is present.
 */
async function decodeResponseBody(res: Response): Promise<string> {
  const buffer = new Uint8Array(await res.arrayBuffer());
  const contentType = res.headers.get("content-type") ?? "";
  const headerCharset = contentType.match(/charset=([^;]+)/i)?.[1]?.trim().toLowerCase();
  let charset = headerCharset || null;
  if (!charset) {
    const head = new TextDecoder("iso-8859-1").decode(buffer.slice(0, 4096));
    charset = head.match(/<meta[^>]+charset=["']?([a-z0-9_-]+)/i)?.[1]?.toLowerCase() ?? "utf-8";
  }
  try {
    return new TextDecoder(charset, { fatal: false }).decode(buffer);
  } catch {
    return new TextDecoder("utf-8", { fatal: false }).decode(buffer);
  }
}

/**
 * Read-only dry run of the REAL YouTube Artist Preview matcher (automated
 * Rule A V1, 2026-09-25) against a given artist list — no DB connection, no
 * cache writes, just src/lib/enrichment/youtubePreviewMatching.ts's
 * matchArtistYoutubePreview run live against the real YouTube Data API v3
 * (requires the same YOUTUBE_API_KEY secret already wired for
 * `reachability --source=src-youtube`). Built specifically to validate the
 * shipped matcher against the exact 30-artist feasibility-audit benchmark
 * before opening a PR (item 11 of the implementation task) — reuses the
 * existing --artists flag (dedup-simulate's own input) rather than adding a
 * new one-off workflow, per SOURCE_ONBOARDING.md's "use the permanent
 * tooling" rule. Never touches the cache table, so it's safe to run
 * against Production as many times as needed without warming/polluting it
 * (a real cache warm only ever happens via src/db/writes.ts::createEvent).
 */
/**
 * SoundCloud via Discogs dry run (2026-11-06): for each given artist, the
 * existing Discogs identity lookup (getOrLookupArtistGenre with an in-memory
 * cache — never the artist_genre_cache table), the Discogs artist's own
 * listed URLs, and SoundCloud's public oEmbed display name for the single
 * profile, assessed by assessDiscogsSoundcloud. No DB connection, nothing
 * stored, nothing linked. Paced under Discogs' unauthenticated 25/min limit.
 */
async function modeSoundcloudDiscogsDryRun(_client: Client, args: Record<string, string | boolean>) {
  const artistsRaw = typeof args.artists === "string" ? args.artists : null;
  if (!artistsRaw) throw new Error('soundcloud-discogs-dry-run requires --artists="Artist One, Artist Two, ..."');
  const names = artistsRaw.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 40);
  const { getOrLookupArtistGenre } = await import("@/lib/enrichment/genreEnrichment");
  const discogs = await import("@/lib/enrichment/discogsClient");
  const { assessDiscogsSoundcloud, soundcloudProfilesFromUrls } = await import("@/lib/soundcloudEvidence/discogsCandidate");

  const pause = (ms = 3000) => new Promise((resolve) => setTimeout(resolve, ms)); // < 25 requests/min
  // Discogs' unauthenticated window is tighter from shared runner IPs: one wait-and-retry on HTTP 429.
  const withRetry = async <T>(call: () => Promise<T>): Promise<T> => {
    await pause();
    try {
      return await call();
    } catch (err) {
      if (!(err instanceof Error && /HTTP 429/.test(err.message))) throw err;
      await pause(65_000);
      return call();
    }
  };
  const paced = {
    searchArtist: (n: string) => withRetry(() => discogs.searchArtist(n)),
    getArtistReleaseIds: (id: number, limit: number) => withRetry(() => discogs.getArtistReleaseIds(id, limit)),
    getReleaseGenres: (id: number) => withRetry(() => discogs.getReleaseGenres(id)),
  };
  const memory = new Map<string, Awaited<ReturnType<typeof getOrLookupArtistGenre>>>();
  const cache = { get: async (k: string) => memory.get(k) ?? null, set: async (e: Awaited<ReturnType<typeof getOrLookupArtistGenre>>) => void memory.set(e.artistNameNormalized, e) };

  section(`SoundCloud via Discogs dry run — ${names.length} artist(s), in-memory only, nothing stored`);
  const tally = { verifiable: 0, uncertain: 0, missing: 0, failed: 0 };
  for (const name of names) {
    try {
      const entry = await getOrLookupArtistGenre(name, cache, paced);
      let urls: string[] | null = null;
      let displayName: string | null = null;
      if (entry.lookupStatus === "found" && entry.discogsArtistId) {
        const artistId = entry.discogsArtistId;
        urls = await withRetry(() => discogs.getArtistUrls(artistId));
        const profiles = soundcloudProfilesFromUrls(urls);
        if (profiles.length === 1) {
          const res = await fetch(`https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(profiles[0])}`, { signal: AbortSignal.timeout(8000) });
          if (res.ok) displayName = ((await res.json()) as { author_name?: string }).author_name ?? null;
        }
      }
      const a = assessDiscogsSoundcloud({
        name,
        lookupStatus: entry.lookupStatus as "found" | "not_found" | "ambiguous",
        identityConfidence: entry.identityConfidence as "medium" | "low" | null,
        discogsUrls: urls,
        soundcloudDisplayName: displayName,
      });
      tally[a.verdict]++;
      console.log(`${a.verdict.toUpperCase().padEnd(10)} "${name}" discogs=${entry.discogsArtistId ?? "-"} identity=${entry.identityConfidence ?? "-"} profile=${a.profileUrl ?? "-"} soundcloudName=${displayName ? JSON.stringify(displayName) : "-"} | ${a.reason}`);
    } catch (err) {
      tally.failed++;
      console.log(`FAILED     "${name}" | ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  section("Summary");
  console.log(JSON.stringify(tally));
}

async function modeYoutubePreviewDryRun(_client: Client, args: Record<string, string | boolean>) {
  const artistsRaw = typeof args.artists === "string" ? args.artists : null;
  if (!artistsRaw) throw new Error("youtube-preview-dry-run requires --artists=\"Artist One, Artist Two, ...\"");
  const artistNames = artistsRaw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  const { matchArtistYoutubePreview } = await import("@/lib/enrichment/youtubePreviewMatching");
  const youtubeClient = await import("@/lib/enrichment/youtubeClient");

  section(`YouTube Artist Preview dry run (Rule A) — ${artistNames.length} artist(s), no DB/cache involved`);

  let accepted = 0;
  let abstained = 0;
  let failed = 0;
  for (const [i, name] of artistNames.entries()) {
    // Pacing delay between artists — confirmed live (2026-09-25) across
    // three successive 30-artist runs that this key's effective rate-limit
    // window is considerably tighter and/or longer than a first 500ms
    // guess accounted for: a 500ms pace plus a 1s/2s retry-on-429 backoff
    // (~3.5s worst case per artist) was still nowhere near enough once
    // back-to-back validation runs had already used up the window, and
    // widened to 2s here as a direct result of that evidence. Production
    // ingestion (one event's lineup at a time, at whatever cadence sync
    // actually runs) never approaches this rate naturally either way — this
    // pacing exists only for this batch dry-run tool.
    if (i > 0) await new Promise((resolve) => setTimeout(resolve, 2000));
    try {
      const result = await matchArtistYoutubePreview(name, youtubeClient);
      if (result.status === "accepted") {
        accepted++;
        console.log(
          `ACCEPTED  "${name}" -> rule=${result.matchRule} query="${result.query}" videoId=${result.videoId} channel="${result.channelTitle}" title="${result.videoTitle}"`,
        );
      } else {
        abstained++;
        console.log(`ABSTAIN   "${name}" -> query="${result.query}"`);
      }
    } catch (err) {
      failed++;
      console.log(`FAILED    "${name}" -> ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  section("Summary");
  console.log(`accepted=${accepted} abstain=${abstained} failed=${failed} total=${artistNames.length}`);
  if (accepted + abstained > 0) {
    console.log(`coverage (accepted / total) = ${((accepted / artistNames.length) * 100).toFixed(1)}%`);
  }
}

/**
 * Read-only projection (automated Artist Preview V1 merge review,
 * 2026-09-25, item 2; revised same day, item 3, to scope by visibility;
 * revised again 2026-09-25 for the prioritized-batch V1 rollout, item 3)
 * — how many CURRENT/FUTURE-VISIBLE published events and distinct artist
 * names exist right now, so the one-time backfill
 * (src/db/youtubePreviewBackfill.ts) only ever spends quota on artists a
 * viewer could actually see a preview for — never on a stale, long-past
 * event's lineup. Visibility uses the exact same effective-end semantics
 * as the public site (src/lib/datetime.ts::isPastEvent /
 * effectiveEndInstant — the same "no explicit end time -> assume it runs
 * to the next nightlife-day cutoff" rule every other page already uses),
 * not a new one invented for this script. Also checks
 * artist_youtube_preview_cache for an already-cached count — gracefully
 * reports 0 if that table doesn't exist yet on whatever database this
 * runs against (expected pre-merge; this mode never creates it).
 *
 * Also previews the exact prioritized batch youtubePreviewBackfill.ts's
 * --mode=apply would select for a run capped at --limit (default 50, the
 * V1 batch size): UNCACHED artists only, ordered by (1) the earliest
 * currently/future-visible event they appear on, (2) normalized name as a
 * deterministic tie-breaker — never a popularity/view-count heuristic.
 * This mirrors the script's own buildWorklist()/selection logic exactly
 * (duplicated here in raw SQL rather than imported, matching every other
 * mode in this file, which never imports the write-path scripts it
 * previews) so the plan output is a true preview of what apply would do,
 * not an approximation.
 */
async function modeYoutubePreviewBackfillPlan(client: Client, args: Record<string, string | boolean>) {
  const { cleanArtistDisplayName, normalizeArtistName, isPlaceholderArtistName } = await import("@/lib/enrichment/genreEnrichment");
  const { isPastEvent } = await import("@/lib/datetime");

  section("YouTube Artist Preview backfill plan — read-only projection (current/future-visible events only)");

  const batchLimit = typeof args.limit === "string" && args.limit ? Number(args.limit) : 50;

  const now = new Date();
  const rows = await client.query("SELECT artists, start_datetime, end_datetime FROM events WHERE published = true");
  const allRows = rows.rows as { artists: string[]; start_datetime: Date; end_datetime: Date | null }[];
  const visibleRows = allRows.filter(
    (row) =>
      !isPastEvent({ startDatetime: row.start_datetime.toISOString(), endDatetime: row.end_datetime?.toISOString() ?? null }, now),
  );

  interface WorklistEntry {
    normalized: string;
    raw: string;
    earliestStart: Date;
  }
  const byNormalized = new Map<string, WorklistEntry>();
  let totalArtistMentions = 0;
  let placeholderMentions = 0;
  for (const row of visibleRows) {
    for (const raw of row.artists) {
      totalArtistMentions++;
      if (isPlaceholderArtistName(raw)) {
        placeholderMentions++;
        continue;
      }
      const normalized = normalizeArtistName(cleanArtistDisplayName(raw));
      if (!normalized) continue;
      const existing = byNormalized.get(normalized);
      if (!existing) byNormalized.set(normalized, { normalized, raw, earliestStart: row.start_datetime });
      else if (row.start_datetime < existing.earliestStart) existing.earliestStart = row.start_datetime;
    }
  }
  const worklist = [...byNormalized.values()].sort(
    (a, b) => a.earliestStart.getTime() - b.earliestStart.getTime() || a.normalized.localeCompare(b.normalized),
  );
  const distinctCount = worklist.length;
  const names = worklist.map((w) => w.normalized);

  let freshCached = new Set<string>();
  let acceptedCached = new Set<string>();
  let cacheTableExists = true;
  try {
    if (names.length > 0) {
      const cacheRes = await client.query(
        "SELECT artist_name_normalized, status, manual_block FROM artist_youtube_preview_cache WHERE artist_name_normalized = ANY($1::text[]) AND expires_at > now()",
        [names],
      );
      const cacheRows = cacheRes.rows as { artist_name_normalized: string; status: string; manual_block: boolean }[];
      freshCached = new Set(cacheRows.map((r) => r.artist_name_normalized));
      acceptedCached = new Set(cacheRows.filter((r) => r.status === "accepted" && !r.manual_block).map((r) => r.artist_name_normalized));
    }
  } catch (err) {
    cacheTableExists = false;
    console.log(`(artist_youtube_preview_cache not queryable yet — expected pre-merge: ${err instanceof Error ? err.message : String(err)})`);
  }
  const uncachedList = worklist.filter((w) => !freshCached.has(w.normalized));
  const uncachedCount = uncachedList.length;

  const estimateFor = (n: number) => n * 100 + Math.ceil(n * 0.35) * 100;

  let eventsWithAcceptedPreview = 0;
  for (const row of visibleRows) {
    const hit = row.artists.some((raw) => {
      if (isPlaceholderArtistName(raw)) return false;
      const normalized = normalizeArtistName(cleanArtistDisplayName(raw));
      return normalized ? acceptedCached.has(normalized) : false;
    });
    if (hit) eventsWithAcceptedPreview++;
  }

  console.log(`Published events (all time): ${allRows.length}`);
  console.log(`Current/future-visible published events (isPastEvent === false): ${visibleRows.length}`);
  console.log(`Total artist-name mentions across visible events (incl. duplicates across events): ${totalArtistMentions}`);
  console.log(`Placeholder mentions excluded (TBA/TBD/TBC): ${placeholderMentions}`);
  console.log(`Distinct normalized artist names (visible events only): ${distinctCount}`);
  console.log(`Already cached (fresh row in artist_youtube_preview_cache): ${freshCached.size}${cacheTableExists ? "" : " (table not queryable — treated as 0, expected pre-merge)"}`);
  console.log(`Uncached: ${uncachedCount}`);
  console.log(`Current/future-visible events with at least one accepted cached preview: ${eventsWithAcceptedPreview} / ${visibleRows.length}`);
  console.log(`Estimated FULL remaining backfill quota cost: ~${estimateFor(uncachedCount)} units (10,000/day default budget) — ${Math.ceil(uncachedCount / batchLimit)} batch(es) at size ${batchLimit}.`);

  section(`Prioritized batch preview (limit=${batchLimit}, earliest-visible-event-first, normalized-name tie-break — no popularity/view-count scoring)`);
  const batch = uncachedList.slice(0, batchLimit);
  console.log(`Selected for this batch: ${batch.length} of ${uncachedCount} uncached`);
  if (batch.length === 0) {
    console.log("Nothing to do — every current/future-visible artist is already cached.");
    return;
  }
  const batchNormalized = new Set(batch.map((b) => b.normalized));
  let eventsCoveredByBatch = 0;
  for (const row of visibleRows) {
    const hit = row.artists.some((raw) => {
      if (isPlaceholderArtistName(raw)) return false;
      const normalized = normalizeArtistName(cleanArtistDisplayName(raw));
      return normalized ? batchNormalized.has(normalized) : false;
    });
    if (hit) eventsCoveredByBatch++;
  }
  const earliest = batch.reduce((min, b) => (b.earliestStart < min ? b.earliestStart : min), batch[0].earliestStart);
  const latest = batch.reduce((max, b) => (b.earliestStart > max ? b.earliestStart : max), batch[0].earliestStart);
  const batchEstimate = estimateFor(batch.length);
  console.log(`Visible events covered by this batch: ${eventsCoveredByBatch}`);
  console.log(`Earliest event date represented: ${earliest.toISOString()}`);
  console.log(`Latest event date represented: ${latest.toISOString()}`);
  console.log(`Estimated quota cost for THIS batch: ~${batchEstimate} units (against 10,000/day default budget)`);
  console.log(batchEstimate > 8000 ? "WARNING: exceeds the 8,000-unit safe single-batch budget — reduce --limit before applying." : "SAFE: within the 8,000-unit safe single-batch budget.");
  console.log(`\nSelected artists, in priority order:`);
  for (const { raw, earliestStart } of batch) console.log(`  - ${raw}  (earliest visible event: ${earliestStart.toISOString()})`);
}

/**
 * YouTube Artist Preview COMPLETE ROLLOUT — read-only backlog projection
 * (2026-09-26). Broader than modeYoutubePreviewBackfillPlan above (which
 * only ever covered current/future-visible PUBLISHED events): this also
 * folds in every pending discovery_queue row that would currently classify
 * as NEEDS_REVIEW or VENUE_BLOCKED via classifyAdminQueueRow — the exact
 * same function the admin queue itself groups rows with, and the exact same
 * category pair the new Discovery-stage enrichment hook
 * (triggerDiscoveryEnrichment, src/db/writes.ts) triggers on — never a
 * separately-derived "relevant" definition. INSUFFICIENT/REJECTED/PAST_STALE
 * rows and every non-pending status are deliberately excluded, same as that
 * hook. Every artist name (published or Discovery) is deduplicated through
 * the SAME normalizeArtistName(cleanArtistDisplayName(...)) key the cache
 * table itself is keyed by, so a name appearing in both a published event
 * and a Discovery row counts once, not twice. Never writes anything —
 * read-only exactly like every other mode in this file.
 */
async function modeYoutubePreviewBacklogProjection(client: Client, _args: Record<string, string | boolean>) {
  const { cleanArtistDisplayName, normalizeArtistName, isPlaceholderArtistName } = await import("@/lib/enrichment/genreEnrichment");

  section("YouTube Artist Preview COMPLETE ROLLOUT — backlog projection (published visible + Needs Review + Venue Blocked, read-only)");

  const now = new Date();

  // A. Current/future-visible published events (identical query/filter to
  // modeYoutubePreviewBackfillPlan above).
  const eventRows = await client.query("SELECT artists, start_datetime, end_datetime FROM events WHERE published = true");
  const allEventRows = eventRows.rows as { artists: string[]; start_datetime: Date; end_datetime: Date | null }[];
  const visibleEventRows = allEventRows.filter(
    (row) =>
      !isPastEvent({ startDatetime: row.start_datetime.toISOString(), endDatetime: row.end_datetime?.toISOString() ?? null }, now),
  );

  // B. Pending discovery_queue rows, classified via the exact same query
  // shape and function modeAdminQueueAudit/triggerDiscoveryEnrichment use.
  const dqRows = await client.query(`
    SELECT
      dq.id, dq.probable_title, dq.probable_start, dq.probable_end, dq.missing_fields,
      dq.overall_confidence, dq.hold_reason, dq.venue_resolved_decision, dq.last_seen_at,
      dq.source_id, s.last_complete_sync_at, dq.predicted_genre, dq.detected_lineup
    FROM discovery_queue dq
    LEFT JOIN sources s ON s.id = dq.source_id
    WHERE dq.status = 'pending'
  `);
  let needsReviewCount = 0;
  let venueBlockedCount = 0;
  const discoveryRelevantLineups: string[][] = [];
  for (const r of dqRows.rows) {
    const lastCompleteSyncAt = r.last_complete_sync_at ? new Date(r.last_complete_sync_at as string).toISOString() : null;
    const category = classifyAdminQueueRow(
      {
        overallConfidence: r.overall_confidence,
        holdReason: r.hold_reason as HoldReason,
        venueResolvedDecision: r.venue_resolved_decision as PublishDecision | null,
        missingFields: (r.missing_fields as string[]) ?? [],
        probableStart: r.probable_start ? new Date(r.probable_start as string).toISOString() : null,
        probableEnd: r.probable_end ? new Date(r.probable_end as string).toISOString() : null,
        lastSeenAt: r.last_seen_at ? new Date(r.last_seen_at as string).toISOString() : null,
        sourceId: (r.source_id as string | null) ?? null,
        probableTitle: r.probable_title as string,
        detectedLineup: (r.detected_lineup as string[]) ?? [],
        predictedGenre: r.predicted_genre as GenreSlug | null,
      },
      { lastCompleteSyncAt, now },
    );
    if (category === "needs_review") needsReviewCount++;
    else if (category === "venue_blocked") venueBlockedCount++;
    else continue;
    discoveryRelevantLineups.push((r.detected_lineup as string[]) ?? []);
  }

  // Normalize + dedupe both artist pools, tracking which pool(s) each
  // normalized name appeared in for the overlap stat.
  const publishedNormalized = new Set<string>();
  let publishedMentions = 0;
  for (const row of visibleEventRows) {
    for (const raw of row.artists) {
      publishedMentions++;
      if (isPlaceholderArtistName(raw)) continue;
      const normalized = normalizeArtistName(cleanArtistDisplayName(raw));
      if (normalized) publishedNormalized.add(normalized);
    }
  }
  const discoveryNormalized = new Set<string>();
  let discoveryMentions = 0;
  for (const lineup of discoveryRelevantLineups) {
    for (const raw of lineup) {
      discoveryMentions++;
      if (isPlaceholderArtistName(raw)) continue;
      const normalized = normalizeArtistName(cleanArtistDisplayName(raw));
      if (normalized) discoveryNormalized.add(normalized);
    }
  }
  let overlapCount = 0;
  for (const name of publishedNormalized) {
    if (discoveryNormalized.has(name)) overlapCount++;
  }
  const allNormalized = new Set([...publishedNormalized, ...discoveryNormalized]);
  const distinctCount = allNormalized.size;
  const names = [...allNormalized];

  let freshCachedCount = 0;
  let cacheTableExists = true;
  try {
    if (names.length > 0) {
      const cacheRes = await client.query(
        "SELECT artist_name_normalized FROM artist_youtube_preview_cache WHERE artist_name_normalized = ANY($1::text[]) AND expires_at > now()",
        [names],
      );
      freshCachedCount = cacheRes.rows.length;
    }
  } catch (err) {
    cacheTableExists = false;
    console.log(`(artist_youtube_preview_cache not queryable — expected pre-merge: ${err instanceof Error ? err.message : String(err)})`);
  }
  const uncachedCount = distinctCount - freshCachedCount;

  // Same worst-case-per-artist estimate as modeYoutubePreviewBackfillPlan:
  // one search.list (100 units) plus a videos.list re-verify (1 unit,
  // rounded up here to 100 for a deliberately conservative per-artist
  // ceiling) for ~35% of artists (the observed live-fallback-query rate).
  const estimateFor = (n: number) => n * 100 + Math.ceil(n * 0.35) * 100;

  section("Backlog counts");
  console.log(`Published, current/future-visible events: ${visibleEventRows.length}`);
  console.log(`Discovery — Needs Review rows: ${needsReviewCount}`);
  console.log(`Discovery — Venue Blocked rows: ${venueBlockedCount}`);
  console.log(`Total artist-name mentions — published visible events: ${publishedMentions}`);
  console.log(`Total artist-name mentions — Needs Review + Venue Blocked rows: ${discoveryMentions}`);
  console.log(`Total artist-name mentions (combined, incl. duplicates): ${publishedMentions + discoveryMentions}`);
  console.log(`Distinct normalized artists (published ∪ Discovery, deduplicated by cache key): ${distinctCount}`);
  console.log(`  — distinct in published visible events only: ${publishedNormalized.size}`);
  console.log(`  — distinct in Needs Review/Venue Blocked only: ${discoveryNormalized.size}`);
  console.log(`  — overlap (appears in both pools, counted once): ${overlapCount}`);
  console.log(`Already cached (fresh row in artist_youtube_preview_cache): ${freshCachedCount}${cacheTableExists ? "" : " (table not queryable — treated as 0)"}`);
  console.log(`Uncached: ${uncachedCount}`);
  console.log(`Estimated YouTube quota cost for all uncached artists: ~${estimateFor(uncachedCount)} units (10,000/day default budget)`);
  console.log("\nThis is a projection only — no backfill was run and no cache/event/discovery row was written.");
}

/**
 * Read-only single-artist cache row dump (Eric Prydz Production smoke
 * test, 2026-09-26) — the batch/backfill logs only ever print status +
 * videoId (see youtubePreviewBackfill.ts's own console.log), never the
 * full row, so this is the only way to confirm the rest of an accepted
 * match (video title, channel title, match rule, public/embeddable
 * evidence) without re-querying YouTube. Also confirms whether any
 * current/future-visible event containing this artist would now resolve
 * a preview via getArtistYoutubePreviewForLineup's own acceptance rule
 * (status=accepted, not manually blocked, fresh) — the exact same check
 * that query makes, reproduced here read-only against the real cache
 * table plus a real event lookup, never mutating anything.
 */
async function modeYoutubePreviewCacheRow(client: Client, args: Record<string, string | boolean>) {
  const artistRaw = typeof args.artists === "string" ? args.artists : null;
  if (!artistRaw) throw new Error('youtube-preview-cache-row requires --artists="Exact Artist Name"');
  const { cleanArtistDisplayName, normalizeArtistName } = await import("@/lib/enrichment/genreEnrichment");
  const normalized = normalizeArtistName(cleanArtistDisplayName(artistRaw));

  section(`YouTube preview cache row — "${artistRaw}" (normalized: "${normalized}")`);
  const cacheRes = await client.query(`SELECT * FROM artist_youtube_preview_cache WHERE artist_name_normalized = $1`, [normalized]);
  if (cacheRes.rows.length === 0) {
    console.log("No cache row for this artist.");
    return;
  }
  const row = cacheRes.rows[0] as Record<string, unknown>;
  console.log(JSON.stringify(row, null, 2));
  const nowFresh = row.expires_at ? new Date(row.expires_at as string).getTime() > Date.now() : false;
  const wouldResolve = row.status === "accepted" && row.manual_block === false && !!row.video_id && nowFresh;
  console.log(`\nWould getArtistYoutubePreviewForLineup resolve this artist right now? ${wouldResolve ? "YES" : "NO"} (status=${row.status}, manual_block=${row.manual_block}, fresh=${nowFresh})`);

  const eventsRes = await client.query(
    `SELECT id, slug, title, start_datetime FROM events WHERE published = true AND $1 = ANY(artists) ORDER BY start_datetime`,
    [artistRaw],
  );
  console.log(`\nPublished events with this exact artist string in their lineup (${eventsRes.rows.length}):`);
  console.log(JSON.stringify(eventsRes.rows, null, 2));
}

async function modeReachability(_client: Client, args: Record<string, string | boolean>) {
  const endpoint = typeof args.endpoint === "string" ? args.endpoint : null;
  if (!endpoint) throw new Error("reachability requires --endpoint=<https url>");
  if (!/^https:\/\//i.test(endpoint)) throw new Error("reachability only accepts https:// endpoints.");

  const method = typeof args.method === "string" ? args.method.toUpperCase() : "GET";
  const body = typeof args.body === "string" ? args.body : undefined;
  if (method !== "GET" && method !== "POST") throw new Error('reachability --method must be "GET" or "POST".');

  section(`Reachability: ${method} ${endpoint}`);
  // --no-follow-redirects: walk the redirect chain one hop at a time
  // (redirect: "manual"), printing each hop's status + Location, so a
  // host-level redirect (e.g. bare domain -> www) can be verified as
  // permanent and loop-free rather than silently followed. The final
  // non-redirect response then falls through to the normal body handling.
  let res: Response;
  if (args["no-follow-redirects"] === true) {
    let url = endpoint;
    const seen = new Set<string>();
    for (let hop = 0; ; hop++) {
      res = await fetch(url, {
        method,
        redirect: "manual",
        signal: AbortSignal.timeout(15_000),
        headers: {
          "user-agent": "ElectronicCPHSourceInspector/1.0 (+https://electroniccph.com/about; diagnostic)",
          ...(method === "POST" ? { "content-type": "application/x-www-form-urlencoded" } : {}),
        },
        ...(method === "POST" ? { body } : {}),
      });
      const location = res.headers.get("location");
      console.log(`hop ${hop}: ${url} -> HTTP ${res.status}${location ? ` Location: ${location}` : ""}`);
      if (res.status < 300 || res.status >= 400 || !location) break;
      seen.add(url);
      url = new URL(location, url).toString();
      if (seen.has(url)) {
        console.log(`::error::Redirect loop: ${url} was already visited.`);
        break;
      }
      if (hop >= 4) {
        console.log("::warning::Stopped after 5 redirect hops.");
        break;
      }
    }
  } else {
    res = await fetch(endpoint, {
      method,
      signal: AbortSignal.timeout(15_000),
      headers: {
        "user-agent": "ElectronicCPHSourceInspector/1.0 (+https://electroniccph.com/about; diagnostic)",
        ...(method === "POST" ? { "content-type": "application/x-www-form-urlencoded" } : {}),
      },
      ...(method === "POST" ? { body } : {}),
    });
  }
  console.log(`HTTP status: ${res.status}`);
  console.log(`content-type: ${res.headers.get("content-type") ?? "(none)"}`);
  console.log(`content-length: ${res.headers.get("content-length") ?? "(unknown)"}`);

  // Body preview + optional full-body save, so DIAGNOSE/IMPLEMENT (per
  // SOURCE_ONBOARDING.md) can confirm robots.txt permission and capture a
  // real, unmodified fixture from a GitHub-hosted runner (agent sandboxes
  // in this project cannot reach external hosts at all) without a fresh
  // one-off diagnostic workflow per source. Never used for anything but a
  // plain GET against a public https:// URL — no credentials, no DB.
  const bodyText = await decodeResponseBody(res);
  console.log(`body length: ${bodyText.length} chars`);
  const saveBodyPath = typeof args["save-body"] === "string" ? args["save-body"] : null;
  const printFull = args["print-full-body"] === true;
  // Bounded slice of the body, printed instead of the whole thing — for a
  // page large enough that neither --print-full-body (the job log's own
  // retrieval API has a fixed, tail-anchored output-size cap regardless of
  // how many lines are requested — confirmed live against Hangaren's
  // events page, 2026-08-30) nor --save-body's artifact (its download URL
  // redirects to blob storage a caller's own network policy may not permit
  // reaching) can get the WHOLE body back to the caller. `--body-start`
  // (default 0) and `--body-length` (default 200000) select a byte range
  // of `bodyText` — e.g. the first 200000 chars, which for a long page
  // reliably lands well inside the job log's own return cap, letting a
  // caller walk the page in a few bounded requests instead of none.
  const bodyStart = typeof args["body-start"] === "string" ? Number(args["body-start"]) : 0;
  const bodyLength = typeof args["body-length"] === "string" ? Number(args["body-length"]) : 200_000;
  if (saveBodyPath) {
    const { writeFileSync, mkdirSync } = await import("node:fs");
    const { dirname } = await import("node:path");
    mkdirSync(dirname(saveBodyPath), { recursive: true });
    writeFileSync(saveBodyPath, bodyText, "utf-8");
    console.log(`Full body saved to ${saveBodyPath} (not printed here — see uploaded artifact).`);
  } else if (printFull) {
    // Printed to the job log (not saved as an artifact) — for callers whose
    // network path can reach the GitHub Actions API/log endpoint but not
    // arbitrary blob storage hosts the artifact download redirects to.
    if (Number.isFinite(bodyStart) && (bodyStart > 0 || (typeof args["body-length"] === "string" && Number.isFinite(bodyLength)))) {
      const slice = bodyText.slice(bodyStart, bodyStart + bodyLength);
      console.log(`-- BODY SLICE chars [${bodyStart}, ${bodyStart + bodyLength}) of ${bodyText.length} total (--body-start/--body-length) --`);
      console.log(slice);
      console.log("-- end of slice --");
    } else {
      console.log("-- FULL body (--print-full-body) --");
      console.log(bodyText);
      console.log("-- end of body --");
    }
  } else {
    console.log("-- body preview (first 4000 chars; pass --save-body=<path> for an artifact, or --print-full-body to print the full body to this log) --");
    console.log(bodyText.slice(0, 4000));
  }

  if (args["with-credentials"] && typeof args.source === "string" && (args.source === "src-billetto" || args.source === "src-youtube")) {
    let authRequest: { url: string; headers: Record<string, string> } | null = null;
    if (args.source === "src-billetto") {
      const accessKeyId = process.env.BILLETTO_ACCESS_KEY_ID;
      const accessKeySecret = process.env.BILLETTO_ACCESS_KEY_SECRET;
      if (!accessKeyId || !accessKeySecret) {
        console.log("Billetto credential check requested but BILLETTO_ACCESS_KEY_ID / BILLETTO_ACCESS_KEY_SECRET are not set — skipping (never printed regardless).");
      } else {
        authRequest = {
          url: endpoint,
          headers: { "Api-Keypair": buildApiKeypairHeader(accessKeyId, accessKeySecret) },
        };
      }
    } else {
      // YouTube Data API v3 (YouTube Artist Preview feasibility audit,
      // 2026-09-25) — every useful endpoint (search.list, videos.list,
      // channels.list) requires a key as a `key=` query parameter, never a
      // header, so unlike Billetto the credential has to be appended to the
      // URL itself. Built here, server-side, from the env var straight into
      // a URL object that is only ever used as a fetch() input — the
      // composed authenticated URL is deliberately never assigned anywhere
      // this function logs (contrast the plain `endpoint` string logged in
      // the section() call above, which never carries a key).
      const apiKey = process.env.YOUTUBE_API_KEY;
      if (!apiKey) {
        console.log("YouTube credential check requested but YOUTUBE_API_KEY is not set — skipping (never printed regardless).");
      } else {
        const authUrl = new URL(endpoint);
        authUrl.searchParams.set("key", apiKey);
        authRequest = { url: authUrl.toString(), headers: {} };
      }
    }

    if (authRequest) {
      const authRes = await fetch(authRequest.url, {
        signal: AbortSignal.timeout(15_000),
        headers: {
          "user-agent": "ElectronicCPHSourceInspector/1.0 (+https://electroniccph.com/about; diagnostic)",
          ...authRequest.headers,
        },
      });
      console.log(`Authenticated HTTP status: ${authRes.status} (credential value never printed)`);

      // Same save/print-full/preview options as the unauthenticated fetch
      // above, reused here so a real authenticated response body (the only
      // way to see actual Billetto categorization/description payloads, or
      // real YouTube search/video results) can be captured without a
      // one-off diagnostic script. Never prints or saves anything
      // credential-related — only the response body.
      const authBodyText = await decodeResponseBody(authRes);
      console.log(`Authenticated body length: ${authBodyText.length} chars`);
      if (saveBodyPath) {
        const { writeFileSync, mkdirSync } = await import("node:fs");
        const { dirname } = await import("node:path");
        const authSavePath = saveBodyPath.replace(/(\.[^./]+)?$/, (ext) => `.authenticated${ext || ""}`);
        mkdirSync(dirname(authSavePath), { recursive: true });
        writeFileSync(authSavePath, authBodyText, "utf-8");
        console.log(`Authenticated full body saved to ${authSavePath} (not printed here — see uploaded artifact).`);
      } else if (printFull) {
        console.log("-- FULL authenticated body (--print-full-body) --");
        console.log(authBodyText);
        console.log("-- end of authenticated body --");
      } else {
        console.log("-- authenticated body preview (first 4000 chars; pass --save-body=<path> for an artifact, or --print-full-body to print the full body to this log) --");
        console.log(authBodyText.slice(0, 4000));
      }
    }
  } else if (args["with-credentials"]) {
    console.log("--with-credentials is currently only wired for src-billetto (BILLETTO_ACCESS_KEY_ID/SECRET) and src-youtube (YOUTUBE_API_KEY) — extend this branch if a future source needs a different credential check.");
  }
}

async function modeSnapshot(client: Client, args: Record<string, string | boolean>) {
  const sourceId = requireSource(args);
  const label = typeof args.label === "string" ? args.label : "SNAPSHOT";
  section(`${label}: ${sourceId}`);

  const src = await client.query("SELECT * FROM sources WHERE id = $1", [sourceId]);
  console.log("-- sources row --");
  console.log(JSON.stringify(src.rows[0] ?? null, null, 2));

  const dq = await client.query(
    `SELECT id, probable_title, status, predicted_genre, genre_confidence, overall_confidence,
            suspected_duplicate_of_event_id, source_url, created_at
     FROM discovery_queue WHERE source_id = $1 ORDER BY created_at`,
    [sourceId],
  );
  console.log(`-- discovery_queue (${dq.rows.length} rows) --`);
  console.log(JSON.stringify(dq.rows));

  const ev = await client.query(
    `SELECT id, slug, title, description, artists, venue_id, sub_venue, start_datetime, primary_genre, genre_confidence, confidence,
            published, cancelled, manual_override, overridden_fields, admin_unpublish_reason,
            source_cancelled_at, source_cancelled_by_source_id, source_cancellation_evidence,
            official_event_url, ticket_url, resident_advisor_url, facebook_url, image_url, price_from, created_at
     FROM events WHERE canonical_source_id = $1 ORDER BY created_at`,
    [sourceId],
  );
  console.log(`-- events (${ev.rows.length} rows) --`);
  console.log(JSON.stringify(ev.rows));

  const links = await client.query(
    `SELECT event_id, source_url, role, first_seen_at FROM source_event_links WHERE source_id = $1 ORDER BY first_seen_at`,
    [sourceId],
  );
  console.log(`-- source_event_links (${links.rows.length} rows) --`);
  console.log(JSON.stringify(links.rows));

  // Regression fingerprint for every OTHER source that has a real adapter —
  // computed dynamically from the sources table, never a hardcoded name
  // list, so this stays correct as sources are added/removed. A compact
  // count+md5 (not a full dump) is enough to prove "did anything change".
  const others = await client.query("SELECT id FROM sources WHERE id != $1 AND adapter IS NOT NULL ORDER BY id", [sourceId]);
  section(`Regression fingerprints (other adapter-backed sources, ${others.rows.length})`);
  for (const { id: otherId } of others.rows) {
    const fp = await client.query(
      `SELECT
         (SELECT count(*)::int FROM discovery_queue WHERE source_id = $1) AS dq_count,
         (SELECT md5(coalesce(string_agg(id::text, ',' ORDER BY id), '')) FROM discovery_queue WHERE source_id = $1) AS dq_md5,
         (SELECT count(*)::int FROM events WHERE canonical_source_id = $1) AS ev_count,
         (SELECT md5(coalesce(string_agg(id::text, ',' ORDER BY id), '')) FROM events WHERE canonical_source_id = $1) AS ev_md5,
         (SELECT count(*)::int FROM source_event_links WHERE source_id = $1) AS links_count,
         (SELECT md5(coalesce(string_agg(event_id::text, ',' ORDER BY event_id), '')) FROM source_event_links WHERE source_id = $1) AS links_md5`,
      [otherId],
    );
    console.log(JSON.stringify({ sourceId: otherId, ...fp.rows[0] }));
  }

  const overridden = await client.query(
    `SELECT count(*)::int AS n FROM events WHERE array_length(overridden_fields, 1) > 0 OR manual_override = true`,
  );
  console.log(`-- global manual-override event count: ${overridden.rows[0].n} (must never move because of a sync) --`);
}

/** Read-only venue registry dump — id, name, address, content fields (and alias/city/postal) — optionally filtered to one venue id. */
async function modeVenues(client: Client, args: Record<string, string | boolean>) {
  const venueId = typeof args.venue === "string" ? args.venue : null;
  const cols = "id, slug, name, aliases, rooms, address, city, postal_code, website_url, description, short_description, venue_profile, updated_at";
  section(venueId ? `Venue: ${venueId}` : "All venues");
  const rows = venueId
    ? (await client.query(`SELECT ${cols} FROM venues WHERE id = $1`, [venueId])).rows
    : (await client.query(`SELECT ${cols} FROM venues ORDER BY name`)).rows;
  console.log(JSON.stringify(rows, null, 2));
}

/**
 * Read-only venue x events cross-tab (venue-coverage-expansion audit,
 * 2026-08-29): for every venue row, how many events reference it (published
 * vs not) and how many of the published ones are currently upcoming
 * (isPastEvent, same semantics the public site uses — src/lib/datetime.ts),
 * plus up to 3 example upcoming event titles/dates. Generalizes the
 * "which curated venues have upcoming events" question modeVenues alone
 * can't answer (it only dumps venue rows, no event join), without a
 * one-off script per audit.
 */
async function modeVenueEvents(client: Client, _args: Record<string, string | boolean>) {
  section("Venues x events cross-tab");
  const venueRows = await client.query(
    "SELECT id, slug, name, address, website_url, rooms FROM venues ORDER BY name",
  );
  const now = new Date();
  for (const v of venueRows.rows) {
    const evRows = await client.query(
      `SELECT id, title, sub_venue, start_datetime, end_datetime, published, canonical_source_id
       FROM events WHERE venue_id = $1 ORDER BY start_datetime`,
      [v.id],
    );
    const published = evRows.rows.filter((r) => r.published === true);
    const upcoming = published.filter(
      (r) => !isPastEvent({ startDatetime: new Date(r.start_datetime as string).toISOString(), endDatetime: r.end_datetime ? new Date(r.end_datetime as string).toISOString() : null }, now),
    );
    console.log(
      JSON.stringify(
        {
          id: v.id,
          slug: v.slug,
          name: v.name,
          address: v.address,
          websiteUrl: v.website_url,
          // Generalized sub-venue model, 2026-09-06 — this venue's configured rooms, if any.
          rooms: v.rooms,
          totalEvents: evRows.rows.length,
          publishedEvents: published.length,
          upcomingPublishedEvents: upcoming.length,
          upcomingSourceIds: Array.from(new Set(upcoming.map((r) => r.canonical_source_id).filter(Boolean))),
          upcomingExamples: upcoming.slice(0, 3).map((r) => ({ title: r.title, subVenue: r.sub_venue, start: new Date(r.start_datetime as string).toISOString() })),
        },
        null,
        2,
      ),
    );
  }
}

/**
 * Read-only discovery_queue probable_venue_name frequency, across ALL
 * sources (unlike modeDiscoveryQueue, which requires --source) — for the
 * venue-coverage-expansion audit's "repeated unresolved venue name" signal
 * (a real, repeated probable_venue_name across many pending rows is
 * stronger registry-addition evidence than a web listicle). Scoped to
 * status='pending' only; never touches or previews queue-row publishing.
 */
async function modeDiscoveryQueueVenues(client: Client, args: Record<string, string | boolean>) {
  const limit = typeof args.limit === "string" ? Number(args.limit) : 40;
  section("discovery_queue: pending rows grouped by probable_venue_name (all sources)");
  const grouped = await client.query(
    `SELECT probable_venue_name, probable_sub_venue, source_id, count(*)::int AS n
     FROM discovery_queue
     WHERE status = 'pending' AND probable_venue_name IS NOT NULL AND probable_venue_name != ''
     GROUP BY probable_venue_name, probable_sub_venue, source_id
     ORDER BY n DESC
     LIMIT $1`,
    [limit],
  );
  console.log(JSON.stringify(grouped.rows, null, 2));

  section("discovery_queue: pending rows with NO probable_venue_name (all sources)");
  const nullCount = await client.query(
    `SELECT source_id, count(*)::int AS n FROM discovery_queue
     WHERE status = 'pending' AND (probable_venue_name IS NULL OR probable_venue_name = '')
     GROUP BY source_id ORDER BY n DESC`,
  );
  console.log(JSON.stringify(nullCount.rows, null, 2));
}

/**
 * Read-only "which unresolved venues are actually worth registering right
 * now" report (unknown-venue visibility work package, 2026-08-31; precision
 * fix follow-up) — across ALL sources, not scoped to one. Directly answers
 * the operational question the Billetto activation test kept having to
 * answer by hand: "which candidates are blocked ONLY by an unresolved
 * venue, right now, upcoming, and would actually qualify (auto-publish or
 * review) once that venue registers" — as opposed to a stale row left over
 * from an event the source no longer returns (real case: High Energy
 * Movement/Rørt), a past event the source still happens to return, or a
 * row that carries some genre evidence yet would still hold for an
 * unrelated reason even with its venue resolved.
 *
 * Four mutually exclusive dimensions are never conflated (precision fix,
 * follow-up to the first cut of this diagnostic, which conflated all of
 * them): SOURCE FRESHNESS (current vs. stale upstream — derived exactly as
 * before, never stored, via isDiscoveryRowCurrent), EVENT TIME (upcoming vs.
 * past — via the same isPastEvent the rest of the app uses, never a
 * hand-rolled date comparison), and PIPELINE BLOCK (venue-only vs. venue +
 * another blocker vs. not actually relevant — via
 * discovery_queue.venue_resolved_decision/venue_resolved_hold_reason, the
 * REAL quality-gate outcome computed by src/lib/adapters/pipeline.ts's
 * computeVenueResolvedCounterfactual on every sync, never approximated here
 * from predicted_genre/genre_confidence). A row lands in exactly one of:
 *
 *   ACTIVE            current upstream + upcoming + venue is the ONLY
 *                     blocker + counterfactual = auto_publish or
 *                     review_queue. The only bucket that should ever
 *                     justify registering a venue.
 *   STALE             not confirmed present in the most recent complete
 *                     sync (freshness alone decides this, regardless of
 *                     event time or pipeline block).
 *   CURRENT_BUT_PAST  still returned upstream, but the event's own date/
 *                     time has passed (or is entirely unknown — nothing to
 *                     confirm as "upcoming"). Useful diagnostically
 *                     (a source still serving expired inventory), never an
 *                     onboarding signal.
 *   OTHER_BLOCKERS    current + upcoming + venue unresolved, but the real
 *                     pipeline says it would still hold for another reason
 *                     (or the counterfactual hasn't been (re)computed yet
 *                     for a pre-precision-fix row) — a genre-evidenced
 *                     candidate that is NOT the same claim as "would
 *                     qualify if this venue registered".
 *
 * Deliberately still pre-filters on predicted_genre IS NOT NULL — the
 * hundreds of Billetto rows with zero genre evidence at all would trivially
 * land in OTHER_BLOCKERS (their counterfactual is always "hold") and add
 * pure noise to a bucket meant to surface genuinely close calls, not
 * restate that Discovery Queue has a long tail of irrelevant candidates.
 *
 * `venue_now_resolves` cross-checks each distinct probable_venue_name
 * against the REAL, live resolveVenue() and current venues table — a "yes"
 * here alongside a still-set venue-unresolved missing_fields entry would be
 * a genuine inconsistency worth flagging, not expected in normal operation.
 */
async function modeVenueBlocks(client: Client) {
  const rows = await client.query(`
    SELECT
      dq.id, dq.probable_title, dq.probable_start, dq.probable_end, dq.probable_venue_name, dq.source_id,
      dq.predicted_genre, dq.genre_confidence, dq.overall_confidence, dq.source_url, dq.missing_fields,
      dq.venue_resolved_decision, dq.venue_resolved_hold_reason,
      dq.last_seen_at, dq.created_at,
      s.source_name, s.last_complete_sync_at
    FROM discovery_queue dq
    LEFT JOIN sources s ON s.id = dq.source_id
    WHERE dq.status = 'pending'
      AND dq.predicted_genre IS NOT NULL
      AND dq.probable_venue_name IS NOT NULL AND dq.probable_venue_name != ''
      AND 'venue (unresolved against registry)' = ANY(dq.missing_fields)
    ORDER BY dq.probable_venue_name, dq.source_id, dq.probable_start
  `);

  const venueRows = await client.query("SELECT * FROM venues");
  const venues = venueRows.rows.map(rowToVenue);
  const now = new Date();

  /** Human-readable "exact blocker" for OTHER_BLOCKERS, derived entirely
   *  from already-computed fields — never re-deriving relevance/quality-gate
   *  logic here. */
  function describeOtherBlocker(holdReason: HoldReason, missingFields: string[]): string {
    if (holdReason === "negative_relevance") {
      return "negative relevance signal once genre is considered (event/artist text reads as non-electronic)";
    }
    if (holdReason === "low_confidence") {
      return "genre confidence below the auto-publish/review threshold";
    }
    if (holdReason === "incomplete_data") {
      const otherMissing = missingFields.filter((f) => f !== "venue (unresolved against registry)");
      return otherMissing.length > 0 ? `missing required field(s): ${otherMissing.join(", ")}` : "incomplete data this run";
    }
    return "not yet evaluated (row not re-synced since this precision fix shipped)";
  }

  const active: Record<string, unknown>[] = [];
  const stale: Record<string, unknown>[] = [];
  const currentButPast: Record<string, unknown>[] = [];
  const otherBlockers: Record<string, unknown>[] = [];

  for (const r of rows.rows) {
    const lastSeenAt = r.last_seen_at ? new Date(r.last_seen_at as string) : null;
    const lastCompleteSyncAt = r.last_complete_sync_at ? new Date(r.last_complete_sync_at as string) : null;
    const isCurrent = isDiscoveryRowCurrent(lastSeenAt, lastCompleteSyncAt);
    const probableStart = r.probable_start as string | null;
    // Reuses the exact same "is this event over" logic the rest of the app
    // uses (accounts for endDatetime/default duration) rather than a naive
    // start-time-only comparison — null start is "unknown", never "past".
    const isPast = probableStart ? isPastEvent({ startDatetime: probableStart, endDatetime: r.probable_end as string | null }, now) : null;
    const resolved = resolveVenue(r.probable_venue_name as string, venues);
    const venueResolvedDecision = r.venue_resolved_decision as PublishDecision | null;
    const venueResolvedHoldReason = r.venue_resolved_hold_reason as HoldReason;
    const missingFields = (r.missing_fields as string[]) ?? [];

    const entry = {
      queueId: r.id,
      venue: r.probable_venue_name,
      sourceId: r.source_id,
      sourceName: r.source_name,
      title: r.probable_title,
      date: r.probable_start,
      stillUpcoming: probableStart ? !isPast : null,
      predictedGenre: r.predicted_genre,
      genreConfidence: r.genre_confidence,
      overallConfidence: r.overall_confidence,
      sourceUrl: r.source_url,
      lastSeenAt: r.last_seen_at,
      lastCompleteSyncAt: r.last_complete_sync_at,
      createdAt: r.created_at,
      venueNowResolves: resolved ? { id: resolved.venue.id, name: resolved.venue.name, subVenue: resolved.subVenue } : null,
      counterfactualDecision: venueResolvedDecision,
    };

    // See classifyVenueBlock's own doc comment (src/lib/sync.ts) for exactly
    // how the three dimensions — freshness, event time, pipeline block —
    // combine into one bucket without conflating them.
    const bucket = classifyVenueBlock({ isCurrent, isPast, venueResolvedDecision });
    switch (bucket) {
      case "stale":
        stale.push(entry);
        break;
      case "current_but_past":
        currentButPast.push({ ...entry, otherBlockers: "NONE" });
        break;
      case "active":
        active.push({ ...entry, otherBlockers: "NONE" });
        break;
      case "other_blockers":
        otherBlockers.push({ ...entry, otherBlockers: describeOtherBlocker(venueResolvedHoldReason, missingFields) });
        break;
    }
  }

  const groupBy = (list: Record<string, unknown>[]) => {
    const groups = new Map<string, Record<string, unknown>[]>();
    for (const e of list) {
      const key = `${e.venue}|||${e.sourceId}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(e);
    }
    return Array.from(groups.values())
      .map((items) => ({
        venue: items[0].venue,
        sourceId: items[0].sourceId,
        sourceName: items[0].sourceName,
        blockedEventCount: items.length,
        events: items.map(({ venue: _v, sourceId: _s, sourceName: _sn, ...rest }) => rest),
      }))
      .sort((a, b) => b.blockedEventCount - a.blockedEventCount);
  };

  section("ACTIVE venue blocks (current upstream + upcoming + venue is the ONLY blocker + would auto-publish or reach review) — the only bucket that should justify registering a venue");
  console.log(JSON.stringify(groupBy(active), null, 2));

  section("CURRENT_BUT_PAST (still returned upstream, but the event's own date has passed or is unknown) — diagnostic only, never an onboarding signal");
  console.log(JSON.stringify(groupBy(currentButPast), null, 2));

  section("OTHER_BLOCKERS (current + upcoming + venue unresolved, but the real pipeline says it would still hold for another reason)");
  console.log(JSON.stringify(groupBy(otherBlockers), null, 2));

  section("STALE venue blocks (NOT confirmed present in the most recent complete sync — do not use these to justify venue onboarding)");
  console.log(JSON.stringify(groupBy(stale), null, 2));
}

/**
 * Read-only classification audit of the whole admin Discovery Queue (admin
 * Discovery Queue cleanup/actionable views, 2026-09-06) — the live BEFORE
 * (Section 10) and AFTER (Section 16) numbers this task's acceptance test
 * needs, run against real Production data rather than approximated from a
 * fixture. Runs the SAME classifyAdminQueueRow the admin UI itself uses
 * (src/lib/adminQueue.ts) against every "pending" row, so this audit can
 * never disagree with what an admin actually sees — no parallel
 * classification logic reimplemented here.
 *
 * BEFORE == the old default admin view's row count: every "pending" row,
 * unfiltered (that's literally what getDiscoveryQueue("pending") returned
 * before this task). AFTER == the same pending rows split into the 5 tabs,
 * plus published/merged and admin-unpublished counts alongside them so the
 * whole picture prints in one run.
 */
async function modeAdminQueueAudit(client: Client, args: Record<string, string | boolean>) {
  const rows = await client.query(`
    SELECT
      dq.id, dq.probable_title, dq.probable_start, dq.probable_end, dq.missing_fields,
      dq.overall_confidence, dq.hold_reason, dq.venue_resolved_decision, dq.last_seen_at,
      dq.status, dq.source_id, s.last_complete_sync_at,
      dq.probable_venue_name, dq.probable_sub_venue, dq.predicted_genre, dq.genre_confidence,
      dq.detected_lineup, dq.description, dq.probable_official_event_url, dq.probable_ticket_url,
      dq.suspected_duplicate_of_event_id, dq.source_url, dq.created_at
    FROM discovery_queue dq
    LEFT JOIN sources s ON s.id = dq.source_id
    WHERE dq.status IN ('pending', 'published', 'merged')
    ORDER BY dq.created_at DESC
  `);
  const now = new Date();

  // Diagnostic-only detail dump (Insufficient Evidence complete-audit
  // request, 2026-09-13) — the existing {id, title, sourceId} summary below
  // is unchanged and still runs by default; passing --detail-category=<cat>
  // additionally prints the FULL field set for every row landing in that one
  // category, so an exhaustive (not sampled) read-only audit is possible.
  // --detail-source/--detail-limit/--detail-offset optionally narrow/paginate
  // the detail dump only — never the classification itself, never a write.
  const detailCategory = typeof args["detail-category"] === "string" ? (args["detail-category"] as AdminQueueCategory) : null;
  const detailSource = typeof args["detail-source"] === "string" ? args["detail-source"] : null;
  const detailLimit = typeof args["detail-limit"] === "string" ? Number(args["detail-limit"]) : null;
  const detailOffset = typeof args["detail-offset"] === "string" ? Number(args["detail-offset"]) : 0;
  // Venues and source trust are always loaded now: the review-priority
  // summary below needs them to resolve venues and weigh sources.
  const venueRows = await client.query("SELECT * FROM venues");
  const venues: Venue[] = venueRows.rows.map(rowToVenue);
  const trustRows = await client.query("SELECT id, trust_level FROM sources");
  const sourceTrust = new Map(trustRows.rows.map((r) => [r.id as string, r.trust_level as Source["trustLevel"]]));
  const insufficientInputs: ReviewPriorityInput[] = [];
  const pastStaleInputs: ReviewPriorityInput[] = [];

  const pending = rows.rows.filter((r) => r.status === "pending");
  const published = rows.rows.filter((r) => r.status === "published");
  const merged = rows.rows.filter((r) => r.status === "merged");

  const groups: Record<AdminQueueCategory, Record<string, unknown>[]> = {
    needs_review: [],
    venue_blocked: [],
    insufficient: [],
    rejected: [],
    past_stale: [],
  };
  const detailRows: Record<string, unknown>[] = [];
  for (const r of pending) {
    const lastCompleteSyncAt = r.last_complete_sync_at ? new Date(r.last_complete_sync_at as string).toISOString() : null;
    const category = classifyAdminQueueRow(
      {
        overallConfidence: r.overall_confidence,
        holdReason: r.hold_reason as HoldReason,
        venueResolvedDecision: r.venue_resolved_decision as PublishDecision | null,
        missingFields: (r.missing_fields as string[]) ?? [],
        probableStart: r.probable_start ? new Date(r.probable_start as string).toISOString() : null,
        probableEnd: r.probable_end ? new Date(r.probable_end as string).toISOString() : null,
        lastSeenAt: r.last_seen_at ? new Date(r.last_seen_at as string).toISOString() : null,
        sourceId: (r.source_id as string | null) ?? null,
        probableTitle: r.probable_title as string,
        detectedLineup: (r.detected_lineup as string[]) ?? [],
        predictedGenre: r.predicted_genre as GenreSlug | null,
        probableVenueName: (r.probable_venue_name as string | null) ?? null,
      },
      { lastCompleteSyncAt, now },
    );
    groups[category].push({ id: r.id, title: r.probable_title, sourceId: r.source_id });
    const probableStart = r.probable_start ? new Date(r.probable_start as string).toISOString() : null;
    const probableEnd = r.probable_end ? new Date(r.probable_end as string).toISOString() : null;
    if (category === "insufficient") {
      insufficientInputs.push({
        id: r.id as string,
        probableTitle: r.probable_title as string,
        probableStart,
        probableEnd,
        probableVenueName: (r.probable_venue_name as string | null) ?? null,
        sourceId: (r.source_id as string | null) ?? null,
        detectedLineup: (r.detected_lineup as string[]) ?? [],
        predictedGenre: r.predicted_genre as GenreSlug | null,
        description: (r.description as string | null) ?? null,
        probableSubVenue: (r.probable_sub_venue as string | null) ?? null,
        probableOfficialEventUrl: (r.probable_official_event_url as string | null) ?? null,
        probableTicketUrl: (r.probable_ticket_url as string | null) ?? null,
      });
    }
    if (category === "past_stale") {
      pastStaleInputs.push({
        id: r.id as string,
        probableTitle: r.probable_title as string,
        probableStart,
        probableEnd,
        probableVenueName: (r.probable_venue_name as string | null) ?? null,
        sourceId: (r.source_id as string | null) ?? null,
        detectedLineup: (r.detected_lineup as string[]) ?? [],
        predictedGenre: r.predicted_genre as GenreSlug | null,
        description: (r.description as string | null) ?? null,
      });
    }

    if (detailCategory && category === detailCategory) {
      if (detailSource && r.source_id !== detailSource) continue;
      const venueName = r.probable_venue_name as string | null;
      const resolved = venueName ? resolveVenue(venueName, venues) : undefined;
      detailRows.push({
        id: r.id,
        sourceId: r.source_id,
        title: r.probable_title,
        probableVenueName: venueName,
        resolvedVenueName: resolved ? resolved.venue.name : null,
        resolvedSubVenue: resolved ? (resolved.subVenue ?? null) : null,
        probableStart: r.probable_start,
        holdReason: r.hold_reason,
        overallConfidence: r.overall_confidence,
        predictedGenre: r.predicted_genre,
        genreConfidence: r.genre_confidence,
        detectedLineup: r.detected_lineup,
        missingFields: r.missing_fields,
        hasDescription: !!(r.description as string | null) && (r.description as string).trim().length > 0,
        sourceUrl: r.source_url,
        probableOfficialEventUrl: r.probable_official_event_url,
        probableTicketUrl: r.probable_ticket_url,
        suspectedDuplicateOfEventId: r.suspected_duplicate_of_event_id,
        status: r.status,
        createdAt: r.created_at,
        lastSeenAt: r.last_seen_at,
      });
    }
  }

  const adminUnpublished = await client.query(
    "SELECT id, title, admin_unpublish_reason, admin_unpublished_at FROM events WHERE admin_unpublish_reason IS NOT NULL ORDER BY admin_unpublished_at DESC",
  );

  section("BEFORE — old default admin view (every pending row, unfiltered)");
  console.log(JSON.stringify({ totalPendingRows: pending.length }, null, 2));

  section("AFTER — 7-tab breakdown");
  console.log(
    JSON.stringify(
      {
        needs_review: groups.needs_review.length,
        venue_blocked: groups.venue_blocked.length,
        insufficient: groups.insufficient.length,
        rejected: groups.rejected.length,
        past_stale: groups.past_stale.length,
        published: published.length,
        merged: merged.length,
        published_tab_total: published.length + merged.length,
        admin_unpublished: adminUnpublished.rows.length,
        sumOfPendingTabs: Object.values(groups).reduce((n, g) => n + g.length, 0),
      },
      null,
      2,
    ),
  );

  for (const category of Object.keys(groups) as AdminQueueCategory[]) {
    section(`${ADMIN_QUEUE_CATEGORY_LABELS[category]} (${groups[category].length}) — exact rows`);
    console.log(JSON.stringify(groups[category], null, 2));
  }

  section(`Unpublished by admin (${adminUnpublished.rows.length}) — exact rows`);
  console.log(JSON.stringify(adminUnpublished.rows, null, 2));

  // Review prioritisation (src/lib/reviewPriority.ts): exactly what the
  // admin's "Likely relevant" tab and 72-hour warning would show right now,
  // so the list's size, its noise and the known cases can be checked
  // against Production without opening the UI.
  const priorityList = buildReviewPriorityList(insufficientInputs, { venues, sourceTrust, now });
  const groupedList = groupReviewList(priorityList, venues);
  const visible = splitVisibleReviewRows(groupedList);
  const summarize = (rows: typeof priorityList.likely) =>
    rows.map(({ item, priority }) => ({
      id: item.id,
      title: item.probableTitle,
      sourceId: item.sourceId,
      venue: item.probableVenueName,
      start: item.probableStart,
      score: priority.relevanceScore,
      priority: priority.priority,
      state: priority.relevanceState,
      startsWithin72h: priority.startsWithin72h,
      signals: priority.signals.map((sig) => `${sig.points >= 0 ? "+" : ""}${sig.points} ${sig.label}`),
      recommendedAction: priority.recommendedAction,
    }));
  section("REVIEW PRIORITY — Likely relevant tab (from Insufficient evidence)");
  console.log(
    JSON.stringify(
      {
        insufficientRowsScored: insufficientInputs.length,
        likely: priorityList.likely.length,
        possibleSourceCategoryOnly: priorityList.possible.length,
        startsWithin72h: priorityList.urgentCount,
        startsWithin72hLikely: priorityList.urgentLikelyCount,
        startsWithin72hPossible: priorityList.urgentPossibleCount,
        defaultVisible: REVIEW_PRIORITY_DEFAULT_VISIBLE,
        likelyEvents: groupedList.likely.length,
        possibleEvents: groupedList.possible.length,
        defaultViewLikely: visible.likelyShown.length,
        defaultViewPossibleFill: visible.possibleShown.length,
        groupedDuplicates: [...groupedList.likely, ...groupedList.possible]
          .filter((g) => g.others.length > 0)
          .map((g) => ({ title: g.primary.item.probableTitle, rows: [g.primary, ...g.others].map((r) => `${r.item.id} (${r.item.sourceId})`) })),
      },
      null,
      2,
    ),
  );
  section(`REVIEW PRIORITY — likely tier (${priorityList.likely.length}), in display order`);
  console.log(JSON.stringify(summarize(priorityList.likely), null, 2));
  section(`REVIEW PRIORITY — possible tier, source category only (${priorityList.possible.length}), in display order`);
  console.log(JSON.stringify(summarize(priorityList.possible), null, 2));
  const staleSplit = splitPastStale(pastStaleInputs, now);
  const notInSource = prioritizeNotInSource(staleSplit.upcomingNotInSource, { venues, sourceTrust, now });
  section(
    `PAST / STALE — upcoming but no longer listed by the source (${staleSplit.upcomingNotInSource.length}); expired ${staleSplit.expired.length}`,
  );
  section(`PAST / STALE — not in source, ranked likely (${notInSource.prioritized.likely.length})`);
  console.log(JSON.stringify(summarize(notInSource.prioritized.likely), null, 2));
  section(`PAST / STALE — not in source, ranked possible (${notInSource.prioritized.possible.length})`);
  console.log(JSON.stringify(summarize(notInSource.prioritized.possible), null, 2));
  section(`PAST / STALE — not in source, the rest (${notInSource.others.length}), collapsed in the admin`);
  console.log(JSON.stringify(notInSource.others.map((r) => ({ id: r.id, title: r.probableTitle, sourceId: r.sourceId, start: r.probableStart })), null, 2));

  if (detailCategory) {
    // Deterministic order (id) so --detail-limit/--detail-offset pages are
    // stable and combinable across multiple runs into one exhaustive set.
    detailRows.sort((a, b) => ((a.id as string) < (b.id as string) ? -1 : (a.id as string) > (b.id as string) ? 1 : 0));
    const page = detailLimit != null ? detailRows.slice(detailOffset, detailOffset + detailLimit) : detailRows.slice(detailOffset);
    section(
      `DETAIL DUMP — category=${detailCategory}${detailSource ? ` source=${detailSource}` : ""} — ${page.length} of ${detailRows.length} matching rows (offset=${detailOffset}${detailLimit != null ? `, limit=${detailLimit}` : ""})`,
    );
    console.log(JSON.stringify(page, null, 2));
  }
}

/**
 * Read-only look at the Discogs artist genre cache (artist_genre_cache),
 * added to judge whether cached artist data could help rank Discovery Queue
 * rows (coverage work, phase 2). Three SELECTs, nothing else:
 *   1. the cache's overall distribution by lookup status, proposed genre and
 *      confidence;
 *   2. the full rows for `--artists="A, B"` (matched on the same
 *      normalisation the enrichment uses), with a missing name reported as
 *      "no cache row" — which says nothing about whether the artist is
 *      electronic;
 *   3. coverage of every pending Discovery Queue row's lineup: how many of
 *      its names have a cache row, and what it says.
 * Evidence JSON is truncated so the log stays readable.
 */
async function modeArtistGenreCache(client: Client, args: Record<string, string | boolean>) {
  const requested = typeof args.artists === "string" ? args.artists.split(",").map((a) => a.trim()).filter(Boolean) : [];
  const cols =
    "artist_name_normalized, lookup_status, proposed_genre, genre_confidence, identity_confidence, discogs_artist_id, classification_method, looked_up_at, expires_at, evidence";
  const shorten = (row: Record<string, unknown>) => ({ ...row, evidence: JSON.stringify(row.evidence).slice(0, 600) });

  section("artist_genre_cache — distribution");
  const dist = await client.query(
    `SELECT lookup_status, proposed_genre, genre_confidence, identity_confidence, count(*)::int AS n
     FROM artist_genre_cache
     GROUP BY lookup_status, proposed_genre, genre_confidence, identity_confidence
     ORDER BY n DESC`,
  );
  console.log(JSON.stringify(dist.rows, null, 2));

  if (requested.length > 0) {
    const names = requested.map(normalizeArtistName);
    const found = await client.query(`SELECT ${cols} FROM artist_genre_cache WHERE artist_name_normalized = ANY($1::text[])`, [names]);
    const byName = new Map(found.rows.map((r) => [r.artist_name_normalized as string, r]));
    section(`artist_genre_cache — requested artists (${requested.length})`);
    console.log(
      JSON.stringify(
        requested.map((name, i) => {
          const row = byName.get(names[i]);
          return row ? { requested: name, ...shorten(row) } : { requested: name, normalized: names[i], cacheRow: null };
        }),
        null,
        2,
      ),
    );
  }

  const pending = await client.query(
    `SELECT id, probable_title, source_id, detected_lineup
     FROM discovery_queue
     WHERE status = 'pending' AND cardinality(detected_lineup) > 0`,
  );
  const lineupNames = Array.from(new Set(pending.rows.flatMap((r) => (r.detected_lineup as string[]).map(normalizeArtistName))));
  const cached = lineupNames.length
    ? await client.query(
        `SELECT artist_name_normalized, lookup_status, proposed_genre, genre_confidence, identity_confidence
         FROM artist_genre_cache WHERE artist_name_normalized = ANY($1::text[])`,
        [lineupNames],
      )
    : { rows: [] as Record<string, unknown>[] };
  const cacheByName = new Map(cached.rows.map((r) => [r.artist_name_normalized as string, r]));
  const bySource: Record<string, { rows: number; names: number; namesWithCacheRow: number; namesWithProposedGenre: number }> = {};
  const rowsDetail: Record<string, unknown>[] = [];
  for (const r of pending.rows) {
    const source = (r.source_id as string | null) ?? "admin";
    const names = (r.detected_lineup as string[]).map(normalizeArtistName);
    const entry = (bySource[source] ??= { rows: 0, names: 0, namesWithCacheRow: 0, namesWithProposedGenre: 0 });
    entry.rows++;
    for (const n of names) {
      entry.names++;
      const c = cacheByName.get(n);
      if (c) entry.namesWithCacheRow++;
      if (c?.proposed_genre) entry.namesWithProposedGenre++;
    }
    if (source === "src-kultunaut") {
      rowsDetail.push({ id: r.id, title: r.probable_title, lineup: names.map((n) => ({ name: n, cache: cacheByName.get(n) ?? null })) });
    }
  }
  section(`Pending Discovery Queue lineups — cache coverage (${pending.rows.length} rows with a lineup, ${lineupNames.length} distinct names)`);
  console.log(JSON.stringify(bySource, null, 2));
  section(`Pending KultuNaut rows — per-name cache rows (${rowsDetail.length})`);
  console.log(JSON.stringify(rowsDetail, null, 2));
}

// ---- review-discogs-measure: one read-only measurement, no scoring change ----

/**
 * Discogs top-level genres that are not electronic, with the words that would
 * show the event's OWN text describes the same family. Diagnostic only: this
 * is the hypothesis being measured, not a rule the admin uses.
 */
const NON_ELECTRONIC_FAMILY_TEXT: Readonly<Record<string, RegExp>> = {
  Rock: /\b(?:rock\w*|\w*metal\w*|punk\w*|grunge|indie ?rock|guitar band|guitarband)\b/i,
  Pop: /\b(?:pop|popmusik\w*|popsang\w*|popstjerne\w*|singer[- ]songwriter|sangskriver\w*)\b/i,
  Jazz: /\b(?:jazz\w*)\b/i,
  "Hip Hop": /\b(?:hip ?-?hop|rap|rapper\w*|rapscene\w*)\b/i,
  "Folk, World, & Country": /\b(?:folk\w*|country|world music|verdensmusik\w*|viser?)\b/i,
  "Funk / Soul": /\b(?:funk\w*|soul|r&b|rnb)\b/i,
  Classical: /\b(?:klassisk\w*|classical|orkester\w*|orchestra\w*|symfoni\w*)\b/i,
  Blues: /\b(?:blues)\b/i,
  Reggae: /\b(?:reggae|dancehall|dub)\b/i,
  Latin: /\b(?:latin\w*|salsa|cumbia|reggaeton)\b/i,
  Schlager: /\b(?:schlager\w*|dansktop\w*)\b/i,
};

interface DiscogsArtistVerdict {
  name: string;
  cacheKey: string;
  /** "negative_candidate" only when every artist-level condition of the hypothesis holds. */
  verdict: "negative_candidate" | "no_cache_row" | "expired" | "not_found" | "ambiguous" | "electronic_evidence" | "short_generic_name" | "too_few_releases" | "mixed_families";
  family: string | null;
  releases: number;
  discogsTitle: string | null;
  genresSeen: string[];
}

function evaluateDiscogsArtist(name: string, row: Record<string, unknown> | undefined, now: Date): DiscogsArtistVerdict {
  const cacheKey = normalizeArtistName(cleanArtistDisplayName(name));
  const base = { name, cacheKey, family: null, releases: 0, discogsTitle: null, genresSeen: [] as string[] };
  if (!row) return { ...base, verdict: "no_cache_row" };
  const ev = (row.evidence ?? {}) as {
    releasesExamined?: { genres: string[]; styles: string[] }[];
    discogsArtistTitle?: string;
    shortGenericName?: boolean;
    confirmedElectronic?: boolean;
  };
  const releases = ev.releasesExamined ?? [];
  const genresSeen = Array.from(new Set(releases.flatMap((r) => [...r.genres, ...r.styles])));
  const withData = { ...base, releases: releases.length, discogsTitle: ev.discogsArtistTitle ?? null, genresSeen };
  if (row.lookup_status === "not_found") return { ...withData, verdict: "not_found" };
  if (row.lookup_status === "ambiguous") return { ...withData, verdict: "ambiguous" };
  if (new Date(row.expires_at as string).getTime() <= now.getTime()) return { ...withData, verdict: "expired" };
  if (row.proposed_genre || ev.confirmedElectronic || releases.some((r) => r.genres.some((g) => g.toLowerCase() === "electronic"))) {
    return { ...withData, verdict: "electronic_evidence" };
  }
  if (ev.shortGenericName) return { ...withData, verdict: "short_generic_name" };
  if (releases.length < 2) return { ...withData, verdict: "too_few_releases" };
  const shared = releases.map((r) => new Set(r.genres)).reduce((a, b) => new Set([...a].filter((g) => b.has(g))));
  const family = [...shared].find((g) => g in NON_ELECTRONIC_FAMILY_TEXT) ?? [...shared][0] ?? null;
  if (!family) return { ...withData, verdict: "mixed_families" };
  return { ...withData, verdict: "negative_candidate", family };
}

/**
 * One read-only measurement (coverage work, phase 2, 2026-10-18) of a
 * PROPOSED negative Discogs signal for the review queue — nothing here is
 * used by the admin or the pipeline. It reads stored data only (pending
 * Discovery Queue rows with their descriptions, venues, source trust, events
 * for series memory, and the existing artist_genre_cache); it makes no
 * Discogs request. Every statement is a SELECT, enforced below on top of the
 * read-only transaction withReadOnlyTx opens and rolls back.
 *
 * Hypothesis, per row: only a "possible" row (no genre, DJ/club wording or
 * electronic venue) is touched; at least one lineup artist has exactly one
 * exact, non-generic, unexpired Discogs match with two or more examined
 * releases, none Electronic, sharing one non-electronic genre; no lineup
 * artist has electronic evidence; and the event's own title/description
 * names that same genre family. The only effect would be ordering the row
 * last within "possible", with its reason shown — never hiding, rejecting or
 * changing its tier.
 */
async function modeReviewDiscogsMeasure(client: Client) {
  const statements: string[] = [];
  const select = async (sql: string, params?: unknown[]) => {
    if (!/^\s*SELECT\s/i.test(sql) || sql.includes(";")) throw new Error(`review-discogs-measure only runs single SELECT statements, refused: ${sql.slice(0, 60)}`);
    statements.push(sql.replace(/\s+/g, " ").trim());
    return client.query(sql, params);
  };
  const ro = await client.query("SHOW transaction_read_only");
  section("SAFETY");
  console.log(JSON.stringify({ transaction_read_only: ro.rows[0]?.transaction_read_only, discogsRequests: 0 }, null, 2));
  if (ro.rows[0]?.transaction_read_only !== "on") throw new Error("Not in a read-only transaction — stopping before any query.");

  const now = new Date();
  const venues: Venue[] = (await select("SELECT * FROM venues")).rows.map(rowToVenue);
  const trust = await select("SELECT id, trust_level FROM sources");
  const sourceTrust = new Map(trust.rows.map((r) => [r.id as string, r.trust_level as Source["trustLevel"]]));
  const dq = await select(`
    SELECT dq.id, dq.probable_title, dq.probable_start, dq.probable_end, dq.missing_fields, dq.overall_confidence,
           dq.hold_reason, dq.venue_resolved_decision, dq.last_seen_at, dq.source_id, s.last_complete_sync_at,
           dq.probable_venue_name, dq.probable_sub_venue, dq.predicted_genre, dq.detected_lineup, dq.description,
           dq.probable_official_event_url, dq.probable_ticket_url
    FROM discovery_queue dq LEFT JOIN sources s ON s.id = dq.source_id
    WHERE dq.status = 'pending'`);
  const history = await select(
    "SELECT id, title, venue_id, artists, start_datetime, published, admin_unpublish_reason FROM events",
  );
  const seriesHistory: SeriesHistoryEvent[] = history.rows.map((r) => ({
    id: r.id as string,
    title: r.title as string,
    venueId: r.venue_id as string,
    artists: (r.artists as string[]) ?? [],
    startDatetime: new Date(r.start_datetime as string).toISOString(),
    published: r.published as boolean,
    adminUnpublishReason: (r.admin_unpublish_reason as SeriesHistoryEvent["adminUnpublishReason"]) ?? null,
  }));

  const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
  const inputs: ReviewPriorityInput[] = [];
  for (const r of dq.rows) {
    const category = classifyAdminQueueRow(
      {
        overallConfidence: r.overall_confidence,
        holdReason: r.hold_reason as HoldReason,
        venueResolvedDecision: r.venue_resolved_decision as PublishDecision | null,
        missingFields: (r.missing_fields as string[]) ?? [],
        probableStart: iso(r.probable_start),
        probableEnd: iso(r.probable_end),
        lastSeenAt: iso(r.last_seen_at),
        sourceId: (r.source_id as string | null) ?? null,
        probableTitle: r.probable_title as string,
        detectedLineup: (r.detected_lineup as string[]) ?? [],
        predictedGenre: r.predicted_genre as GenreSlug | null,
      },
      { lastCompleteSyncAt: iso(r.last_complete_sync_at), now },
    );
    if (category !== "insufficient") continue;
    inputs.push({
      id: r.id as string,
      probableTitle: r.probable_title as string,
      probableStart: iso(r.probable_start),
      probableEnd: iso(r.probable_end),
      probableVenueName: (r.probable_venue_name as string | null) ?? null,
      sourceId: (r.source_id as string | null) ?? null,
      detectedLineup: (r.detected_lineup as string[]) ?? [],
      predictedGenre: r.predicted_genre as GenreSlug | null,
      description: (r.description as string | null) ?? null,
      probableSubVenue: (r.probable_sub_venue as string | null) ?? null,
      probableOfficialEventUrl: (r.probable_official_event_url as string | null) ?? null,
      probableTicketUrl: (r.probable_ticket_url as string | null) ?? null,
    });
  }

  const baseCtx: ReviewPriorityContext = { venues, sourceTrust, now };
  const withSeries: ReviewPriorityContext = { ...baseCtx, seriesIndex: buildSeriesIndex(seriesHistory, venues) };
  const grouped = groupReviewList(buildReviewPriorityList(inputs, withSeries), venues);
  const groupedNoSeries = groupReviewList(buildReviewPriorityList(inputs, baseCtx), venues);

  const lineupNames = Array.from(new Set(inputs.flatMap((i) => i.detectedLineup.map((n) => normalizeArtistName(cleanArtistDisplayName(n))))));
  const cache = lineupNames.length
    ? await select(
        "SELECT artist_name_normalized, lookup_status, proposed_genre, identity_confidence, expires_at, evidence FROM artist_genre_cache WHERE artist_name_normalized = ANY($1::text[])",
        [lineupNames],
      )
    : { rows: [] as Record<string, unknown>[] };
  const cacheByKey = new Map(cache.rows.map((r) => [r.artist_name_normalized as string, r]));

  type Group = GroupedReviewList<ReviewPriorityInput>["likely"][number];
  const evaluate = (g: Group) => {
    const members = [g.primary, ...g.others];
    const names = Array.from(new Set(members.flatMap((m) => m.item.detectedLineup)));
    const artists = names.map((n) => evaluateDiscogsArtist(n, cacheByKey.get(normalizeArtistName(cleanArtistDisplayName(n))), now));
    const text = members.map((m) => `${m.item.probableTitle} ${m.item.description ?? ""}`).join(" ");
    const candidates = artists.filter((a) => a.verdict === "negative_candidate");
    const anyElectronic = artists.some((a) => a.verdict === "electronic_evidence");
    const corroborated = candidates.filter((a) => a.family && NON_ELECTRONIC_FAMILY_TEXT[a.family]?.test(text));
    const strongOwnSignal = members.some((m) => m.priority.signals.some((sig) => ["genre", "dj_or_club_title", "dj_or_club_description", "strong_venue"].includes(sig.key)));
    const textNonElectronic = hasNonElectronicGenreSignal(text, names) || hasPopOrRnbSignal(text, names);
    const wouldDemote = g.primary.priority.tier === "possible" && !strongOwnSignal && !anyElectronic && corroborated.length > 0;
    return {
      title: g.primary.item.probableTitle,
      ids: members.map((m) => `${m.item.id} (${m.item.sourceId})`),
      tier: g.primary.priority.tier,
      start: g.primary.item.probableStart,
      venue: g.primary.item.probableVenueName,
      wouldDemote,
      artistLevelNegative: candidates.map((a) => `${a.name} → ${a.family} (${a.releases} releases: ${a.genresSeen.join(", ")})`),
      textCorroborates: corroborated.map((a) => a.family),
      textNamesNonElectronicGenre: textNonElectronic,
      artists: artists.map((a) => `${a.name} [${a.cacheKey}]: ${a.verdict}${a.discogsTitle ? ` (Discogs "${a.discogsTitle}", ${a.releases} rel: ${a.genresSeen.join(", ")})` : ""}`),
      description: (g.primary.item.description ?? "").replace(/\s+/g, " ").slice(0, 400),
      signals: g.primary.priority.signals.map((sig) => `${sig.points >= 0 ? "+" : ""}${sig.points} ${sig.label}`),
    };
  };

  const brief = (g: Group, i: number) =>
    `${String(i + 1).padStart(3)}. [${g.primary.priority.tier}] p=${g.primary.priority.priority} ${g.primary.item.probableTitle} @ ${g.primary.item.probableVenueName ?? "?"} ${g.primary.item.probableStart?.slice(0, 10) ?? "no date"}${g.others.length ? ` [+${g.others.map((o) => o.item.sourceId).join(", ")}]` : ""}`;
  const order = (list: GroupedReviewList<ReviewPriorityInput>) => [...list.likely, ...list.possible];

  section("COUNTS");
  console.log(
    JSON.stringify(
      {
        pendingRows: dq.rows.length,
        insufficientRows: inputs.length,
        historyEvents: seriesHistory.length,
        withSeries: { likelyEvents: grouped.likely.length, possibleEvents: grouped.possible.length },
        withoutSeries: { likelyEvents: groupedNoSeries.likely.length, possibleEvents: groupedNoSeries.possible.length },
        lineupNamesLookedUpInCache: lineupNames.length,
        cacheRowsFound: cache.rows.length,
      },
      null,
      2,
    ),
  );

  section("FULL ORDER — with series memory (as the admin would show it now)");
  console.log(order(grouped).map(brief).join("\n"));
  section("FULL ORDER — without series memory (isolated comparison)");
  console.log(order(groupedNoSeries).map(brief).join("\n"));

  section("SERIES MEMORY — every row with a series signal");
  console.log(
    JSON.stringify(
      order(grouped)
        .flatMap((g) => [g.primary, ...g.others])
        .filter((r) => r.priority.signals.some((sig) => sig.key.startsWith("series_")))
        .map((r) => ({
          id: r.item.id,
          title: r.item.probableTitle,
          tier: r.priority.tier,
          series: r.priority.signals.filter((sig) => sig.key.startsWith("series_")).map((sig) => `${sig.key} ${sig.points}: ${sig.label}`),
        })),
      null,
      2,
    ),
  );

  const evaluatedPossible = grouped.possible.map(evaluate);
  const evaluatedLikely = grouped.likely.map(evaluate);
  section(`DISCOGS HYPOTHESIS — possible events (${evaluatedPossible.length}), in display order`);
  console.log(JSON.stringify(evaluatedPossible, null, 2));
  section("DISCOGS HYPOTHESIS — likely events where an artist meets the artist-level negative conditions (would be false positives if the tier restriction were dropped)");
  console.log(JSON.stringify(evaluatedLikely.filter((e) => e.artistLevelNegative.length > 0), null, 2));

  const demoted = new Set(evaluatedPossible.filter((e) => e.wouldDemote).map((e) => e.ids[0]));
  const key = (g: Group) => `${g.primary.item.id} (${g.primary.item.sourceId})`;
  const reordered = { ...grouped, possible: [...grouped.possible.filter((g) => !demoted.has(key(g))), ...grouped.possible.filter((g) => demoted.has(key(g)))] };
  const visibleNow = splitVisibleReviewRows(grouped);
  const visibleHypo = splitVisibleReviewRows(reordered);
  const shown = (v: typeof visibleNow) => [...v.likelyShown, ...v.possibleShown];
  section(`DEFAULT VIEW (${REVIEW_PRIORITY_DEFAULT_VISIBLE}) — now vs. with the hypothetical Discogs ordering`);
  console.log(JSON.stringify({ now: shown(visibleNow).map(brief), hypothetical: shown(visibleHypo).map(brief), demoted: [...demoted] }, null, 2));

  section("STATEMENTS EXECUTED (all SELECT, read-only transaction, rolled back)");
  console.log(statements.map((sql, i) => `${i + 1}. ${sql.slice(0, 160)}`).join("\n"));
}

/**
 * Read-only schema/row-count integrity check (migration verification
 * follow-up, 2026-08-24): confirms a migration's actual effect —
 * before/after — without any per-source scoping. Two independent things:
 *
 * 1. `--table=<name>` (optional, one of DB_INTEGRITY_ALLOWED_TABLES below):
 *    information_schema.columns for that table — name, type, nullable,
 *    default — so a specific column's existence/shape can be confirmed
 *    directly rather than inferred from a query merely not erroring.
 * 2. Always: total row counts for venues, sources, events, and
 *    source_event_links, plus discovery_queue's count broken down by
 *    status. Diffing this output before and after a migration proves no
 *    reference-data table or row was touched by a schema-only change —
 *    exactly the same regression-fingerprint idea modeSnapshot already
 *    uses for one source, generalized to the whole database.
 *
 * The table name is validated against a fixed allowlist (never
 * interpolated from free-form input beyond that check) before being
 * substituted into the information_schema query.
 */
/**
 * Read-only public-event integrity audit (title contamination + expired-
 * event-visibility work package, 2026-09-04) — across every PUBLISHED
 * canonical event, joined to venue/source names. Two independent things,
 * from the same base query, never mutating anything:
 *
 *   1. TITLE CONTAMINATION: flags a title against several deterministic,
 *      source-agnostic heuristics (unusual length, multiple sentence-ending
 *      punctuation marks, a known CTA phrase, an embedded URL) — never a
 *      guess at what the "real" title should be, just which stored titles
 *      look like they swallowed description/body copy. Every flagged
 *      event's real source title/description/link text still has to be
 *      independently re-derived from the actual source (this mode only
 *      says WHICH events to look at, not what's wrong with each one).
 *   2. END-TIME DATA QUALITY: reports, per source, how many published
 *      events carry a real end_datetime vs. rely on the no-end-time
 *      fallback (src/lib/datetime.ts's effectiveEndInstant), plus flags any
 *      end_datetime that is structurally suspicious (before its own
 *      start_datetime, or absurdly far after it — more than 18h, longer
 *      than any real Copenhagen club night) so those can be treated as
 *      untrustworthy rather than taken at face value.
 *
 * `--title=<substring>` narrows to events whose title contains the given
 * (case-insensitive) substring — used to pull up the exact reference cases
 * this work package started from without dumping the entire table. A
 * title-scoped lookup also includes unpublished events (admin unpublish/
 * cancellation safety, 2026-09-06 — an admin verifying a specific event by
 * name wants to see it regardless of published state); the default
 * no-filter scan stays published-only, matching its original purpose of
 * auditing what the public site actually shows.
 */
async function modeEventIntegrity(client: Client, args: Record<string, string | boolean>) {
  const titleFilter = typeof args.title === "string" ? args.title : null;
  const rows = await client.query(
    `SELECT e.id, e.slug, e.title, e.description, e.start_datetime, e.end_datetime,
            e.published, e.admin_unpublish_reason, e.admin_unpublished_at,
            e.official_event_url, e.ticket_url, e.canonical_source_id,
            v.name AS venue_name, s.source_name
     FROM events e
     LEFT JOIN venues v ON v.id = e.venue_id
     LEFT JOIN sources s ON s.id = e.canonical_source_id
     ${titleFilter ? "WHERE e.title ILIKE $1" : "WHERE e.published = true"}
     ORDER BY e.start_datetime`,
    titleFilter ? [`%${titleFilter}%`] : [],
  );

  const CTA_PATTERNS = /\b(view event|read more|learn more|buy tickets?|get tickets?|book now|find out more|see more)\b/i;
  const SENTENCE_END_RE = /[.!?]/g;

  function titleFlags(title: string): string[] {
    const flags: string[] = [];
    if (title.length > 100) flags.push(`unusually_long(${title.length}_chars)`);
    const sentenceEnders = (title.match(SENTENCE_END_RE) ?? []).length;
    if (sentenceEnders >= 2) flags.push(`multiple_sentence_terminators(${sentenceEnders})`);
    if (CTA_PATTERNS.test(title)) flags.push(`cta_text("${title.match(CTA_PATTERNS)![0]}")`);
    if (/https?:\/\//i.test(title)) flags.push("embedded_url");
    if (/\.\.\.| — |…/.test(title) && title.length > 60) flags.push("ellipsis_or_dash_with_length");
    return flags;
  }

  const titleFlagged: Record<string, unknown>[] = [];
  const endTimeRows: Record<string, unknown>[] = [];
  const sourceBreakdown = new Map<string, { withEnd: number; withoutEnd: number; suspicious: number }>();

  for (const r of rows.rows) {
    const title = r.title as string;
    const flags = titleFlags(title);
    if (flags.length > 0) {
      titleFlagged.push({
        id: r.id,
        slug: r.slug,
        venue: r.venue_name,
        source: r.source_name,
        title,
        titleLength: title.length,
        flags,
        officialEventUrl: r.official_event_url,
      });
    }

    const start = r.start_datetime ? new Date(r.start_datetime as string) : null;
    const end = r.end_datetime ? new Date(r.end_datetime as string) : null;
    const sourceKey = (r.source_name as string | null) ?? "(no source)";
    if (!sourceBreakdown.has(sourceKey)) sourceBreakdown.set(sourceKey, { withEnd: 0, withoutEnd: 0, suspicious: 0 });
    const bucket = sourceBreakdown.get(sourceKey)!;

    let suspicious: string | null = null;
    if (end && start) {
      const diffHours = (end.getTime() - start.getTime()) / 3_600_000;
      if (diffHours < 0) suspicious = `end_before_start(${diffHours.toFixed(1)}h)`;
      else if (diffHours > 18) suspicious = `end_over_18h_after_start(${diffHours.toFixed(1)}h)`;
    }

    if (end) bucket.withEnd++;
    else bucket.withoutEnd++;
    if (suspicious) bucket.suspicious++;

    endTimeRows.push({
      id: r.id,
      title,
      venue: r.venue_name,
      source: r.source_name,
      startDatetime: r.start_datetime,
      endDatetime: r.end_datetime,
      hasEndDatetime: end != null,
      suspicious,
      published: r.published,
      adminUnpublishReason: r.admin_unpublish_reason,
      adminUnpublishedAt: r.admin_unpublished_at,
      officialEventUrl: r.official_event_url,
      ticketUrl: r.ticket_url,
      // description omitted from the default bulk scan (can be long across
      // hundreds of rows) but included once the row set is already
      // title-scoped down to a handful (generalized text normalization
      // work package, 2026-09-07).
      ...(titleFilter ? { description: r.description } : {}),
    });
  }

  section(`TITLE CONTAMINATION — flagged events (${titleFlagged.length} of ${rows.rows.length} published events inspected)`);
  console.log(JSON.stringify(titleFlagged, null, 2));

  section(`END-TIME DATA QUALITY — per-source breakdown (${rows.rows.length} published events inspected)`);
  console.log(JSON.stringify(Array.from(sourceBreakdown.entries()).map(([source, n]) => ({ source, ...n })), null, 2));

  section("END-TIME DATA QUALITY — every inspected event (start/end/suspicious flag)");
  console.log(JSON.stringify(endTimeRows, null, 2));

  // Provenance for a title-scoped lookup (admin unpublish/cancellation
  // safety, 2026-09-06) — cheap to add once the row set is already this
  // small, and answers "does source_event_links still exist for this
  // event" without a separate mode/round trip.
  if (titleFilter) {
    for (const r of rows.rows) {
      const links = await client.query(
        "SELECT source_id, role, source_url, first_seen_at FROM source_event_links WHERE event_id = $1 ORDER BY first_seen_at",
        [r.id],
      );
      section(`source_event_links for ${r.id} (${r.title})`);
      console.log(JSON.stringify(links.rows, null, 2));
    }
  }
}

/**
 * Read-only text-leakage audit (generalized event description/text
 * normalization work package, 2026-09-07) — scans for encoded-HTML/entity
 * leakage in exactly the fields real admins/visitors read: published
 * canonical events' title+description, and pending/current Discovery Queue
 * rows' probableTitle (discoveryQueue has no description column at all —
 * description is only ever constructed at publish time from the raw
 * candidate, see publishDiscoveryItem in src/db/writes.ts). Deliberately
 * pattern-based and conservative — every pattern here is unambiguous
 * evidence of a leaked encoding artifact (a literal "&nbsp;", an unclosed
 * "<br", the Unicode replacement character), never a guess at "unusual"
 * wording. This must never flag ordinary punctuation, apostrophes, or
 * editorial phrasing — see this work package's explicit distinction
 * between corruption (fix) and legitimate upstream wording (leave alone,
 * e.g. a literal source-authored "14'e").
 */
const TEXT_LEAKAGE_PATTERNS: { name: string; re: RegExp }[] = [
  { name: "&nbsp;", re: /&nbsp;/i },
  { name: "&amp;", re: /&amp;/i },
  { name: "&quot;", re: /&quot;/i },
  { name: "&#39;/&#x27;", re: /&#0?39;|&#x27;/i },
  { name: "&lt;/&gt;", re: /&lt;|&gt;/i },
  { name: "other numeric entity (&#...)", re: /&#x?[0-9a-f]+;/i },
  { name: "<br tag", re: /<br\s*\/?>/i },
  { name: "<div tag", re: /<div[\s>]/i },
  { name: "<p> tag", re: /<p[\s>]/i },
  { name: "other HTML tag", re: /<\/?[a-z][a-z0-9]*(\s[^>]*)?>/i },
  { name: "Unicode replacement character (U+FFFD)", re: /�/ },
  { name: "non-breaking space (U+00A0, raw)", re: / / },
  { name: "repeated horizontal whitespace (3+ spaces)", re: /[ \t]{3,}/ },
];

async function modeTextLeakageAudit(client: Client) {
  const events = await client.query(
    `SELECT e.id, e.title, e.description, s.source_name
     FROM events e
     LEFT JOIN sources s ON s.id = e.canonical_source_id
     WHERE e.published = true`,
  );
  const dq = await client.query(
    `SELECT id, probable_title, source_name, status FROM discovery_queue WHERE status IN ('pending', 'published', 'merged')`,
  );

  const findings: Record<string, unknown>[] = [];
  const countsByPattern = new Map<string, number>();

  function scan(id: string, title: string | null, source: string | null, field: string, value: string | null) {
    if (!value) return;
    for (const { name, re } of TEXT_LEAKAGE_PATTERNS) {
      if (re.test(value)) {
        countsByPattern.set(name, (countsByPattern.get(name) ?? 0) + 1);
        findings.push({ id, title, source, field, pattern: name, excerpt: value.slice(0, 160) });
      }
    }
  }

  for (const r of events.rows) {
    scan(r.id as string, r.title as string, r.source_name as string | null, "title", r.title as string);
    scan(r.id as string, r.title as string, r.source_name as string | null, "description", r.description as string | null);
  }
  for (const r of dq.rows) {
    scan(r.id as string, r.probable_title as string, r.source_name as string | null, "probableTitle", r.probable_title as string);
  }

  section(`TEXT LEAKAGE AUDIT — counts by pattern (${events.rows.length} published events + ${dq.rows.length} discovery_queue rows inspected)`);
  console.log(JSON.stringify(Object.fromEntries(countsByPattern), null, 2));

  section(`TEXT LEAKAGE AUDIT — exact findings (${findings.length})`);
  console.log(JSON.stringify(findings, null, 2));
}

/**
 * Source-driven cancellation safety — read-only Production audit
 * (2026-09-07, Section 14 of the cancellation-safety work package). Run
 * BEFORE any implementation, per that task's explicit instruction. Reports
 * the DB-side half of the picture: every canonical event currently carrying
 * `cancelled = true` (the existing events.cancelled metadata column —
 * already populated automatically today via buildSyncPatch's cancelledHint
 * mapping, see src/lib/sync.ts — but with zero publication consequence as
 * of this writing: nothing currently unpublishes a cancelled-but-published
 * event; see StatusBadge.tsx's own doc comment for the intended-but-not-yet-
 * automated mechanism). `TRUSTED_CANCELLATION_SOURCE_IDS` mirrors the
 * proposed CANCELLATION_POLICY_BY_SOURCE_ID trust classification in
 * src/lib/data/sources.ts exactly (billetto/poolen/pumpehuset — the only
 * three sources whose adapters can set cancelledHint at all; see this file's
 * modeAdapterDryRun for the live-fetch half of this same audit, which
 * covers not-yet-existing Discovery Queue candidates instead — discovery_queue
 * itself persists no cancellation signal today, so it cannot be queried
 * directly). Kept as a hardcoded duplicate, not an import, so this
 * diagnostic keeps working unchanged regardless of which module ends up
 * owning the real trust classification once implemented.
 */
const TRUSTED_CANCELLATION_SOURCE_IDS = ["src-billetto", "src-poolen", "src-pumpehuset"];

async function modeCancellationAudit(client: Client) {
  const cancelledEvents = await client.query(
    `SELECT e.id, e.title, e.published, e.admin_unpublish_reason, e.canonical_source_id, s.source_name, s.source_type, s.trust_level, v.name AS venue_name
     FROM events e
     LEFT JOIN sources s ON s.id = e.canonical_source_id
     LEFT JOIN venues v ON v.id = e.venue_id
     WHERE e.cancelled = true
     ORDER BY e.updated_at DESC`,
  );

  const bySource = new Map<string, number>();
  const candidateTrustedAutoCancellations: Record<string, unknown>[] = [];
  const alreadySafe: Record<string, unknown>[] = [];
  const untrustedSourceStillLive: Record<string, unknown>[] = [];

  for (const r of cancelledEvents.rows) {
    const sourceName = (r.source_name as string | null) ?? "(no canonical source)";
    bySource.set(sourceName, (bySource.get(sourceName) ?? 0) + 1);

    const row = {
      id: r.id,
      title: r.title,
      venue: r.venue_name,
      source: sourceName,
      canonicalSourceId: r.canonical_source_id,
      published: r.published,
      adminUnpublishReason: r.admin_unpublish_reason,
    };
    const isTrustedSource = r.canonical_source_id != null && TRUSTED_CANCELLATION_SOURCE_IDS.includes(r.canonical_source_id as string);
    if (!r.published) {
      alreadySafe.push(row); // already unpublished (admin or otherwise) — no live exposure regardless of source trust
    } else if (isTrustedSource) {
      // Exactly what decideSourceCancellationSyncAction would unpublish on
      // this event's NEXT sync once implemented — the live candidates for
      // Section 13's "PLAN ONLY" requirement, not something this read-only
      // audit itself changes.
      candidateTrustedAutoCancellations.push(row);
    } else {
      // cancelled=true from a source with no proposed auto-unpublish
      // authority (or no resolvable source at all, e.g. admin-set) — stays
      // published under this design; surfaced for awareness, not action.
      untrustedSourceStillLive.push(row);
    }
  }

  const pendingBySource = await client.query(
    `SELECT source_name, source_id, count(*)::int AS n
     FROM discovery_queue WHERE status = 'pending'
     GROUP BY source_name, source_id ORDER BY n DESC`,
  );

  section(`CANCELLATION AUDIT — canonical events with cancelled=true (${cancelledEvents.rows.length} total)`);
  console.log(JSON.stringify({ bySource: Object.fromEntries(bySource) }, null, 2));

  section(`CANCELLATION AUDIT — candidate trusted auto-cancellations: published=true, cancelled=true, from a proposed-trusted source (${candidateTrustedAutoCancellations.length})`);
  console.log(JSON.stringify(candidateTrustedAutoCancellations, null, 2));

  section(`CANCELLATION AUDIT — already safe: cancelled=true and already unpublished, any source (${alreadySafe.length})`);
  console.log(JSON.stringify(alreadySafe, null, 2));

  section(`CANCELLATION AUDIT — cancelled=true, still published, NOT from a proposed-trusted source (${untrustedSourceStillLive.length})`);
  console.log(JSON.stringify(untrustedSourceStillLive, null, 2));

  section(
    "CANCELLATION AUDIT — discovery_queue pending rows by source (context only: no cancellation signal is persisted on this table today, so this cannot show explicit-vs-ambiguous signal counts for pending candidates — see modeAdapterDryRun's live-fetch cancellation block for that)",
  );
  console.log(JSON.stringify(pendingBySource.rows, null, 2));
}

/**
 * Event-link role audit (event-link-role-classification work package,
 * 2026-09-05 — Zoumer reference case). Mirrors src/lib/links.ts's own
 * officialUrlRole() classification (event's canonicalSourceId's
 * source_type: official-venue/official-promoter -> keep "Official event";
 * ticketing -> "Tickets"; specialist-aggregator/general-aggregator/social ->
 * "Source"; no resolvable source -> unchanged/"Official event") so this
 * diagnostic reports exactly what the public site now renders, not a
 * separate judgment call. Read-only — never writes; see this file's header
 * comment for the shared withReadOnlyTx safety guarantee every mode uses.
 */
async function modeLinkRoleAudit(client: Client, args: Record<string, string | boolean>) {
  const titleFilter = typeof args.title === "string" ? args.title : null;
  const rows = await client.query(
    `SELECT e.id, e.slug, e.title, e.official_event_url, e.ticket_url, e.resident_advisor_url,
            e.other_source_urls, e.canonical_source_id, s.source_name, s.source_type,
            v.name AS venue_name
     FROM events e
     LEFT JOIN venues v ON v.id = e.venue_id
     LEFT JOIN sources s ON s.id = e.canonical_source_id
     WHERE e.published = true
     ${titleFilter ? "AND e.title ILIKE $1" : ""}
     ORDER BY e.start_datetime`,
    titleFilter ? [`%${titleFilter}%`] : [],
  );

  function roleForSourceType(sourceType: string | null): "official" | "tickets" | "unknown" {
    if (!sourceType) return "official"; // no resolvable source (e.g. admin-added) — unchanged, matches links.ts
    if (sourceType === "ticketing") return "tickets";
    if (sourceType === "official-venue" || sourceType === "official-promoter") return "official";
    return "unknown";
  }

  function normalize(url: string | null): string | null {
    if (!url) return null;
    try {
      const u = new URL(url);
      u.searchParams.forEach((_, key) => {
        if (/^utm_/i.test(key)) u.searchParams.delete(key);
      });
      return `${u.origin}${u.pathname.replace(/\/+$/, "")}${u.search}`;
    } catch {
      return url.trim();
    }
  }

  const flagged: Record<string, unknown>[] = [];
  const noUsableLink: Record<string, unknown>[] = [];
  let sameUrlCount = 0;
  let sameUrlMismatchCount = 0;

  for (const r of rows.rows) {
    const officialUrl = r.official_event_url as string | null;
    const ticketUrl = r.ticket_url as string | null;
    const sourceType = r.source_type as string | null;
    const officialNorm = normalize(officialUrl);
    const ticketNorm = normalize(ticketUrl);
    const sameDestination = officialNorm !== null && officialNorm === ticketNorm;
    const role = officialUrl ? roleForSourceType(sourceType) : null;
    const renderedLabelToday = officialUrl ? (role === "tickets" ? "Tickets" : role === "unknown" ? "Source" : "Official event") : null;
    // "Historically rendered as" reconstructs what the OLD (pre-fix)
    // insertion-order dedup would have shown, for comparison purposes only.
    const historicallyRendered = officialUrl ? "Official event" : ticketUrl ? "Tickets" : null;

    if (sameDestination) {
      sameUrlCount++;
      if (renderedLabelToday !== historicallyRendered) sameUrlMismatchCount++;
    }
    if (!officialUrl && !ticketUrl && !r.resident_advisor_url) {
      noUsableLink.push({ id: r.id, title: r.title, venue: r.venue_name, source: r.source_name });
    }
    if (sameDestination && role !== "official") {
      flagged.push({
        id: r.id,
        title: r.title,
        venue: r.venue_name,
        source: r.source_name,
        sourceType,
        officialEventUrl: officialUrl,
        ticketUrl,
        renderedLabelToday,
        historicallyRenderedAsOfficialEvent: historicallyRendered === "Official event",
        trueFunctionalRole: role,
      });
    }
  }

  section(`LINK-ROLE AUDIT — same official/ticket destination, now correctly relabeled (${flagged.length} of ${rows.rows.length} published events inspected)`);
  console.log(JSON.stringify(flagged, null, 2));

  section("LINK-ROLE AUDIT — summary");
  console.log(
    JSON.stringify(
      {
        totalInspected: rows.rows.length,
        officialAndTicketSameDestination: sameUrlCount,
        ofThoseRelabeledAwayFromOfficialEvent: sameUrlMismatchCount,
        eventsWithNoUsableLink: noUsableLink.length,
      },
      null,
      2,
    ),
  );

  section(`LINK-ROLE AUDIT — events with no usable public link (${noUsableLink.length})`);
  console.log(JSON.stringify(noUsableLink, null, 2));

  // Multi-source provenance audit (public source-link visibility work
  // package, 2026-09-07): source_event_links rows are inserted for every
  // SOURCE whose sync candidate matches an event (db/sync.ts's match
  // branch), not only the event's canonical source — so a single canonical
  // event can genuinely accumulate links from several different sources.
  // Read-only, informs the public detail-page provenance design.
  const multiSource = await client.query(
    `SELECT sel.event_id, e.slug, e.title, count(DISTINCT sel.source_id)::int AS distinct_sources,
            array_agg(DISTINCT s.source_name ORDER BY s.source_name) AS source_names
     FROM source_event_links sel
     JOIN events e ON e.id = sel.event_id
     LEFT JOIN sources s ON s.id = sel.source_id
     WHERE e.published = true
     GROUP BY sel.event_id, e.slug, e.title
     HAVING count(DISTINCT sel.source_id) > 1
     ORDER BY distinct_sources DESC
     LIMIT 20`,
  );
  section(`LINK-ROLE AUDIT — published events with source_event_links from more than one source (${multiSource.rows.length} found, capped at 20)`);
  console.log(JSON.stringify(multiSource.rows, null, 2));

  // Public CTA-combo classification (public source-link visibility work
  // package, 2026-09-07, Production verification): mirrors getExternalLinks/
  // getSourceProvenance in src/lib/links.ts exactly, so this reports what the
  // live site actually renders today for each published event — not a
  // re-derivation, a read-only cross-check against the real implementation.
  function hostnameOfLocal(url: string | null): string | null {
    if (!url) return null;
    try {
      return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    } catch {
      return null;
    }
  }
  const isRaOrHvaderpaaHost = (host: string | null) => host === "ra.co" || host === "hvaderpaa.dk";

  const comboExamples: Record<string, Record<string, unknown>[]> = {};
  for (const r of rows.rows) {
    const officialUrl = r.official_event_url as string | null;
    const ticketUrl = r.ticket_url as string | null;
    const otherSourceUrls = (r.other_source_urls as string[] | null) ?? [];
    const sourceType = r.source_type as string | null;
    const officialHost = hostnameOfLocal(officialUrl);
    const ticketHost = hostnameOfLocal(ticketUrl);
    // RA/HvadErPå guardrail (product rule, 2026-09-12, final correction):
    // neither is ever a normal public CTA under any label — not Official,
    // not Tickets, not even the last-resort Source CTA. Checked ahead of
    // the ordinary sourceType-derived role, mirroring getExternalLinks.
    const officialIsCompetitor = isRaOrHvaderpaaHost(officialHost);
    const role = officialUrl && !officialIsCompetitor ? roleForSourceType(sourceType) : null;

    const hasOfficial = officialUrl !== null && !officialIsCompetitor && role !== "tickets" && role !== "unknown";
    const hasTicketsFromTicketUrl = ticketUrl !== null && ticketHost !== "hvaderpaa.dk";
    const hasTicketsFromOfficialUrl = officialUrl !== null && !officialIsCompetitor && role === "tickets";
    // An unverified residentAdvisorUrl (raUrl set, no independently-verified
    // ticketUrl) contributes NOTHING to the public CTA combo at all — it is
    // never shown, under any label, as of the final correction. It remains
    // visible only in the separate RA/HvadErPå findings section below
    // (provenance-only).
    const hasTickets = hasTicketsFromTicketUrl || hasTicketsFromOfficialUrl;
    const hasSourceFromOfficialUrl = officialUrl !== null && !officialIsCompetitor && role === "unknown";
    const hasAnySourceEntry = hasSourceFromOfficialUrl || otherSourceUrls.length > 0;
    const hasPrimary = hasOfficial || hasTickets;
    const sourceCtaShown = hasAnySourceEntry && !hasPrimary;
    const provenanceShown = hasSourceFromOfficialUrl; // getSourceProvenance: role === "unknown" && officialEventUrl set

    const combo = [hasOfficial ? "Official" : null, hasTickets ? "Tickets" : null, hasAnySourceEntry ? "Source(any)" : null]
      .filter(Boolean)
      .join("+") || "None";
    const key = `${combo} | sourceCtaShown=${sourceCtaShown} | provenanceShown=${provenanceShown}`;
    (comboExamples[key] ??= []).push({
      id: r.id,
      slug: r.slug,
      title: r.title,
      venue: r.venue_name,
      canonicalSource: r.source_name,
      sourceType,
    });
  }
  section("LINK-ROLE AUDIT — public CTA-combo classification (mirrors getExternalLinks/getSourceProvenance; up to 3 example slugs per combo)");
  console.log(
    JSON.stringify(
      Object.fromEntries(Object.entries(comboExamples).map(([k, v]) => [k, { count: v.length, examples: v.slice(0, 3) }])),
      null,
      2,
    ),
  );

  // RA/HvadErPå source-role guardrail audit (product rule, 2026-09-12, final
  // correction — see src/lib/links.ts's isResidentAdvisorUrl/isHvaderpaaUrl
  // guardrails): permanent regression check, not a one-off — mirrors the
  // exact same hostname logic those guardrails use (lowercased, "www."
  // stripped), read-only cross-check against real Production rows. Flags
  // any published event carrying an RA/HvadErPå URL anywhere these fields —
  // informational only (none of these render as a public CTA any more,
  // regardless of which field holds the URL): the row/URL itself is
  // retained for provenance/reference/dedup, this just surfaces where that
  // data lives for review.
  const raHvaderpaaFindings: Record<string, unknown>[] = [];
  for (const r of rows.rows) {
    const officialUrl = r.official_event_url as string | null;
    const ticketUrl = r.ticket_url as string | null;
    const raUrl = r.resident_advisor_url as string | null;
    const officialHost = hostnameOfLocal(officialUrl);
    const ticketHost = hostnameOfLocal(ticketUrl);
    const isOfficialRaOrHvaderpaa = isRaOrHvaderpaaHost(officialHost);
    const isTicketHvaderpaa = ticketHost === "hvaderpaa.dk";
    // Verified: ticketUrl independently set to the identical RA URL (e.g.
    // hangarenAdapter.ts) — this one legitimately still renders "Tickets".
    // Everything else involving an RA/HvadErPå URL renders NO public CTA at
    // all (final correction) — informational either way.
    const verifiedRaTicket = ticketUrl !== null && raUrl !== null && ticketUrl === raUrl;
    const unverifiedRa = raUrl !== null && !verifiedRaTicket;
    if (isOfficialRaOrHvaderpaa || isTicketHvaderpaa || unverifiedRa) {
      raHvaderpaaFindings.push({
        id: r.id,
        slug: r.slug,
        title: r.title,
        venue: r.venue_name,
        canonicalSource: r.source_name,
        officialEventUrl: officialUrl,
        officialEventUrlHost: officialHost,
        ticketUrl,
        ticketUrlHost: ticketHost,
        residentAdvisorUrl: raUrl,
        issue: [
          isOfficialRaOrHvaderpaa ? "officialEventUrl is RA/HvadErPå (no public CTA; provenance only)" : null,
          isTicketHvaderpaa ? "ticketUrl is HvadErPå (no public CTA; provenance only)" : null,
          unverifiedRa ? "unverified residentAdvisorUrl (no public CTA; provenance only)" : null,
        ].filter(Boolean),
      });
    }
  }
  section(`LINK-ROLE AUDIT — RA/HvadErPå source-role guardrail (${raHvaderpaaFindings.length} of ${rows.rows.length} published events affected)`);
  console.log(JSON.stringify(raHvaderpaaFindings, null, 2));
}

/**
 * Read-only migration pre-flight check (YouTube Artist Preview post-merge
 * migration, 2026-09-25) — determines EXACTLY which local migration
 * file(s) `npm run db:migrate` would apply against whatever database this
 * runs against, without applying anything. Mirrors drizzle-orm's own
 * pg-core migrate() logic exactly (node_modules/drizzle-orm/pg-core/
 * dialect.js): it reads the single most-recently-applied migration's
 * `created_at` from `drizzle.__drizzle_migrations` (drizzle-kit's default
 * migrations-tracking schema/table — never overridden in this repo's
 * drizzle.config.ts), then applies every LOCAL migration file whose
 * journal `when` timestamp is greater than that. Reproducing that exact
 * comparison here — rather than just counting rows — is what lets this
 * mode answer "would migrate() apply ONLY 0018, or would it also catch up
 * on something earlier?" before any write is attempted.
 */
async function modeMigrationStatus(client: Client, _args: Record<string, string | boolean>) {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const path = await import("node:path");
  const here = path.dirname(fileURLToPath(import.meta.url));
  const journal = JSON.parse(readFileSync(path.join(here, "migrations", "meta", "_journal.json"), "utf-8")) as {
    entries: { idx: number; tag: string; when: number }[];
  };

  section("Migration pre-flight status — read-only");
  console.log(`Local migration journal: ${journal.entries.length} entries (0000..${String(journal.entries.length - 1).padStart(4, "0")}), latest = "${journal.entries[journal.entries.length - 1].tag}"`);

  let rows;
  try {
    rows = await client.query(`SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at DESC LIMIT 1`);
  } catch (err) {
    console.log(`Could not query drizzle.__drizzle_migrations (schema/table may not exist yet on a brand-new database): ${err instanceof Error ? err.message : String(err)}`);
    console.log(`If this table genuinely doesn't exist, drizzle-kit migrate would create it and apply ALL ${journal.entries.length} local migrations — that is NOT the expected state for an already-running Production database and should be investigated before proceeding.`);
    return;
  }

  if (rows.rows.length === 0) {
    console.log("drizzle.__drizzle_migrations exists but has zero rows — migrate() would apply ALL local migrations. NOT the expected state for an already-running Production database.");
    return;
  }

  const lastApplied = rows.rows[0] as { id: number; hash: string; created_at: string };
  const lastAppliedMillis = Number(lastApplied.created_at);
  console.log(`Last applied migration recorded in Production: id=${lastApplied.id} hash=${lastApplied.hash} created_at=${lastAppliedMillis} (${new Date(lastAppliedMillis).toISOString()})`);

  const pending = journal.entries.filter((e) => e.when > lastAppliedMillis).sort((a, b) => a.when - b.when);
  console.log(`Pending migrations (would be applied by \`npm run db:migrate\`): ${pending.length}`);
  for (const e of pending) {
    console.log(`  - ${e.tag} (when=${e.when}, ${new Date(e.when).toISOString()})`);
  }
  if (pending.length === 0) {
    console.log("Nothing pending — Production is already fully up to date.");
  } else if (pending.length === 1 && pending[0].tag === "0018_material_shinobi_shaw") {
    console.log('SAFE: exactly one pending migration, and it is "0018_material_shinobi_shaw" (the YouTube Artist Preview cache table) — nothing unrelated would be applied.');
  } else {
    console.log("NOT SAFE to proceed without review: pending migrations include something other than exactly 0018_material_shinobi_shaw alone.");
  }
}

const DB_INTEGRITY_ALLOWED_TABLES = ["venues", "sources", "events", "discovery_queue", "source_event_links", "sync_locks"];

async function modeDbIntegrity(client: Client, args: Record<string, string | boolean>) {
  const table = typeof args.table === "string" ? args.table : null;
  if (table) {
    if (!DB_INTEGRITY_ALLOWED_TABLES.includes(table)) {
      throw new Error(`--table="${table}" is not in the allowed list: ${DB_INTEGRITY_ALLOWED_TABLES.join(", ")}.`);
    }
    section(`Schema columns: ${table}`);
    const cols = await client.query(
      `SELECT column_name, data_type, is_nullable, column_default
       FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1
       ORDER BY ordinal_position`,
      [table],
    );
    console.log(JSON.stringify(cols.rows, null, 2));
  }

  section("Row counts (all reference/event tables)");
  const counts = await client.query(`
    SELECT 'venues' AS table_name, count(*)::int AS n FROM venues
    UNION ALL SELECT 'sources', count(*)::int FROM sources
    UNION ALL SELECT 'events', count(*)::int FROM events
    UNION ALL SELECT 'discovery_queue', count(*)::int FROM discovery_queue
    UNION ALL SELECT 'source_event_links', count(*)::int FROM source_event_links
    ORDER BY table_name
  `);
  console.log(JSON.stringify(counts.rows, null, 2));

  section("discovery_queue by status");
  const byStatus = await client.query(
    "SELECT status, count(*)::int AS n FROM discovery_queue GROUP BY status ORDER BY status",
  );
  console.log(JSON.stringify(byStatus.rows, null, 2));
}

/**
 * Ignore Persistence audit (2026-09-11) — read-only, pre-migration audit of
 * whether Production already contains discovery_queue rows illustrating the
 * bug this task fixes: an ignored row's identity (source_url) reappearing
 * as a new, separate row after a later sync. Every source_url with more
 * than one discovery_queue row is any kind of duplicate; the ones actually
 * worth flagging are specifically those where an "ignored" row coexists
 * with a still-actionable one (pending/published/merged) for the exact same
 * url — that combination is the concrete, historical evidence (not just a
 * theoretical bug) that an admin's Ignore decision was silently undone.
 */
async function modeIgnorePersistenceAudit(client: Client, _args: Record<string, string | boolean>) {
  section("discovery_queue: every source_url with more than one row (any statuses)");
  const dupes = await client.query(`
    SELECT source_url,
           count(*)::int AS n,
           array_agg(id ORDER BY created_at) AS ids,
           array_agg(status ORDER BY created_at) AS statuses,
           array_agg(source_id ORDER BY created_at) AS source_ids,
           array_agg(created_at ORDER BY created_at) AS created_ats
    FROM discovery_queue
    GROUP BY source_url
    HAVING count(*) > 1
    ORDER BY n DESC
  `);
  console.log(JSON.stringify(dupes.rows, null, 2));

  section("discovery_queue: source_urls where an 'ignored' row coexists with a still-actionable row (pending/published/merged) — the exact Ignore Persistence bug");
  const ignoredCoexist = await client.query(`
    SELECT source_url,
           count(*)::int AS n,
           array_agg(id ORDER BY created_at) AS ids,
           array_agg(status ORDER BY created_at) AS statuses,
           array_agg(created_at ORDER BY created_at) AS created_ats
    FROM discovery_queue
    GROUP BY source_url
    HAVING count(*) FILTER (WHERE status = 'ignored') > 0
       AND count(*) FILTER (WHERE status != 'ignored') > 0
    ORDER BY n DESC
  `);
  console.log(JSON.stringify(ignoredCoexist.rows, null, 2));

  section("discovery_queue: total rows by status (context)");
  const byStatus = await client.query("SELECT status, count(*)::int AS n FROM discovery_queue GROUP BY status ORDER BY status");
  console.log(JSON.stringify(byStatus.rows, null, 2));
}

/**
 * Read-only Production audit for the genre/subgenre taxonomy + display
 * integrity fix (2026-09-11): confirms events.primary_genre/subgenres
 * already store the PRECISE classification-level slug (e.g.
 * "melodic-techno", "deep-house", "industrial") — never a pre-collapsed
 * parent-genre string — for every published event and every Discovery
 * Queue row with a predicted_genre, so the previous public-display rollup
 * (taxonomy.ts's old displayGenres) was purely a render-time bug with
 * nothing to backfill: fixing the display function alone retroactively
 * corrects every existing event, since the underlying stored value was
 * never lost.
 */
async function modeGenreTaxonomyAudit(client: Client, _args: Record<string, string | boolean>) {
  section("events: count of published events by stored primary_genre");
  const byGenre = await client.query(`
    SELECT primary_genre, count(*)::int AS n
    FROM events
    WHERE published = true
    GROUP BY primary_genre
    ORDER BY n DESC
  `);
  console.log(JSON.stringify(byGenre.rows, null, 2));

  section("events: published events whose stored primary_genre is itself one of the 13 broader filter-group slugs (e.g. 'techno', 'house') rather than a niche subgenre — expected and NOT evidence of collapse, since these events were genuinely classified/selected at that broad level");
  const broadOnly = await client.query(`
    SELECT primary_genre, count(*)::int AS n
    FROM events
    WHERE published = true
      AND primary_genre IN ('techno', 'house', 'trance', 'psytrance', 'drum-and-bass', 'disco', 'electro', 'ambient-experimental', 'electronic-other', 'hard-techno')
    GROUP BY primary_genre
    ORDER BY n DESC
  `);
  console.log(JSON.stringify(broadOnly.rows, null, 2));

  section("events: sample of published events whose stored primary_genre is a NICHE subgenre (proof the precise value survives in storage, e.g. melodic-techno/deep-house/industrial/tech-house/progressive-house/afro-house/minimal-techno) — up to 5 per genre");
  const niche = await client.query(`
    SELECT primary_genre, id, title, slug
    FROM (
      SELECT primary_genre, id, title, slug,
             row_number() OVER (PARTITION BY primary_genre ORDER BY created_at DESC) AS rn
      FROM events
      WHERE published = true
        AND primary_genre IN ('melodic-techno', 'minimal-techno', 'industrial', 'deep-house', 'tech-house', 'progressive-house', 'afro-house', 'garage', 'dubstep', 'hardstyle', 'rawstyle', 'hardcore')
    ) ranked
    WHERE rn <= 5
    ORDER BY primary_genre, rn
  `);
  console.log(JSON.stringify(niche.rows, null, 2));

  section("events: any published event whose subgenres array is empty or whose primary_genre is NULL/blank (would have shown no genre badge either way — not a rollup case)");
  const missing = await client.query(`
    SELECT id, title, slug, primary_genre, subgenres
    FROM events
    WHERE published = true
      AND (primary_genre IS NULL OR primary_genre = '' OR subgenres IS NULL OR array_length(subgenres, 1) IS NULL)
  `);
  console.log(JSON.stringify(missing.rows, null, 2));

  section("discovery_queue: count of predicted_genre values (pending/actionable rows) — confirms the classification pipeline itself never wrote a pre-collapsed value here either");
  const dqByGenre = await client.query(`
    SELECT predicted_genre, count(*)::int AS n
    FROM discovery_queue
    WHERE predicted_genre IS NOT NULL
    GROUP BY predicted_genre
    ORDER BY n DESC
  `);
  console.log(JSON.stringify(dqByGenre.rows, null, 2));
}

/**
 * "slash-lineup-artists" (2026-12-20): artists created from a whole lineup
 * stored as one entry ("A / B / C"), and what depends on them — follows
 * (confirmed / not yet confirmed), pending signups, alert deliveries — plus
 * upcoming events whose stored lineup still holds such an entry. SELECT only,
 * counts only: never selects an email or subscriber id (public repository).
 * See src/db/slashLineupArtists.ts.
 */
async function modeSlashLineupArtists(client: Client, _args: Record<string, string | boolean>) {
  const artistRows = (await client.query(SLASH_ARTISTS_SQL)).rows as SlashArtistRow[];
  const eventRows = (await client.query(SLASH_LINEUP_EVENTS_SQL)).rows as SlashLineupEventRow[];
  const report = buildSlashArtistsReport(artistRows, eventRows);

  section(`Combined lineups stored as one artist (" / " with spaces): ${report.combined.length} (publicly listed: ${report.listed})`);
  for (const r of report.combined) {
    console.log(
      `${r.id} | ${r.display_name} | status=${r.status}${r.merged_into_id ? ` merged_into=${r.merged_into_id}` : ""} | appearances=${r.appearances} (current ${r.current_appearances}, upcoming events ${r.upcoming_events}) | follows=${r.follows} (confirmed ${r.follows_confirmed}, unconfirmed ${r.follows_unconfirmed}; by unconfirmed subscribers ${r.follows_by_unconfirmed_subscribers}) | deliveries=${r.deliveries} (emailed ${r.deliveries_emailed})`,
    );
  }
  const t = report.totals;
  console.log(
    `Totals: follows=${t.follows} (confirmed ${t.followsConfirmed}, unconfirmed ${t.followsUnconfirmed}; by unconfirmed subscribers ${t.followsByUnconfirmedSubscribers}); deliveries=${t.deliveries} (emailed ${t.deliveriesEmailed})`,
  );

  section(`Slash inside a real name — kept, not part of this fix: ${report.kept.length}`);
  for (const r of report.kept) console.log(`${r.id} | ${r.display_name} | status=${r.status}`);

  section(`Upcoming public events whose stored lineup still holds a " / " entry: ${report.events.length}`);
  for (const e of report.events) {
    console.log(`${e.id} | ${e.title} | ${e.start} | source=${e.sourceId ?? "(none)"} | artists admin-locked=${e.artistsLocked} | ${e.combinedEntries.join(" || ")}`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const mode = args.mode;
  if (typeof mode !== "string") {
    console.error(
      "::error::--mode=<inventory|discovery-queue|source-links|health|lock-status|dedup-simulate|reachability|snapshot|venues|db-integrity|admin-queue-audit|ignore-persistence-audit|genre-taxonomy-audit> is required.",
    );
    process.exit(1);
  }

  const runners: Record<string, (client: Client, args: Record<string, string | boolean>) => Promise<void>> = {
    inventory: modeInventory,
    health: modeHealth,
    "discovery-queue": modeDiscoveryQueue,
    "source-links": modeSourceLinks,
    "lock-status": modeLockStatus,
    "dedup-simulate": modeDedupSimulate,
    snapshot: modeSnapshot,
    venues: modeVenues,
    "venue-events": modeVenueEvents,
    "discovery-queue-venues": modeDiscoveryQueueVenues,
    "venue-blocks": modeVenueBlocks,
    "event-integrity": modeEventIntegrity,
    "text-leakage-audit": modeTextLeakageAudit,
    "cancellation-audit": modeCancellationAudit,
    "link-role-audit": modeLinkRoleAudit,
    "db-integrity": modeDbIntegrity,
    "adapter-dry-run": modeAdapterDryRun,
    "admin-queue-audit": modeAdminQueueAudit,
    "ignore-persistence-audit": modeIgnorePersistenceAudit,
    "genre-taxonomy-audit": modeGenreTaxonomyAudit,
    "youtube-preview-backfill-plan": modeYoutubePreviewBackfillPlan,
    "youtube-preview-backlog-projection": modeYoutubePreviewBacklogProjection,
    "youtube-preview-cache-row": modeYoutubePreviewCacheRow,
    "migration-status": modeMigrationStatus,
    "artist-genre-cache": modeArtistGenreCache,
    "review-discogs-measure": modeReviewDiscogsMeasure,
    "slash-lineup-artists": modeSlashLineupArtists,
  };

  if (mode === "reachability") {
    // No DB connection needed at all for a pure HTTP check.
    await modeReachability(null as unknown as Client, args);
    return;
  }
  if (mode === "youtube-preview-dry-run") {
    // No DB connection needed — pure matcher logic + a real YouTube API call.
    await modeYoutubePreviewDryRun(null as unknown as Client, args);
    return;
  }
  if (mode === "soundcloud-discogs-dry-run") {
    // No DB connection needed — Discogs + SoundCloud oEmbed reads, nothing stored.
    await modeSoundcloudDiscogsDryRun(null as unknown as Client, args);
    return;
  }

  const runner = runners[mode];
  if (!runner) {
    console.error(
      `::error::Unknown --mode="${mode}". Valid modes: inventory, discovery-queue, source-links, health, lock-status, dedup-simulate, reachability, snapshot, venues, venue-events, discovery-queue-venues, venue-blocks, event-integrity, text-leakage-audit, cancellation-audit, link-role-audit, db-integrity, adapter-dry-run, admin-queue-audit, ignore-persistence-audit, genre-taxonomy-audit, youtube-preview-dry-run, soundcloud-discogs-dry-run, youtube-preview-backfill-plan, youtube-preview-backlog-projection, youtube-preview-cache-row, migration-status, artist-genre-cache, review-discogs-measure, slash-lineup-artists.`,
    );
    process.exit(1);
  }

  await withReadOnlyTx((client) => runner(client, args));
}

main().catch((err) => {
  console.error("::error::inspectSource.ts FAILED:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
