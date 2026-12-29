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
 * Verified official artist spellings (2026-11-25, PR #246), used for event
 * titles here and for artist names in eventPresentation.ts. Keep this list
 * short and add a name only once its spelling is confirmed.
 */
export const VERIFIED_ARTIST_SPELLINGS = new Map(
  ["steamboi", "avoN", "LMN", "KI/KI", "BICEP", "ANNA", "SHERELLE", "BUNT."].map((name) => [spellingKey(name), name]),
);

/**
 * Established abbreviations that contain a vowel. Those without one (DJ, CPH,
 * BPM), with a digit (B2B) or bracketed country codes ("(AU)") are kept by
 * the rules in capitalizeWord and need no entry.
 */
const ABBREVIATIONS = new Map(
  ["NYE", "NYD", "UK", "EU", "USA", "EP", "VIP", "TBA", "EDM", "IDM", "EBM", "UFO", "FLINTA", "LGBTQIA", "DJs", "MCs"].map((word) => [spellingKey(word), word]),
);
/** Ordinary words without a vowel, which are therefore not abbreviations to keep. */
const VOWELLESS_WORDS = new Set(["mr", "mrs", "vs", "ft", "pt", "nr", "st"]);
const ROMAN_NUMERAL = /^(?:I{2,3}|IV|VI{2,3}|IX|X[IVX]+)$/;
const VOWEL = /[AEIOUY\u00C6\u00D8]/;

/** One run of characters without separators: cased when it is a plain Latin word, otherwise kept as written. */
function capitalizeWord(word: string): string {
  if (/^\d+(?:ST|ND|RD|TH|S)$/.test(word)) return word.toLowerCase(); // 22ND, 90S
  // Digits, symbols and non-Latin letters are usually deliberate (B2B, 2LATE, EL*VIRA, ULD\u039BLL).
  if (!/^\p{Script=Latin}{2,}(?:['\u2019]\p{Script=Latin}+)*$/u.test(word)) return word;
  const key = word.toLowerCase();
  const abbreviation = ABBREVIATIONS.get(key);
  if (abbreviation) return abbreviation;
  if (ROMAN_NUMERAL.test(word)) return word;
  // Accents are ignored when looking for a vowel (R\u00D3S, B\u00CFRDIE).
  if (!VOWEL.test(word.normalize("NFD")) && !VOWELLESS_WORDS.has(key)) return word; // DJ, CPH, HDN
  return word[0] + key.slice(1);
}

/**
 * Capital first letter per word for text written only in capitals; other text
 * is returned unchanged. Shared by event titles and artist names, so both get
 * the same result.
 */
export function capitalizeAllCaps(text: string): string {
  if (text !== text.toUpperCase() || text === text.toLowerCase()) return text;
  return text
    .split(/([\s\-\u2013\u2014]+)/)
    .map((token) => {
      if (/^[([]\p{Lu}{2,3}[)\]]\p{P}*$/u.test(token)) return token; // (DK), [NO]
      const [, before, core, after] = token.match(/^(\p{P}*)(.*?)(\p{P}*)$/u)!;
      // A short part next to a separator is kept (KI/KI, VI/TO, D&B); longer parts are words (HOUSE/TECHNO).
      const parts = core.split(/([/&+,:|]|\.(?=\d))/);
      const cased = parts.map((part) => (parts.length > 1 && part.length < 3 ? part : capitalizeWord(part)));
      return before + cased.join("") + after;
    })
    .join("");
}

/** Room names this site itself puts before a title part ("Black Box: TRANCEX"); never part of the event's own name. */
const ROOM_LABEL = /^((?:Black Box|Red Box|Byhaven|Den Anden Side|Den Anden Ende):\s*)(.*)$/;

/** A verified artist name standing as its own words in a title. */
const VERIFIED_IN_TITLE = new RegExp(
  `(?<![\\p{L}\\p{N}/*])(${[...VERIFIED_ARTIST_SPELLINGS.keys()].sort((a, b) => b.length - a.length).join("|")})(?![\\p{L}\\p{N}/*])`,
  "giu",
);
/** ANNA is also an ordinary first name ("ANNA LOGIC"): only the artist when no other name word follows or precedes it. */
const NAME_BEFORE = /(?:^|[,/&+\u00B7|;:([\-\u2013\u2014]|\s(?:B\dB|X|VS\.?|WITH|W\/|PRES\.?|PRESENTS|FT\.?|FEAT\.?))\s*$/;
const NAME_AFTER = /^\s*(?:$|[,/&+\u00B7|;:()[\]\-\u2013\u2014]|(?:B\dB|X|VS\.?|LIVE|DJ|AT|PRES\.?|PRESENTS|ALL)(?!\p{L}))/u;

function capitalizeTitlePart(part: string): string {
  // Verified names keep their casing only (no added full stop); everything between them is cased as usual.
  let out = "";
  let from = 0;
  for (const match of part.matchAll(VERIFIED_IN_TITLE)) {
    const end = match.index + match[0].length;
    if (spellingKey(match[0]) === "anna" && !(NAME_BEFORE.test(part.slice(0, match.index)) && NAME_AFTER.test(part.slice(end)))) continue;
    out += capitalizeAllCaps(part.slice(from, match.index)) + VERIFIED_ARTIST_SPELLINGS.get(spellingKey(match[0]))!.slice(0, match[0].length);
    from = end;
  }
  return out + capitalizeAllCaps(part.slice(from));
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
  return parts.map(([label, name]) => label + capitalizeTitlePart(name)).join(" \u00B7 ");
}
