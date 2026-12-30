import { trustedChannelById, trustedChannelByName } from "./youtubeTrustedChannels";

/**
 * Manual review of event-page videos (2026-12-30). A person watches the video
 * and decides whether picture AND sound come from a performance by the
 * artist. One decision per artist and video, reused on every event:
 *   - "approved":   verified suitable. Automatic matching never replaces it
 *                   with a video nobody has reviewed.
 *   - "unresolved": looked at, but no clear answer. Shown and matched exactly
 *                   like a video nobody has looked at.
 *   - unsuitable:   the existing per-artist rejection (rejected_videos).
 * Pure rules; reads and writes are in src/db/youtubeVideoReviews.ts.
 */
export type ReviewVerdict = "approved" | "unresolved";

/**
 * Stored in artist_youtube_preview_cache.video_reviews. The verdict is our
 * own; the video id and length are treated as YouTube API data and confirmed
 * daily, because YouTube's 30-day rule (III.E.4.d) makes no exception for ids.
 */
export interface VideoReview {
  videoId: string;
  verdict: ReviewVerdict;
  reviewedAt: string;
  /** Last time YouTube confirmed the video. The whole entry is deleted when this gets too old. */
  confirmedAt: string;
  /** Length when it was approved or last confirmed; a later change means it has to be watched again. */
  durationSeconds: number;
  /** The length changed after the approval, so the video has to be watched again. */
  changed?: boolean;
  /** Upcoming events that show this approved video; there an unreviewed video never takes over. */
  events?: string[];
}

export function reviewOf(reviews: readonly VideoReview[] | null | undefined, videoId: string | null): VideoReview | undefined {
  return videoId === null ? undefined : (reviews ?? []).find((r) => r.videoId === videoId);
}

export function isApprovedVideo(reviews: readonly VideoReview[] | null | undefined, videoId: string | null): boolean {
  return reviewOf(reviews, videoId)?.verdict === "approved";
}

/** The artist's current video is approved, and this event already shows an approved video of the artist: no unreviewed video takes over. */
export function keepsApprovedVideo(reviews: readonly VideoReview[] | null | undefined, currentVideoId: string | null, eventId: string | null): boolean {
  if (eventId === null || !isApprovedVideo(reviews, currentVideoId)) return false;
  return (reviews ?? []).some((r) => r.verdict === "approved" && (r.events ?? []).includes(eventId));
}

/** A newer, preferred video found for an artist whose current one is approved. Waits for review (evidence.reviewCandidate). */
export interface ReviewCandidate {
  videoId: string;
  title: string;
  channelId: string;
  channelTitle: string;
}

export function reviewCandidateFrom(value: unknown): ReviewCandidate | null {
  const c = value as Partial<ReviewCandidate> | null | undefined;
  return c && [c.videoId, c.title, c.channelId, c.channelTitle].every((v) => typeof v === "string") ? (c as ReviewCandidate) : null;
}

/**
 * Videos the owner watched and approved before the queue existed. The daily
 * job registers them once, never over a later decision, and never after
 * REGISTER_PRIOR_UNTIL. A review expires 29 days after YouTube last confirmed
 * it, so at the earliest on 28 January 2027: an expired approval can
 * therefore never be registered again.
 */
export const REGISTER_PRIOR_UNTIL = new Date("2027-01-15T00:00:00Z");
export const APPROVED_BEFORE_QUEUE: readonly { artistKey: string; videoId: string; reviewedAt: string }[] = [
  { artistKey: "mohajer", videoId: "hiuJmIksfYQ", reviewedAt: "2026-12-28T00:00:00.000Z" },
  { artistKey: "selderv", videoId: "Ixn_5HRewmI", reviewedAt: "2026-12-28T00:00:00.000Z" },
  { artistKey: "matriark", videoId: "6e_qFaEO_7w", reviewedAt: "2026-12-28T00:00:00.000Z" },
  { artistKey: "jake mckay", videoId: "x24OIBeQPLQ", reviewedAt: "2026-12-30T00:00:00.000Z" },
];

export type VideoRisk = "higher" | "lower";

/** Approved channels only publish filmed sets under the title rules; anyone can put studio sound or a still picture on their own channel. */
export function videoRisk(channelId: string | null, channelTitle: string | null): VideoRisk {
  const channel = channelId ? trustedChannelById(channelId) : trustedChannelByName(channelTitle ?? "");
  return channel ? "lower" : "higher";
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** Nearest week first; within a week the riskier videos first, then by date. Videos already left unresolved come last. */
export function compareForReview(now: Date) {
  const week = (start: string) => Math.max(0, Math.floor((Date.parse(start) - now.getTime()) / WEEK_MS));
  return (a: { start: string; risk: VideoRisk; unresolved: boolean }, b: { start: string; risk: VideoRisk; unresolved: boolean }): number =>
    Number(a.unresolved) - Number(b.unresolved) ||
    week(a.start) - week(b.start) ||
    Number(a.risk === "lower") - Number(b.risk === "lower") ||
    Date.parse(a.start) - Date.parse(b.start);
}
