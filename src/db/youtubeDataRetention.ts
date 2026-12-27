import { and, eq, isNotNull, lt, sql } from "drizzle-orm";
import { db } from "./client";
import { applyVerification, listOverridesCheckedBefore, setOverrideVideoData } from "./eventYoutubeOverrides";
import { artistYoutubePreviewCache } from "./schema";
import { drizzleCacheStore } from "./youtubePreview";
import { reverifiedEntry, type YoutubePreviewClient } from "@/lib/enrichment/youtubePreviewMatching";
import * as youtubeClient from "@/lib/enrichment/youtubeClient";
import { planVerification } from "@/lib/eventYoutubeOverride";
import {
  API_DATA_EVIDENCE_KEYS,
  daysBefore,
  entryAfterFailedRefresh,
  isOverdue,
  REFRESH_AFTER_DAYS,
  SEARCH_RECORD_MAX_AGE_DAYS,
  type YoutubeDataReport,
} from "@/lib/youtubeDataRetention";

/**
 * Keeps stored YouTube API data within the 30-day limit (rules and what
 * counts as API data: src/lib/youtubeDataRetention.ts). Run by the daily
 * links job. Only videos.list is called (1 quota unit per 50 videos) — never
 * search.list. Never writes manual_block, rejected_videos, or an override's
 * mode, chosen video id or artist name.
 */

/** videos.list accepts at most 50 ids per call. */
const CHUNK = 50;

function chunks<T>(list: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += CHUNK) out.push(list.slice(i, i + CHUNK));
  return out;
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export async function refreshStoredYoutubeData(now: Date = new Date(), client: Pick<YoutubePreviewClient, "getVideoDetails"> = youtubeClient): Promise<YoutubeDataReport> {
  const report: YoutubeDataReport = { refreshed: 0, dropped: 0, searchRecordsDeleted: 0, errors: [] };
  const due = daysBefore(now, REFRESH_AFTER_DAYS);

  // 1. Matched videos, per artist.
  const keys = await db
    .select({ key: artistYoutubePreviewCache.artistNameNormalized, videoId: artistYoutubePreviewCache.videoId })
    .from(artistYoutubePreviewCache)
    .where(
      and(
        eq(artistYoutubePreviewCache.status, "accepted"),
        isNotNull(artistYoutubePreviewCache.videoId),
        lt(sql`coalesce(${artistYoutubePreviewCache.lastVerifiedAt}, ${artistYoutubePreviewCache.matchedAt})`, due),
      ),
    );
  for (const chunk of chunks(keys)) {
    let details: youtubeClient.YoutubeVideoDetails[] | null = null;
    try {
      details = await client.getVideoDetails([...new Set(chunk.map((r) => r.videoId as string))]);
    } catch (err) {
      report.errors.push(`YouTube-data for ${chunk.length} artister kunne ikke opdateres: ${message(err)}`);
    }
    const byId = new Map((details ?? []).map((d) => [d.videoId, d]));
    for (const { key, videoId } of chunk) {
      // Read again right before writing: a lookup or an editor may have changed the row meanwhile.
      const entry = await drizzleCacheStore.get(key);
      if (!entry || entry.status !== "accepted" || entry.videoId !== videoId) continue;
      const next = details ? reverifiedEntry(entry, byId.get(videoId as string), now) : entryAfterFailedRefresh(entry, now);
      if (!next) continue;
      await drizzleCacheStore.set(next);
      if (next.status !== "accepted") report.dropped++;
      else if (details) report.refreshed++;
    }
  }

  // 2. Videos chosen for one event. The choice itself never changes here.
  const noData = { videoTitle: null, channelId: null, channelTitle: null };
  for (const chunk of chunks(await listOverridesCheckedBefore(due))) {
    let details: youtubeClient.YoutubeVideoDetails[];
    try {
      details = await client.getVideoDetails([...new Set(chunk.map((r) => r.videoId))]);
    } catch (err) {
      report.errors.push(`YouTube-data for ${chunk.length} manuelt valgte videoer kunne ikke opdateres: ${message(err)}`);
      // The video keeps showing: only its stored title and channel are API data.
      for (const r of chunk) if (isOverdue(r.checkedAt, now)) await setOverrideVideoData(r, noData, null);
      continue;
    }
    const byId = new Map(details.map((d) => [d.videoId, d]));
    for (const r of chunk) {
      const d = byId.get(r.videoId);
      await setOverrideVideoData(r, d?.title !== undefined ? { videoTitle: d.title, channelId: d.channelId ?? null, channelTitle: d.channelTitle ?? null } : noData, now);
      report.refreshed++;
    }
    // Same availability rule as the weekly verify run; a hidden event shows nothing either way.
    await applyVerification(planVerification(chunk.filter((r) => r.mode === "video"), details, now), now);
  }

  // 3. Search records (every candidate a lookup returned), whatever the outcome was.
  const e = artistYoutubePreviewCache;
  const withoutApiData = API_DATA_EVIDENCE_KEYS.reduce((acc, key) => sql`${acc} - ${key}::text`, sql`${e.evidence}`);
  const deleted = await db
    .update(e)
    .set({ evidence: sql`(${withoutApiData}) || jsonb_build_object('searchDataRemovedAt', ${now.toISOString()}::text)` })
    .where(
      and(
        lt(e.matchedAt, daysBefore(now, SEARCH_RECORD_MAX_AGE_DAYS)),
        sql`jsonb_typeof(${e.evidence}) = 'object'`,
        sql`${e.evidence} ?| array[${sql.join(API_DATA_EVIDENCE_KEYS.map((k) => sql`${k}::text`), sql`, `)}]`,
      ),
    )
    .returning({ key: e.artistNameNormalized });
  report.searchRecordsDeleted = deleted.length;
  return report;
}
