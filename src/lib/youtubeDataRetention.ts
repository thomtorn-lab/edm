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
 *   - the video id and length in a manual review (video_reviews): confirmed
 *     daily, deleted when YouTube has not confirmed them for 29 days.
 * Our own decisions (kept as long as we want):
 *   - manual_block, rejected_videos, and an event override's mode, chosen
 *     video id and artist name;
 *   - that a lookup was made, when, with which query, and its outcome.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** Refreshing starts well before the limit, so a daily run has nine more tries. */
export const REFRESH_AFTER_DAYS = 20;
/**
 * The job runs once a day, so whatever is 29 days old now would pass 30 days
 * before the next run: this run is the last chance. Data that could not be
 * refreshed by then is deleted, without exception.
 */
export const DELETE_AFTER_DAYS = 29;

/** Keys in `evidence` that hold YouTube API data. */
export const API_DATA_EVIDENCE_KEYS = ["primaryAttempt", "fallbackAttempt", "lastKnownVideoId", "unpinned", "reviewCandidate"] as const;

export const daysBefore = (now: Date, days: number): Date => new Date(now.getTime() - days * DAY_MS);

/** True when data checked at `checkedAt` must not be kept past this run without a refresh. */
export function mustDelete(checkedAt: Date, now: Date): boolean {
  return checkedAt.getTime() <= daysBefore(now, DELETE_AFTER_DAYS).getTime();
}

/**
 * An accepted entry when the videos.list call itself failed (network, key,
 * quota): kept unchanged until DELETE_AFTER_DAYS, then its YouTube data is
 * deleted and the artist is searched again. The editor's decisions on the
 * row (artist block, rejected videos) are kept either way. Returns null when
 * there is nothing to change.
 */
export function entryAfterFailedRefresh(entry: ArtistPreviewCacheEntry, now: Date): ArtistPreviewCacheEntry | null {
  if (!mustDelete(entry.lastVerifiedAt ?? entry.matchedAt, now)) return null;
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
