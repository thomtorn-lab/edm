import { and, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "./client";
import { artistYoutubePreviewCache } from "./schema";
import { drizzleCacheStore } from "./youtubePreview";
import {
  cachedVideoMeetsContentRules,
  isRejectedVideo,
  MATCH_RULE,
  rematchFromStoredSearch,
  reverifiedEntry,
  RULES_VERSION,
  storedCandidatesToConfirm,
  type YoutubePreviewClient,
} from "@/lib/enrichment/youtubePreviewMatching";
import type { PerformanceFormat } from "@/lib/enrichment/youtubeVideoRanking";
import * as youtubeClient from "@/lib/enrichment/youtubeClient";

/**
 * Judges stored lookups again when the matching rules have changed (PR 2A,
 * extended in PR 2B), with videos.list only — never search.list:
 *   - a "no suitable video" answer, or a match that is not the preferred one:
 *     the candidates YouTube returned last time are tried against today's
 *     rules, and the preferred one that passes is used;
 *   - a match that no longer passes and has no stored replacement is dropped
 *     and searched again in the same run.
 *
 * Each lookup is judged once per RULES_VERSION. Stored candidates only exist
 * while the search record does (deleted after 29 days under YouTube's 30-day
 * rule); an older negative answer simply waits for its ordinary new search.
 *
 * Writes only automatic matches. Never touches a blocked or hand-picked row or an approved video,
 * never chooses a video an editor has rejected for the artist, and the caller
 * leaves out events with a manual choice.
 */

const c = artistYoutubePreviewCache;
const CONSECUTIVE_FAILURE_LIMIT = 3;
/** Lookups read and confirmed together, so videos.list is asked for many artists at once. */
const BATCH = 20;

export interface YoutubeRecheckReport {
  artists: number;
  /** Got a video, or a better one. */
  found: number;
  /** Lost a video that no longer passes. */
  dropped: number;
  errors: string[];
}

export interface YoutubeRecheckOptions {
  /** The format an upcoming event announces, by artist key. */
  formats?: ReadonlyMap<string, PerformanceFormat>;
  keepGoing?: () => boolean;
  client?: Pick<YoutubePreviewClient, "getVideoDetails">;
}

const evidenceIsObject = sql`jsonb_typeof(${c.evidence}) = 'object'`;

export async function recheckStoredYoutubeSearches(
  artistKeys: readonly string[],
  now: Date = new Date(),
  /** Called right before an artist's video changes, so the caller can record what its pages show. */
  beforeChange: (artistKey: string) => Promise<void> = async () => {},
  { formats = new Map(), keepGoing = () => true, client = youtubeClient }: YoutubeRecheckOptions = {},
): Promise<YoutubeRecheckReport> {
  const report: YoutubeRecheckReport = { artists: 0, found: 0, dropped: 0, errors: [] };
  const keys = [...new Set(artistKeys)].filter(Boolean);
  if (keys.length === 0) return report;

  // The search record itself is large, so it is read only for the rows that need judging.
  const due = await db
    .select({ key: c.artistNameNormalized })
    .from(c)
    .where(
      and(
        inArray(c.artistNameNormalized, keys),
        eq(c.manualBlock, false),
        evidenceIsObject,
        or(and(eq(c.status, "accepted"), eq(c.matchRule, MATCH_RULE)), and(eq(c.status, "abstain"), sql`${c.evidence} ? 'primaryAttempt'`)),
        sql`coalesce(${c.evidence}->>'rulesVersion', '') <> ${String(RULES_VERSION)}`,
      ),
    );

  let consecutiveFailures = 0;
  for (let i = 0; i < due.length && keepGoing() && consecutiveFailures < CONSECUTIVE_FAILURE_LIMIT; i += BATCH) {
    const entries = (await Promise.all(due.slice(i, i + BATCH).map((r) => drizzleCacheStore.get(r.key)))).filter((e): e is Entry => e !== null);
    const ids = [...new Set(entries.flatMap((e) => [...(e.videoId ? [e.videoId] : []), ...storedCandidatesToConfirm(e).flat().map((v) => v.videoId)]))];
    let details: Map<string, youtubeClient.YoutubeVideoDetails>;
    try {
      details = new Map((await client.getVideoDetails(ids)).map((d) => [d.videoId, d]));
      consecutiveFailures = 0;
    } catch (err) {
      // Not judged: the rows are untouched and are tried again in the next run.
      report.errors.push(`Genvurdering af ${entries.length} gemte YouTube-opslag (${entries[0]?.artistNameNormalized} m.fl.) fejlede: ${err instanceof Error ? err.message : String(err)}`);
      consecutiveFailures++;
      continue;
    }
    const known = { getVideoDetails: async (wanted: string[]) => wanted.flatMap((id) => details.get(id) ?? []) };

    const judged: string[] = [];
    for (const entry of entries) {
      const key = entry.artistNameNormalized;
      report.artists++;
      const next = await rematchFromStoredSearch(entry, known, now, formats.get(key) ?? null);
      // The same video is written again only when its stored title is what fails the rules.
      const storedTitleFails = entry.status === "accepted" && !cachedVideoMeetsContentRules(entry.videoTitle, entry.channelTitle, key);
      if (next && (next.videoId !== entry.videoId || storedTitleFails)) {
        await beforeChange(key);
        if (await saveUnlessChanged(entry, next)) report.found++;
        continue;
      }
      if (!next && entry.status === "accepted") {
        const checked = reverifiedEntry(entry, details.get(entry.videoId as string), now);
        const fine = checked.status === "accepted" && cachedVideoMeetsContentRules(checked.videoTitle, checked.channelTitle, key) && !isRejectedVideo(entry.rejectedVideos, entry.videoId);
        if (!fine && checked.status !== "accepted") {
          await beforeChange(key);
          // Expired at once: the artist is searched again under today's rules.
          if (await saveUnlessChanged(entry, { ...checked, evidence: { ...(checked.evidence as object), rulesVersion: RULES_VERSION }, expiresAt: now })) report.dropped++;
          continue;
        }
        // A title that fails the rules is already hidden and searched again (cachedVideoMeetsContentRules).
      }
      judged.push(key);
    }
    if (judged.length > 0) {
      await db
        .update(c)
        .set({ evidence: sql`${c.evidence} || jsonb_build_object('rulesVersion', ${RULES_VERSION}::int)` })
        .where(and(inArray(c.artistNameNormalized, judged), evidenceIsObject));
    }
  }
  return report;
}

type Entry = NonNullable<Awaited<ReturnType<typeof drizzleCacheStore.get>>>;

/** Saves the new match in one statement, and only if no editor or other lookup changed the row while YouTube was asked. */
async function saveUnlessChanged(before: Entry, next: Entry): Promise<boolean> {
  const saved = await db
    .update(c)
    .set({
      status: next.status,
      matchRule: next.matchRule,
      videoId: next.videoId,
      videoTitle: next.videoTitle,
      channelId: next.channelId,
      channelTitle: next.channelTitle,
      evidence: next.evidence,
      lastVerifiedAt: next.lastVerifiedAt,
      expiresAt: next.expiresAt,
    })
    .where(
      and(
        eq(c.artistNameNormalized, before.artistNameNormalized),
        eq(c.manualBlock, false),
        eq(c.status, before.status),
        sql`${c.videoId} is not distinct from ${before.videoId}`,
        sql`date_trunc('milliseconds', ${c.matchedAt}) = ${before.matchedAt.toISOString()}::timestamptz`,
        sql`not ${c.rejectedVideos} @> ${JSON.stringify([{ videoId: next.videoId }])}::jsonb`,
        sql`not ${c.videoReviews} @> ${JSON.stringify([{ videoId: before.videoId, verdict: "approved" }])}::jsonb`,
      ),
    )
    .returning({ key: c.artistNameNormalized });
  return saved.length > 0;
}
