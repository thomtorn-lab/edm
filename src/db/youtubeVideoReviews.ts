import { and, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "./client";
import { artistYoutubePreviewCache } from "./schema";
import { upcomingEvents, type UpcomingEvent } from "./upcomingEvents";
import { drizzleCacheStore, enrichArtistYoutubePreviews } from "./youtubePreview";
import { allowArtistVideo, rejectArtistVideo } from "./youtubeVideoRejection";
import { previewLookupNames } from "@/lib/enrichment/b2bPair";
import { chooseEventVideo, prioritizedHeadliners } from "@/lib/enrichment/eventVideoChoice";
import * as youtubeClient from "@/lib/enrichment/youtubeClient";
import { cleanArtistDisplayName, isRejectedVideo, normalizeArtistName, type YoutubePreviewClient } from "@/lib/enrichment/youtubePreviewMatching";
import {
  APPROVED_BEFORE_QUEUE,
  compareForReview,
  REGISTER_PRIOR_UNTIL,
  reviewCandidateFrom,
  reviewOf,
  videoRisk,
  type VideoReview,
  type VideoRisk,
} from "@/lib/enrichment/youtubeVideoReview";
import { resolveEventOverride } from "@/lib/eventYoutubeOverride";
import { previewDetailColumns, readEventOverrides, readHeadlinerInputs, usablePreviews } from "@/lib/queries";
import { mustDelete } from "@/lib/youtubeDataRetention";

/**
 * The manual video review queue (/admin/videos, 2026-12-30). Rules:
 * src/lib/enrichment/youtubeVideoReview.ts. Nothing here downloads or
 * analyses a video: a person watches it in YouTube's own player. Showing the
 * queue never calls YouTube; saving a verdict and the daily confirmation use
 * videos.list (1 quota unit per 50 videos).
 */

const c = artistYoutubePreviewCache;
const keyOf = (name: string) => normalizeArtistName(cleanArtistDisplayName(name));

export interface ReviewEvent {
  id: string;
  title: string;
  slug: string;
  start: string;
}

export interface ReviewItem {
  artistName: string;
  videoId: string;
  videoTitle: string | null;
  channelTitle: string | null;
  durationSeconds: number | null;
  risk: VideoRisk;
  approved: boolean;
  unresolved: boolean;
  /** The approved video got another length since. */
  changed: boolean;
  /**
   * shown: on the event page now.
   * preferred: the usual choice for the event, held back because the event shows an approved video.
   * newer: a newer video of an artist whose current video is approved.
   */
  kind: "shown" | "preferred" | "newer";
  /** Earliest event; what the queue is ordered by. */
  start: string;
  events: ReviewEvent[];
}

export interface ReviewQueue {
  waiting: ReviewItem[];
  approved: ReviewItem[];
  rejected: { artistName: string; videoId: string }[];
  /** Upcoming events with a video, by what the video rests on. */
  counts: { withVideo: number; approved: number; manual: number };
}

const candidateId = sql`${c.evidence}->'reviewCandidate'->>'videoId'`;
const storedDuration = (id: ReturnType<typeof sql>) =>
  sql<number | null>`(jsonb_path_query_first(${c.evidence}, '$.*.verified[*] ? (@.videoId == $id).durationSeconds', jsonb_build_object('id', ${id}))::text)::float8`;

async function readRows(keys: string[]) {
  if (keys.length === 0) return [];
  return db
    .select({
      ...previewDetailColumns,
      channelId: c.channelId,
      candidate: sql<unknown>`${c.evidence}->'reviewCandidate'`,
      duration: storedDuration(sql`${c.videoId}`),
      candidateDuration: storedDuration(candidateId),
    })
    .from(c)
    .where(inArray(c.artistNameNormalized, keys));
}

/** What every upcoming event shows, and what it would show if approvals did not protect anything. Same rules as the event page. */
async function readEventVideos(now: Date) {
  const events = await upcomingEvents(now);
  const overrides = await readEventOverrides(events.map((e) => e.id));
  if (!overrides) throw new Error("Couldn't read the events' manual video choices.");
  const inputs = await readHeadlinerInputs(events.map((e) => e.id));
  const names = new Map(events.flatMap((e) => previewLookupNames(e.artists, e.lineupEntries)).map((n) => [keyOf(n), n]));
  const rows = new Map((await readRows([...names.keys()])).map((r) => [r.artistNameNormalized, r]));
  const videos = events.map((event) => {
    const decision = resolveEventOverride(overrides.get(event.id));
    if (decision.kind !== "auto") return { event, manual: decision.kind === "video", shown: null, usual: null };
    const input = inputs.get(event.id);
    const headliners = input ? prioritizedHeadliners(input) : [];
    const usable = usablePreviews(previewLookupNames(event.artists, event.lineupEntries), rows, event.id);
    const shown = chooseEventVideo(usable, headliners);
    if (shown?.pinned) return { event, manual: true, shown: null, usual: null };
    return { event, manual: false, shown, usual: chooseEventVideo(usable.map((u) => ({ ...u, keep: false })), headliners) };
  });
  return { videos, rows, names, upcomingIds: new Set(events.map((e) => e.id)) };
}

const asEvent = (e: UpcomingEvent): ReviewEvent => ({ id: e.id, title: e.title, slug: e.slug, start: e.startDatetime });

export async function getReviewQueue(now: Date = new Date()): Promise<ReviewQueue> {
  const { videos, rows, names } = await readEventVideos(now);
  const items = new Map<string, ReviewItem>();
  const add = (key: string, event: UpcomingEvent, kind: ReviewItem["kind"], video: Pick<ReviewItem, "artistName" | "videoId" | "videoTitle" | "channelTitle" | "durationSeconds"> & { channelId: string | null }) => {
    const { channelId, ...rest } = video;
    const id = `${key}|${video.videoId}`;
    const known = items.get(id);
    // Events come earliest first, so the first one sets the date.
    if (known) {
      if (!known.events.some((e) => e.id === event.id)) known.events.push(asEvent(event));
      if (kind === "shown") known.kind = kind;
      return;
    }
    const review = reviewOf(rows.get(key)?.videoReviews, video.videoId);
    items.set(id, {
      ...rest,
      durationSeconds: video.durationSeconds ?? review?.durationSeconds ?? null,
      risk: videoRisk(channelId, video.channelTitle),
      approved: review?.verdict === "approved",
      unresolved: review?.verdict === "unresolved" && !review.changed,
      changed: review?.changed ?? false,
      kind,
      start: event.startDatetime,
      events: [asEvent(event)],
    });
  };

  for (const { event, shown, usual } of videos) {
    for (const [kind, v] of [["shown", shown], ["preferred", usual]] as const) {
      if (!v || (kind === "preferred" && (v.approved || v.videoId === shown?.videoId))) continue;
      const { row } = v;
      add(row.artistNameNormalized, event, kind, { artistName: v.name, videoId: v.videoId, videoTitle: v.videoTitle, channelTitle: v.channelTitle, channelId: row.channelId, durationSeconds: row.duration });
      const candidate = v.approved ? reviewCandidateFrom(row.candidate) : null;
      if (!candidate || isRejectedVideo(row.rejectedVideos, candidate.videoId) || candidate.videoId === v.videoId) continue;
      add(row.artistNameNormalized, event, "newer", { artistName: v.name, videoId: candidate.videoId, videoTitle: candidate.title, channelTitle: candidate.channelTitle, channelId: candidate.channelId, durationSeconds: row.candidateDuration });
    }
  }
  const all = [...items.values()];
  return {
    waiting: all.filter((i) => !i.approved).sort(compareForReview(now)),
    approved: all.filter((i) => i.approved),
    rejected: [...rows.values()].flatMap((r) => (r.rejectedVideos ?? []).map((v) => ({ artistName: names.get(r.artistNameNormalized) ?? r.artistNameNormalized, videoId: v.videoId }))),
    counts: {
      withVideo: videos.filter((v) => v.manual || v.shown).length,
      approved: videos.filter((v) => v.shown?.approved).length,
      manual: videos.filter((v) => v.manual).length,
    },
  };
}

/** The page's "To review" list as numbers, for the daily email. Videos already left unresolved are not counted. */
export async function countVideosToReview(now: Date = new Date()): Promise<{ total: number; replacements: number }> {
  const items = (await getReviewQueue(now)).waiting.filter((i) => !i.unresolved);
  return { total: items.length, replacements: items.filter((i) => i.kind !== "shown").length };
}

/** Saves the reviews only if nobody changed them meanwhile. */
async function saveReviews(key: string, before: VideoReview[], next: VideoReview[]): Promise<boolean> {
  const saved = await db
    .update(c)
    .set({ videoReviews: next })
    .where(and(eq(c.artistNameNormalized, key), sql`${c.videoReviews} = ${JSON.stringify(before)}::jsonb`))
    .returning({ key: c.artistNameNormalized });
  return saved.length > 0;
}

/** Records where approved videos are shown now: on those events no unreviewed video takes over (keepsApprovedVideo). */
async function protectShownVideos(now: Date): Promise<void> {
  const { videos, rows, upcomingIds } = await readEventVideos(now);
  for (const [key, row] of rows) {
    const before = row.videoReviews ?? [];
    const showing = videos.filter((v) => v.shown?.approved && v.shown.row === row).map((v) => v.event.id);
    const next = before.map((r) => {
      if (r.verdict !== "approved") return r;
      const events = [...new Set([...(r.events ?? []).filter((id) => upcomingIds.has(id)), ...(r.videoId === row.videoId ? showing : [])])].sort();
      return { ...r, events };
    });
    if (JSON.stringify(next.map((r) => r.events ?? [])) !== JSON.stringify(before.map((r) => r.events ?? []))) await saveReviews(key, before, next);
  }
}

export class VideoReviewError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "VideoReviewError";
  }
}

export type ReviewAction = "approve" | "unresolved" | "reject" | "undo-reject";

/**
 * One decision for one artist and video, valid on every event. Only the
 * artist's current video, or the newer one waiting for review, can be judged,
 * so an outdated page never decides anything about another video. Rejecting
 * and undoing are the same operations as in the event editor.
 */
export async function decideVideoReview(action: ReviewAction, artistName: string, videoId: string, now: Date = new Date(), client: Pick<YoutubePreviewClient, "getVideoDetails"> = youtubeClient): Promise<void> {
  const key = keyOf(artistName);
  const entry = await drizzleCacheStore.get(key);
  if (!entry) throw new VideoReviewError(`No stored video for ${artistName}.`, 404);

  if (action === "undo-reject") {
    if (!isRejectedVideo(entry.rejectedVideos, videoId)) throw new VideoReviewError("That video isn't rejected — nothing was changed.", 409);
    await allowArtistVideo(artistName, videoId, now);
    await enrichArtistYoutubePreviews([artistName]);
    return;
  }

  const candidate = reviewCandidateFrom((entry.evidence as { reviewCandidate?: unknown } | null)?.reviewCandidate);
  const isCurrent = entry.status === "accepted" && entry.videoId === videoId;
  const isCandidate = !isCurrent && candidate?.videoId === videoId;
  if ((!isCurrent && !isCandidate) || entry.manualBlock || isRejectedVideo(entry.rejectedVideos, videoId)) {
    throw new VideoReviewError("That video is no longer waiting for review — nothing was saved. Reload to see the current queue.", 409);
  }

  if (action === "reject") {
    await rejectArtistVideo(artistName, videoId, now);
    await enrichArtistYoutubePreviews([artistName]);
    return;
  }

  // The length as it is now, so the first daily check can already see a change.
  let detail: youtubeClient.YoutubeVideoDetails | undefined;
  try {
    detail = (await client.getVideoDetails([videoId])).find((d) => d.videoId === videoId);
  } catch (err) {
    console.error(`[video-review] video lookup failed for ${videoId}: ${err instanceof Error ? err.message : String(err)}`);
    throw new VideoReviewError("Couldn't check the video with YouTube right now — nothing was saved. Try again shortly.", 502);
  }
  if (!detail || !detail.embeddable || detail.privacyStatus !== "public") throw new VideoReviewError("The video can no longer be shown on the site (not public, or embedding is off) — nothing was saved.", 409);

  const before = entry.videoReviews ?? [];
  const known = reviewOf(before, videoId);
  const review: VideoReview = {
    videoId,
    verdict: action === "approve" ? "approved" : "unresolved",
    reviewedAt: now.toISOString(),
    confirmedAt: now.toISOString(),
    durationSeconds: detail.durationSeconds,
    ...(action === "approve" && known?.events && { events: known.events }),
  };
  const promote = action === "approve" && isCandidate && candidate;
  const saved = await db
    .update(c)
    .set({
      videoReviews: [...before.filter((r) => r.videoId !== videoId), review],
      ...(promote && {
        videoId: candidate.videoId,
        videoTitle: detail.title ?? candidate.title,
        channelId: candidate.channelId,
        channelTitle: candidate.channelTitle,
        lastVerifiedAt: now,
        evidence: sql`${c.evidence} - 'reviewCandidate'`,
      }),
    })
    .where(
      and(
        eq(c.artistNameNormalized, key),
        eq(c.manualBlock, false),
        eq(c.videoId, entry.videoId as string),
        sql`${c.videoReviews} = ${JSON.stringify(before)}::jsonb`,
        sql`not ${c.rejectedVideos} @> ${JSON.stringify([{ videoId }])}::jsonb`,
      ),
    )
    .returning({ key: c.artistNameNormalized });
  if (saved.length === 0) throw new VideoReviewError("The artist's video changed meanwhile — nothing was saved. Reload and try again.", 409);
  if (action === "approve") await protectShownVideos(now);
}

/** YouTube rounds lengths, so a second or two is not a change. */
const LENGTH_TOLERANCE_SECONDS = 2;

/**
 * Daily, before any matching: confirms every reviewed video with YouTube
 * (which also keeps the stored id within the 30-day rule), registers the
 * videos approved before the queue existed, and notes where approved videos
 * are shown. A video whose length changed must be watched again. A video
 * YouTube has not confirmed for 29 days loses its review.
 */
export async function maintainVideoReviews(now: Date = new Date(), client: Pick<YoutubePreviewClient, "getVideoDetails"> = youtubeClient): Promise<string[]> {
  const errors: string[] = [];
  const rows = await db
    .select({ key: c.artistNameNormalized, reviews: c.videoReviews, rejected: c.rejectedVideos, blocked: c.manualBlock, videoId: c.videoId, duration: storedDuration(sql`${c.videoId}`) })
    .from(c)
    .where(or(sql`${c.videoReviews} <> '[]'::jsonb`, inArray(c.artistNameNormalized, APPROVED_BEFORE_QUEUE.map((a) => a.artistKey))));
  if (rows.length === 0) return errors;

  const missing = rows.flatMap((r) =>
    r.blocked || now >= REGISTER_PRIOR_UNTIL ? [] : APPROVED_BEFORE_QUEUE.filter((a) => a.artistKey === r.key && !reviewOf(r.reviews, a.videoId) && !isRejectedVideo(r.rejected, a.videoId)),
  );
  const ids = [...new Set([...rows.flatMap((r) => r.reviews.map((v) => v.videoId)), ...missing.map((a) => a.videoId)])];
  let details: Map<string, youtubeClient.YoutubeVideoDetails> | null = null;
  if (ids.length > 0) {
    try {
      details = new Map((await client.getVideoDetails(ids)).map((d) => [d.videoId, d]));
    } catch (err) {
      errors.push(`Kontrol af ${ids.length} gennemgåede videoer fejlede: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  for (const { key, reviews, videoId, duration } of rows) {
    // An earlier approval starts from the length stored with the match, so a change since then shows at once.
    const prior = missing.flatMap((a): VideoReview[] => {
      const d = a.artistKey === key ? details?.get(a.videoId) : undefined;
      return d ? [{ videoId: a.videoId, verdict: "approved", reviewedAt: a.reviewedAt, confirmedAt: now.toISOString(), durationSeconds: (a.videoId === videoId ? duration : null) ?? d.durationSeconds }] : [];
    });
    const next = [...reviews, ...prior].flatMap((r): VideoReview[] => {
      const d = details?.get(r.videoId);
      if (!d) return mustDelete(new Date(r.confirmedAt), now) ? [] : [r];
      const changed = Math.abs(r.durationSeconds - d.durationSeconds) > LENGTH_TOLERANCE_SECONDS;
      const confirmed = { ...r, confirmedAt: now.toISOString(), durationSeconds: d.durationSeconds };
      if (!changed || r.verdict !== "approved") return [confirmed];
      return [{ videoId: r.videoId, verdict: "unresolved", reviewedAt: r.reviewedAt, confirmedAt: confirmed.confirmedAt, durationSeconds: d.durationSeconds, changed: true }];
    });
    if (JSON.stringify(next) !== JSON.stringify(reviews)) await saveReviews(key, reviews, next);
  }
  if (rows.some((r) => r.reviews.length > 0) || missing.length > 0) await protectShownVideos(now);
  return errors;
}
