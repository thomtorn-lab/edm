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
 */
const INVISIBLE_FORMAT_RE = /[​⁠﻿]/g;

export function normalizeEventTitle(title: string): string {
  if (!title) return title;
  return title.normalize("NFKC").replace(INVISIBLE_FORMAT_RE, "").replace(/\s+/g, " ").trim();
}
