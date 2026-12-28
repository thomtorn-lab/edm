import type { GenreSlug } from "../taxonomy";
import { isValidSecondaryGenre, parentOf } from "../taxonomy";
import type { ConfidenceLevel } from "../types";
import { findAllGenreMatches } from "./deterministicGenreMapping";

/**
 * Conservative automatic secondary-genre suggestion (Discovery secondary-
 * genre V1, 2026-10-08; revised 2026-10-08 after a review of the first
 * version found a real false-positive gap). Populates ONLY
 * `predictedSecondaryGenre` on a brand-new Discovery Queue row; it never
 * touches `genre`/`genreConfidence` and is never consulted on the
 * auto-publish-direct-to-event path or on an existing row's resync (see
 * pipeline.ts/sync.ts call sites).
 *
 * REVISION HISTORY — why free-text inference is gone entirely:
 * The first version of this module accepted two evidence patterns: a
 * dedicated genre-listing field matched by scanning free text for a
 * "Music:"/"Genre:" label, and two distinct genres named directly together
 * in one short plain-prose clause. A follow-up safety review found both
 * unsafe in practice: a support-act or artist biography sentence ("Support
 * act Y is known for blending techno and trance influences in her sets")
 * and compact venue-boilerplate text ("This club regularly hosts a mix of
 * house and techno") both produced confident, wrong secondary-genre
 * suggestions under the plain-prose rule, and nothing stops the SAME kind
 * of adversarial/coincidental text from containing a string that merely
 * starts with "Music:"/"Genre:" without describing this event at all —
 * restricting matching to the first clause does not fix either case, since
 * venue boilerplate and biographies can just as easily open a description.
 *
 * This version removes both free-text patterns. The only evidence it
 * consumes is `RawCandidateEvent.structuredGenreField` — text an adapter
 * populates ONLY when its own extraction code can point at a genuine,
 * source-specific structural signal tying a genre-listing value to THIS
 * event (e.g. Gravity's "Music:" info-row, parsed out of a specific
 * `<strong>Music:</strong><span>...</span>` HTML shape unique to its
 * detail-page template — never a same-named field assumed trustworthy on
 * another source without its own verification). No clause-splitting, no
 * label-regex matching against general prose: by the time this module sees
 * the text, the adapter itself has already established that it describes
 * this event's own genre, not a bio or a venue's generic blurb.
 *
 * Deliberately NOT a revival of the reverted Billetto contradiction guard:
 * that approach tried to tell headliner text apart from support-act/bio
 * text within free prose and found no reliable structural signal for it.
 * This module makes no such attempt — it never looks at free prose at all.
 *
 * Still never raw keyword frequency, never qualifier/influence-phrase
 * stripping: a structured field naming three or more distinct
 * genres is ambiguous (which two actually matter?) and is never a
 * candidate — precision over recall, exactly as the three-and-more-genre
 * real examples in the original investigation (e.g. a lineup "spanning
 * Melodic Techno, Garage, Hypnotic Techno, Trance, and Hard Techno") are
 * meant to keep abstaining.
 */

type GenrePair = readonly [GenreSlug, GenreSlug];

function distinctGenresIn(text: string): GenreSlug[] {
  const distinct: GenreSlug[] = [];
  for (const { genre } of findAllGenreMatches(text)) {
    if (!distinct.includes(genre)) distinct.push(genre);
  }
  return distinct;
}

/** A genre's family: its main genre, or itself when it has no parent (taxonomy.ts hierarchy). */
function familyOf(slug: GenreSlug): GenreSlug {
  return parentOf(slug) ?? slug;
}

/**
 * Given a qualifying pair and the already-resolved primary genre, decides
 * whether the pair corroborates that primary and, if so, returns the OTHER
 * element as the secondary candidate:
 *   - One element IS the primary: the source names the primary and one more
 *     genre, so the other one is the candidate, whatever its family. Since
 *     2026-12-27 (PR #296) any two different genres may be combined, so
 *     "Techno, Melodic Techno" or "House, Deep House" is a valid pair.
 *   - Neither element is the primary, but exactly one belongs to its genre
 *     FAMILY (see familyOf): the family match corroborates the primary, and
 *     the element from the other family is the candidate.
 *   - Neither element is the primary and both are in its family (e.g.
 *     "House, Tech House" against a "deep-house" primary): the field doesn't
 *     name the primary and doesn't say which of the two is second. Abstains.
 *   - Neither element relates to the primary: conflicting evidence. Abstains.
 *
 * This is what makes a bare "house"/"garage" mention safe here even though
 * neither may independently trigger classification elsewhere: it is never
 * read alone — it only ever matters as one half of an explicit pair drawn
 * from a verified structured field whose OTHER half anchors to the primary.
 */
function secondaryCandidateFromPair(pair: GenrePair, primaryGenre: GenreSlug): GenreSlug | null {
  const [a, b] = pair;
  let candidate: GenreSlug | null = null;
  if (a === primaryGenre) candidate = b;
  else if (b === primaryGenre) candidate = a;
  else {
    const primaryFamily = familyOf(primaryGenre);
    const aAnchorsPrimary = familyOf(a) === primaryFamily;
    const bAnchorsPrimary = familyOf(b) === primaryFamily;
    if (aAnchorsPrimary !== bAnchorsPrimary) candidate = aAnchorsPrimary ? b : a;
  }

  // The candidate must also be a valid second tag next to the primary
  // (taxonomy.ts validateGenreTags: never Electronic / Other, never a
  // legacy value).
  return candidate && isValidSecondaryGenre(primaryGenre, candidate) ? candidate : null;
}

/**
 * Top-level entry point. Returns a conservative secondary-genre suggestion
 * for Discovery review, or `null` to abstain. Never called at all unless a
 * primary genre already exists at least "medium" confidence (abstention
 * rule from the original investigation: a primary that isn't even medium
 * confidence has no business growing a second, equally shaky genre) —
 * enforced here so every caller gets the same guarantee without repeating
 * the check.
 *
 * `structuredGenreField` is the ONLY evidence considered — see this file's
 * header comment for why free-text scanning was removed entirely. Abstains
 * (returns null) whenever:
 *   - no primary genre is resolved, or its confidence is "low";
 *   - the adapter supplied no structured genre field at all (by far the
 *     most common case — most sources have no such verified field);
 *   - the field doesn't name EXACTLY two distinct genres (zero or
 *     one is insufficient evidence of a SECOND genre; three or more is
 *     ambiguous — which two actually matter?);
 *   - the field doesn't name the primary itself and either both genres are
 *     in the primary's family (unclear which is second) or neither relates
 *     to the primary at all (unrelated/conflicting evidence).
 */
export function suggestSecondaryGenre(
  structuredGenreField: string | null | undefined,
  primaryGenre: GenreSlug | null,
  primaryGenreConfidence: ConfidenceLevel,
): GenreSlug | null {
  if (!primaryGenre || primaryGenreConfidence === "low") return null;
  if (!structuredGenreField) return null;

  const distinct = distinctGenresIn(structuredGenreField);
  if (distinct.length !== 2) return null;

  return secondaryCandidateFromPair([distinct[0], distinct[1]], primaryGenre);
}
