import { and, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "./client";
import { artistYoutubePreviewCache } from "./schema";
import { drizzleCacheStore } from "./youtubePreview";
import { cachedVideoMeetsContentRules, isRejectedVideo, MATCH_RULE, rematchFromStoredSearch, RULES_VERSION, type YoutubePreviewClient } from "@/lib/enrichment/youtubePreviewMatching";
import * as youtubeClient from "@/lib/enrichment/youtubeClient";

/**
 * Judges stored lookups again when the matching rules have changed (PR 2A):
 * the candidates YouTube returned last time are tried against today's rules,
 * and one that now passes is confirmed with a single videos.list call —
 * never search.list. Without this a "no suitable video" answer would stand
 * until its cache entry runs out (30 days).
 *
 * Each lookup is judged once per RULES_VERSION. Its reach is the stored
 * search record, which is deleted after 29 days under YouTube's 30-day rule;
 * an older negative answer simply waits for its ordinary new search.
 *
 * Writes only automatic matches. Never touches a blocked or hand-picked row,
 * never chooses a video an editor has rejected for the artist, and the caller
 * leaves out events with a manual choice.
 */

const c = artistYoutubePreviewCache;
const CONSECUTIVE_FAILURE_LIMIT = 3;

export interface YoutubeRecheckReport {
  artists: number;
  found: number;
  errors: string[];
}

const evidenceIsObject = sql`jsonb_typeof(${c.evidence}) = 'object'`;

export async function recheckStoredYoutubeSearches(
  artistKeys: readonly string[],
  now: Date = new Date(),
  /** Called right before an artist's row gets a video, so the caller can record what its pages show. */
  beforeChange: (artistKey: string) => Promise<void> = async () => {},
  client: Pick<YoutubePreviewClient, "getVideoDetails"> = youtubeClient,
): Promise<YoutubeRecheckReport> {
  const report: YoutubeRecheckReport = { artists: 0, found: 0, errors: [] };
  const keys = [...new Set(artistKeys)].filter(Boolean);
  if (keys.length === 0) return report;

  // The search record itself is large, so it is read only for the rows that need judging.
  const due = await db
    .select({ key: c.artistNameNormalized, status: c.status, videoId: c.videoId, videoTitle: c.videoTitle, channelTitle: c.channelTitle, rejectedVideos: c.rejectedVideos })
    .from(c)
    .where(
      and(
        inArray(c.artistNameNormalized, keys),
        eq(c.manualBlock, false),
        or(eq(c.status, "abstain"), eq(c.matchRule, MATCH_RULE)),
        evidenceIsObject,
        sql`${c.evidence} ? 'primaryAttempt'`,
        sql`coalesce(${c.evidence}->>'rulesVersion', '') <> ${String(RULES_VERSION)}`,
      ),
    );

  const judged: string[] = [];
  let consecutiveFailures = 0;
  for (const row of due) {
    const stillFine = row.status === "accepted" && cachedVideoMeetsContentRules(row.videoTitle, row.channelTitle, row.key) && !isRejectedVideo(row.rejectedVideos, row.videoId);
    if (stillFine) {
      judged.push(row.key);
      continue;
    }
    try {
      const entry = await drizzleCacheStore.get(row.key);
      if (!entry) continue;
      const next = await rematchFromStoredSearch(entry, client, now);
      consecutiveFailures = 0;
      report.artists++;
      if (next) {
        await beforeChange(row.key);
        if (await saveUnlessChanged(entry, next)) report.found++;
      } else {
        judged.push(row.key);
      }
    } catch (err) {
      // Not judged: the row is untouched and is tried again in the next run.
      report.errors.push(`Genvurdering af "${row.key}" fejlede: ${err instanceof Error ? err.message : String(err)}`);
      if (++consecutiveFailures >= CONSECUTIVE_FAILURE_LIMIT) break;
    }
  }

  if (judged.length > 0) {
    await db
      .update(c)
      .set({ evidence: sql`${c.evidence} || jsonb_build_object('rulesVersion', ${RULES_VERSION}::int)` })
      .where(and(inArray(c.artistNameNormalized, judged), evidenceIsObject));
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
      ),
    )
    .returning({ key: c.artistNameNormalized });
  return saved.length > 0;
}
