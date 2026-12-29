/**
 * Event title normalization (2026-12-10). Every event title — from a source
 * adapter, an admin paste/extract, a Discovery Queue edit or a published-event
 * edit — is stored in Unicode NFKC form.
 *
 * Why NFKC and not only NFC: social-media titles often use "styled" letters
 * that are really separate code points — mathematical bold/italic
 * ("𝐎𝐮𝐫 𝐇𝐨𝐮𝐬𝐞 𝐍𝐘𝐄 𝐏𝐚𝐫𝐭𝐲"), fullwidth ("ＴＥＣＨＮＯ"), ligatures ("ﬁ"). They look
 * like text but are not matched by search, dedup or slug generation (real
 * QA finding: that title produced the slug "-e-f8d6e73e" with no text part).
 * NFKC turns them into the plain letters they stand for, and keeps ordinary
 * letters, capitalization, Danish æ/ø/å and accents exactly as written
 * (composed, as NFC).
 *
 * Titles only: descriptions, artist names and lineups are not touched here
 * (descriptions keep styled text, which src/lib/descriptionFormat.ts reads as
 * section headings).
 *
 * Also removes the invisible characters that never carry meaning in a title
 * (zero-width space, word joiner, BOM) and collapses whitespace to single
 * spaces. Zero-width joiner/non-joiner (emoji sequences, some scripts) and
 * direction marks are kept. Idempotent.
 *
 * Capitalization (2026-12-29): a title written only in capitals gets a capital
 * first letter per word, see capitalizeAllCapsTitle() below. Any title that
 * already mixes upper and lower case keeps its spelling.
 */
const INVISIBLE_FORMAT_RE = /[​⁠﻿]/g;

export function normalizeEventTitle(title: string): string {
  if (!title) return title;
  return capitalizeAllCapsTitle(title.normalize("NFKC").replace(INVISIBLE_FORMAT_RE, "").replace(/\s+/g, " ").trim());
}

/** Lookup key for a fixed spelling: lower case, a trailing full stop ignored ("BUNT" and "BUNT." both find "BUNT."). */
export function spellingKey(name: string): string {
  return name.toLocaleLowerCase().replace(/\.$/, "");
}

/**
 * Approved artist spellings from PR #246 (2026-11-25), used for event titles
 * here and for artist names in eventPresentation.ts. The first line is the
 * verified list; the second names the artists that PR kept in capitals by a
 * general "no vowel / digits / symbols" rule, which is no longer used because
 * it also kept ordinary words. Add a name only once its spelling is confirmed.
 */
export const VERIFIED_ARTIST_SPELLINGS = new Map(
  [
    ...["steamboi", "avoN", "LMN", "KI/KI", "BICEP", "ANNA", "SHERELLE", "BUNT."],
    ...["HDN", "2LATE", "EL*VIRA", "ULD\u039BLL", "MSW Collective", "\u00A5\u00D8U$UK\u20AC \u00A5UK1MAT$U"],
  ].map((name) => [spellingKey(name), name]),
);

/** Established abbreviations. A word not listed here is written like any other word. */
const ABBREVIATIONS = new Map(
  ["NYE", "NYD", "DJ", "DJs", "MC", "B2B", "B3B", "CPH", "UK", "EU", "USA", "EP", "LP", "VIP", "TBA", "BPM", "DNB", "EDM", "EBM", "FLINTA", "LGBTQ", "II", "III", "IV"].map(
    (word) => [word.toLowerCase(), word],
  ),
);

/** A bracketed two-letter country code ("(AU)", "[NO]", "(DK/SE)"), or one word. */
const COUNTRY_CODE_OR_WORD = /[([]\p{Lu}{2}(?:\/\p{Lu}{2})*[)\]]|[\p{L}\p{M}\p{N}*$]+(?:['\u2019][\p{L}\p{M}\p{N}]+)*/gu;

function capitalizeWords(text: string): string {
  return text.replace(COUNTRY_CODE_OR_WORD, (word) => {
    if (/^[([]/.test(word)) return word;
    const lower = word.toLowerCase();
    if (/^\d+(?:st|nd|rd|th|s)$/.test(lower)) return lower; // 22nd, 90s
    return ABBREVIATIONS.get(lower) ?? lower.replace(/\p{L}/u, (letter) => letter.toUpperCase());
  });
}

/** Room names this site itself puts before a title part ("Black Box: TRANCEX"); never part of the event's own name. */
const ROOM_LABEL = /^((?:Black Box|Red Box|Byhaven|Den Anden Side|Den Anden Ende):\s*)(.*)$/;

/** A verified artist name standing as its own words in a title. */
const VERIFIED_IN_TITLE = new RegExp(
  `(?<![\\p{L}\\p{N}/*])(${[...VERIFIED_ARTIST_SPELLINGS.keys()].map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![\\p{L}\\p{N}/*])`,
  "giu",
);
/** ANNA is also an ordinary first name ("ANNA LOGIC"): only the artist when no other name word follows or precedes it. */
const NAME_BEFORE = /(?:^|[,/&+\u00B7|;:([\-\u2013\u2014]|\s(?:B\dB|X|VS\.?|WITH|W\/|PRES\.?|PRESENTS|FT\.?|FEAT\.?))\s*$/;
const NAME_AFTER = /^\s*(?:$|[,/&+\u00B7|;:()[\]\-\u2013\u2014]|(?:B\dB|X|VS\.?|LIVE|DJ|AT|PRES\.?|PRESENTS|ALL)(?!\p{L}))/u;

/**
 * Capital first letter per word for text written only in capitals; other text
 * is returned unchanged. Shared by event titles and artist names, so both get
 * the same result.
 */
export function capitalizeAllCaps(part: string): string {
  if (part !== part.toUpperCase() || part === part.toLowerCase()) return part;
  // Verified names keep their casing only (no added full stop); everything between them is cased as usual.
  let out = "";
  let from = 0;
  for (const match of part.matchAll(VERIFIED_IN_TITLE)) {
    const end = match.index + match[0].length;
    if (spellingKey(match[0]) === "anna" && !(NAME_BEFORE.test(part.slice(0, match.index)) && NAME_AFTER.test(part.slice(end)))) continue;
    out += capitalizeWords(part.slice(from, match.index)) + VERIFIED_ARTIST_SPELLINGS.get(spellingKey(match[0]))!.slice(0, match[0].length);
    from = end;
  }
  return out + capitalizeWords(part.slice(from));
}

/**
 * The title rule: OUR HOUSE NYE PARTY → Our House NYE Party. Applies only when
 * everything except our own room labels is in capitals; established
 * abbreviations and verified artist spellings are kept.
 */
function capitalizeAllCapsTitle(title: string): string {
  const parts = title.split(" \u00B7 ").map((part) => part.match(ROOM_LABEL)?.slice(1) ?? ["", part]);
  const own = parts.map(([, name]) => name).join(" ");
  if (own !== own.toUpperCase() || own === own.toLowerCase()) return title;
  return parts.map(([label, name]) => label + capitalizeAllCaps(name)).join(" \u00B7 ");
}
