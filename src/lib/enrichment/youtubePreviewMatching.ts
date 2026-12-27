import { cleanArtistDisplayName, normalizeArtistName } from "./genreEnrichment";

export { cleanArtistDisplayName, normalizeArtistName };
import type { YoutubeSearchItem, YoutubeVideoDetails } from "./youtubeClient";

/**
 * Pure(-ish) YouTube Artist Preview matching orchestration — Rule A only
 * (feasibility audit 2026-09-25, approved for implementation the same day:
 * 100% precision, 0 wrong matches, 53.3% usable-preview coverage on a
 * 30-artist benchmark). The actual YouTube HTTP calls and the Postgres
 * cache are both passed in as small interfaces, exactly mirroring
 * genreEnrichment.ts's own pure/I-O split — this whole module is
 * unit-testable with in-memory fakes, no live DB or network required. Real
 * wiring lives in src/db/youtubePreview.ts.
 *
 * Query strategy departs from the audit's own manual per-artist
 * categorization in one deliberate way: the audit hand-labeled 4 of its 30
 * artists as "live acts" (queried "<artist> live") and the rest "<artist>
 * dj set" — a classification that isn't available for an arbitrary
 * production artist name, since events.artists carries no act-type
 * metadata (see src/db/schema.ts) and adding one would be exactly the kind
 * of broader artist-platform architecture V1 is scoped to avoid. Instead,
 * every artist is queried "<artist> dj set" first; "<artist> live" is
 * tried ONLY when that query yields zero structurally-eligible candidates
 * — a fallback, not a second broad variant issued unconditionally, so a
 * genuine live act (a marching band, a live-PA duo) that "dj set" doesn't
 * surface still gets a fair shot without doubling API usage for every
 * artist.
 *
 * Candidate selection (recency preference, 2026-09-27): within ONE query's
 * results, once every Rule A safety check has run (exact name, billed-names
 * limit, own/trusted channel, duration floor, embeddable, public), the
 * NEWEST of the resulting safe candidates is selected — see
 * selectNewestSafeCandidate below. This is a ranking improvement only, never
 * a matching-policy change: it chooses among an already-safe set, never
 * widens which candidates count as safe, and never imposes a maximum video
 * age (a lone safe 3-year-old candidate is still accepted). The
 * primary-vs-fallback relationship is untouched — a safe candidate from the
 * primary "<artist> dj set" query always wins over anything from the
 * "<artist> live" fallback, which only ever runs when the primary query
 * produced zero safe candidates; recency is never compared ACROSS the two
 * queries; only within whichever one is used.
 *
 * Trusted-channel short-suffix guard (2026-09-29): a confirmed false
 * positive ("Benji" matching inside the unrelated "Benji B | Boiler Room
 * London") showed that an exact-name match on a trusted third-party channel
 * is weaker evidence than on an artist's own channel, since a trusted
 * channel hosts many different artists. checkTrustedChannelSuffix (below)
 * narrows trusted-channel eligibility only — own-channel matching is
 * completely unaffected — see its own doc comment for the exact rule.
 */

export type PreviewStatus = "accepted" | "abstain";

/** An editor's decision that one video is unsuitable for one artist. Our own data, not YouTube API data: only the id and when. */
export interface RejectedVideo {
  videoId: string;
  rejectedAt: string;
}

export interface ArtistPreviewCacheEntry {
  artistNameNormalized: string;
  provider: "youtube";
  status: PreviewStatus;
  matchRule: "A" | null;
  query: string;
  videoId: string | null;
  videoTitle: string | null;
  channelId: string | null;
  channelTitle: string | null;
  evidence: unknown;
  manualBlock: boolean;
  /** Read from its own column; never written by the matcher, so no re-match can lose it (src/db/youtubePreview.ts). */
  rejectedVideos?: RejectedVideo[];
  matchedAt: Date;
  lastVerifiedAt: Date | null;
  expiresAt: Date;
}

export interface ArtistPreviewCacheStore {
  get(artistNameNormalized: string): Promise<ArtistPreviewCacheEntry | null>;
  set(entry: ArtistPreviewCacheEntry): Promise<void>;
}

export interface YoutubePreviewClient {
  searchVideos(query: string, maxResults: number): Promise<YoutubeSearchItem[]>;
  getVideoDetails(videoIds: string[]): Promise<YoutubeVideoDetails[]>;
}

export const MATCH_RULE = "A" as const;
// 50, the API maximum for one page (owner decision 2026-12-27; 15 before):
// a search.list call costs the same whatever maxResults is, and the eligible
// candidates are verified in ONE batched videos.list call (1 unit, up to 50
// ids) — so looking further down the ranking costs no extra quota.
export const MAX_SEARCH_RESULTS = 50;
export const MIN_DURATION_SECONDS = 20 * 60;

/**
 * YouTube video categories (snippet.categoryId) that are never a live gig or
 * DJ set — QA 2026-12-19, approved scope A. Deliberately conservative: only
 * categories that are obviously not music. Music ("10"), Entertainment
 * ("24"), People & Blogs ("22"), Film & Animation ("1"), Travel & Events
 * ("19"), Nonprofits ("29"), Comedy ("23"), Education ("27"), Howto &
 * Style ("26") and Gaming ("20", where streamed DJ sets sometimes land) are
 * all left alone — real DJ sets are uploaded under several of them. Real case: "Main Race | LIVE | FIA GT World Cup Macau 2026" on
 * the FIA channel (categoryId 17, Sports) was accepted for the artist "Fia"
 * as an own-channel match.
 */
export const NON_MUSIC_VIDEO_CATEGORIES: Readonly<Record<string, string>> = {
  "2": "Autos & Vehicles",
  "15": "Pets & Animals",
  "17": "Sports",
  "25": "News & Politics",
  "28": "Science & Technology",
};

/** True only for a known, obviously non-music category. An unknown or missing category is never a reason to reject. */
export function isNonMusicVideoCategory(categoryId: string | null | undefined): boolean {
  return categoryId != null && Object.prototype.hasOwnProperty.call(NON_MUSIC_VIDEO_CATEGORIES, categoryId);
}

function nonMusicCategoryReason(categoryId: string): string {
  return `category ${categoryId} (${NON_MUSIC_VIDEO_CATEGORIES[categoryId]}) is not music-related`;
}
const ACCEPTED_TTL_DAYS = 90;
const ABSTAIN_TTL_DAYS = 30;
export const VERIFY_STALE_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Globally-recognized third-party channels validated in the feasibility
 * audit, plus the live-set channels HÖR Berlin, Cercle, Mixmag and Keep Hush
 * (owner decision 2026-11-03) — never extended here without an explicit
 * decision. Exact (normalized) match only — no substring/fuzzy containment,
 * so "Not Tomorrowland Fanpage" or "Cercle Fan" never qualifies. A trusted
 * channel still needs the exact artist name in the title and passes the
 * short-continuation guard (checkTrustedChannelSuffix).
 */
export const TRUSTED_CHANNELS = new Set(["boiler room", "tomorrowland", "dgtl", "ukf on air", "hör berlin", "cercle", "mixmag", "keep hush"]);

/**
 * The four live channels added 2026-11-03 qualify only with their own
 * channel id, not just their name — channel names are not unique on
 * YouTube. Each id was verified 2026-11-06 against the YouTube Data API
 * (videos.list on one of the channel's own uploads returned this id with
 * this exact channel name).
 */
export const PINNED_TRUSTED_CHANNEL_IDS: ReadonlyMap<string, string> = new Map([
  ["hör berlin", "UCmfF7JZv26UUKyRedViGIlw"],
  ["cercle", "UCPKT_csvP72boVX0XrMtagQ"],
  ["mixmag", "UCQdCIrTpkhEH5Z8KPsn7NvQ"],
  ["keep hush", "UCQAnY_suiNH0MvdTHk5GiBA"],
]);

function isTrustedChannel(channelNormalized: string, channelId: string): boolean {
  if (!TRUSTED_CHANNELS.has(channelNormalized)) return false;
  const pinned = PINNED_TRUSTED_CHANNEL_IDS.get(channelNormalized);
  return pinned === undefined || pinned === channelId;
}

/**
 * The three generic/common-word collisions the audit actually surfaced
 * (Nat -> HÖR Berlin's own "NAT" resident, unconfirmed; Jersey -> "jersey
 * club" the genre, not an artist; Utopia -> a same-named "UTOPIA" brand
 * channel, unconfirmed identity) — a small, evidence-grounded denylist in
 * the same spirit as PLACEHOLDER_ARTIST_NAMES in genreEnrichment.ts, not a
 * general dictionary lookup (V1 has no corroboration signal — locale/bio
 * text — to distinguish a real generic-name collision from a genuine own
 * channel, so for these specific proven-risky names, own-channel matching
 * is deliberately not trusted at all; only a fully trusted third-party
 * channel can still accept them). Extend this set only when a new
 * production collision is actually confirmed, exactly like this one was.
 */
const AUDIT_CONFIRMED_GENERIC_COLLISION_NAMES = new Set(["nat", "jersey", "utopia"]);

/** Typographic apostrophes as the plain one: a lineup's "Sama’ Abdulhadi" and a title's "Sama' Abdulhadi" are the same name. Nothing else is folded. */
export function foldApostrophes(value: string): string {
  return value.replace(/[‘’ʼ]/g, "'");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * "warm up set for MEUTE" / "opening for MEUTE" / "support for MEUTE" —
 * confirmed live during 30-artist benchmark validation (2026-09-25):
 * Meute's own channel had uploaded another DJ's warm-up set, titled with
 * "for MEUTE" at the end, which otherwise cleanly passed own-channel +
 * exact-name-in-title. The artist named is the OBJECT of someone else's
 * set in this phrasing, never its subject — a targeted, deterministic
 * exclusion (not fuzzy matching), checked only against the text
 * immediately preceding the matched name.
 */
const SUPPORTING_ACT_CUE = /\b(?:warm(?:ing)?[\s-]?up(?:\s+set)?|opening|support(?:ing)?)\s+for\s*$/i;

/** Exact normalized artist name as a distinct phrase in the title — word-boundary aware over Unicode letters, so "Nat" never matches inside "Nathalie" — and never when the name is the OBJECT of someone else's set (see SUPPORTING_ACT_CUE). */
export function titleContainsExactName(title: string, cleanedName: string): boolean {
  const pattern = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(cleanedName)}([^\\p{L}\\p{N}]|$)`, "iu");
  const match = pattern.exec(title);
  if (!match) return false;
  const precedingText = title.slice(0, match.index + match[1].length);
  if (SUPPORTING_ACT_CUE.test(precedingText)) return false;
  return true;
}

export const MULTI_BILLING_SEPARATORS = /,|&|(?:\bx\b)|(?:\bvs\.?\b)|(?:\bb2b\b)/gi;
export const TITLE_STOP_MARKERS = /\||@|\bat\b|\blive\b|\bdj set\b|\bfestival\b|\bpresents\b|\bfull set\b/i;

/**
 * Titles that announce something other than a recorded performance — a
 * podcast or radio episode, a release preview (EP/LP/album), a studio or
 * talk video. The preview exists to show the artist playing out, so these
 * never qualify, even on the artist's own channel and over the 20-minute
 * floor. Root case (2026-11-14): "MAT ECLAIR PODCAST / 2024 New Years Eve
 * Special / EP Early Listen" on Mat Eclair's own channel was shown as the
 * preview for "A Proper House Party" at Pumpehuset.
 *
 * Deliberately specific phrases, not the bare word "mix" — "Live Mix at
 * Berghain" or a Mixmag upload must keep qualifying. The artist's own name
 * is removed from the title before testing, so a name that contains one of
 * these words ("Radio Slave", an artist called "Album") never trips it.
 */
export const NON_PERFORMANCE_TITLE_TERMS: readonly RegExp[] = [
  /\bpodcasts?\b/i,
  /\bepisodes?\b/i,
  /\bep\b/i, // "EP", "Ep. 12", "EP Early Listen"
  /\blp\b/i,
  /\balbums?\b/i,
  /\bearly listen\b/i,
  /\blistening (?:session|party)\b/i,
  /\bradio show\b/i,
  /\bessential mix\b/i,
  /\bguest mix\b/i,
  /\bcover[\s-]?mix(?:es)?\b/i, // "The Mixmag Cover Mix: Bicep" — a magazine's audio mix (2026-12-27)
  /\bmixtapes?\b/i,
  /\binterviews?\b/i,
  /\btutorials?\b/i,
  /\bmasterclass\b/i,
  /\bdocumentary\b/i,
  /\bstudio session\b/i,
  /\bin the studio\b/i,
  /\bmaking of\b/i,
  /\bhow i made\b/i,
  /\bbehind the scenes\b/i,
  /\btrack[\s-]by[\s-]track\b/i,
  /\bq\s*&\s*a\b/i,
];

function withoutArtistName(title: string, artistName: string): string {
  const name = artistName.trim();
  if (!name) return title;
  return title.replace(new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(name)}(?=[^\\p{L}\\p{N}]|$)`, "giu"), "$1 ");
}

/** The first non-performance term found in the title (with the artist's own name removed first), or null. */
export function nonPerformanceTitleTerm(title: string | null | undefined, artistName: string): string | null {
  if (!title) return null;
  const withoutName = withoutArtistName(title, artistName);
  for (const term of NON_PERFORMANCE_TITLE_TERMS) {
    const match = term.exec(withoutName);
    if (match) return match[0];
  }
  return null;
}

/**
 * Words that say the video IS a performance (2026-11-14). Required only for
 * a video on the artist's OWN channel: a trusted live channel (Boiler Room,
 * Cercle, ...) only uploads performances, but an artist's own channel also
 * holds vlogs, films and talk ("Ridin´ round NYC with Miss Bashful",
 * "A Daughter's Conviction | Full Movie | LMN", "'Friends' Power Hour" were
 * all accepted on own-channel + 20 minutes alone). Deliberately not the bare
 * "mix" or "at": a home mix or "Artist at Somewhere" says nothing about a
 * performance. Tested with the artist's own name removed, so a name like
 * "Set Mo" or "DJ Live" never documents itself.
 */
export const PERFORMANCE_TITLE_CUES: readonly RegExp[] = [
  /\blive\b/i, // "Live @ Ultra", "live set", "live from", "Live Mix at Berghain"
  /\blivestream\b/i,
  /\bset\b/i, // "DJ Set", "Full set", "Closing set", "b2b set"
  /\bb2b\b/i,
  /\bboiler room\b/i,
  /\bfestival\b/i,
  /\bconcert\b/i,
  /\bkoncert\b/i,
  /\bperformance\b/i,
  /\bshowcase\b/i,
  // Added 2026-11-14 after the read-only risk report on PR #211: these
  // marked real sets that the list above alone would have hidden
  // ("Mindloader @ The Dome", "MEUTE - Rooftop Session", "CøkiT | ... Dj
  // Marathon", "Backyard Djing"). The "@" symbol only — the word "at" still
  // does not count.
  /@/,
  /\bsessions?\b/i,
  /\bdj\b/i,
  /\bdjing\b/i,
];

export function hasPerformanceTitleCue(title: string | null | undefined, artistName: string): boolean {
  if (!title) return false;
  const withoutName = withoutArtistName(title, artistName);
  return PERFORMANCE_TITLE_CUES.some((cue) => cue.test(withoutName));
}

/**
 * Whether an already-accepted cached video still meets today's content
 * rules — used where a cached row is served (event page, VIDEO indicator,
 * risk report) and to decide that such a row must be matched again. "Own
 * channel" is decided exactly as checkStructuralEligibility does (channel
 * name equals the normalized artist name; that check runs before the
 * trusted-channel one), so the two can never disagree.
 */
export function cachedVideoMeetsContentRules(
  storedVideoTitle: string | null | undefined,
  storedChannelTitle: string | null | undefined,
  storedNameNormalized: string,
): boolean {
  const videoTitle = storedVideoTitle && foldApostrophes(storedVideoTitle);
  const channelTitle = storedChannelTitle && foldApostrophes(storedChannelTitle);
  const artistNameNormalized = foldApostrophes(storedNameNormalized);
  if (nonPerformanceTitleTerm(videoTitle, artistNameNormalized) !== null) return false;
  const ownChannel = (channelTitle ?? "").trim().toLowerCase() === artistNameNormalized;
  if (ownChannel && !hasPerformanceTitleCue(videoTitle, artistNameNormalized)) return false;
  if (!ownChannel && !cachedTrustedChannelIdentityOk(videoTitle, channelTitle, artistNameNormalized)) return false;
  return true;
}

/**
 * Trusted-channel identity rules for an already-cached match (2026-12-16).
 * The three name-boundary guards that decide a NEW trusted-channel match
 * (checkTrustedChannelSuffix, checkTrustedChannelPrefix,
 * trustedChannelSpaceContinuationOk) are re-applied to the stored title, so
 * a row accepted before one of them existed (LeLe -> "Lele Sacchi | Boiler
 * Room Milan: Apollo", Marius -> "Marius Reisser Boiler room Berlin DJ Set")
 * is no longer served, and is matched again from scratch by
 * getOrMatchArtistYoutubePreview — which can only pick a candidate that
 * passes today's rules, or abstain. Only rows on a trusted channel (by name)
 * are judged; own-channel rows have their own rule above, and anything else
 * is left as it is. The stored normalized name stands in for the cleaned
 * display name: all three guards match case-insensitively.
 */
function cachedTrustedChannelIdentityOk(
  videoTitle: string | null | undefined,
  channelTitle: string | null | undefined,
  artistNameNormalized: string,
): boolean {
  const channel = (channelTitle ?? "").trim();
  if (!videoTitle || !TRUSTED_CHANNELS.has(channel.toLowerCase())) return true;
  return (
    checkTrustedChannelSuffix(videoTitle, artistNameNormalized, channel).safe &&
    checkTrustedChannelPrefix(videoTitle, artistNameNormalized, channel).safe &&
    trustedChannelSpaceContinuationOk(videoTitle, artistNameNormalized, channel)
  );
}

/**
 * How many distinct names the title bills before the first
 * venue/event-descriptor marker (e.g. "Sub Focus, Dimension, Culture Shock
 * & 1991: LA Livestream | ..." -> 4; "Kasper Bjørke & Sexy Lazer ... at
 * STRØM" -> 2, tolerated as a two-person B2B). Deterministic string
 * splitting only — never fuzzy similarity.
 */
export function countBilledNames(title: string): number {
  const stop = title.match(TITLE_STOP_MARKERS);
  const relevant = stop ? title.slice(0, stop.index) : title;
  return relevant
    .split(MULTI_BILLING_SEPARATORS)
    .map((s) => s.trim())
    .filter(Boolean).length;
}

export type ChannelMatch = "own" | "trusted";

export interface StructuralCheck {
  eligible: boolean;
  channelMatch: ChannelMatch | null;
  reason: string | null;
}

/**
 * Trusted-channel-only short-suffix guard (2026-09-29, confirmed Rule A false
 * positive: "Benji" matched inside "Benji B | Boiler Room London", a
 * different, unrelated artist — see this repo's own investigation notes).
 * A trusted third-party channel (Boiler Room, Tomorrowland, DGTL, UKF on
 * air) hosts sets from many different artists, so an exact-name match there
 * is weaker evidence than an own-channel match: the title can continue past
 * the matched name with ANOTHER short stage name/initial that
 * titleContainsExactName's word-boundary check cannot distinguish from a
 * harmless continuation, since "Benji" is a valid strict prefix of "Benji
 * B" under that check alone. Never applied to own-channel matches (see the
 * two call sites below) — an artist's own channel naming a set after
 * themselves is not ambiguous in the same way.
 *
 * Deliberately narrow, NOT a general allow-list (2026-09-29 review): only a
 * small, curated set of continuations is treated as safe — the existing
 * TITLE_STOP_MARKERS vocabulary, a short explicit collaboration-connector
 * list (b2b/x/vs/ft/feat/w — already tolerated as legitimate multi-billing
 * separators by countBilledNames), and the first word of the channel's own
 * name (e.g. "Boiler" in "Stenny Boiler Room Munich DJ Set"). Anything else
 * that reads as a short (<=2 letter/digit) token immediately after the
 * match — introduced by a space, colon, or dash (ASCII hyphen "-", en dash
 * "–", or em dash "—" — treated identically, since all three are used
 * interchangeably as title separators by different channels/creators),
 * glued or spaced — is treated as AMBIGUOUS and rejected, forcing
 * abstention rather than a possibly-wrong preview, even if it later turns
 * out to be a harmless version tag (e.g. "V2"): this check has no way to
 * tell a real distinct artist from a coincidental short tag, so it
 * deliberately declines rather than guesses. A glued apostrophe/
 * typographic-quote continuation (e.g. "Sama' Abdulhadi") is the one
 * unconditional exception, because it continues the same name grammatically
 * rather than introducing a new one — unlike a dash or colon, which
 * conventionally separate clauses/titles. A dash that is part of the
 * artist's OWN name (e.g. "MCR-T") is unaffected either way, since it's
 * consumed by the cleanedName match itself before this function ever looks
 * at what follows.
 */
export const TRUSTED_CHANNEL_SAFE_CONTINUATION_WORDS = new Set([
  "b2b",
  "x",
  "vs",
  "ft",
  "feat",
  "w",
  "live",
  "at",
  "dj",
  "set",
  "festival",
  "presents",
  "full",
]);

function checkTrustedChannelSuffix(title: string, cleanedName: string, channelTitle: string): { safe: boolean; reason: string | null } {
  const pattern = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(cleanedName)}([^\\p{L}\\p{N}]|$)`, "iu");
  const match = pattern.exec(title);
  if (!match) return { safe: true, reason: null }; // caller already confirmed a match exists

  const rest = title.slice(match.index + match[1].length + cleanedName.length);
  if (rest.length === 0) return { safe: true, reason: null };
  if (/^['’]/.test(rest)) return { safe: true, reason: null }; // glued apostrophe — same name, not a separator

  const afterSeparators = rest.replace(/^[\s\-–—:|,@]+/u, ""); // – en dash, — em dash — same treatment as ASCII hyphen
  const tokenMatch = /^\p{L}[\p{L}\p{N}]*/u.exec(afterSeparators);
  if (!tokenMatch) return { safe: true, reason: null }; // nothing name-like follows

  const token = tokenMatch[0];
  const tokenLower = token.toLowerCase();
  const channelFirstWord = channelTitle.trim().toLowerCase().split(/\s+/)[0] ?? "";
  if (TRUSTED_CHANNEL_SAFE_CONTINUATION_WORDS.has(tokenLower) || tokenLower === channelFirstWord || token.length >= 3) {
    return { safe: true, reason: null };
  }
  return {
    safe: false,
    reason: `possible distinct stage name — trusted-channel match with a short, unrecognized continuation ("${token}")`,
  };
}

/**
 * Trusted-channel-only preceding-word guard (2026-12-04) — the mirror image
 * of checkTrustedChannelSuffix. Confirmed false positive: "Neumann" (Culture
 * Box lineup) matched "Kosmos Chemnitz - em.ævi B2B Vincent Neumann | HÖR -
 * June 8 / 2024" on HÖR BERLIN — the lineup name was only the LAST part of a
 * longer, different stage name. If the word directly before the matched name
 * is joined to it by spaces only, it may be part of that same name, so the
 * match is rejected (abstain) unless that word is one of the known safe
 * words (TRUSTED_CHANNEL_SAFE_CONTINUATION_WORDS: "b2b", "x", "ft", "dj",
 * "live", ...), a word of the channel's own name, or contains a digit. Any
 * separator before the name keeps it safe, so the usual "Venue - Artist |
 * HÖR", "A & B", "[FULL SET] Artist" and "Artist | Boiler Room" formats are
 * untouched. Never applied to own-channel matches.
 */
function checkTrustedChannelPrefix(title: string, cleanedName: string, channelTitle: string): { safe: boolean; reason: string | null } {
  const pattern = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(cleanedName)}([^\\p{L}\\p{N}]|$)`, "iu");
  const match = pattern.exec(title);
  if (!match) return { safe: true, reason: null };
  const before = title.slice(0, match.index + match[1].length);
  const wordBefore = /(?:^|[^\p{L}\p{N}])(\p{L}[\p{L}\p{N}]*)\s+$/u.exec(before);
  if (!wordBefore) return { safe: true, reason: null }; // start of title, or a separator precedes the name
  const token = wordBefore[1];
  const tokenLower = token.toLowerCase();
  const channelWords = channelTitle.trim().toLowerCase().split(/\s+/);
  if (TRUSTED_CHANNEL_SAFE_CONTINUATION_WORDS.has(tokenLower) || channelWords.includes(tokenLower) || /\p{N}/u.test(token)) {
    return { safe: true, reason: null };
  }
  return {
    safe: false,
    reason: `possible distinct stage name — trusted-channel match preceded by an unrecognized word ("${token}")`,
  };
}

/**
 * Trusted-channel space-continuation guard — enforced 2026-12-16, moved here
 * unchanged from the report-only replay (youtubePreviewRuleReplay.ts, rule
 * "trusted_channel_space_continuation", proposed 2026-10-14). The
 * short-suffix guard above only rejects a 1-2 character continuation, so a
 * longer second word slipped through: confirmed false positives DASHA ->
 * "Dasha Rush Boiler Room x ...", LeLe -> "Lele Sacchi | Boiler Room Milan:
 * Apollo", Marius -> "Marius Reisser Boiler room Berlin DJ Set". On a
 * trusted channel, a word that follows the name after only spaces must be a
 * known safe word (TRUSTED_CHANNEL_SAFE_CONTINUATION_WORDS), the channel's
 * own first word ("Boiler"), or contain a digit; otherwise abstain. A
 * separator (| - – — : , @) after the name keeps it safe. Never applied to
 * own-channel matches.
 */
export function trustedChannelSpaceContinuationOk(title: string, cleanedName: string, channelTitle: string): boolean {
  const pattern = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(cleanedName)}([^\\p{L}\\p{N}]|$)`, "iu");
  const match = pattern.exec(title);
  if (!match) return true;
  const rest = title.slice(match.index + match[1].length + cleanedName.length);
  const spaced = /^ +(\p{L}[\p{L}\p{N}]*)/u.exec(rest);
  if (!spaced) return true; // end of title, or a separator (| - – — : , @) starts a new clause
  const token = spaced[1];
  const lower = token.toLowerCase();
  const channelFirstWord = channelTitle.trim().toLowerCase().split(/\s+/)[0] ?? "";
  return TRUSTED_CHANNEL_SAFE_CONTINUATION_WORDS.has(lower) || lower === channelFirstWord || /\p{N}/u.test(token);
}

export function checkStructuralEligibility(rawCleanedName: string, rawNormalized: string, rawItem: YoutubeSearchItem): StructuralCheck {
  const cleanedName = foldApostrophes(rawCleanedName);
  const normalized = foldApostrophes(rawNormalized);
  const item = { ...rawItem, title: foldApostrophes(rawItem.title), channelTitle: foldApostrophes(rawItem.channelTitle) };
  if (!titleContainsExactName(item.title, cleanedName)) {
    return { eligible: false, channelMatch: null, reason: "title does not contain the exact artist name" };
  }
  const nonPerformance = nonPerformanceTitleTerm(item.title, cleanedName);
  if (nonPerformance) {
    return { eligible: false, channelMatch: null, reason: `title marks it as non-performance content ("${nonPerformance}") — not a live/DJ set` };
  }
  const billed = countBilledNames(item.title);
  if (billed >= 3) {
    return { eligible: false, channelMatch: null, reason: `title bills ${billed} artists (3+ excluded — diluted lineup stream)` };
  }
  const channelNormalized = item.channelTitle.trim().toLowerCase();
  const ownChannel = channelNormalized === normalized;
  const trustedChannel = isTrustedChannel(channelNormalized, item.channelId);

  const acceptTrusted = (): StructuralCheck => {
    const suffixCheck = checkTrustedChannelSuffix(item.title, cleanedName, item.channelTitle);
    if (!suffixCheck.safe) return { eligible: false, channelMatch: null, reason: suffixCheck.reason };
    const prefixCheck = checkTrustedChannelPrefix(item.title, cleanedName, item.channelTitle);
    if (!prefixCheck.safe) return { eligible: false, channelMatch: null, reason: prefixCheck.reason };
    if (!trustedChannelSpaceContinuationOk(item.title, cleanedName, item.channelTitle)) {
      return {
        eligible: false,
        channelMatch: null,
        reason: "possible distinct stage name — trusted-channel match followed by an unrecognized word after only a space",
      };
    }
    return { eligible: true, channelMatch: "trusted", reason: null };
  };

  if (AUDIT_CONFIRMED_GENERIC_COLLISION_NAMES.has(normalized)) {
    if (trustedChannel) return acceptTrusted();
    return { eligible: false, channelMatch: null, reason: "generic/common-word name — own-channel match alone is not sufficient in Rule A" };
  }
  if (ownChannel) {
    if (!hasPerformanceTitleCue(item.title, cleanedName)) {
      return { eligible: false, channelMatch: null, reason: "own-channel title has no performance cue (live, set, b2b, festival, @, session, dj, ...)" };
    }
    return { eligible: true, channelMatch: "own", reason: null };
  }
  if (trustedChannel) return acceptTrusted();
  return { eligible: false, channelMatch: null, reason: "channel is neither the artist's own nor an allow-listed trusted channel" };
}

interface EligibleCandidate {
  videoId: string;
  title: string;
  channelId: string;
  channelTitle: string;
  channelMatch: ChannelMatch;
  publishedAt: string;
}

interface MatchAttempt {
  query: string;
  candidatesReturned: number;
  structurallyEligible: (EligibleCandidate & { reason?: string })[];
  rejected: { videoId: string; title: string; channelTitle: string; reason: string }[];
  verified: YoutubeVideoDetails[];
  selected: EligibleCandidate | null;
  rejectedAfterVerification: { videoId: string; reason: string }[];
}

/**
 * One query -> structural filter (no API cost) -> a SINGLE batched
 * videos.list call for every structurally-eligible candidate (1 quota unit
 * total, regardless of count) -> collect every candidate that also clears
 * duration/embeddable/public, then select the NEWEST of those (recency
 * preference, 2026-09-27 — see selectNewestSafeCandidate; search rank never
 * matters for the final pick, only for which candidates get a videos.list
 * call in the first place). This is what lets a lower-ranked candidate beat
 * an invalid rank-1 result, and a newer safe candidate beat an older safe
 * one, without costing more than one search + one batched enrichment call.
 */
async function attemptMatch(
  cleanedName: string,
  normalized: string,
  query: string,
  client: YoutubePreviewClient,
  rejectedIds: ReadonlySet<string>,
): Promise<MatchAttempt> {
  const results = await client.searchVideos(query, MAX_SEARCH_RESULTS);
  const structurallyEligible: EligibleCandidate[] = [];
  const rejected: MatchAttempt["rejected"] = [];
  for (const item of results) {
    if (rejectedIds.has(item.videoId)) {
      rejected.push({ videoId: item.videoId, title: item.title, channelTitle: item.channelTitle, reason: "rejected by an editor for this artist" });
      continue;
    }
    const check = checkStructuralEligibility(cleanedName, normalized, item);
    if (check.eligible && check.channelMatch) {
      structurallyEligible.push({
        videoId: item.videoId,
        title: item.title,
        channelId: item.channelId,
        channelTitle: item.channelTitle,
        channelMatch: check.channelMatch,
        publishedAt: item.publishedAt,
      });
    } else {
      rejected.push({ videoId: item.videoId, title: item.title, channelTitle: item.channelTitle, reason: check.reason ?? "ineligible" });
    }
  }

  if (structurallyEligible.length === 0) {
    return { query, candidatesReturned: results.length, structurallyEligible, rejected, verified: [], selected: null, rejectedAfterVerification: [] };
  }

  const verified = await client.getVideoDetails(structurallyEligible.map((c) => c.videoId));
  const byId = new Map(verified.map((d) => [d.videoId, d]));
  const rejectedAfterVerification: { videoId: string; reason: string }[] = [];
  const safeCandidates: EligibleCandidate[] = [];
  for (const candidate of structurallyEligible) {
    const detail = byId.get(candidate.videoId);
    if (!detail) {
      rejectedAfterVerification.push({ videoId: candidate.videoId, reason: "no videos.list result returned" });
      continue;
    }
    if (detail.durationSeconds < MIN_DURATION_SECONDS) {
      rejectedAfterVerification.push({ videoId: candidate.videoId, reason: `duration ${detail.durationSeconds}s below the 20-minute floor` });
      continue;
    }
    if (!detail.embeddable) {
      rejectedAfterVerification.push({ videoId: candidate.videoId, reason: "not embeddable" });
      continue;
    }
    if (detail.privacyStatus !== "public") {
      rejectedAfterVerification.push({ videoId: candidate.videoId, reason: `privacyStatus is "${detail.privacyStatus}", not public` });
      continue;
    }
    if (detail.categoryId != null && isNonMusicVideoCategory(detail.categoryId)) {
      rejectedAfterVerification.push({ videoId: candidate.videoId, reason: nonMusicCategoryReason(detail.categoryId) });
      continue;
    }
    safeCandidates.push(candidate);
  }
  const selected = selectNewestSafeCandidate(safeCandidates);

  return { query, candidatesReturned: results.length, structurallyEligible, rejected, verified, selected, rejectedAfterVerification };
}

/**
 * Recency preference among already-safe candidates (2026-09-27 — a ranking
 * change only, never a matching-policy change): `safeCandidates` has
 * already cleared every Rule A check this module enforces (exact name,
 * channel, billed-names, duration floor, embeddable, public) — this
 * function only decides WHICH of those already-safe candidates to prefer,
 * never whether one is safe. Picks the newest by `publishedAt`; a safe
 * 3-year-old candidate still wins over no candidate at all when it's the
 * only safe one — there is no maximum-age cutoff, only a preference for
 * newer among an already-safe set. Ties or an unparseable publishedAt fall
 * back to original search-rank order (the earlier candidate in the array)
 * so selection stays fully deterministic.
 */
function selectNewestSafeCandidate(safeCandidates: EligibleCandidate[]): EligibleCandidate | null {
  if (safeCandidates.length === 0) return null;
  let best = safeCandidates[0];
  let bestTime = Date.parse(best.publishedAt);
  for (let i = 1; i < safeCandidates.length; i++) {
    const candidate = safeCandidates[i];
    const time = Date.parse(candidate.publishedAt);
    if (Number.isNaN(time)) continue;
    if (Number.isNaN(bestTime) || time > bestTime) {
      best = candidate;
      bestTime = time;
    }
  }
  return best;
}

function computeExpiry(status: PreviewStatus, now: Date): Date {
  const days = status === "accepted" ? ACCEPTED_TTL_DAYS : ABSTAIN_TTL_DAYS;
  return new Date(now.getTime() + days * DAY_MS);
}

/**
 * Runs the full Rule A matching flow for one artist name — no cache
 * involved (callers go through getOrMatchArtistYoutubePreview for that).
 * Never throws for "no match found"; only for a genuine API failure
 * (network error, non-2xx, missing key), which the caller (db/
 * youtubePreview.ts, mirroring enrichEventGenre's own per-artist try/catch)
 * treats as "no preview" rather than letting it propagate.
 */
export async function matchArtistYoutubePreview(
  artistNameRaw: string,
  client: YoutubePreviewClient,
  rejectedIds: ReadonlySet<string> = new Set(),
): Promise<Omit<ArtistPreviewCacheEntry, "provider" | "manualBlock" | "rejectedVideos" | "lastVerifiedAt" | "expiresAt" | "matchedAt">> {
  const cleaned = cleanArtistDisplayName(artistNameRaw);
  const normalized = normalizeArtistName(cleaned);

  const primaryQuery = `${cleaned} dj set`;
  const primaryAttempt = await attemptMatch(cleaned, normalized, primaryQuery, client, rejectedIds);

  let finalAttempt = primaryAttempt;
  let fallbackAttempt: MatchAttempt | null = null;
  if (!primaryAttempt.selected) {
    const fallbackQuery = `${cleaned} live`;
    fallbackAttempt = await attemptMatch(cleaned, normalized, fallbackQuery, client, rejectedIds);
    if (fallbackAttempt.selected) finalAttempt = fallbackAttempt;
  }

  const evidence = { rawArtistName: artistNameRaw, cleanedName: cleaned, primaryAttempt, fallbackAttempt };

  if (!finalAttempt.selected) {
    return {
      artistNameNormalized: normalized,
      status: "abstain",
      matchRule: null,
      query: fallbackAttempt ? `${primaryQuery} | ${fallbackAttempt.query}` : primaryQuery,
      videoId: null,
      videoTitle: null,
      channelId: null,
      channelTitle: null,
      evidence,
    };
  }

  return {
    artistNameNormalized: normalized,
    status: "accepted",
    matchRule: MATCH_RULE,
    query: finalAttempt.query,
    videoId: finalAttempt.selected.videoId,
    videoTitle: finalAttempt.selected.title,
    channelId: finalAttempt.selected.channelId,
    channelTitle: finalAttempt.selected.channelTitle,
    evidence,
  };
}

/**
 * True when the stored evidence already records the category of `videoId`:
 * either from a re-verification (verifiedCategoryId) or from the
 * videos.list details stored with the match itself (QA 2026-12-19).
 */
export function hasCheckedCategory(evidence: unknown, videoId: string): boolean {
  if (!evidence || typeof evidence !== "object") return false;
  const ev = evidence as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(ev, "verifiedCategoryId")) return true;
  for (const key of ["primaryAttempt", "fallbackAttempt"]) {
    const attempt = ev[key] as { verified?: unknown } | null | undefined;
    if (!attempt || !Array.isArray(attempt.verified)) continue;
    const detail = (attempt.verified as Record<string, unknown>[]).find((d) => d && d.videoId === videoId);
    if (detail && Object.prototype.hasOwnProperty.call(detail, "categoryId")) return true;
  }
  return false;
}

export function isRejectedVideo(rejectedVideos: readonly RejectedVideo[] | null | undefined, videoId: string | null): boolean {
  return videoId !== null && (rejectedVideos ?? []).some((r) => r.videoId === videoId);
}

function evidenceObject(evidence: unknown): Record<string, unknown> {
  return evidence && typeof evidence === "object" && !Array.isArray(evidence) ? (evidence as Record<string, unknown>) : {};
}

/**
 * An accepted entry after a successful videos.list call for its video:
 * still public, embeddable and (for an automatic match) music -> kept, with
 * the title and channel YouTube reports now; otherwise, or when YouTube no
 * longer returns the video (`detail` undefined) -> abstain, with the video's
 * data removed. Shared by the lookup below and the daily data refresh
 * (src/db/youtubeDataRetention.ts), so both decide the same way.
 */
export function reverifiedEntry(cached: ArtistPreviewCacheEntry, detail: YoutubeVideoDetails | undefined, now: Date): ArtistPreviewCacheEntry {
  const nonMusicCategory = cached.matchRule === MATCH_RULE && detail != null && isNonMusicVideoCategory(detail.categoryId);
  const priorEvidence = evidenceObject(cached.evidence);
  if (detail && detail.embeddable && detail.privacyStatus === "public" && !nonMusicCategory) {
    const evidence: Record<string, unknown> = { ...priorEvidence, verifiedCategoryId: detail.categoryId ?? null };
    delete evidence.refreshFailedSince;
    return {
      ...cached,
      videoTitle: detail.title ?? cached.videoTitle,
      channelId: detail.channelId ?? cached.channelId,
      channelTitle: detail.channelTitle ?? cached.channelTitle,
      lastVerifiedAt: now,
      evidence,
    };
  }
  return {
    ...cached,
    status: "abstain",
    matchRule: null,
    videoId: null,
    videoTitle: null,
    channelId: null,
    channelTitle: null,
    evidence: {
      ...priorEvidence,
      reverificationFailedAt: now.toISOString(),
      lastKnownVideoId: cached.videoId,
      ...(nonMusicCategory && detail ? { reverificationFailedReason: nonMusicCategoryReason(detail.categoryId as string) } : {}),
    },
    lastVerifiedAt: now,
    expiresAt: computeExpiry("abstain", now),
  };
}

/**
 * Cache-first single-artist lookup, mirroring
 * genreEnrichment.ts::getOrLookupArtistGenre exactly. A fresh (unexpired)
 * cache entry is returned as-is UNLESS it's an accepted match whose
 * embeddable/public status hasn't been re-checked in VERIFY_STALE_DAYS —
 * then a single cheap videos.list call (never a new search) re-verifies it
 * and flips it to "abstain" if the video is no longer public/embeddable
 * (item 9: re-verify before serving, degrade safely, never re-search
 * unnecessarily).
 */
export async function getOrMatchArtistYoutubePreview(
  artistNameRaw: string,
  cache: ArtistPreviewCacheStore,
  client: YoutubePreviewClient,
  now: Date = new Date(),
): Promise<ArtistPreviewCacheEntry> {
  const cleanedName = cleanArtistDisplayName(artistNameRaw);
  const normalized = normalizeArtistName(cleanedName);
  const cached = await cache.get(normalized);
  // A match accepted before today's content rules (a podcast episode, an
  // own-channel video with no performance cue) is not trusted as fresh: it
  // is matched again from scratch, which can only pick a candidate that
  // passes today's rules.
  // The same goes for a video an editor has rejected since.
  const acceptedUnderOlderRules =
    cached?.status === "accepted" &&
    (!cachedVideoMeetsContentRules(cached.videoTitle, cached.channelTitle, normalized) || isRejectedVideo(cached.rejectedVideos, cached.videoId));

  if (cached && !acceptedUnderOlderRules && cached.expiresAt.getTime() > now.getTime()) {
    if (cached.status !== "accepted" || !cached.videoId) return cached;
    // Category filter (QA 2026-12-19): an automatic Rule A match whose
    // video category was never checked (every row cached before the filter)
    // is re-verified now with one videos.list call — never a new search.
    // Hand-picked rows (any other match rule) are never judged by category.
    const isRuleA = cached.matchRule === MATCH_RULE;
    const categoryUnchecked = isRuleA && !hasCheckedCategory(cached.evidence, cached.videoId);
    const verifiedAt = cached.lastVerifiedAt ?? cached.matchedAt;
    const staleSince = now.getTime() - verifiedAt.getTime();
    if (!categoryUnchecked && staleSince < VERIFY_STALE_DAYS * DAY_MS) return cached;

    const [detail] = await client.getVideoDetails([cached.videoId]);
    const reverified = reverifiedEntry(cached, detail, now);
    await cache.set(reverified);
    return reverified;
  }

  const result = await matchArtistYoutubePreview(artistNameRaw, client, new Set((cached?.rejectedVideos ?? []).map((r) => r.videoId)));
  const entry: ArtistPreviewCacheEntry = {
    ...result,
    provider: "youtube",
    manualBlock: cached?.manualBlock ?? false,
    ...(cached?.rejectedVideos ? { rejectedVideos: cached.rejectedVideos } : {}),
    matchedAt: now,
    lastVerifiedAt: result.status === "accepted" ? now : null,
    expiresAt: computeExpiry(result.status, now),
  };
  await cache.set(entry);
  return entry;
}
