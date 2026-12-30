/**
 * Conservative comparison of an artist name's spelling across sources
 * (2026-12-30), used only by the Discogs -> SoundCloud lookup. Pure.
 *
 * Three tiers, strictest first; a looser one is only ever tried when the
 * stricter ones match nothing:
 *   - "exact": the same text, ignoring case (what the lookup always required);
 *   - "glyph": the same text once typographic variants of the same character
 *     are unified (’ and ', – and -). Not a spelling difference;
 *   - "variant": the names differ only in hyphens, spaces or accents
 *     ("Omar S" / "Omar-S", "Aname" / "anamē"). Never for a name of four
 *     letters or fewer. å, æ and ø are letters, not accents, and stay.
 * Never tolerated: added or missing words ("official", "music"), a missing
 * apostrophe, other punctuation or a different letter.
 */
export type NameMatchTier = "exact" | "glyph" | "variant";

const APOSTROPHES = /[\u2018\u2019\u201B\u02BC\u02B9\u2032\u00B4\u0060\uFF07]/gu;
const HYPHENS = /[\u2010-\u2015\u2212\uFE63\uFF0D]/gu;
const MIN_VARIANT_LETTERS = 5;

function base(name: string): string {
  return name.normalize("NFC").trim().toLowerCase().replace(/\s+/gu, " ");
}

function unifyGlyphs(name: string): string {
  return base(name).replace(APOSTROPHES, "'").replace(HYPHENS, "-");
}

function variantKey(name: string): string | null {
  const glyphs = unifyGlyphs(name);
  if (glyphs.replace(/[^\p{L}]/gu, "").length < MIN_VARIANT_LETTERS) return null;
  return [...glyphs]
    .map((ch) => (ch === "å" ? ch : ch.normalize("NFD").replace(/\p{Mn}/gu, "")))
    .join("")
    .replace(/[\s-]/gu, "");
}

/** The strictest tier at which two names are the same, or null when they are different names. */
export function nameMatchTier(a: string, b: string): NameMatchTier | null {
  if (base(a) === base(b)) return "exact";
  if (unifyGlyphs(a) === unifyGlyphs(b)) return "glyph";
  const key = variantKey(a);
  return key !== null && key === variantKey(b) ? "variant" : null;
}
