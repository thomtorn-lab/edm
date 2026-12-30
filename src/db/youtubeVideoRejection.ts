import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "./client";
import { artistYoutubePreviewCache } from "./schema";
import { previewLookupNames } from "@/lib/enrichment/b2bPair";
import { cleanArtistDisplayName, normalizeArtistName, type RejectedVideo } from "@/lib/enrichment/youtubePreviewMatching";

/**
 * Editorial rejection of ONE video for ONE artist (2026-12-27). The artist
 * stays open to every other suitable video, on every event — unlike
 * manualBlock (no video at all for the artist) and an event override (one
 * event). Writes rejected_videos and expires_at only: expiring the row makes
 * the next lookup search again instead of waiting for the cache to run out.
 */

const c = artistYoutubePreviewCache;
const keyOf = (artistName: string) => normalizeArtistName(cleanArtistDisplayName(artistName));

/** An approval ends with the rejection; undoing it leaves the video unresolved, not approved. */
const withoutApproval = (videoId: string) =>
  sql`coalesce((select jsonb_agg(case when r->>'videoId' = ${videoId} then (r - 'events') || '{"verdict":"unresolved"}'::jsonb else r end) from jsonb_array_elements(${c.videoReviews}) r), '[]'::jsonb)`;

export async function rejectArtistVideo(artistName: string, videoId: string, now: Date = new Date()): Promise<void> {
  const added: RejectedVideo = { videoId, rejectedAt: now.toISOString() };
  // Appended in SQL, so two rejections at the same time cannot overwrite each other.
  await db
    .update(c)
    .set({ rejectedVideos: sql`${c.rejectedVideos} || ${JSON.stringify([added])}::jsonb`, videoReviews: withoutApproval(videoId), expiresAt: now })
    .where(and(eq(c.artistNameNormalized, keyOf(artistName)), sql`not ${c.rejectedVideos} @> ${JSON.stringify([{ videoId }])}::jsonb`));
}

export async function allowArtistVideo(artistName: string, videoId: string, now: Date = new Date()): Promise<void> {
  await db
    .update(c)
    .set({
      rejectedVideos: sql`coalesce((select jsonb_agg(r) from jsonb_array_elements(${c.rejectedVideos}) r where r->>'videoId' <> ${videoId}), '[]'::jsonb)`,
      expiresAt: now,
    })
    .where(eq(c.artistNameNormalized, keyOf(artistName)));
}

/** Rejected videos for the names in a lineup (a B2B pair: the pair and each artist), in lineup order. */
export async function rejectedVideosForLineup(lineup: string[]): Promise<{ artistName: string; videoId: string }[]> {
  const artists = previewLookupNames(lineup);
  if (artists.length === 0) return [];
  const rows = await db.select({ key: c.artistNameNormalized, rejected: c.rejectedVideos }).from(c).where(inArray(c.artistNameNormalized, [...new Set(artists.map(keyOf))]));
  const byKey = new Map(rows.map((r) => [r.key, r.rejected ?? []]));
  return artists.flatMap((artistName) => (byKey.get(keyOf(artistName)) ?? []).map((r) => ({ artistName, videoId: r.videoId })));
}
