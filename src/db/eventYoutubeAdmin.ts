import { clearEventOverride, findEvent, getOverride, hideEventVideo, setEventVideo, type OverrideRow } from "./eventYoutubeOverrides";
import { allowArtistVideo, rejectArtistVideo, rejectedVideosForLineup } from "./youtubeVideoRejection";
import { enrichArtistYoutubePreviews } from "./youtubePreview";
import { previewLookupNames } from "@/lib/enrichment/b2bPair";
import { getVideoSnippet, type YoutubeVideoSnippet } from "@/lib/enrichment/youtubeClient";
import { isVideoPlayable, parseYoutubeVideoId, resolveEventOverride } from "@/lib/eventYoutubeOverride";
import { getArtistYoutubePreviewForLineup } from "@/lib/queries";

/**
 * Admin-UI side of per-event YouTube videos (2026-10-24): the same
 * event_youtube_preview_overrides rows, writes (src/db/eventYoutubeOverrides.ts)
 * and rules (src/lib/eventYoutubeOverride.ts) as the event-youtube-override
 * workflow, called from /api/admin/events/[id]/youtube instead of a GitHub
 * Actions run. Each write touches this one event's override row only, and
 * only when an admin presses its button — the generic event edit form never
 * reaches here.
 */

export type EventYoutubeStatus = "auto" | "manual-video" | "manual-unavailable" | "manual-hidden";

export interface EventYoutubeAdminVideo {
  videoId: string;
  videoTitle: string | null;
  channelTitle: string | null;
}

export interface EventYoutubeAdminState {
  eventId: string;
  /**
   * auto: no override, the automated artist match decides.
   * manual-video: the chosen video shows.
   * manual-unavailable: a video was chosen but no longer verifies (private/deleted/unembeddable) — no video shows.
   * manual-hidden: hidden by an admin (or a malformed row) — no video shows.
   */
  status: EventYoutubeStatus;
  /** What the public event page shows right now, or null for no video. */
  shown: EventYoutubeAdminVideo | null;
  /** The stored override row as it is, or null when there is none. */
  override: {
    mode: string;
    videoId: string | null;
    videoTitle: string | null;
    channelTitle: string | null;
    available: boolean;
    unavailableSince: string | null;
    updatedAt: string;
  } | null;
  /** What the automated match finds for the lineup — shown on the page only when status is "auto". */
  autoMatch: (EventYoutubeAdminVideo & { artistName: string }) | null;
  /** Videos an editor rejected for an artist in this lineup (on every event with that artist). */
  rejected: { artistName: string; videoId: string }[];
}

/** A refusal with the HTTP status the route should answer with. Nothing has been written when one is thrown. */
export class EventYoutubeAdminError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "EventYoutubeAdminError";
  }
}

function statusOf(row: OverrideRow | null): EventYoutubeStatus {
  if (!row) return "auto";
  if (row.mode === "video" && row.videoId) return row.available ? "manual-video" : "manual-unavailable";
  return "manual-hidden";
}

async function requireEvent(eventId: string) {
  const event = await findEvent({ id: eventId });
  if (!event) throw new EventYoutubeAdminError(`No event with id ${eventId}.`, 404);
  return event;
}

export async function getEventYoutubeAdminState(eventId: string): Promise<EventYoutubeAdminState> {
  const event = await requireEvent(eventId);
  const [row, autoMatch, rejected] = await Promise.all([
    getOverride(event.id),
    getArtistYoutubePreviewForLineup(previewLookupNames(event.artists, event.lineupEntries)),
    rejectedVideosForLineup(previewLookupNames(event.artists, event.lineupEntries)),
  ]);
  const decision = resolveEventOverride(row);
  const shown =
    decision.kind === "video"
      ? { videoId: decision.videoId, videoTitle: decision.videoTitle, channelTitle: decision.channelTitle }
      : decision.kind === "auto" && autoMatch
        ? { videoId: autoMatch.videoId, videoTitle: autoMatch.videoTitle, channelTitle: autoMatch.channelTitle }
        : null;
  return {
    eventId: event.id,
    status: statusOf(row),
    shown,
    override: row
      ? {
          mode: row.mode,
          videoId: row.videoId,
          videoTitle: row.videoTitle,
          channelTitle: row.channelTitle,
          available: row.available,
          unavailableSince: row.unavailableSince?.toISOString() ?? null,
          updatedAt: row.updatedAt.toISOString(),
        }
      : null,
    autoMatch,
    rejected,
  };
}

/**
 * Rejects the automatic match shown for this lineup: that video is never
 * used for that artist again, on any event, while the artist stays open to
 * other videos. One new lookup for the artist follows at once (at most two
 * searches); if it fails, the daily job tries again. Only the current match
 * can be rejected, so an outdated admin page never rejects something else.
 */
export async function rejectEventYoutubeMatch(eventId: string, videoId: unknown): Promise<EventYoutubeAdminState> {
  const event = await requireEvent(eventId);
  const match = await getArtistYoutubePreviewForLineup(previewLookupNames(event.artists, event.lineupEntries));
  if (!match || match.videoId !== videoId) {
    throw new EventYoutubeAdminError("That video is no longer the automatic match — nothing was saved. Reload to see the current one.", 409);
  }
  await rejectArtistVideo(match.artistName, match.videoId);
  await enrichArtistYoutubePreviews([match.artistName]);
  return getEventYoutubeAdminState(event.id);
}

/** Takes back a rejection; the artist is looked up again, so the video can be chosen again if it still passes every rule. */
export async function allowEventYoutubeVideo(eventId: string, videoId: unknown): Promise<EventYoutubeAdminState> {
  const event = await requireEvent(eventId);
  const found = (await rejectedVideosForLineup(previewLookupNames(event.artists, event.lineupEntries))).filter((r) => r.videoId === videoId);
  if (found.length === 0) throw new EventYoutubeAdminError("That video isn't rejected for anyone in this lineup — nothing was changed.", 404);
  for (const r of found) await allowArtistVideo(r.artistName, r.videoId);
  await enrichArtistYoutubePreviews(found.map((r) => r.artistName));
  return getEventYoutubeAdminState(event.id);
}

/**
 * Validates the typed link/id and the video itself with the same rules as the
 * workflow's set mode (parseYoutubeVideoId + isVideoPlayable: public and
 * embeddable), then saves it as this event's override. An invalid link, an
 * unknown/private/unembeddable video, or a failed YouTube lookup saves nothing.
 */
export async function setEventYoutubeVideo(eventId: string, input: unknown): Promise<EventYoutubeAdminState> {
  if (typeof input !== "string" || !input.trim()) throw new EventYoutubeAdminError("Enter a YouTube link or video id.", 400);
  const videoId = parseYoutubeVideoId(input);
  if (!videoId) throw new EventYoutubeAdminError("That isn't a YouTube video link or 11-character video id — nothing was saved.", 400);
  const event = await requireEvent(eventId);

  let video: YoutubeVideoSnippet | null;
  try {
    video = await getVideoSnippet(videoId);
  } catch (err) {
    console.error(`[youtube-override] video lookup failed for ${videoId}: ${err instanceof Error ? err.message : String(err)}`);
    throw new EventYoutubeAdminError("Couldn't check the video with YouTube right now — nothing was saved. Try again shortly.", 502);
  }
  if (!video) throw new EventYoutubeAdminError(`YouTube has no video with id ${videoId} — nothing was saved.`, 400);
  if (!isVideoPlayable(video)) {
    throw new EventYoutubeAdminError(
      `Video ${videoId} can't be shown on the site (it must be public and allow embedding; it is ${video.privacyStatus}${video.embeddable ? "" : ", embedding disabled"}) — nothing was saved.`,
      400,
    );
  }

  await setEventVideo(event.id, video, null);
  return getEventYoutubeAdminState(event.id);
}

/** No video on this event, whatever the automated match finds. A previously chosen video's details stay on the row. */
export async function hideEventYoutubeVideo(eventId: string): Promise<EventYoutubeAdminState> {
  const event = await requireEvent(eventId);
  await hideEventVideo(event.id);
  return getEventYoutubeAdminState(event.id);
}

/** Removes the override: the event goes back to the automated artist match. */
export async function resetEventYoutubeToAuto(eventId: string): Promise<EventYoutubeAdminState> {
  const event = await requireEvent(eventId);
  await clearEventOverride(event.id);
  return getEventYoutubeAdminState(event.id);
}
