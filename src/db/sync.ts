import { randomUUID } from "node:crypto";
import { and, eq, lte } from "drizzle-orm";
import { db } from "./client";
import { discoveryQueue, sourceEventLinks, syncLocks } from "./schema";
import {
  applyDiscoveryClassificationUpdate,
  applySourceSyncPatch,
  applySourceCancellationRestore,
  applySourceCancellationUnpublish,
  applySyncHoldUnpublish,
  createEvent,
  insertDiscoveryItem,
  recordSourceLink,
  resolveDiscoveryItemAsPublished,
  touchSourceSyncStats,
  updateSourceLinkUrl,
  recordWithheldDescription,
} from "./writes";
import { getAllEventsAdmin, getVenues } from "@/lib/queries";
import { notifyDiscoveryQueueInsertBatch, type DiscoveryQueueNotificationItem } from "@/lib/discoveryNotification";
import { runIngestionPipeline, applyEnrichedGenre, billettoLongDurationDecision, type ExistingEventForDedup } from "@/lib/adapters/pipeline";
import { GENERIC_ELECTRONIC_GENRE } from "@/lib/relevance";
import { hasPublicEventLink } from "@/lib/links";
import { eventSlugWithId } from "@/lib/slug";
import { usableDiscoveryDescription } from "@/lib/descriptionQuality";
import { isTrustedElectronicSource, getSourceById, getSourceCancellationPolicy } from "@/lib/data/sources";
import type { SourceAdapter, RawCandidateEvent, SoundcloudLinkReport } from "@/lib/adapters/types";
import {
  buildDiscoveryQueueClassificationPatch,
  buildSyncPatch,
  decidePublishedEventSyncAction,
  shouldUnpublishForMissingLink,
  decideSourceCancellationSyncAction,
  findPendingRowToResolve,
  indexPendingRowsForSource,
  findSyncMatch,
  isIgnoredCandidate,
  isSelectiveAutoPublishCandidate,
  summarizeWriteErrors,
  type SyncTargetEvent,
} from "@/lib/sync";
import { flagUncertainEdition, isHeld, isSameNight, matchEdition, sourceReusesEventUrls, type KnownEdition } from "@/lib/reusedSourceUrl";
import { enrichEventGenre } from "./enrichment";
import { reconcileSourceSoundcloudLinks } from "./soundcloudLinks";
import { inlineSoundcloudEvidenceForSync, inlineReportsForSync, type InlineObservation } from "@/lib/soundcloudEvidence/syncLinks";
import { discogsLookupCandidates } from "@/lib/soundcloudEvidence/discogsSoundcloud";
import { resolveDiscogsSoundcloud } from "./discogsSoundcloud";
import type { GenreSlug } from "@/lib/taxonomy";
import type { ConfidenceLevel } from "@/lib/types";
import type { PublishDecision } from "@/lib/classification";
import type { HoldReason } from "@/lib/adapters/pipeline";

/**
 * Orchestrates one full sync run for one source (task 4/5/6): fetch ->
 * pipeline -> match-or-create -> write, with source failure and
 * unexpected-zero-events handled as distinct, never-silent outcomes (spec
 * section 43) and never interpreted as event cancellation. Pure
 * decision-making lives in src/lib/sync.ts and src/lib/adapters/pipeline.ts;
 * this module is only I/O orchestration around them.
 */

export interface SyncSummary {
  sourceId: string;
  outcome: "ok" | "partial_failure" | "zero_events" | "failed" | "skipped_concurrent";
  candidatesFound: number;
  created: number;
  updated: number;
  queuedForReview: number;
  /** Already-published events automatically unpublished this run because
   *  their fresh classification is now "hold" on genuine, complete-data
   *  negative-relevance evidence — see decidePublishedEventSyncAction. */
  unpublished: number;
  errors: string[];
}

type DiscoveryRow = typeof discoveryQueue.$inferSelect;

/** A Discovery Queue row as an edition its URL has already been seen with (src/lib/reusedSourceUrl.ts). */
function queuedEdition(row: DiscoveryRow): KnownEdition {
  return {
    title: row.probableTitle,
    startDatetime: row.probableStart?.toISOString() ?? null,
    endDatetime: row.probableEnd?.toISOString() ?? null,
    residentAdvisorUrl: row.probableResidentAdvisorUrl,
  };
}

const ZERO_EVENTS_MESSAGE =
  "0 events parsed from a successful fetch — likely a page structure change on the source, or (less likely) genuinely no upcoming events. Treated as a source anomaly requiring review, never as venue inactivity or a signal to cancel existing events.";

/**
 * Concurrency safety: a scheduled run, a manual re-trigger, and a retried
 * HTTP request could all reach here for the same source at once.
 *
 * This used to be a Postgres advisory lock (pg_try_advisory_lock /
 * pg_advisory_unlock) acquired and released on one dedicated connection
 * checked out from the pool. That broke in production: advisory locks are
 * session-scoped, but this app connects through Supabase's Supavisor
 * pooler, which can hand a *later, unrelated* connection the exact same
 * backend process that an earlier request's connection used — and that
 * backend still remembers whatever advisory locks it was holding. A single
 * request that acquired the lock and then never got to release it (a
 * timeout, a killed serverless invocation, anything that skips the
 * `finally`) left that backend holding the lock indefinitely; every future
 * sync for that source then failed with "skipped_concurrent" forever,
 * requiring a manual pg_terminate_backend to recover — this is exactly
 * what happened to src-culture-box in production.
 *
 * The replacement is a lease row in `sync_locks`, one per source, with an
 * expiry. Acquiring and releasing are each a single atomic SQL statement
 * against the ordinary pooled `db` — no dedicated connection, no session
 * affinity required, because the atomicity lives entirely inside one
 * INSERT ... ON CONFLICT ... WHERE ... RETURNING statement (Postgres
 * guarantees that regardless of which pooled backend runs it). Crucially,
 * neither acquireSyncLock nor releaseSyncLock is held open across
 * runSourceSyncLocked's adapter.fetchCandidates() call — that HTTP fetch
 * (up to ~17 sequential requests for Culture Box's two-stage adapter) runs
 * with no DB connection or transaction held at all, only the lease *row*
 * existing in the table. If a request dies mid-sync without ever reaching
 * the `finally`, the lease simply expires (LEASE_TTL_MS) and the next sync
 * attempt acquires it normally — no manual cleanup, no permanent lock,
 * ever. A concurrent run is skipped outright rather than queued, since a
 * healthy sync finishes in seconds and piling up blocked runs behind a
 * stuck one is worse than just trying again next cycle.
 */
const LEASE_TTL_MS = 5 * 60 * 1000;

export async function acquireSyncLock(sourceId: string): Promise<string | null> {
  const lockToken = randomUUID();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + LEASE_TTL_MS);
  const rows = await db
    .insert(syncLocks)
    .values({ sourceId, lockToken, lockedAt: now, expiresAt })
    .onConflictDoUpdate({
      target: syncLocks.sourceId,
      set: { lockToken, lockedAt: now, expiresAt },
      where: lte(syncLocks.expiresAt, now),
    })
    .returning({ lockToken: syncLocks.lockToken });
  return rows[0]?.lockToken === lockToken ? lockToken : null;
}

export async function releaseSyncLock(sourceId: string, lockToken: string): Promise<void> {
  await db.delete(syncLocks).where(and(eq(syncLocks.sourceId, sourceId), eq(syncLocks.lockToken, lockToken)));
}

export async function runSourceSync(
  sourceId: string,
  sourceDisplayName: string,
  adapter: SourceAdapter,
): Promise<SyncSummary> {
  const lockToken = await acquireSyncLock(sourceId);
  if (!lockToken) {
    console.error(`[sync] skipped: another sync for "${sourceId}" is already running`);
    return { sourceId, outcome: "skipped_concurrent", candidatesFound: 0, created: 0, updated: 0, queuedForReview: 0, unpublished: 0, errors: [] };
  }
  try {
    return await runSourceSyncLocked(sourceId, sourceDisplayName, adapter);
  } finally {
    await releaseSyncLock(sourceId, lockToken);
  }
}

async function runSourceSyncLocked(
  sourceId: string,
  sourceDisplayName: string,
  adapter: SourceAdapter,
): Promise<SyncSummary> {
  let candidates: RawCandidateEvent[];
  try {
    candidates = await adapter.fetchCandidates();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[sync] "${sourceId}" fetch failed: ${message}`);
    await touchSourceSyncStats(sourceId, { success: false, error: message });
    return { sourceId, outcome: "failed", candidatesFound: 0, created: 0, updated: 0, queuedForReview: 0, unpublished: 0, errors: [message] };
  }

  if (candidates.length === 0) {
    console.error(`[sync] "${sourceId}" zero-event anomaly: ${ZERO_EVENTS_MESSAGE}`);
    await touchSourceSyncStats(sourceId, { success: false, error: ZERO_EVENTS_MESSAGE });
    return {
      sourceId,
      outcome: "zero_events",
      candidatesFound: 0,
      created: 0,
      updated: 0,
      queuedForReview: 0,
      unpublished: 0,
      errors: [ZERO_EVENTS_MESSAGE],
    };
  }

  // Source-freshness bookkeeping (unknown-venue visibility work package,
  // 2026-08-31) — see sources.lastCompleteSyncAt's own doc comment. Adapters
  // without partial-fetch semantics (everything except Billetto today) omit
  // lastFetchWasComplete entirely, so this is true for them whenever they
  // succeed at all, exactly like every existing sync outcome already treats
  // them. seenAt is one timestamp for this whole sync run, not one per
  // candidate — freshness only needs to know "was this row touched by THIS
  // sync", not sub-second ordering within it.
  const fetchComplete = adapter.lastFetchWasComplete?.() ?? true;
  // An incomplete fetch means real programme pages were skipped this run, so
  // their events were not discovered. It used to be logged to the console
  // only — the sync still reported "ok" with no errors and source health
  // stayed "ok" (HvadErPå MODULE/Jolene/Baggen coverage gap, 2026-11-06).
  // Recorded as the source's lastError (health "degraded", shown in admin and
  // by monitor-source-health) without failing the sync itself.
  const incompleteFetchMessage = fetchComplete ? null : describeIncompleteFetch(adapter.lastFetchProblems?.() ?? []);
  const seenAt = new Date();

  // HvadErPå reuses one URL for every edition of a recurring event — see
  // src/lib/reusedSourceUrl.ts. Everything keyed by URL below is then also
  // compared by edition; every other source is unaffected.
  const reusesUrls = sourceReusesEventUrls(sourceId);

  const [venues, existingEventRows, links, pendingDiscovery, ignoredDiscovery, mergedDiscovery] = await Promise.all([
    getVenues(),
    getAllEventsAdmin(),
    db.select().from(sourceEventLinks).where(eq(sourceEventLinks.sourceId, sourceId)),
    db.select().from(discoveryQueue).where(eq(discoveryQueue.status, "pending")),
    // Ignore persistence (2026-09-11) — see isIgnoredCandidate's own doc
    // comment (src/lib/sync.ts) for the full root cause this closes. Fetched
    // separately from pendingDiscovery above (never merged into that map)
    // so every existing pendingByUrl/findPendingRowToResolve call site below
    // is completely untouched — this is a new, additive check only.
    db.select().from(discoveryQueue).where(eq(discoveryQueue.status, "ignored")),
    reusesUrls ? db.select().from(discoveryQueue).where(eq(discoveryQueue.status, "merged")) : [],
  ]);
  // Static, code-level declaration (src/lib/data/sources.ts) — a
  // product-routing property, not a DB read (see isTrustedElectronicSource's
  // own doc comment for why this is deliberately not a Production column).
  const trustedElectronicSource = isTrustedElectronicSource(sourceId);
  // Source-level auto-publish gate (KultuNaut discovery-only implementation,
  // 2026-09-05): src/lib/data/sources.ts's Source.autoPublish field existed
  // before this fix but was NEVER actually enforced anywhere in the write
  // path below — every source with a working adapter that ever reached
  // pipeline decision "auto_publish" was published directly regardless of
  // its own registration's autoPublish value. This was harmless until now
  // because every source with adapter !== null already had autoPublish:
  // true (Poolen, Pumpehuset, Hangaren, Culture Box, ALICE, Gravity,
  // Billetto) — every autoPublish:false row in the registry (src-klub-
  // werkstatt, src-bolsjefabrikken, the RA/allevents/Eventbrite/Facebook
  // rows) has adapter: null and so never reaches this function at all.
  // KultuNaut is the first source to combine a real, working adapter with
  // autoPublish: false, per its own audit's final decision (discovery/
  // review only — see kultunautAdapter.ts's module doc comment) — so this
  // gate is what actually makes that decision real rather than aspirational
  // metadata. Generalized, not KultuNaut-specific: it reads the SAME static
  // registry field every other source already carries, and defaults to
  // `false` (never publish) if a source id somehow isn't found in the
  // registry at all, rather than defaulting open.
  const sourceAutoPublishAllowed = getSourceById(sourceId)?.autoPublish ?? false;
  // Source-driven cancellation safety (2026-09-07) — same static, code-level
  // trust declaration pattern as trustedElectronicSource/sourceAutoPublishAllowed
  // above (see getSourceCancellationPolicy's own doc comment for why this is
  // a new explicit axis rather than derived from sourceType/trustLevel).
  const sourceCancellationPolicy = getSourceCancellationPolicy(sourceId);

  const linkedByUrl = new Map(links.map((l) => [l.sourceUrl, l.eventId]));
  // Only this source's own pending rows are ever refreshed/resolved here —
  // see indexPendingRowsForSource's doc comment (cross-source queue
  // collision fix, 2026-10-10).
  const allPendingRows = indexPendingRowsForSource(pendingDiscovery, sourceId);
  const allIgnoredUrls = new Set(ignoredDiscovery.map((d) => d.sourceUrl));
  const existingForDedup: ExistingEventForDedup[] = existingEventRows.map((e) => ({
    id: e.id,
    title: e.title,
    artists: e.artists,
    venueId: e.venueId,
    subVenue: e.subVenue,
    startDatetime: e.startDatetime,
    sourceId: e.canonicalSourceId,
    officialEventUrl: e.officialEventUrl,
    ticketUrl: e.ticketUrl,
    residentAdvisorUrl: e.residentAdvisorUrl,
    adminUnpublished: e.adminUnpublishReason != null,
  }));
  const existingById = new Map(existingEventRows.map((e) => [e.id, e]));

  let created = 0;
  let updated = 0;
  let queuedForReview = 0;
  let unpublished = 0;
  const errors: string[] = [];
  // Collected as rows are inserted, then notified in one bounded-concurrency
  // batch after the loop finishes — never awaited per-candidate, so N new
  // pending rows never become N sequential email round-trips inside the
  // per-candidate DB write path (see notifyDiscoveryQueueInsertBatch).
  const newlyQueuedItems: DiscoveryQueueNotificationItem[] = [];
  // Venue-provided artist SoundCloud links, per event this run matched or
  // created (only adapters that report soundcloudLinkReport — Culture Box).
  // Reconciled once after the loop, see reconcileSourceSoundcloudLinks.
  const soundcloudObservations = new Map<string, SoundcloudLinkReport>();
  // Profile links other sources write next to a lineup name in their own
  // text ("Kromagon: soundcloud.com/aragon"), stored in the same table after
  // the loop (src/lib/soundcloudEvidence/syncLinks.ts). Never replaces a
  // structured report, never deletes.
  const inlineSoundcloud: InlineObservation[] = [];
  // This run's lineups, for the bounded Discogs -> SoundCloud lookups after the loop.
  const syncedLineups: { title: string; artists: string[] }[] = [];

  for (const raw of candidates) {
    try {
      // The URL this source's own source_event_links row holds — the
      // official URL by default, or the source's own page for a source that
      // may never be the Official Event URL (HvadErPå, see
      // RawCandidateEvent.sourceLinkUrl / src/lib/officialUrlPolicy.ts).
      const sourceLinkUrl = raw.sourceLinkUrl ?? raw.officialEventUrl;
      let linkedEventId = sourceLinkUrl ? (linkedByUrl.get(sourceLinkUrl) ?? null) : null;
      let uncertainEditionOf: (typeof existingEventRows)[number] | null = null;
      let dedupEvents = existingForDedup;
      if (reusesUrls && sourceLinkUrl) {
        const linkedEvents = [...new Set(links.filter((l) => l.sourceUrl === sourceLinkUrl).map((l) => l.eventId))]
          .map((id) => existingById.get(id))
          .filter((e) => e !== undefined);
        const edition = matchEdition(raw, linkedEvents, (e) => e, seenAt);
        // An admin who merged this very night into an event has already
        // answered the question, whatever date that event still carries.
        const mergedRow = edition.same
          ? null
          : mergedDiscovery.find(
              (row) => row.sourceUrl === sourceLinkUrl && isSameNight(row.probableStart, raw.startDatetime),
            );
        linkedEventId = edition.same?.id ?? mergedRow?.suspectedDuplicateOfEventId ?? null;
        // Settled by that merge, but a held event never takes another date.
        const mergedInto = mergedRow && linkedEventId ? existingById.get(linkedEventId) : undefined;
        if (mergedInto && !isSameNight(mergedInto.startDatetime, raw.startDatetime) && isHeld(mergedInto, seenAt)) continue;
        if (!linkedEventId) {
          uncertainEditionOf = edition.uncertain;
          // The moved-event check would otherwise attach the candidate to an
          // earlier edition again when both carry the same generic link.
          const otherEditions = new Set(linkedEvents.map((e) => e.id));
          dedupEvents = existingForDedup.filter((e) => !otherEditions.has(e.id));
        }
      }

      let result = runIngestionPipeline(raw, { venues, existingEvents: dedupEvents, trustedElectronicSource });
      if (uncertainEditionOf) {
        result = flagUncertainEdition(result, {
          id: uncertainEditionOf.id,
          adminUnpublished: uncertainEditionOf.adminUnpublishReason != null,
        });
      }

      // Genre enrichment (Discogs; follow-up review — weak-evidence
      // enrichment). Runs when EITHER: (a) the deterministic classifier
      // left genre fully unresolved, or (b) genre only resolved to the
      // generic category floor (electronic-other) and this run's
      // event-specific relevance is "weak" — a broad venue/platform tag
      // with no corroboration. Never runs when relevance is already
      // "strong"/"none" or genre is already a specific subgenre — nothing
      // for Discogs to usefully corroborate there. See
      // pipeline.ts::applyEnrichedGenre for exactly how each case is
      // applied (conservatively — Discogs can only strengthen a weak
      // verdict toward auto-publish, never weaken one, and a failed/
      // not-found/ambiguous lookup contributes nothing rather than being
      // used against the event — see genreEnrichment.ts). A Discogs
      // failure/timeout/rate-limit here is swallowed by enrichEventGenre's
      // own per-artist try/catch and simply leaves `result` exactly as the
      // deterministic classifier produced it.
      // Mirrors pipeline.ts's own relevanceText construction — see
      // RawCandidateEvent.relevanceText's doc comment for why this must
      // never fall back to raw.description alone.
      const relevanceText = `${raw.title} ${raw.relevanceText ?? raw.description ?? ""}`;
      // Never spend a Discogs lookup on a candidate the pipeline already
      // settled: "auto_publish" (including via a trusted-electronic
      // source's own relevance, which enrichment must never second-guess
      // back down) has nothing left to strengthen, and "negative_relevance"
      // is already a genuine evidence-based rejection (data-quality
      // Workstream, Billetto queue audit) — resurrecting it via enrichment
      // would waste a call on something already correctly discarded.
      const needsEnrichment =
        result.decision !== "auto_publish" &&
        result.holdReason !== "negative_relevance" &&
        (result.genre === null || (result.genre === GENERIC_ELECTRONIC_GENRE && result.relevance === "weak"));
      // Set when this run's genre came from Discogs via artist names guessed
      // from the title (RawCandidateEvent.artistsGuessedFromTitle): it may
      // suggest a genre for a Discovery Queue row, never change an existing
      // event's genre (buildSyncPatch).
      let genreFromTitleGuessedArtists = false;
      if (needsEnrichment) {
        const enrichment = await enrichEventGenre(raw.artists);
        if (enrichment.genre && enrichment.genreConfidence) {
          genreFromTitleGuessedArtists = raw.artistsGuessedFromTitle === true;
          result = applyEnrichedGenre(
            result,
            enrichment.genre,
            enrichment.genreConfidence,
            relevanceText,
            raw.residentAdvisorUrl != null,
          );
          // Enrichment recomputes the decision without the raw record, so the
          // Billetto long-duration downgrade (pipeline.ts) is applied again.
          result = { ...result, decision: billettoLongDurationDecision(raw, result.decision) };
        }
      }

      const match = findSyncMatch(linkedEventId, result.duplicateOfEventId, result.duplicateConfidence);
      // Pylonen DQ identity stabilization, 2026-09-13: a source can declare
      // its own sourceUrl a stable per-candidate identity in its own right
      // (RawCandidateEvent.stableSourceUrl) specifically because it may gain
      // a real officialEventUrl for the SAME candidate on a later sync — the
      // default formula below would otherwise re-key that candidate's
      // dedupKey out from under an already-pending row the moment that URL
      // appears, orphaning it and spawning a duplicate. Every other adapter
      // leaves stableSourceUrl unset and gets the exact prior behavior. This
      // can never affect `linkedEventId` above (already computed, and always
      // reads raw.officialEventUrl directly) — matching against an
      // already-published event is untouched for every source.
      const dedupKey = raw.stableSourceUrl ? raw.sourceUrl : (raw.officialEventUrl ?? raw.sourceUrl);

      // For a source that reuses URLs, only the rows for THIS edition count:
      // an earlier edition that was ignored, or is still pending, never holds
      // a later one back.
      let pendingByUrl = allPendingRows.ownPendingByUrl;
      let otherOwnerPendingUrls = allPendingRows.otherOwnerPendingUrls;
      let ignoredByUrl = allIgnoredUrls;
      if (reusesUrls) {
        const sameEditionRow = (rows: DiscoveryRow[]) =>
          matchEdition(raw, rows.filter((row) => row.sourceUrl === dedupKey), queuedEdition, seenAt).same;
        const ownPending = sameEditionRow(pendingDiscovery.filter((row) => row.sourceId === sourceId));
        pendingByUrl = new Map(ownPending ? [[dedupKey, ownPending]] : []);
        otherOwnerPendingUrls = new Set(
          sameEditionRow(pendingDiscovery.filter((row) => row.sourceId !== sourceId)) ? [dedupKey] : [],
        );
        ignoredByUrl = new Set(sameEditionRow(ignoredDiscovery) ? [dedupKey] : []);
      }

      if (match) {
        const existing = existingById.get(match.eventId);
        if (!existing) continue; // stale link/dedup pointer — skip rather than guess
        if (raw.soundcloudLinkReport) soundcloudObservations.set(existing.id, raw.soundcloudLinkReport);
        {
          // The lineup this event keeps after this sync: an admin-protected
          // lineup as it is, otherwise the source's own (when it has one).
          const lineup =
            existing.overriddenFields.includes("artists") || raw.artistsGuessedFromTitle || result.normalizedArtists.length === 0
              ? existing.artists
              : result.normalizedArtists;
          // The stored description is the source's text only while no admin
          // has edited it; an edited one is admin text, never source evidence.
          const storedSourceText = existing.overriddenFields.includes("description") ? null : existing.description;
          const records = inlineSoundcloudEvidenceForSync(raw, lineup, existing.id, [storedSourceText]);
          if (records.length > 0) inlineSoundcloud.push({ eventId: existing.id, records });
          syncedLineups.push({ title: existing.title, artists: [...lineup] });
        }
        const target: SyncTargetEvent = {
          id: existing.id,
          title: existing.title,
          description: existing.description,
          artists: existing.artists,
          venueId: existing.venueId,
          subVenue: existing.subVenue,
          startDatetime: existing.startDatetime,
          endDatetime: existing.endDatetime,
          officialEventUrl: existing.officialEventUrl,
          ticketUrl: existing.ticketUrl,
          facebookUrl: existing.facebookUrl,
          residentAdvisorUrl: existing.residentAdvisorUrl,
          imageUrl: existing.imageUrl,
          primaryGenre: existing.primaryGenre,
          subgenres: existing.subgenres,
          canonicalSourceId: existing.canonicalSourceId,
          overriddenFields: existing.overriddenFields,
          soldOut: existing.soldOut,
          cancelled: existing.cancelled,
          postponed: existing.postponed,
        };
        const { patch } = buildSyncPatch(
          raw,
          {
            resolvedVenueId: result.resolvedVenueId,
            resolvedSubVenue: result.resolvedSubVenue,
            normalizedArtists: result.normalizedArtists,
            genre: result.genre,
            genreConfidence: result.genreConfidence,
            genreFromTitleGuessedArtists,
          },
          target,
        );
        if (Object.keys(patch).length > 0) {
          await applySourceSyncPatch(match.eventId, sourceId, patch);
        }
        // A Danish description this source does not publish is kept for
        // admin/QA in the change log only (src/lib/withheldDescriptions.ts).
        if (raw.withheldDescription) {
          await recordWithheldDescription(match.eventId, sourceId, raw.withheldDescription, existing.description);
        }

        // Existing-published-event safety (data-quality Workstream A
        // follow-up — existing published events that now resolve to HOLD):
        // this run's fresh classification is the only thing computed from
        // this exact sync's actual fetch of this source, for this exact
        // candidate, after parsing/classification completed successfully
        // (a fetch failure or zero-events anomaly already returned above,
        // before this loop) — so decidePublishedEventSyncAction's
        // preconditions ("fresh candidate from its registered source",
        // "after successful classification") hold structurally here.
        const syncAction = decidePublishedEventSyncAction(
          { published: existing.published, manualOverride: existing.manualOverride },
          { decision: result.decision, holdReason: result.holdReason },
        );
        // Tracks this event's published state as this run's own writes so
        // far actually leave it — never re-read from the DB mid-loop — so
        // the cancellation check immediately below never fires a redundant
        // second unpublish on top of the negative-relevance one just above
        // (both read the SAME pre-sync `existing` snapshot otherwise).
        let currentlyPublished = existing.published;
        if (syncAction === "unpublish") {
          await applySyncHoldUnpublish(
            match.eventId,
            sourceId,
            "Automated sync: fresh classification is HOLD on negative-relevance evidence (data-quality Workstream A — existing-published-event safety net). Row preserved, not deleted; provenance untouched.",
          );
          unpublished++;
          currentlyPublished = false;
        }

        // Publication rule (2026-11-28): no Tickets and no Event link after
        // this sync's patch -> unpublished, to be reviewed under Needs review.
        // See src/lib/sync.ts::shouldUnpublishForMissingLink.
        const afterPatch = { ...existing, ...patch };
        if (
          shouldUnpublishForMissingLink(
            { published: currentlyPublished, manualOverride: existing.manualOverride },
            hasPublicEventLink(afterPatch),
          )
        ) {
          await applySyncHoldUnpublish(
            match.eventId,
            sourceId,
            "Automated sync: no Tickets or Event link (publication rule) — listed under Needs review until a link is added. Row preserved, not deleted; provenance untouched.",
          );
          unpublished++;
          currentlyPublished = false;
        }

        // Source-driven cancellation safety (2026-09-07) — see
        // src/lib/sync.ts::decideSourceCancellationSyncAction for the full
        // safety rules this enforces (trusted-only, admin-override-always-
        // wins, same-source-only reversal). Independent of the negative-
        // relevance check above: a different signal (raw.cancelledHint, not
        // result.decision/holdReason), gated on this source's own
        // cancellationPolicy, never on sourceAutoPublishAllowed.
        const cancellationAction = decideSourceCancellationSyncAction(
          {
            published: currentlyPublished,
            overriddenFields: existing.overriddenFields,
            adminUnpublishReason: existing.adminUnpublishReason,
            sourceCancelledBySourceId: existing.sourceCancelledBySourceId,
          },
          { cancelledHint: raw.cancelledHint ?? null, sourceId, cancellationPolicy: sourceCancellationPolicy },
        );
        if (cancellationAction === "unpublish") {
          await applySourceCancellationUnpublish(match.eventId, sourceId, raw.cancellationEvidence ?? null);
          unpublished++;
        } else if (cancellationAction === "restore") {
          await applySourceCancellationRestore(match.eventId, sourceId);
        }

        if (sourceLinkUrl) {
          // A high-confidence-duplicate/moved-event match (findSyncMatch's
          // "high-confidence-duplicate" kind — including the moved-event
          // check in src/lib/adapters/pipeline.ts, Workstream C) can attach
          // an event whose STORED official link is a different URL than the
          // one this candidate carries (e.g. a first-party source
          // republished a moved show under a new URL). recordSourceLink is
          // insert-only (onConflictDoNothing on the (event, source, role)
          // key), so it would silently leave the stale URL in place once a
          // row already exists — the next sync would then fail to find this
          // event via linkedByUrl and redo the same match every cycle
          // instead of converging. Update the existing row's URL in place
          // when one already exists for this (event, source, role); only
          // insert when this source has genuinely never linked this event
          // before.
          const existingOfficialLink = links.find((l) => l.eventId === match.eventId && l.role === "official");
          if (existingOfficialLink) {
            if (existingOfficialLink.sourceUrl !== sourceLinkUrl) {
              await updateSourceLinkUrl(match.eventId, sourceId, "official", sourceLinkUrl);
            }
          } else {
            await recordSourceLink(match.eventId, sourceId, sourceLinkUrl, "official");
          }
        }
        // A pending discovery_queue row for this exact candidate can outlive
        // the sync that first created its matching event — e.g. it was
        // orphaned by an auto_publish that predates the fix below, or (in
        // principle) any other path that created the event without going
        // through this loop. Any time a sync confirms the event for this
        // dedupKey already exists, a still-pending row for that same
        // dedupKey is stale by definition and must be resolved, not just at
        // the moment of creation — reusing the exact same resolution the
        // auto_publish branch below already performs.
        const matchedPendingRowId = findPendingRowToResolve(dedupKey, pendingByUrl);
        if (matchedPendingRowId) {
          await resolveDiscoveryItemAsPublished(matchedPendingRowId);
        }
        updated++;
        continue;
      }

      // A candidate the source already reports as cancelled must never be
      // auto-published as a brand-new event (event lifecycle/status
      // handling, 2026-08-28, Section 2) — cancelledHint plays no part in
      // `result.decision` above (genre/venue/date completeness alone decide
      // that, exactly as before), so this is a deliberate, explicit guard,
      // not a cancellation-driven bypass: it only ever routes a candidate
      // AWAY from auto-publish, never toward it. Falls through to the same
      // review_queue/hold handling below as any other non-auto-publish
      // candidate — never a cancellation-specific path. An EXISTING
      // canonical event this candidate matches (the `if (match)` branch
      // above) is unaffected and still correctly updates to cancelled via
      // buildSyncPatch.
      // Discovery Queue cancellation visibility (source-driven cancellation
      // safety, 2026-09-07, Section 10): a not-yet-existing candidate this
      // source's own cancellationPolicy trusts at all (review or trusted —
      // never "none", which has no real signal to trust) is surfaced with
      // holdReason "source_cancelled" instead of computeDecision's own
      // holdReason — see that HoldReason member's own doc comment for why
      // this is a deliberate override applied here, never inside the
      // classifier itself. Reuses the SAME existingPending/
      // buildDiscoveryQueueClassificationPatch self-heal path below as every
      // other holdReason value (that function now treats "source_cancelled"
      // as authoritative regardless of genre resolution — see its own doc
      // comment), so it clears once a LATER sync both stops reporting
      // cancelledHint:true AND reaches a fresh authoritative classification
      // — deliberately NOT merely once the signal stops appearing (Section
      // 6's explicit "never infer reinstatement from disappearance" rule,
      // applied here the same conservative way "incomplete_data"/
      // "low_confidence" already never clear an existing authoritative
      // classification).
      const effectiveHoldReason: HoldReason =
        sourceCancellationPolicy !== "none" && raw.cancelledHint === true ? "source_cancelled" : result.holdReason;

      // Selective auto-publish (HvadErPå, 2026-11-13) — see
      // isSelectiveAutoPublishCandidate's own doc comment. Never applies to
      // a candidate an admin already ignored, or one another owner already
      // has pending, so no existing safety check is bypassed.
      const selectiveAutoPublish =
        isSelectiveAutoPublishCandidate(sourceId, result) &&
        !isIgnoredCandidate(dedupKey, ignoredByUrl) &&
        !otherOwnerPendingUrls.has(dedupKey);

      // Publication rule (2026-11-28): a candidate with neither a Tickets
      // nor an Event link is never auto-published; it falls through to the
      // Discovery Queue below and is reviewed there.
      const candidateHasPublicLink = hasPublicEventLink({
        officialEventUrl: raw.officialEventUrl,
        ticketUrl: raw.ticketUrl,
        facebookUrl: raw.facebookUrl ?? null,
        residentAdvisorUrl: raw.residentAdvisorUrl,
        otherSourceUrls: [],
        canonicalSourceId: sourceId,
        overriddenFields: [],
      });

      if (
        ((result.decision === "auto_publish" && sourceAutoPublishAllowed) || selectiveAutoPublish) &&
        candidateHasPublicLink &&
        result.resolvedVenueId &&
        raw.startDatetime &&
        raw.cancelledHint !== true
      ) {
        const eventId = `e-${randomUUID().slice(0, 8)}`;
        const slug = eventSlugWithId(raw.title, eventId);
        await createEvent(
          {
            id: eventId,
            title: raw.title,
            slug,
            description: raw.description,
            artists: result.normalizedArtists,
            startDatetime: new Date(raw.startDatetime),
            endDatetime: raw.endDatetime ? new Date(raw.endDatetime) : null,
            venueId: result.resolvedVenueId,
            subVenue: result.resolvedSubVenue,
            primaryGenre: result.genre ?? "electronic-other",
            // Must stay in lockstep with primaryGenre's own fallback —
            // displayGenres() (the only thing the public page renders) reads
            // subgenres, never primaryGenre directly, so an empty array here
            // for a genuinely-unresolved genre made the "Other" badge vanish
            // entirely instead of showing (QA audit, 2026-08-29).
            subgenres: result.genre ? [result.genre] : ["electronic-other"],
            genreConfidence: result.genreConfidence,
            officialEventUrl: raw.officialEventUrl,
            ticketUrl: raw.ticketUrl,
            facebookUrl: raw.facebookUrl,
            residentAdvisorUrl: raw.residentAdvisorUrl,
            imageUrl: raw.imageUrl,
            priceFrom: raw.priceFrom,
            currency: raw.priceFrom != null ? "DKK" : null,
            soldOut: raw.soldOutHint ?? false,
            cancelled: raw.cancelledHint ?? false,
            published: true,
            confidence: result.genreConfidence,
            canonicalSourceId: sourceId,
            // This source's own link (provenance + later sync matching) —
            // the HvadErPå page even when officialEventUrl is empty.
            provenanceUrl: sourceLinkUrl,
          },
          sourceId,
        );
        created++;
        // Selective path only: make the new event visible to dedup for the
        // rest of this run, so a second listing of the same night in the
        // same fetch can never also be auto-published.
        if (selectiveAutoPublish) {
          existingForDedup.push({
            id: eventId,
            title: raw.title,
            artists: result.normalizedArtists,
            venueId: result.resolvedVenueId,
            subVenue: result.resolvedSubVenue,
            startDatetime: raw.startDatetime,
            sourceId,
            officialEventUrl: raw.officialEventUrl,
            ticketUrl: raw.ticketUrl,
            residentAdvisorUrl: raw.residentAdvisorUrl,
            adminUnpublished: false,
          });
        }
        if (raw.soundcloudLinkReport) soundcloudObservations.set(eventId, raw.soundcloudLinkReport);
        {
          const records = inlineSoundcloudEvidenceForSync(raw, result.normalizedArtists, eventId);
          if (records.length > 0) inlineSoundcloud.push({ eventId, records });
          syncedLineups.push({ title: raw.title, artists: [...result.normalizedArtists] });
        }
        if (raw.withheldDescription) {
          await recordWithheldDescription(eventId, sourceId, raw.withheldDescription, raw.description);
        }

        // A candidate that already had a pending discovery_queue row from an
        // earlier, lower-confidence sync (see src/lib/sync.ts's
        // buildDiscoveryQueueClassificationPatch doc) must never be left
        // behind once this sync's evidence clears the auto-publish bar —
        // an admin reviewing the queue must never see a "needs review" row
        // for a night that's already live. Resolved the same way an
        // admin-initiated publish already does (status "published"), never
        // deleted (preserves the audit trail), and only ever the one row
        // keyed to this exact candidate's own dedupKey.
        const pendingRowId = findPendingRowToResolve(dedupKey, pendingByUrl);
        if (pendingRowId) {
          await resolveDiscoveryItemAsPublished(pendingRowId);
        }
        continue;
      }

      // review_queue or hold — but don't re-queue a duplicate row on every
      // sync cycle for a candidate that's already awaiting an admin decision.
      // Instead, let the classification-only patch (never identity/status)
      // refresh the existing row if this run's genre resolution improved on
      // what's stored — see buildDiscoveryQueueClassificationPatch.
      const existingPending = pendingByUrl.get(dedupKey);
      if (existingPending) {
        const classificationPatch = buildDiscoveryQueueClassificationPatch(
          {
            genre: result.genre,
            genreConfidence: result.genreConfidence,
            decision: result.decision,
            // Generalized discovery-queue genre self-heal, 2026-09-06 — lets
            // buildDiscoveryQueueClassificationPatch tell an authoritative
            // null genre (holdReason "no_genre_evidence") apart from an
            // unreliable one, straight from the same pipeline result every
            // other field here already comes from. effectiveHoldReason (not
            // result.holdReason directly) so a trusted/review source's
            // explicit cancellation keeps surfacing here on every refresh —
            // see this signal's own computation above.
            holdReason: effectiveHoldReason,
            sourceAutoPublishAllowed,
            resolvedVenueId: result.resolvedVenueId,
            resolvedSubVenue: result.resolvedSubVenue,
            duplicateOfEventId: result.duplicateOfEventId,
            duplicateConfidence: result.duplicateConfidence,
            venueResolvedDecision: result.venueResolvedCounterfactual?.decision ?? null,
            venueResolvedHoldReason: result.venueResolvedCounterfactual?.holdReason ?? null,
            // KultuNaut link-role integrity self-heal, 2026-09-08 — see
            // buildDiscoveryQueueClassificationPatch's own doc comment. This
            // run's own re-parse of the exact same page, straight from the
            // adapter (already same-host-filtered by isSameHost).
            ticketUrl: raw.ticketUrl,
            // Pylonen DQ identity stabilization, 2026-09-13 — see
            // buildDiscoveryQueueClassificationPatch's own OFFICIAL-EVENT-URL
            // ENRICHMENT doc comment. This run's own fresh extraction,
            // straight from the adapter, independent of dedupKey.
            officialEventUrl: raw.officialEventUrl,
            // RA link integrity, 2026-10-17 — see the RA-REFERENCE FILL in
            // buildDiscoveryQueueClassificationPatch.
            residentAdvisorUrl: raw.residentAdvisorUrl,
            // Description fill, 2026-10-23 — see the DESCRIPTION FILL in
            // buildDiscoveryQueueClassificationPatch.
            description: raw.description,
          },
          {
            status: existingPending.status,
            predictedGenre: existingPending.predictedGenre as GenreSlug | null,
            genreConfidence: existingPending.genreConfidence as ConfidenceLevel,
            overriddenFields: existingPending.overriddenFields,
            overallConfidence: existingPending.overallConfidence as ConfidenceLevel,
            missingFields: existingPending.missingFields,
            probableSubVenue: existingPending.probableSubVenue,
            suspectedDuplicateOfEventId: existingPending.suspectedDuplicateOfEventId,
            venueResolvedDecision: existingPending.venueResolvedDecision as PublishDecision | null,
            venueResolvedHoldReason: existingPending.venueResolvedHoldReason as HoldReason,
            holdReason: existingPending.holdReason as HoldReason,
            probableTicketUrl: existingPending.probableTicketUrl,
            probableOfficialEventUrl: existingPending.probableOfficialEventUrl,
            probableResidentAdvisorUrl: existingPending.probableResidentAdvisorUrl,
            description: existingPending.description,
          },
        );
        // lastSeenAt is unconditional — this candidate's own sourceUrl was
        // matched in THIS sync's fetch, independent of whether its
        // classification also changed (unknown-venue visibility work
        // package, 2026-08-31). This is what lets a still-blocked candidate
        // be told apart from one the source has since stopped returning.
        await applyDiscoveryClassificationUpdate(existingPending.id, { ...classificationPatch, lastSeenAt: seenAt });
        continue;
      }

      // Billetto Discovery Queue noise (data-quality Workstream, 2026-08-24):
      // a genuine evidence-based rejection (see pipeline.ts's computeDecision
      // and HoldReason's own doc comment) for a candidate that has never been
      // queued before — never create a row for it at all. Deliberately only
      // reachable here, AFTER the existingPending check above: a row already
      // sitting in the queue from before this fix existed is left exactly as
      // it is (its classification may still refresh via the branch above,
      // but its status/existence is never touched) — this only changes
      // routing for brand-new candidates on the next sync, never a bulk
      // cleanup of history.
      if (result.decision === "hold" && result.holdReason === "negative_relevance") {
        continue;
      }

      // Ignore persistence (2026-09-11) — see isIgnoredCandidate's own doc
      // comment (src/lib/sync.ts) for the full root cause and identity
      // reasoning. An admin already explicitly dismissed this exact same
      // dedupKey; never spawn a brand-new "pending" row for it just because
      // this sync re-fetched the same page. Deliberately placed here, after
      // the match/auto_publish branches above (both unaffected by this
      // check) and after the negative_relevance skip (same "never create a
      // row" shape) — the only thing this ever prevents is this insert.
      if (isIgnoredCandidate(dedupKey, ignoredByUrl)) {
        continue;
      }

      // Another owner (a different source, or an admin "Add event from URL"
      // row) already has this exact URL pending review — never queue a
      // second row for it, and never touch that row either (cross-source
      // queue collision fix, 2026-10-10; this preserves the pre-fix
      // no-duplicate behavior without the old silent cross-owner refresh).
      if (otherOwnerPendingUrls.has(dedupKey)) {
        continue;
      }

      const queueId = `dq-${randomUUID().slice(0, 8)}`;
      const inserted = await insertDiscoveryItem({
        id: queueId,
        probableTitle: raw.title || "(untitled)",
        // Discovery description persistence fix: the adapter's own
        // extraction already reaches this point (relevanceText above reads
        // the same raw.description), but this insert previously omitted it
        // entirely — review-queue rows got a hardcoded-null description
        // forever, unlike the auto_publish branch's createEvent call, which
        // has always passed raw.description through. Insert-time only: a
        // later re-sync of an already-pending row never touches description
        // (see DiscoveryQueueClassificationPatch in src/lib/sync.ts, which
        // has no description field), so this can never overwrite an admin's
        // own edit to this field.
        // The venue's practical boilerplate alone (tickets, doors, seating)
        // is not stored as a description — see usableDiscoveryDescription.
        description: usableDiscoveryDescription(raw.description),
        probableStart: raw.startDatetime ? new Date(raw.startDatetime) : null,
        // Carried straight from the adapter's own extraction — real data
        // honestly found this run must never be silently dropped just
        // because the candidate landed in review instead of auto-publish
        // (admin/manual-event work package, 2026-08-24).
        probableEnd: raw.endDatetime ? new Date(raw.endDatetime) : null,
        probableTicketUrl: raw.ticketUrl,
        // RA link integrity, 2026-10-17: the adapter's RA reference (e.g.
        // HvadErPå's offers.url) was dropped here, so a reviewer never saw it
        // and publishDiscoveryItem had nothing to carry over. It stays a
        // reference only. publishDiscoveryItem copies it to
        // residentAdvisorUrl, never ticketUrl, and links.ts never shows a
        // bare RA reference as a CTA.
        probableResidentAdvisorUrl: raw.residentAdvisorUrl,
        // Pylonen DQ identity stabilization, 2026-09-13 — for a source with
        // stableSourceUrl set, sourceUrl (== dedupKey, just below) is the
        // row's identity, not a real officialEventUrl for display; this is
        // what lets the "Official Event" link still show the genuine
        // first-party URL from the very first sync it's seen, same as any
        // other source's officialEventUrl. Every other adapter's
        // officialEventUrl either equals dedupKey already or is null here.
        probableOfficialEventUrl: raw.officialEventUrl,
        probableFree: raw.priceFrom === 0,
        probableVenueName: raw.venueName,
        probableSubVenue: result.resolvedSubVenue,
        sourceName: sourceDisplayName,
        sourceUrl: dedupKey,
        sourceId,
        detectedLineup: result.normalizedArtists,
        predictedGenre: result.genre,
        // Discovery secondary-genre V1 (2026-10-08) — an admin-reviewable
        // suggestion only, insert-time only: a brand-new row is the only
        // place this is ever set. Resyncing an already-pending row
        // (buildDiscoveryQueueClassificationPatch below) never touches this
        // field, so an admin's own manual secondary-genre pick — or simply
        // having left it blank — can never be overwritten by a later sync.
        predictedSecondaryGenre: result.secondaryGenreSuggestion,
        genreConfidence: result.genreConfidence,
        suspectedDuplicateOfEventId: result.duplicateOfEventId,
        missingFields: result.missingFields,
        // A candidate the pipeline itself would have auto-published, held
        // back only by this source's own autoPublish:false registration
        // (see sourceAutoPublishAllowed above), is real auto-publish-quality
        // evidence — surfaced as "high" confidence so it sorts to the top of
        // a discovery-only source's review queue, distinct from a genuine
        // "review_queue" decision (real but incomplete evidence, "medium")
        // or a "hold" (weakest evidence, "low").
        overallConfidence:
          result.decision === "auto_publish" && !sourceAutoPublishAllowed
            ? "high"
            : result.decision === "review_queue"
              ? "medium"
              : "low",
        lastSeenAt: seenAt,
        venueResolvedDecision: result.venueResolvedCounterfactual?.decision ?? null,
        venueResolvedHoldReason: result.venueResolvedCounterfactual?.holdReason ?? null,
        holdReason: effectiveHoldReason,
      });
      newlyQueuedItems.push(inserted);
      queuedForReview++;
    } catch (err) {
      // Drizzle wraps the real driver/Postgres error in `.cause` and puts
      // only a generic "Failed query: ...\nparams: ..." in `.message` —
      // without surfacing `.cause` too, every DB-level failure here looks
      // identical regardless of actual reason (constraint violation, bad
      // value, connection issue, etc.), which makes this list undiagnosable
      // from the sync summary alone.
      const cause = err instanceof Error && err.cause instanceof Error ? ` (cause: ${err.cause.message})` : "";
      errors.push(`${raw.title || "(untitled)"}: ${err instanceof Error ? err.message : String(err)}${cause}`);
    }
  }

  for (const [eventId, report] of inlineReportsForSync(inlineSoundcloud)) {
    if (!soundcloudObservations.has(eventId)) soundcloudObservations.set(eventId, report);
  }

  // Never fails the sync: a link write problem leaves the stored links as
  // they were, and the next run plans the same changes again.
  if (soundcloudObservations.size > 0) {
    try {
      const plan = await reconcileSourceSoundcloudLinks(sourceId, soundcloudObservations);
      if (plan.suppressedDeletes > 0) {
        console.error(`[sync] "${sourceId}" kept ${plan.suppressedDeletes} stored SoundCloud link(s) whose absence wasn't reliably documented this run`);
      }
    } catch (err) {
      console.error(`[sync] "${sourceId}" SoundCloud link update failed`, err instanceof Error ? err.message : err);
    }
  }

  // Discogs as a supplementary SoundCloud source (2026-11-07): at most two
  // artists per run that actually need Discogs, cache-first; never fails the
  // sync. See src/db/discogsSoundcloud.ts.
  try {
    const linkedNames = new Set([...soundcloudObservations.values()].flatMap((r) => r.links.map((l) => l.name)));
    const candidates = discogsLookupCandidates(syncedLineups, linkedNames);
    if (candidates.length > 0) {
      const summary = await resolveDiscogsSoundcloud(candidates, 2);
      if (summary.lookedUp > 0) console.log(`[sync] "${sourceId}" Discogs SoundCloud lookups: ${JSON.stringify(summary)}`);
    }
  } catch (err) {
    console.error(`[sync] "${sourceId}" Discogs SoundCloud lookups failed`, err instanceof Error ? err.message : err);
  }

  // Fires only after every DB write above has finished — bounded-concurrency
  // batch, not per-candidate — and is wrapped defensively so an unexpected
  // failure here can never turn a successful sync into a failed one; the
  // notification layer's own internals already never throw (see
  // notifyDiscoveryQueueInsertBatch), this is belt-and-suspenders.
  try {
    await notifyDiscoveryQueueInsertBatch(newlyQueuedItems);
  } catch (err) {
    console.error(`[sync] "${sourceId}" discovery queue notification batch failed`, err instanceof Error ? err.message : err);
  }

  const writeSummary = summarizeWriteErrors(errors, candidates.length);
  if (writeSummary.outcome === "partial_failure") {
    console.error(`[sync] "${sourceId}" partial write failure: ${writeSummary.lastErrorMessage}`);
    await touchSourceSyncStats(sourceId, {
      success: true,
      eventsFound: candidates.length,
      eventsUpdated: updated,
      error: [incompleteFetchMessage, writeSummary.lastErrorMessage].filter(Boolean).join(" | "),
      complete: fetchComplete,
      completeSyncAt: seenAt,
    });
    return { sourceId, outcome: "partial_failure", candidatesFound: candidates.length, created, updated, queuedForReview, unpublished, errors };
  }

  if (incompleteFetchMessage) console.error(`[sync] "${sourceId}" ${incompleteFetchMessage}`);
  await touchSourceSyncStats(sourceId, {
    success: true,
    eventsFound: candidates.length,
    eventsUpdated: updated,
    error: incompleteFetchMessage,
    complete: fetchComplete,
    completeSyncAt: seenAt,
  });
  return {
    sourceId,
    outcome: "ok",
    candidatesFound: candidates.length,
    created,
    updated,
    queuedForReview,
    unpublished,
    errors: incompleteFetchMessage ? [incompleteFetchMessage] : errors,
  };
}

/** "Incomplete fetch: 2 page(s) could not be read — MODULE programme not read: …; …" (first 3 reasons). */
function describeIncompleteFetch(problems: string[]): string {
  if (problems.length === 0) return "Incomplete fetch: some source pages could not be read this run.";
  const shown = problems.slice(0, 3).join("; ");
  const more = problems.length > 3 ? ` (+${problems.length - 3} more)` : "";
  return `Incomplete fetch: ${problems.length} page(s) could not be read — ${shown}${more}`;
}
