/**
 * Approved third-party YouTube channels (PR 2A, owner decision 2026-12-28).
 * Replaces the earlier name-only list: a channel is recognised by its
 * CHANNEL ID, and the channel alone is never enough — the video's own title
 * must also show a performance, either with an explicit cue
 * (EXPLICIT_PERFORMANCE_CUES) or in the fixed format the channel uses for
 * its filmed sets (`formats`). Never extended without an explicit decision.
 *
 * Every id was read from the YouTube Data API on 2026-12-28 (videos.list on
 * one of the channel's own uploads, or channels.list by handle), and the
 * formats from each channel's 50 latest upload titles.
 *
 * What this cannot see: whether the picture moves. A title is metadata, so
 * a video accepted here is metadata-screened, never audiovisually verified.
 */
export interface TrustedChannel {
  id: string;
  /** The channel's name on YouTube, lower case. Used only for data stored without an id. */
  name: string;
  /** Title formats, beyond the explicit cues, that this channel uses for filmed sets only. */
  formats: readonly RegExp[];
  /** Formats of this channel's own audio-only series. */
  excluded?: readonly RegExp[];
  /** The title as the artist-name and billing checks should read it, where the channel's format would confuse them. */
  nameTitle?: (title: string) => string;
}

/** Says in plain words that the video is a performance, on any approved channel. */
export const EXPLICIT_PERFORMANCE_CUES: readonly RegExp[] = [
  /\b(?:dj|live|full|closing|opening|sunset|sunrise|hybrid|vinyl|groove|b2b)[\s-]+(?:dj[\s-]+)?set\b/i,
  /\bfull (?:live |dj )?(?:performance|show|concert)\b/i,
  /\blive (?:from|at|in|on|performance|concert|session)\b/i,
  /\blive\s*@/i,
  /\(live\)/i,
];

const DESCRIPTORS = String.raw`(?:deep|tech|progressive|melodic|minimal|hard|acid|afro|uk|house|techno|ukg|garage|disco|electro|trance|breaks|bass|jungle|dnb|d&b|drum & bass|drum and bass|dubstep|sunset|sunrise|closing|opening)`;
const DESCRIPTORS_BEFORE_SET = new RegExp(String.raw`\s+${DESCRIPTORS}(?:(?:\s*[,&/]\s*|\s+)(?:and\s+)?${DESCRIPTORS})*(?=\s+dj set\b)`, "i");

/** DJ Mag puts genres or a time of day between the artist and "DJ Set": "Max Styler House & Techno DJ Set". */
function withoutSetDescriptors(title: string): string {
  return title.replace(DESCRIPTORS_BEFORE_SET, "");
}

const YEAR = String.raw`\b20\d\d\b`;
/** 21.12.2026, (11.12.2026), 12-23-2026, 17-12-26 — how the radio channels date a filmed studio session. */
const DATE = String.raw`\(?\d{1,2}[./-]\d{1,2}[./-](?:20)?\d\d\b`;

/** "Ellen Allien B2B Matrixxman / August 27 / 8pm-10pm" — HÖR's own older title format. */
const HOR_SLOT = /\/\s*(?:january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{1,2}\s*\//i;

export const TRUSTED_CHANNEL_LIST: readonly TrustedChannel[] = [
  // Approved before PR 2A.
  { name: "boiler room", id: "UCGBpxWJr9FNOcFYA5GkKrMg", formats: [/\bboiler room\b/i] },
  { name: "tomorrowland", id: "UCsN8M73DMWa8SPp5o_0IAQQ", formats: [new RegExp(String.raw`\btomorrowland\b.*${YEAR}`, "i")], excluded: [/\bfriendship mix\b/i, /\bone world radio\b/i] },
  { name: "dgtl festival", id: "UCXAuu4lli9oBgKZVGapNvBw", formats: [new RegExp(String.raw`\bdgtl\b.*${YEAR}`, "i")] },
  { name: "ukf on air", id: "UCpYkkFDnvHka9CBuwxPpqXw", formats: [/\bukf invites at\b/i, /\bukf\d\d\b/i, /\bb2b\b/i] },
  { name: "hör berlin", id: "UCmfF7JZv26UUKyRedViGIlw", formats: [new RegExp(String.raw`\bhör\b.*${YEAR}`, "iu"), HOR_SLOT] },
  { name: "cercle", id: "UCPKT_csvP72boVX0XrMtagQ", formats: [/\bfor cercle\b/i] },
  { name: "mixmag", id: "UCQdCIrTpkhEH5Z8KPsn7NvQ", formats: [/\bmixmag lab\b/i, /\bin the lab\b/i, /\bburn energy tour\b/i] },
  { name: "keep hush", id: "UCQAnY_suiNH0MvdTHk5GiBA", formats: [/\bkeep hush live\b/i] },
  // Wave 1.
  { name: "dj mag", id: "UCJEKlziKdxoos1qbptjGgLg", formats: [], nameTitle: withoutSetDescriptors },
  { name: "beatport", id: "UCyEMqKQPGdj8wKVKt2-agbQ", formats: [] },
  { name: "defected records", id: "UCnOxaDXBiBXg9Nn9hKWu6aw", formats: [] },
  { name: "kexp", id: "UC3I2GFN_F8WudD_2jUZbojA", formats: [] },
  { name: "arte concert", id: "UC-smeLB9AnOTeypr1YyjJ3A", formats: [] },
  { name: "verknipt", id: "UCLsL15BKM8xltTCGKjMow8A", formats: [/@\s*verknipt\b/i, /\bf2f\b/i] },
  { name: "gotec club", id: "UCFCCYsnnuGFdDDJ4FkykOlg", formats: [/\bfloor\b.*\bgotec club\b.*\bset\b/i], nameTitle: (t) => t.replace(/ I /g, " | ") }, // "DJ SEXSTASY I Main Floor": a capital I as the separator
  { name: "fury hard techno festival", id: "UCiJ7fKwnUdwbWDz5QPIZfEQ", formats: [/@\s*fury\b/i] },
  { name: "electric castle", id: "UCcZ8CMdWgDPnz5whTTW-tVA", formats: [new RegExp(String.raw`(?:\bat|@) electric castle ${YEAR}`, "i")] },
  // Wave 2: radio stations that film the DJ in the studio. Same terms as any other live recording.
  { name: "kiosk radio", id: "UCal_TyiLk79vN9-OzEzUM6A", formats: [new RegExp(String.raw`@\s*kiosk radio\s+${DATE}`, "i")] },
  { name: "the lot radio", id: "UCJOtExbMu0RqIdiE4nMUPxQ", formats: [new RegExp(String.raw`@\s*the\s?lot\s?radio\s+${DATE}`, "i")] },
  { name: "drift radio", id: "UCFe4SquDWFIgjC_z3XiH_eg", formats: [new RegExp(String.raw`@\s*drift radio\s+${DATE}`, "i")] },
  // Rinse also uploads plain radio shows ("X | Rinse FM", "X B2B Y | Rinse FM"), so only the explicit cues count here.
  { name: "rinse fm", id: "UCgGfSxNOBkJDtCQ932iQU7Q", formats: [] },
  { name: "radio panini", id: "UCC_jGjTFeNFeDtMzr-kRZOg", formats: [new RegExp(String.raw`@\s*radio panini\s+${DATE}`, "i")] },
];

const BY_ID: ReadonlyMap<string, TrustedChannel> = new Map(TRUSTED_CHANNEL_LIST.map((c) => [c.id, c]));
const BY_NAME: ReadonlyMap<string, TrustedChannel> = new Map(TRUSTED_CHANNEL_LIST.map((c) => [c.name, c]));

export const trustedChannelById = (id: string): TrustedChannel | undefined => BY_ID.get(id);

/** Only for stored data that has no channel id. Never decides that a NEW video is from an approved channel. */
export const trustedChannelByName = (name: string | null | undefined): TrustedChannel | undefined => BY_NAME.get((name ?? "").trim().toLowerCase());

/** True when the title itself shows a performance on this channel. `title` must have the artist's name removed. */
export function trustedTitleShowsPerformance(channel: TrustedChannel, title: string): boolean {
  if (channel.excluded?.some((p) => p.test(title))) return false;
  return EXPLICIT_PERFORMANCE_CUES.some((p) => p.test(title)) || channel.formats.some((p) => p.test(title));
}
