import { cleanArtistDisplayName, normalizeArtistName } from "./genreEnrichment";

export { cleanArtistDisplayName, normalizeArtistName };
import { decodeHtmlEntities, type YoutubeSearchItem, type YoutubeVideoDetails } from "./youtubeClient";
import { splitB2bPair } from "./b2bPair";
import { isApprovedVideo, type ReviewCandidate, type VideoReview } from "./youtubeVideoReview";
import { trustedChannelById, trustedChannelByName, trustedTitleShowsPerformance, type TrustedChannel } from "./youtubeTrustedChannels";
import { isVerifiedArtistChannel, verifiedArtistChannelByName } from "./youtubeArtistChannels";
import { selectPreferredVideo, type PerformanceFormat } from "./youtubeVideoRanking";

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
 * Query strategy (PR 2B): see searchQueries. Candidate selection: once every
 * Rule A safety check has run, the preferred of the safe candidates is chosen
 * by youtubeVideoRanking.ts — a ranking among an already-safe set, never a
 * reason to accept a video, and with no maximum age.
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
  /** Manual review verdicts; same rule: read here, never written by the matcher. */
  videoReviews?: VideoReview[];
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
 * Version of the content and channel rules a stored lookup was judged by
 * (evidence.rulesVersion — our own data, so it survives the 30-day deletion
 * of the search record). Raise it when a change can make an earlier rejected
 * candidate acceptable: the daily job then judges the stored candidates once
 * more, without a new search (rematchFromStoredSearch below).
 * 2 = PR 2A: approved channels with a title requirement (2026-12-28).
 * 3 = PR 2B: own channels need a music signal, verified artist channels,
 *     and solo / announced format / performance date decide between several
 *     usable videos (2026-12-29).
 */
export const RULES_VERSION = 3;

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
  // Added 2026-12-28 (PR 2A): music videos, still pictures, visualizers,
  // audio-only uploads and clips about a performance.
  /\bofficial (?:music |lyric |hd |4k )?(?:video|audio)\b/i,
  /\b(?:music video|musikvideo|videoclip)\b/i,
  /\bvisuali[sz]er\b/i,
  /\blyrics?\b/i,
  /\baudio only\b/i,
  /\b(?:static|still) (?:image|picture)\b/i,
  /\b(?:trailer|teaser|recap)\b/i,
  /\bafter[\s-]?movie\b/i,
  /\bhow i (?:play|dj)\b/i,
  /\bradio mix\b/i,
];

function withoutArtistName(title: string, artistName: string): string {
  // For a B2B pair each of the two names is removed, so "b2b" itself stays and counts.
  const names = splitB2bPair(artistName) ?? [artistName.trim()];
  return names
    .filter(Boolean)
    .reduce((rest, name) => rest.replace(new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(name)}(?=[^\\p{L}\\p{N}]|$)`, "giu"), "$1 "), title);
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
 * a video on the artist's OWN channel; an approved third-party channel has
 * its own, stricter requirement (youtubeTrustedChannels.ts). An artist's own
 * channel also holds vlogs, films and talk ("Ridin´ round NYC with Miss Bashful",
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
  const ownChannel =
    isOwnChannel((channelTitle ?? "").trim().toLowerCase(), artistNameNormalized) || verifiedArtistChannelByName(artistNameNormalized, channelTitle) !== undefined;
  if (ownChannel && !hasPerformanceTitleCue(videoTitle, artistNameNormalized)) return false;
  if (!ownChannel && !cachedTrustedChannelIdentityOk(videoTitle, channelTitle, artistNameNormalized)) return false;
  return true;
}

/** The channel is named after the artist — or, for a B2B pair, after the pair or one of its two artists. */
function isOwnChannel(channelNormalized: string, artistNameNormalized: string): boolean {
  if (channelNormalized === artistNameNormalized) return true;
  return (splitB2bPair(artistNameNormalized) ?? []).some((n) => normalizeArtistName(n) === channelNormalized && !AUDIT_CONFIRMED_GENERIC_COLLISION_NAMES.has(channelNormalized));
}

/**
 * What the name rules look for in the title: the artist's name, or for a
 * pair the identical matchup as the title writes it, in either order
 * ("A b2b B" or "B b2b A"). null when the title does not have it.
 */
function billedNameInTitle(title: string, cleanedName: string): string | null {
  const pair = splitB2bPair(cleanedName);
  if (!pair) return titleContainsExactName(title, cleanedName) ? cleanedName : null;
  const [a, b] = pair.map(escapeRegExp);
  const found = new RegExp(`(?:^|[^\\p{L}\\p{N}])(${a}\\s+b2b\\s+${b}|${b}\\s+b2b\\s+${a})(?=[^\\p{L}\\p{N}]|$)`, "iu").exec(title)?.[1];
  // "A b2b B b2b C" is another matchup.
  if (!found || (title.match(/\bb2b\b/gi) ?? []).length > 1) return null;
  return titleContainsExactName(title, found) ? found : null;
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
 * passes today's rules, or abstain. Since PR 2A the title must also show a
 * performance (youtubeTrustedChannels.ts). Only rows on a trusted channel (by name)
 * are judged; own-channel rows have their own rule above, and anything else
 * is left as it is. The stored normalized name stands in for the cleaned
 * display name: all three guards match case-insensitively.
 */
function cachedTrustedChannelIdentityOk(
  videoTitle: string | null | undefined,
  channelTitle: string | null | undefined,
  artistNameNormalized: string,
): boolean {
  const channel = trustedChannelByName(channelTitle);
  if (!videoTitle || !channel) return true;
  // A title that no longer has the name at all is left to the daily refresh, as before.
  return trustedChannelProblem(channel, videoTitle, billedNameInTitle(videoTitle, artistNameNormalized) ?? artistNameNormalized, channelTitle ?? "") === null;
}

/** Every rule for a video on an approved third-party channel; null when it passes. */
function trustedChannelProblem(channel: TrustedChannel, title: string, billedName: string, channelTitle: string): string | null {
  const nameTitle = channel.nameTitle?.(title) ?? title;
  const suffixCheck = checkTrustedChannelSuffix(nameTitle, billedName, channelTitle);
  if (!suffixCheck.safe) return suffixCheck.reason;
  const prefixCheck = checkTrustedChannelPrefix(nameTitle, billedName, channelTitle);
  if (!prefixCheck.safe) return prefixCheck.reason;
  if (!trustedChannelSpaceContinuationOk(nameTitle, billedName, channelTitle)) {
    return "possible distinct stage name — trusted-channel match followed by an unrecognized word after only a space";
  }
  if (!trustedTitleShowsPerformance(channel, withoutArtistName(title, billedName))) {
    return "approved channel, but the title does not show a performance (dj set, live from/at, full performance, or the channel's own format for filmed sets)";
  }
  return null;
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

/** Words in the new channels' names that are too ordinary to vouch for a neighbouring word: "Radio Slave @ Kiosk Radio" is not "Slave". */
const ORDINARY_CHANNEL_WORDS = new Set(["radio", "the", "club", "hard", "techno", "festival", "electric", "concert", "records"]);

function channelWordsOf(channelTitle: string): string[] {
  return channelTitle.trim().toLowerCase().split(/\s+/).map((w) => (ORDINARY_CHANNEL_WORDS.has(w) ? "" : w));
}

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
  const channelFirstWord = channelWordsOf(channelTitle)[0];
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
  const channelWords = channelWordsOf(channelTitle);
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
  const channelFirstWord = channelWordsOf(channelTitle)[0];
  return TRUSTED_CHANNEL_SAFE_CONTINUATION_WORDS.has(lower) || lower === channelFirstWord || /\p{N}/u.test(token);
}

export function checkStructuralEligibility(rawCleanedName: string, rawNormalized: string, rawItem: YoutubeSearchItem): StructuralCheck {
  const cleanedName = foldApostrophes(rawCleanedName);
  const normalized = foldApostrophes(rawNormalized);
  const item = { ...rawItem, title: foldApostrophes(rawItem.title), channelTitle: foldApostrophes(rawItem.channelTitle) };
  const billedName = billedNameInTitle(item.title, cleanedName);
  if (billedName === null) {
    const what = splitB2bPair(cleanedName) ? "the identical B2B matchup" : "the exact artist name";
    return { eligible: false, channelMatch: null, reason: `title does not contain ${what}` };
  }
  const channel = trustedChannelById(item.channelId);
  const nonPerformance = nonPerformanceTitleTerm(item.title, cleanedName);
  if (nonPerformance) {
    return { eligible: false, channelMatch: null, reason: `title marks it as non-performance content ("${nonPerformance}") — not a live/DJ set` };
  }
  const billed = countBilledNames(channel?.nameTitle?.(item.title) ?? item.title);
  if (billed >= 3) {
    return { eligible: false, channelMatch: null, reason: `title bills ${billed} artists (3+ excluded — diluted lineup stream)` };
  }
  const channelNormalized = item.channelTitle.trim().toLowerCase();
  // A verified channel is pinned by id, so it also stands for a name too generic for a channel-name match.
  const verifiedChannel = isVerifiedArtistChannel(normalized, item.channelId);
  const ownChannel = verifiedChannel || isOwnChannel(channelNormalized, normalized);

  const acceptTrusted = (approved: TrustedChannel): StructuralCheck => {
    const problem = trustedChannelProblem(approved, item.title, billedName, item.channelTitle);
    return problem ? { eligible: false, channelMatch: null, reason: problem } : { eligible: true, channelMatch: "trusted", reason: null };
  };

  if (AUDIT_CONFIRMED_GENERIC_COLLISION_NAMES.has(normalized) && !verifiedChannel) {
    if (channel) return acceptTrusted(channel);
    return { eligible: false, channelMatch: null, reason: "generic/common-word name — own-channel match alone is not sufficient in Rule A" };
  }
  if (ownChannel) {
    if (!hasPerformanceTitleCue(item.title, cleanedName)) {
      return { eligible: false, channelMatch: null, reason: "own-channel title has no performance cue (live, set, b2b, festival, @, session, dj, ...)" };
    }
    return { eligible: true, channelMatch: "own", reason: null };
  }
  if (channel) return acceptTrusted(channel);
  return { eligible: false, channelMatch: null, reason: "channel is neither the artist's own nor an allow-listed trusted channel" };
}

const ELECTRONIC_MUSIC_TOPIC = "Electronic_music";
const DJ_SET_TITLE = /\bdj[\s-]?(?:set|session)\b/i;

/**
 * Music signal required of a video on the artist's OWN channel (PR 2B). A
 * channel that happens to share the artist's name proves little: "Jake Mckay
 * Live Stream" was an animator's channel, "SLUMBERLAND LIVE @ HAVENHAUS (FULL
 * SET)" a Memphis hardcore band's. YouTube's own topics for the video tell
 * them apart — all 33 right own-channel videos shown on 2026-12-29 had
 * "Electronic_music", those two did not. When YouTube has no topics for the
 * video, its music category or a plain "DJ set" title counts instead. This
 * comes on top of the performance wording in the title and never replaces
 * it. null when fine.
 */
function ownChannelProblem(detail: YoutubeVideoDetails, title: string): string | null {
  if (detail.topics === undefined || detail.topics.includes(ELECTRONIC_MUSIC_TOPIC)) return null;
  if (detail.topics.length > 0) return `own-name channel, but YouTube's topics for the video are ${detail.topics.join(", ")} — not electronic music`;
  if (detail.categoryId === "10" || DJ_SET_TITLE.test(title)) return null;
  return "own-name channel without a music signal (no topic, not in the music category, no DJ set in the title)";
}

/** Why a video that passed the title and channel rules is still unusable, from its videos.list details; null when it is fine. */
function videoProblem(detail: YoutubeVideoDetails, channelMatch: ChannelMatch, title: string): string | null {
  if (detail.durationSeconds < MIN_DURATION_SECONDS) return `duration ${detail.durationSeconds}s below the 20-minute floor`;
  if (!detail.embeddable) return "not embeddable";
  if (detail.privacyStatus !== "public") return `privacyStatus is "${detail.privacyStatus}", not public`;
  if (detail.categoryId != null && isNonMusicVideoCategory(detail.categoryId)) return nonMusicCategoryReason(detail.categoryId);
  return channelMatch === "own" ? ownChannelProblem(detail, title) : null;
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
 * duration/embeddable/public, then select the preferred one (solo, announced
 * format, latest performance — youtubeVideoRanking.ts; search rank never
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
  format: PerformanceFormat | null,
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
    const problem = videoProblem(detail, candidate.channelMatch, candidate.title);
    if (problem) {
      rejectedAfterVerification.push({ videoId: candidate.videoId, reason: problem });
      continue;
    }
    safeCandidates.push(candidate);
  }
  const selected = selectPreferredVideo(safeCandidates, cleanedName, format);

  return { query, candidatesReturned: results.length, structurallyEligible, rejected, verified, selected, rejectedAfterVerification };
}

function computeExpiry(status: PreviewStatus, now: Date): Date {
  const days = status === "accepted" ? ACCEPTED_TTL_DAYS : ABSTAIN_TTL_DAYS;
  return new Date(now.getTime() + days * DAY_MS);
}

/**
 * What to search for, at most two queries (PR 2B). The second is only used
 * when the first gives no usable video. "DJ" is a search word and nothing
 * else: a hit still has to pass every identity rule. A B2B pair has no
 * second query, because its two artists are looked up on their own next.
 */
export function searchQueries(cleanedName: string, format: PerformanceFormat | null): [string, string?] {
  if (splitB2bPair(cleanedName)) return [`${cleanedName} dj set`];
  if (format === "live") return [`${cleanedName} live set`, cleanedName];
  return [/^dj\b/i.test(cleanedName) ? `${cleanedName} set` : `DJ ${cleanedName} set`, cleanedName];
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
  format: PerformanceFormat | null = null,
): Promise<Omit<ArtistPreviewCacheEntry, "provider" | "manualBlock" | "rejectedVideos" | "videoReviews" | "lastVerifiedAt" | "expiresAt" | "matchedAt">> {
  const cleaned = cleanArtistDisplayName(artistNameRaw);
  const normalized = normalizeArtistName(cleaned);

  const [primaryQuery, fallbackQuery] = searchQueries(cleaned, format);
  const primaryAttempt = await attemptMatch(cleaned, normalized, primaryQuery, client, rejectedIds, format);

  let finalAttempt = primaryAttempt;
  let fallbackAttempt: MatchAttempt | null = null;
  if (!primaryAttempt.selected && fallbackQuery) {
    fallbackAttempt = await attemptMatch(cleaned, normalized, fallbackQuery, client, rejectedIds, format);
    if (fallbackAttempt.selected) finalAttempt = fallbackAttempt;
  }

  const evidence = { rulesVersion: RULES_VERSION, ...(format && { announcedFormat: format }), rawArtistName: artistNameRaw, cleanedName: cleaned, primaryAttempt, fallbackAttempt };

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

/** The match rests on the channel being the artist's own, not on an approved third-party channel. */
function isOwnNameMatch(entry: Pick<ArtistPreviewCacheEntry, "artistNameNormalized" | "channelTitle">, detail: YoutubeVideoDetails): boolean {
  const name = foldApostrophes(entry.artistNameNormalized);
  const channel = foldApostrophes(detail.channelTitle ?? entry.channelTitle ?? "").trim().toLowerCase();
  return isOwnChannel(channel, name) || isVerifiedArtistChannel(name, detail.channelId ?? "");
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
  // A person has watched an approved video: only its availability is checked.
  const judged = cached.matchRule === MATCH_RULE && !isApprovedVideo(cached.videoReviews, cached.videoId);
  const nonMusicCategory = judged && detail != null && isNonMusicVideoCategory(detail.categoryId);
  const priorEvidence = evidenceObject(cached.evidence);
  const own = judged && detail != null && isOwnNameMatch(cached, detail) ? ownChannelProblem(detail, detail.title ?? cached.videoTitle ?? "") : null;
  if (detail && detail.embeddable && detail.privacyStatus === "public" && !nonMusicCategory && !own) {
    return {
      ...cached,
      videoTitle: detail.title ?? cached.videoTitle,
      channelId: detail.channelId ?? cached.channelId,
      channelTitle: detail.channelTitle ?? cached.channelTitle,
      lastVerifiedAt: now,
      evidence: { ...priorEvidence, verifiedCategoryId: detail.categoryId ?? null },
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
      ...(nonMusicCategory && detail ? { reverificationFailedReason: nonMusicCategoryReason(detail.categoryId as string) } : own ? { reverificationFailedReason: own } : {}),
    },
    lastVerifiedAt: now,
    expiresAt: computeExpiry("abstain", now),
  };
}

export interface StoredSearchCandidate {
  videoId: string;
  title: string;
  channelTitle: string;
}

/**
 * Stored candidates of one earlier search that today's rules would accept.
 * The search record keeps no channel id for a rejected candidate, so an
 * approved channel is assumed from its name here; the real id is checked
 * once YouTube has answered. Candidates that already failed on duration,
 * embedding or category are left out: a rule change does not alter those.
 */
function acceptableStoredCandidates(attempt: unknown, cleanedName: string, normalized: string, rejectedIds: ReadonlySet<string>): StoredSearchCandidate[] {
  const { structurallyEligible, rejected, rejectedAfterVerification } = evidenceObject(attempt) as Record<string, unknown>;
  const list = <T>(value: unknown) => (Array.isArray(value) ? (value as T[]) : []);
  const failed = new Set(list<{ videoId: string }>(rejectedAfterVerification).map((r) => r.videoId));
  const seen = new Set<string>();
  return [...list<StoredSearchCandidate>(structurallyEligible), ...list<StoredSearchCandidate>(rejected)]
    .filter((c) => c && typeof c.videoId === "string" && typeof c.title === "string" && typeof c.channelTitle === "string")
    .filter((c) => !failed.has(c.videoId) && !rejectedIds.has(c.videoId) && !seen.has(c.videoId) && seen.add(c.videoId))
    // Records stored before 2026-12-27 kept YouTube's HTML escapes ("&amp;").
    .map((c) => ({ ...c, title: decodeHtmlEntities(c.title), channelTitle: decodeHtmlEntities(c.channelTitle) }))
    .filter((c) => {
      const channelId = trustedChannelByName(c.channelTitle)?.id ?? verifiedArtistChannelByName(normalized, c.channelTitle)?.channelId ?? "";
      return checkStructuralEligibility(cleanedName, normalized, { ...c, channelId, publishedAt: "", description: "" }).eligible;
    });
}

type StoredLookup = Pick<ArtistPreviewCacheEntry, "artistNameNormalized" | "status" | "matchRule" | "manualBlock" | "rejectedVideos" | "evidence"> & Partial<Pick<ArtistPreviewCacheEntry, "videoId" | "videoReviews">>;

/** A match only a person may replace: hand-picked, or approved in the review queue. */
function isEditorsChoice(entry: StoredLookup): boolean {
  return entry.status === "accepted" && (entry.matchRule !== MATCH_RULE || isApprovedVideo(entry.videoReviews, entry.videoId ?? null));
}

/** The stored candidates to confirm, per search (primary first); none for a row an editor has blocked, hand-picked or approved. */
export function storedCandidatesToConfirm(entry: StoredLookup): StoredSearchCandidate[][] {
  if (entry.manualBlock || isEditorsChoice(entry)) return [];
  const evidence = evidenceObject(entry.evidence);
  const rejectedIds = new Set((entry.rejectedVideos ?? []).map((r) => r.videoId));
  return [evidence.primaryAttempt, evidence.fallbackAttempt]
    .map((attempt) => acceptableStoredCandidates(attempt, lookedUpName(entry), entry.artistNameNormalized, rejectedIds))
    .filter((candidates) => candidates.length > 0);
}

function lookedUpName(entry: Pick<StoredLookup, "artistNameNormalized" | "evidence">): string {
  const { cleanedName } = evidenceObject(entry.evidence);
  return typeof cleanedName === "string" && cleanedName ? cleanedName : entry.artistNameNormalized;
}

/**
 * Judges the candidates stored with an earlier lookup by today's rules,
 * without a new search (PR 2A). A candidate that now passes is confirmed with
 * one videos.list call (1 quota unit): real channel id, current title,
 * duration, embeddable, public, category and topics all have to pass. The
 * preferred one of them is chosen (youtubeVideoRanking.ts), whichever of the
 * two searches found it.
 *
 * Returns the accepted entry (possibly with the video it already had), or null when nothing passes. Never for a row an
 * editor has blocked, hand-picked or approved, and never one of the row's rejected
 * videos. matchedAt is kept, so the search record is still deleted on time
 * under the 30-day rule. Throws when YouTube cannot be asked; the caller must
 * then leave the row as it is.
 */
export async function rematchFromStoredSearch(
  entry: ArtistPreviewCacheEntry,
  client: Pick<YoutubePreviewClient, "getVideoDetails">,
  now: Date,
  format: PerformanceFormat | null = null,
): Promise<ArtistPreviewCacheEntry | null> {
  const evidence = evidenceObject(entry.evidence);
  const cleaned = lookedUpName(entry);
  const normalized = entry.artistNameNormalized;

  if (entry.manualBlock || isEditorsChoice(entry)) return null;
  // The current match competes on the same terms, also when the search record is gone.
  const current = entry.status === "accepted" && entry.videoId && !isRejectedVideo(entry.rejectedVideos, entry.videoId) ? [entry.videoId] : [];
  const ids = [...new Set([...current, ...storedCandidatesToConfirm(entry).flat().map((c) => c.videoId)])];
  if (ids.length === 0) return null;
  const byId = new Map((await client.getVideoDetails(ids)).map((d) => [d.videoId, d]));
  const safe: EligibleCandidate[] = [];
  for (const videoId of ids) {
    const d = byId.get(videoId);
    if (!d || d.title === undefined || !d.channelId || d.channelTitle === undefined) continue;
    const item = { videoId, title: d.title, channelId: d.channelId, channelTitle: d.channelTitle, publishedAt: d.publishedAt ?? "" };
    const check = checkStructuralEligibility(cleaned, normalized, { ...item, description: "" });
    if (check.eligible && check.channelMatch && !videoProblem(d, check.channelMatch, d.title)) safe.push({ ...item, channelMatch: check.channelMatch });
  }
  const selected = selectPreferredVideo(safe, cleaned, format);
  if (!selected) return null;
  return {
    ...entry,
    status: "accepted",
    matchRule: MATCH_RULE,
    videoId: selected.videoId,
    videoTitle: selected.title,
    channelId: selected.channelId,
    channelTitle: selected.channelTitle,
    evidence: { ...evidence, rulesVersion: RULES_VERSION, rematchedFromStoredSearchAt: now.toISOString(), verifiedCategoryId: byId.get(selected.videoId)?.categoryId ?? null },
    lastVerifiedAt: now,
    expiresAt: computeExpiry("accepted", now),
  };
}

/**
 * A new search found something else than the approved video the artist has.
 * The approved one stays as long as it can be played, unless the find is
 * preferred AND approved too. A preferred find nobody has approved is kept as
 * evidence.reviewCandidate and offered in the review queue. Returns null when
 * the find should be used.
 */
async function keepApprovedVideo(
  cached: ArtistPreviewCacheEntry,
  found: Awaited<ReturnType<typeof matchArtistYoutubePreview>>,
  client: Pick<YoutubePreviewClient, "getVideoDetails">,
  now: Date,
  cleanedName: string,
  format: PerformanceFormat | null,
): Promise<ArtistPreviewCacheEntry | null> {
  const [detail] = await client.getVideoDetails([cached.videoId as string]);
  const kept = reverifiedEntry(cached, detail, now);
  if (kept.status !== "accepted") return null;
  const evidence = evidenceObject(found.evidence);
  const pick = (evidenceObject(evidence.fallbackAttempt).selected ?? evidenceObject(evidence.primaryAttempt).selected ?? null) as EligibleCandidate | null;
  const current = { title: kept.videoTitle ?? "", publishedAt: detail?.publishedAt ?? "" };
  const newer = pick !== null && selectPreferredVideo([current, pick], cleanedName, format) === pick ? pick : null;
  if (newer && isApprovedVideo(cached.videoReviews, newer.videoId)) return null;
  const candidate: ReviewCandidate | null = newer && { videoId: newer.videoId, title: newer.title, channelId: newer.channelId, channelTitle: newer.channelTitle };
  return {
    ...kept,
    query: found.query,
    evidence: { ...evidence, verifiedCategoryId: detail?.categoryId ?? null, ...(candidate && { reviewCandidate: candidate }) },
    matchedAt: now,
    expiresAt: computeExpiry("accepted", now),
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
  format: PerformanceFormat | null = null,
): Promise<ArtistPreviewCacheEntry> {
  const cleanedName = cleanArtistDisplayName(artistNameRaw);
  const normalized = normalizeArtistName(cleanedName);
  const cached = await cache.get(normalized);
  const approved = cached?.status === "accepted" && isApprovedVideo(cached.videoReviews, cached.videoId) && !isRejectedVideo(cached.rejectedVideos, cached.videoId);
  // A match accepted before today's content rules (a podcast episode, an
  // own-channel video with no performance cue) is not trusted as fresh: it
  // is matched again from scratch, which can only pick a candidate that
  // passes today's rules.
  // The same goes for a video an editor has rejected since.
  const acceptedUnderOlderRules =
    cached?.status === "accepted" &&
    !approved &&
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

  const result = await matchArtistYoutubePreview(artistNameRaw, client, new Set((cached?.rejectedVideos ?? []).map((r) => r.videoId)), format);
  if (cached && approved && result.videoId !== cached.videoId) {
    const kept = await keepApprovedVideo(cached, result, client, now, cleanedName, format);
    if (kept) {
      await cache.set(kept);
      return kept;
    }
  }
  const entry: ArtistPreviewCacheEntry = {
    ...result,
    provider: "youtube",
    manualBlock: cached?.manualBlock ?? false,
    ...(cached?.rejectedVideos ? { rejectedVideos: cached.rejectedVideos } : {}),
    ...(cached?.videoReviews ? { videoReviews: cached.videoReviews } : {}),
    matchedAt: now,
    lastVerifiedAt: result.status === "accepted" ? now : null,
    expiresAt: computeExpiry(result.status, now),
  };
  await cache.set(entry);
  return entry;
}
