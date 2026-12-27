import type { ArtistPreviewCacheEntry } from "./enrichment/youtubePreviewMatching";

/**
 * YouTube's Developer Policies (III.E.4.d) let API data fetched without the
 * channel owner's authorization be stored for at most 30 calendar days; then
 * it must be refreshed or deleted (2026-12-27). Pure rules; the daily job
 * that applies them is src/db/youtubeDataRetention.ts.
 *
 * YouTube API data (refreshed or deleted):
 *   - video title, channel id/title and category of a matched or chosen video;
 *   - the search record in artist_youtube_preview_cache.evidence (every
 *     candidate's title, channel, date and duration).
 * Our own decisions (kept as long as we want):
 *   - manual_block, rejected_videos, and an event override's mode, chosen
 *     video id and artist name;
 *   - that a lookup was made, when, with which query, and its outcome.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
export const API_DATA_MAX_AGE_DAYS = 30;
/** Refreshed well before the limit, so a daily run has ten more tries. */
export const REFRESH_AFTER_DAYS = 20;
/** The daily run deletes search records on the last run before day 30. */
export const SEARCH_RECORD_MAX_AGE_DAYS = 29;
/** How long refreshing must have kept failing before an overdue row is cleared, so one bad run never empties the site. */
export const FAILED_REFRESH_GRACE_DAYS = 2;

/** Keys in `evidence` that hold YouTube API data. */
export const API_DATA_EVIDENCE_KEYS = ["primaryAttempt", "fallbackAttempt", "lastKnownVideoId", "unpinned"] as const;

export const daysBefore = (now: Date, days: number): Date => new Date(now.getTime() - days * DAY_MS);

export function isOverdue(checkedAt: Date, now: Date): boolean {
  return checkedAt.getTime() <= daysBefore(now, API_DATA_MAX_AGE_DAYS).getTime();
}

/**
 * An accepted entry when the videos.list call itself failed (network, key,
 * quota) — nothing is known about the video. The first failure is noted;
 * once the data is over 30 days old and refreshing has failed for
 * FAILED_REFRESH_GRACE_DAYS, the data is deleted and the artist is searched
 * again. Returns null when there is nothing to change.
 */
export function entryAfterFailedRefresh(entry: ArtistPreviewCacheEntry, now: Date): ArtistPreviewCacheEntry | null {
  const evidence = entry.evidence && typeof entry.evidence === "object" && !Array.isArray(entry.evidence) ? (entry.evidence as Record<string, unknown>) : {};
  const since = typeof evidence.refreshFailedSince === "string" ? Date.parse(evidence.refreshFailedSince) : Number.NaN;
  if (Number.isNaN(since)) return { ...entry, evidence: { ...evidence, refreshFailedSince: now.toISOString() } };
  if (!isOverdue(entry.lastVerifiedAt ?? entry.matchedAt, now) || since > daysBefore(now, FAILED_REFRESH_GRACE_DAYS).getTime()) return null;
  return {
    ...entry,
    status: "abstain",
    matchRule: null,
    videoId: null,
    videoTitle: null,
    channelId: null,
    channelTitle: null,
    evidence: { apiDataRemovedAt: now.toISOString(), apiDataRemovedReason: "could not be refreshed within 30 days" },
    expiresAt: now, // not an answer from YouTube: look the artist up again as soon as possible
  };
}

export interface YoutubeDataReport {
  /** Artist matches and event choices whose data was refreshed. */
  refreshed: number;
  /** Artist matches dropped: the video is gone, private, not embeddable, not music, or could not be refreshed in time. */
  dropped: number;
  /** Search records deleted. */
  searchRecordsDeleted: number;
  errors: string[];
}
