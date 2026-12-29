import { normalizeArtistName } from "./genreEnrichment";

/**
 * Artists' own channels whose name is not exactly the artist's name (PR 2B,
 * owner decision 2026-12-28). Recognised by CHANNEL ID, for that one artist
 * only, and only when one of the artist's own official pages links to the
 * channel — or the owner has approved it by hand. In doubt it stays out.
 *
 * Being listed only settles whose channel it is: every other rule for an own
 * channel still applies (exact name and a performance in the title, music
 * signal, length, embedding).
 */
export interface VerifiedArtistChannel {
  artist: string;
  channelId: string;
  /** The channel's name on YouTube, lower case. Used only for data stored without an id. */
  channelName: string;
  /** The official page that links to the channel, or "owner" for a manual approval. */
  verifiedBy: string;
  verifiedOn: string;
}

export const VERIFIED_ARTIST_CHANNELS: readonly VerifiedArtistChannel[] = [
  // His Mixcloud profile links to youtube.com/@stefansoaremusic2699, which is this channel's handle in the YouTube Data API;
  // the profile's Instagram is the one on his Amsterdam Dance Event artist page.
  { artist: "Stefan Soare", channelId: "UCIM5X8WeG7-Ajc2D0OnI3xQ", channelName: "stefan soare music", verifiedBy: "https://www.mixcloud.com/StefanSoaremusic/", verifiedOn: "2026-12-29" },
];

export function isVerifiedArtistChannel(artistNormalized: string, channelId: string): boolean {
  return VERIFIED_ARTIST_CHANNELS.some((c) => c.channelId === channelId && normalizeArtistName(c.artist) === artistNormalized);
}

/** Only for stored data that has no channel id. Never decides that a NEW video is on a verified channel. */
export function verifiedArtistChannelByName(artistNormalized: string, channelName: string | null | undefined): VerifiedArtistChannel | undefined {
  const name = (channelName ?? "").trim().toLowerCase();
  return VERIFIED_ARTIST_CHANNELS.find((c) => c.channelName === name && normalizeArtistName(c.artist) === artistNormalized);
}
