import type { ConfidenceLevel } from "../types";
import type { GenreSlug } from "../taxonomy";
import { isSelectableGenre } from "../taxonomy";
import type { Venue } from "../types";
import { resolveVenue, dedupeArtistList } from "../normalize";
import { cleanArtistEntry, splitSlashSeparatedLineup } from "../enrichment/artistNameClassification";
import { isDenAndenSideRoomsEnabled, isDenAndenSideVenueName, isSmallRoomVenueName, MAIN_ROOM as DAS_MAIN_ROOM, structureDenAndenSideRooms } from "../denAndenSideRooms";
import { findBestDuplicateMatch, decideDuplicateAction, type DuplicateCandidate } from "../dedup";
import { findBestMovedEventMatch } from "../movedEventDetection";
import { evaluateQualityGate, genreConfidenceForEvidence, type PublishDecision } from "../classification";
import {
  assessRelevance,
  hasExplicitElectronicAssertion,
  hasExplicitNonElectronicIdentityAssertion,
  hasNonElectronicGenreSignal,
  hasNonElectronicCategorySignal,
  hasPopOrRnbSignal,
  countNonElectronicGenreFamilies,
  hasElectronicsAsInstrumentationOnly,
  GENERIC_ELECTRONIC_GENRE,
  type RelevanceLevel,
} from "../relevance";
import { deterministicGenreFromText, refineGenreFromText, hasRichGenreEvidence, maskLineupNamesWithGenreKeywords } from "./deterministicGenreMapping";
import { suggestSecondaryGenre } from "./secondaryGenreSuggestion";
import { sanitizeExtractedTitle, normalizeExtractedText, truncateAtBoundary, DESCRIPTION_SAFETY_MAX_LENGTH } from "./htmlExtraction";
import { isPastEvent } from "../datetime";
import { isEditorialPriorityVenue } from "../data/venues";
import { exceedsPlausibleDuration } from "../dataQuality";
import type { RawCandidateEvent } from "./types";

/**
 * The EXTRACTION -> VALIDATION -> NORMALIZATION -> DEDUPLICATION ->
 * GENRE CLASSIFICATION -> CONFIDENCE -> PUBLISH/REVIEW pipeline (spec
 * section 24), as pure, independently testable functions. Adapters only
 * produce RawCandidateEvent — everything else runs through here regardless
 * of source.
 */

export interface ExistingEventForDedup extends DuplicateCandidate {
  id: string;
  /**
   * Whether an admin explicitly unpublished this existing event (admin
   * unpublish/cancellation safety, 2026-09-06) — see
   * src/db/writes.ts::adminUnpublishEvent and computeDecision's own
   * duplicateIsAdminUnpublished guard, the reason this needs to travel
   * with every existing-event dedup candidate rather than being looked up
   * separately after the fact.
   */
  adminUnpublished: boolean;
}

export interface PipelineOptions {
  venues: Venue[];
  existingEvents: ExistingEventForDedup[];
  /** Source-level trusted-electronic flag (Admin/Discovery Queue quality
   *  work package, Section 6 — src/lib/data/sources.ts's
   *  `isTrustedElectronicSource`, a static code-level declaration, never a
   *  DB column: this is a product-routing property, not accumulated mutable
   *  source health data). Electronic RELEVANCE and exact GENRE
   *  classification confidence are deliberately different questions: a
   *  source scoped to an electronic-only venue (Hangaren, Culture Box) is
   *  ITSELF definitive relevance evidence — full stop, per explicit product
   *  decision — so neither genre confidence being medium/low/unresolved NOR
   *  an incidental non-electronic text phrase alone holds/queues a candidate
   *  from a trusted-electronic source (see computeDecision below). Never set
   *  for a mixed-programme venue (ALICE, Poolen, Pumpehuset) or any
   *  aggregator (Billetto, RA). Only a genuine operational/data blocker
   *  still forces review/hold: missing required fields, an unresolved
   *  venue, malformed data, or a real duplicate/canonical conflict. */
  trustedElectronicSource?: boolean;
}

/**
 * WHY a "hold" was reached (data-quality Workstream A follow-up —
 * existing-published-event safety; extended by the generalized discovery-
 * queue genre self-heal fix, 2026-09-06). "negative_relevance" and
 * "no_genre_evidence" are the two AUTHORITATIVE reasons — the pipeline had
 * the candidate's real, current evidence text this run and reached a
 * complete, reliable conclusion:
 *   - "negative_relevance": full data, but the event's own text/
 *     corroboration says this isn't really electronic (a genuine
 *     evidence-based rejection).
 *   - "no_genre_evidence": full record (title/date/source-url) and real
 *     evidence text were both present this run, and the pipeline genuinely
 *     found no genre keyword and no negative signal either — a complete
 *     "we looked, there's nothing here" result, not a data gap. Real
 *     evidence this exists: "Silent Disco Fest" — after the gap-4E
 *     format-term fix, "silent disco" is correctly no longer read as the
 *     disco genre, and the event's own text has no other genre evidence.
 * "incomplete_data" and "low_confidence" remain UNRELIABLE — the pipeline
 * simply didn't have enough to go on this run (a missing required field,
 * no evidence text at all this cycle, a transient per-record fetch/parse
 * gap) — never treated as proof the event fails inclusion, and never
 * allowed to clear a previously-resolved classification (see
 * src/lib/sync.ts's buildDiscoveryQueueClassificationPatch). null when the
 * decision isn't "hold" at all.
 *
 * "source_cancelled" (source-driven cancellation safety, 2026-09-07) is
 * different in kind from every other member: computeDecision below NEVER
 * sets it — genre/venue/relevance classification is completely unchanged by
 * cancellation (explicit instruction: do not change classifier semantics).
 * It is assigned only in src/db/sync.ts, as a deliberate override applied
 * AFTER computeDecision returns, exactly the same way that file's existing
 * "route away from auto-publish on cancelledHint===true" guard already
 * works — never a cancellation-driven bypass INSIDE the classifier itself.
 * It exists purely so a not-yet-existing Discovery Queue candidate that a
 * trusted/review-policy source already reports cancelled carries a visible,
 * self-healing trace of that fact (routes to the REJECTED admin tab via
 * classifyAdminQueueRow — see src/lib/adminQueue.ts), instead of looking
 * like an ordinary, actionable Needs Review row.
 */
export type HoldReason =
  | "incomplete_data"
  | "low_confidence"
  | "negative_relevance"
  | "no_genre_evidence"
  | "source_cancelled"
  | null;

export interface PipelineResult {
  decision: PublishDecision;
  holdReason: HoldReason;
  missingFields: string[];
  resolvedVenueId: string | null;
  /** Which room the raw venue text resolved to (generalized sub-venue model, 2026-09-06) — see Venue.rooms/VenueRoom. Null when not applicable/unknown. */
  resolvedSubVenue: string | null;
  normalizedArtists: string[];
  genre: GenreSlug | null;
  genreConfidence: ConfidenceLevel;
  /**
   * Conservative automatic secondary-genre suggestion (Discovery secondary-
   * genre V1, 2026-10-08) — see secondaryGenreSuggestion.ts for the exact,
   * narrow evidence patterns this requires. Deliberately NOT written to
   * `genre`/`subgenres` here or anywhere in this file: it only ever reaches
   * `discovery_queue.predicted_secondary_genre` on a brand-new row (see
   * src/db/sync.ts's insertDiscoveryItem call), as an admin-reviewable
   * suggestion — never the auto-publish-direct-to-event path, never an
   * existing row's resync patch. Null far more often than not, by design.
   */
  secondaryGenreSuggestion: GenreSlug | null;
  /** The multi-signal relevance verdict (see relevance.ts::assessRelevance)
   *  computed against whatever evidence was available this run — exposed so
   *  callers (sync.ts's weak-evidence enrichment trigger, the
   *  existing-published-event safety net) can act on it without
   *  reconstructing it from `decision` alone. */
  relevance: RelevanceLevel;
  duplicateOfEventId: string | null;
  duplicateConfidence: "high" | "medium" | "low" | "none";
  /** Whether duplicateOfEventId (at any confidence tier) points at an admin-unpublished event (admin unpublish/cancellation safety, 2026-09-06) — see computeDecision's own guard. False when duplicateOfEventId is null. */
  duplicateIsAdminUnpublished: boolean;
  /**
   * What the SAME quality gate (computeDecision below) would decide for this
   * exact candidate if venue resolution were the only thing fixed — every
   * other observed signal (genre, genreConfidence, relevance,
   * duplicateConfidence, trustedElectronicSource, non-electronic signal)
   * held exactly as this run actually found it (venue-block visibility
   * precision fix, follow-up to 2026-08-31's freshness work). Null when not
   * applicable: venue already resolved, or raw.venueName itself was never
   * provided (nothing to hypothetically resolve). Exists so a caller (the
   * venue-blocks diagnostic) can tell "would actually qualify once this
   * venue registers" apart from "has some genre evidence" without
   * re-deriving relevance/quality-gate logic outside this module — see
   * computeVenueResolvedCounterfactual below, the ONLY place this is
   * computed. Real Production motivation: the venue-blocks diagnostic's
   * first cut treated every genre-evidenced, venue-unresolved row as an
   * actionable opportunity, which is not the same claim as "would actually
   * publish or reach review once the venue resolves" — a row can carry real
   * genre evidence yet still be missing another required field, still read
   * as a negative-relevance signal once genre is considered, or still sit
   * below the confidence bar. This field answers the real question directly
   * instead of approximating it from predictedGenre/genreConfidence.
   */
  venueResolvedCounterfactual: { decision: PublishDecision; holdReason: HoldReason } | null;
}

/**
 * The venue-resolution counterfactual (see PipelineResult.venueResolvedCounterfactual's
 * doc comment): re-runs the SAME computeDecision gate with resolvedVenueId
 * forced to a non-null placeholder and the "venue (unresolved against
 * registry)" entry stripped from missingFields — every other input is
 * whatever THIS run actually observed. Never re-derives dedup against a
 * hypothetical venue id (we don't know which real venue this would resolve
 * to), so duplicateConfidence is passed through exactly as already computed
 * for the real (venue-unresolved) run — the smallest generalized answer
 * that still reuses the real gate rather than approximating it.
 */
function computeVenueResolvedCounterfactual(
  applicable: boolean,
  missingFields: string[],
  genre: GenreSlug | null,
  genreConfidence: ConfidenceLevel,
  duplicateConfidence: "high" | "medium" | "low" | "none",
  relevance: RelevanceLevel,
  trustedElectronicSource: boolean,
  hasNonElectronicSignal: boolean,
  hasEvidenceText: boolean,
  duplicateIsAdminUnpublished: boolean,
): { decision: PublishDecision; holdReason: HoldReason } | null {
  if (!applicable) return null;
  const counterfactualMissingFields = missingFields.filter((f) => f !== "venue (unresolved against registry)");
  return computeDecision(
    counterfactualMissingFields,
    "counterfactual-venue-resolved",
    genre,
    genreConfidence,
    duplicateConfidence,
    relevance,
    trustedElectronicSource,
    hasNonElectronicSignal,
    hasEvidenceText,
    duplicateIsAdminUnpublished,
  );
}

/** The CONFIDENCE / PUBLISH-REVIEW GATE step, factored out so it can be re-run
 *  by applyEnrichedGenre below without duplicating the duplicate-downgrade rule.
 *  Takes an already-computed `relevance` verdict rather than recomputing it,
 *  so callers that only have a genre/confidence change to apply (no new
 *  relevance-text evidence) can pass the relevance they already have. */
function computeDecision(
  missingFields: string[],
  resolvedVenueId: string | null,
  genre: GenreSlug | null,
  genreConfidence: ConfidenceLevel,
  duplicateConfidence: "high" | "medium" | "low" | "none",
  relevance: RelevanceLevel,
  trustedElectronicSource: boolean,
  hasNonElectronicSignal: boolean,
  hasEvidenceText: boolean,
  duplicateIsAdminUnpublished: boolean,
): { decision: PublishDecision; holdReason: HoldReason } {
  const meetsMinimumFields =
    missingFields.every((f) => f !== "title") &&
    missingFields.every((f) => f !== "date") &&
    resolvedVenueId != null &&
    missingFields.every((f) => f !== "source url");
  // One of the four always-relevant venues (EDITORIAL_PRIORITY_VENUE_IDS).
  // Only a real resolved venue id counts — the venue-resolution
  // counterfactual's placeholder never matches.
  const editorialPriorityVenue = isEditorialPriorityVenue(resolvedVenueId);
  // A trusted-electronic source (Section 6) IS itself relevance evidence —
  // no genre keyword needs to have matched at all. So is an event at an
  // editorial-priority venue, for relevance only (see the review-queue floor
  // below: the venue alone never auto-publishes).
  const hasCredibleElectronicRelevance = genre != null || trustedElectronicSource || editorialPriorityVenue;
  // Generalized discovery-queue genre self-heal, 2026-09-06 — deliberately
  // NOT the same as meetsMinimumFields: venue resolution is excluded on
  // purpose. Whether a venue name matches the registry says nothing about
  // whether the event's own genre TEXT was fully evaluated this run — a
  // candidate can have a fully-resolved title/date/source-url and complete
  // evidence text while its venue independently fails to resolve (real
  // case: "Silent Disco Fest" @ "Folkehuset Absalon", unregistered). Used
  // only to decide whether a null genre is authoritative (see below) —
  // never changes `meetsMinimumFields`/`decision` itself.
  const hasCoreRecordFields =
    missingFields.every((f) => f !== "title") &&
    missingFields.every((f) => f !== "date") &&
    missingFields.every((f) => f !== "source url");

  let decision = evaluateQualityGate({
    hasTitle: missingFields.every((f) => f !== "title"),
    hasDate: missingFields.every((f) => f !== "date"),
    hasVenue: resolvedVenueId != null,
    hasSourceUrl: missingFields.every((f) => f !== "source url"),
    hasCredibleElectronicRelevance,
    genreConfidence,
  });
  let holdReason: HoldReason = null;

  if (genre == null && !trustedElectronicSource && hasNonElectronicSignal) {
    // Billetto Discovery Queue noise (data-quality Workstream, 2026-08-24):
    // no genre keyword matched AT ALL (never true for a candidate that
    // already has real positive genre evidence, so this can never discard a
    // genuinely electronic event — see relevance.ts's new signal list), and
    // the candidate's own title/description carries a strong, specific,
    // non-electronic EVENT-TYPE or genre signal (a speed-dating night, a
    // chamber-music concert, a flea market — real Production examples).
    // Genuine "genuine evidence-based rejection" (see HoldReason's own doc
    // comment) even though venue/other fields may ALSO be unresolved —
    // fixing those later would never make this event worth a human's
    // review, so it must never reach the queue at all (see db/sync.ts's
    // skip-on-negative_relevance branch for a brand-new candidate).
    holdReason = "negative_relevance";
    decision = "hold";
  } else if (!meetsMinimumFields || !hasCredibleElectronicRelevance) {
    if (genre == null && hasCoreRecordFields && hasEvidenceText) {
      // AUTHORITATIVE NULL (generalized discovery-queue genre self-heal,
      // 2026-09-06 — see HoldReason's own doc comment): the core record
      // and real evidence text were both present this run, and the
      // pipeline genuinely found no genre and no negative signal either —
      // a complete, reliable "nothing here" result, not a data gap. Safe
      // to clear a stale predictedGenre downstream (src/lib/sync.ts's
      // buildDiscoveryQueueClassificationPatch). Deliberately still
      // reachable even when venue resolution is the ONLY thing
      // meetsMinimumFields is failing on (hasCoreRecordFields excludes
      // it) — an unresolved venue is a separate, orthogonal blocker.
      holdReason = "no_genre_evidence";
    } else {
      // UNRELIABLE — the gate returned "hold" purely because a required
      // field, or the evidence text itself, is missing this run: a
      // data/parser gap, never itself evidence that the event fails
      // inclusion or that a previously-resolved genre was wrong.
      holdReason = "incomplete_data";
    }
  } else if (trustedElectronicSource) {
    // Source-level electronic relevance is TRUSTED, full stop (Section 6,
    // corrected per explicit product decision 2026-08-24): for Hangaren/
    // Culture Box, source identity is definitive relevance evidence on its
    // own — exact genre confidence AND an incidental non-electronic text
    // phrase are both explicitly NOT blockers here (unlike every other
    // source's text-based relevance check above/below). Only genuine
    // operational/data blockers prevent auto-publish: meetsMinimumFields
    // above (required fields, resolved venue) and the duplicate-conflict
    // downgrade below. This is deliberately NOT the same rule Billetto/RA/
    // every other aggregator gets, and deliberately never applies to a
    // mixed-programme venue (ALICE, Poolen, Pumpehuset) — see
    // isTrustedElectronicSource's own doc comment for why.
    decision = "auto_publish";
  } else if (decision === "auto_publish" || decision === "review_queue") {
    // Source-aware relevance evidence (data-quality Workstream A): a broad
    // venue/platform category tag or a generic mention is real evidence the
    // SOURCE considers the night electronic, but it is never on its own
    // conclusive evidence that electronic music is CENTRAL to THIS event.
    // Scores independent signals (specific genre, an explicit first-party
    // "this artist's sound is electronic" assertion, trusted RA/ticket
    // corroboration, independent artist-genre corroboration) rather than a
    // single blunt genre-floor cap — see relevance.ts's header comment for
    // the full design.
    //
    // Admin Discovery Queue cleanup quality audit, 2026-09-06: this branch
    // used to be gated on `decision === "auto_publish"` only, which meant a
    // genreConfidence "medium" candidate (evaluateQualityGate routes those
    // straight to "review_queue", never through "auto_publish") NEVER had
    // its relevance verdict consulted at all — a real, explicit
    // non-electronic identity assertion in the event's own text
    // (relevance === "none") was silently ignored for every medium-
    // confidence candidate, the exact live false-positive class the Needs
    // Review quality audit found (e.g. a kultunaut candidate whose own
    // description reads "elektroniske, knitrende beats og stemningsfuld
    // indierock" — a genuine mixed electronic/indie-rock bill, not a clean
    // EDM night). Extending this branch to also run for "review_queue"
    // costs nothing for the genuinely weak-but-real cases (weak was already
    // exactly where review_queue belongs) and only ever tightens: "weak"
    // starting from "review_queue" is a no-op (already the right tier), but
    // "none" — a genuine contradiction with no offsetting signal — now
    // correctly downgrades a review_queue candidate to hold/negative_relevance
    // the same way it already did for auto_publish, rather than letting a
    // medium-confidence generic-genre match sail past the same check a
    // high-confidence one would have failed.
    if (relevance === "weak" && decision === "auto_publish") {
      decision = "review_queue";
    } else if (relevance === "none") {
      decision = "hold";
      holdReason = "negative_relevance";
    }
  } else if (decision === "hold") {
    // meetsMinimumFields && hasCredibleElectronicRelevance both true, so
    // this is genreConfidence being neither "high" nor "medium" — a
    // confidence gap, not a relevance judgment.
    holdReason = "low_confidence";
  }

  // EDITORIAL-PRIORITY VENUE FLOOR (2026-11-06): an event at MODULE, Den
  // Anden Side, Hangaren or Culture Box with complete core data is never
  // held for missing/uncertain genre or for a genre-word contradiction —
  // it goes to Needs Review for a human. Incomplete data still holds, and
  // nothing here can produce auto_publish.
  if (editorialPriorityVenue && meetsMinimumFields && decision === "hold") {
    decision = "review_queue";
    holdReason = null;
  }

  // A likely duplicate always needs a human merge decision before publishing,
  // even if the record would otherwise clear the quality gate on its own.
  const duplicateAction = decideDuplicateAction(duplicateConfidence);
  if (duplicateAction === "auto_merge_if_safe" && decision === "auto_publish") {
    decision = "review_queue";
  } else if (duplicateAction === "review_queue" && decision === "auto_publish") {
    decision = "review_queue";
  } else if (duplicateIsAdminUnpublished && decision === "auto_publish") {
    // Admin unpublish safety (2026-09-06): a suspected duplicate of an
    // event an admin explicitly took down must never auto-publish as a
    // brand-new row — that would make the same real-world event publicly
    // visible again, exactly the outcome the override exists to prevent.
    // Deliberately checked at EVERY confidence tier, including "low" (the
    // one tier decideDuplicateAction never itself downgrades — a plain
    // low-confidence duplicate of an ORDINARY event correctly stays
    // "keep_separate" so two unrelated events don't get needlessly routed
    // to review, but any confidence tier of overlap with an
    // admin-unpublished event deserves a human's eyes before republishing,
    // never a silent auto-create). Routes to review_queue, never hold, so
    // it surfaces in the Discovery Queue with suspectedDuplicateOfEventId
    // already pointing at the unpublished event for the admin to see.
    decision = "review_queue";
  }
  return { decision, holdReason };
}

export function runIngestionPipeline(raw: RawCandidateEvent, options: PipelineOptions): PipelineResult {
  // TITLE SANITIZATION (public event-integrity audit, 2026-09-04): every
  // source's title passes through here exactly once, before anything else
  // reads it — dedup matching, genre relevance text, and every DB write
  // path (src/db/sync.ts's create/patch, discovery-queue insert) all read
  // `raw.title` downstream of this same call on the same object, so
  // mutating it in place here is the single generalized choke point rather
  // than a change repeated per adapter or per write site. See
  // sanitizeExtractedTitle's own doc comment for what this guards against.
  if (raw.title) raw.title = sanitizeExtractedTitle(raw.title);

  // TEXT NORMALIZATION (generalized event description/text normalization
  // work package, 2026-09-07): the same single choke point as the title
  // sanitization immediately above — every source's description/
  // relevanceText/venueName/artists pass through here exactly once, before
  // dedup matching, genre evidence, or any DB write path reads them.
  // normalizeExtractedText decodes HTML entities, strips any stray tags,
  // and collapses non-breaking/zero-width/repeated whitespace — it never
  // rewrites words, so an adapter that already calls htmlToText/
  // decodeHtmlEntities itself (most of them) simply gets a harmless,
  // idempotent second pass; the one adapter that extracts a plain JSON
  // field with no decoding at all (Billetto) gets its first and only pass
  // here. Real Production incident this fixes: Billetto's own API returns
  // rich-text fields with literal "&nbsp;" entities never decoded, which
  // rendered as the literal visible text "&nbsp;" on the public site (e.g.
  // "musik på&nbsp;KU.BE"). Description/relevanceText keep meaningful line
  // breaks (singleLine omitted); venueName and each artist are display
  // labels, not paragraphs, so line breaks collapse to spaces there.
  // Descriptions keep their paragraph breaks (About-text formatting,
  // 2026-10-15) — the event page's formatter needs them to tell paragraphs
  // from line breaks; every other field keeps the flat shape.
  if (raw.description) raw.description = normalizeExtractedText(raw.description, { keepParagraphs: true });
  if (raw.withheldDescription) {
    raw.withheldDescription = truncateAtBoundary(
      normalizeExtractedText(raw.withheldDescription, { keepParagraphs: true }),
      DESCRIPTION_SAFETY_MAX_LENGTH,
    );
  }
  if (raw.description && raw.description.length > DESCRIPTION_SAFETY_MAX_LENGTH) {
    console.warn(
      `[pipeline] ${raw.sourceId}: description of ${raw.description.length} characters exceeds the ${DESCRIPTION_SAFETY_MAX_LENGTH}-character safety ceiling (likely a broken extractor) — cut at a boundary: ${raw.title}`,
    );
    raw.description = truncateAtBoundary(raw.description, DESCRIPTION_SAFETY_MAX_LENGTH);
  }
  if (raw.relevanceText) raw.relevanceText = normalizeExtractedText(raw.relevanceText);
  if (raw.structuredGenreField) raw.structuredGenreField = normalizeExtractedText(raw.structuredGenreField, { singleLine: true });
  if (raw.venueName) raw.venueName = normalizeExtractedText(raw.venueName, { singleLine: true });
  // ARTIST ENTRY CLEANUP (QA 2026-11-15): a documented role label
  // ("Efterfest: SKAI"), a dash-separated status tail and a trailing country
  // code ("Dengue Dengue Dengue PE – NEW DATE") are removed from each lineup
  // entry, in place, so order is kept and dedupeArtistList below folds any
  // entry that now repeats another. Conservative by design — see
  // cleanArtistEntry. Existing events pick this up through the ordinary sync
  // patch only, so an admin lock on artists still wins (override.ts).
  // A whole lineup a source puts in one field as "A / B / C" becomes one
  // entry per act first (2026-12-20, see splitSlashSeparatedLineup), so every
  // reader of `artists` — Artist Alerts, previews, dedup — sees single acts.
  raw.artists = raw.artists
    .flatMap((a) => splitSlashSeparatedLineup(normalizeExtractedText(a, { singleLine: true })))
    .map((a) => cleanArtistEntry(a));

  // DEN ANDEN SIDE ROOMS (2026-10-27): the Culture Box room model for every
  // source's Den Anden Side candidates, at the same single choke point — see
  // src/lib/denAndenSideRooms.ts. Its small room "Den Anden Ende" resolves to
  // the club itself (never a venue of its own), and a room split the source
  // states explicitly becomes a room-separated lineup; anything unverifiable
  // passes through unchanged. Inert until DAS_ROOMS_ENABLED="true".
  if (isDenAndenSideRoomsEnabled() && isDenAndenSideVenueName(raw.venueName)) {
    const structured = structureDenAndenSideRooms({ title: raw.title, description: raw.description, artists: raw.artists, venueName: raw.venueName });
    raw.title = structured.title;
    raw.description = structured.description;
    raw.artists = structured.artists;
    if (isSmallRoomVenueName(raw.venueName)) raw.venueName = DAS_MAIN_ROOM;
  }

  // VALIDATION
  const missingFields: string[] = [];
  if (!raw.title?.trim()) missingFields.push("title");
  if (!raw.startDatetime) missingFields.push("date");
  if (!raw.venueName) missingFields.push("venue");
  if (!raw.officialEventUrl && !raw.ticketUrl && !raw.sourceUrl) missingFields.push("source url");

  // NORMALIZATION
  const resolvedVenue = raw.venueName ? resolveVenue(raw.venueName, options.venues) : undefined;
  if (raw.venueName && !resolvedVenue) missingFields.push("venue (unresolved against registry)");
  const normalizedArtists = dedupeArtistList(raw.artists);

  // Uses raw.relevanceText (the full text genre resolution itself saw) when
  // an adapter supplies one — never the possibly-redacted raw.description —
  // so a negative signal the adapter's own evidence already contained can
  // never be silently dropped before relevance gets to weigh it (see
  // RawCandidateEvent.relevanceText's doc comment for the real incident this
  // fixes).
  const evidenceBodyText = raw.relevanceText ?? raw.description ?? "";
  // Whether there was any real body evidence to classify against this run,
  // independent of the title (generalized discovery-queue genre self-heal,
  // 2026-09-06) — see computeDecision's hasCoreRecordFields/hasEvidenceText
  // for how this decides whether a null genre is authoritative.
  const hasEvidenceText = Boolean(evidenceBodyText.trim());
  const relevanceText = `${raw.title} ${evidenceBodyText}`;
  // Genre matching only (genre QA, 2026-10-17): a lineup name containing a
  // genre keyword ("PAB DISCO") is not genre evidence, so it is removed from
  // the text genres are matched against, but only when the adapter vouches
  // that `artists` is structured lineup data (lineupNamesAreStructured).
  // relevanceText itself, and every relevance signal read from it, is
  // unchanged.
  const genreEvidenceText = raw.lineupNamesAreStructured
    ? maskLineupNamesWithGenreKeywords(relevanceText, raw.artists, raw.title)
    : relevanceText;

  // GENRE CLASSIFICATION (evidence order: hint from source metadata/description first,
  // deterministic keyword mapping as fallback, otherwise unresolved).
  let genre: GenreSlug | null = raw.genreHint;
  let genreConfidence: ConfidenceLevel = raw.genreConfidenceHint ?? "low";
  if (!genre) {
    const fallback = deterministicGenreFromText(genreEvidenceText);
    if (fallback) {
      genre = fallback;
      genreConfidence = genreConfidenceForEvidence("deterministic-mapping");
    }
  }
  // GENRE REFINEMENT (Workstream B): an official categorical source (e.g. a
  // ticketing platform's broad "trance" subcategory) is family-level
  // evidence; the event's own first-party text can sharpen it to a more
  // specific sibling (e.g. "psytrance") without changing the evidence tier.
  if (genre) {
    genre = refineGenreFromText(genre, genreEvidenceText);
  }
  // Legacy stored values (e.g. "ambient-experimental" from an older hint)
  // are never newly assigned (genre system revision, 2026-10-24): the
  // event's own text decides between the current genres instead.
  if (genre && !isSelectableGenre(genre)) {
    genre = deterministicGenreFromText(genreEvidenceText) ?? GENERIC_ELECTRONIC_GENRE;
  }
  // A bare "industrial" (the standalone industrial/EBM genre) is easily
  // confused with industrial techno in event copy, so it never auto-
  // publishes on its own: capped at "medium", it always gets a human look.
  if (genre === "industrial" && genreConfidence === "high") {
    genreConfidence = "medium";
  }

  // CONSERVATIVE SECONDARY-GENRE SUGGESTION (Discovery secondary-genre V1,
  // 2026-10-08; revised 2026-10-08 to drop free-text inference entirely —
  // see secondaryGenreSuggestion.ts's header comment) — future events only
  // (a past/undated candidate is never worth suggesting a second genre
  // for), and consulting ONLY raw.structuredGenreField, the adapter-verified
  // structured genre field — never relevanceText/description free prose, so
  // an artist bio or venue-boilerplate paragraph can never be mistaken for
  // event-level genre evidence here.
  const isFutureEvent = raw.startDatetime != null && !isPastEvent({ startDatetime: raw.startDatetime, endDatetime: raw.endDatetime }, new Date());
  const secondaryGenreSuggestion = isFutureEvent ? suggestSecondaryGenre(raw.structuredGenreField, genre, genreConfidence) : null;

  // DEDUPLICATION
  let duplicateOfEventId: string | null = null;
  let duplicateConfidence: "high" | "medium" | "low" | "none" = "none";
  let duplicateIsAdminUnpublished = false;
  if (raw.startDatetime) {
    const best = findBestDuplicateMatch(
      {
        title: raw.title,
        artists: normalizedArtists,
        venueId: resolvedVenue?.venue.id ?? null,
        subVenue: resolvedVenue?.subVenue ?? null,
        startDatetime: raw.startDatetime,
        sourceId: raw.sourceId,
        officialEventUrl: raw.officialEventUrl,
        ticketUrl: raw.ticketUrl,
        residentAdvisorUrl: raw.residentAdvisorUrl,
      },
      options.existingEvents,
    );
    if (best) {
      duplicateOfEventId = best.match.id;
      duplicateConfidence = best.assessment.confidence;
      duplicateIsAdminUnpublished = best.match.adminUnpublished;
    } else if (raw.sourceId) {
      // MOVED/RESCHEDULED EVENT CHECK (Workstream C): normal dedup found
      // nothing — most commonly because the date genuinely differs, which
      // is an absolute veto there by design. Scoped to the SAME source only
      // (see movedEventDetection.ts's header comment for why), and gated on
      // strong corroborating evidence, never title/artist match alone.
      const sameSourceExisting = options.existingEvents.filter((e) => e.sourceId === raw.sourceId);
      const moved = findBestMovedEventMatch(
        {
          title: raw.title,
          artists: normalizedArtists,
          venueId: resolvedVenue?.venue.id ?? null,
          startDatetime: raw.startDatetime,
          description: raw.description,
          officialEventUrl: raw.officialEventUrl,
          ticketUrl: raw.ticketUrl,
          residentAdvisorUrl: raw.residentAdvisorUrl,
        },
        sameSourceExisting,
      );
      if (moved) {
        duplicateOfEventId = moved.match.id;
        duplicateIsAdminUnpublished = moved.match.adminUnpublished;
        // "high" moved-event confidence reuses the exact same auto-attach
        // path a high-confidence duplicate already gets (src/lib/sync.ts's
        // findSyncMatch) — the candidate is treated as an update to the
        // existing event (new date/URL applied in place via buildSyncPatch)
        // rather than a second, stale-alongside-the-replacement canonical.
        // "medium" does not auto-attach; it only surfaces the suspected
        // match for admin review via the discovery queue.
        duplicateConfidence = moved.assessment.confidence === "high" ? "high" : "medium";
      }
    }
  }

  // CONFIDENCE / PUBLISH-REVIEW GATE
  const hasTrustedElectronicTicketing = raw.residentAdvisorUrl != null;
  const nonElectronicSignal =
    hasNonElectronicGenreSignal(relevanceText, normalizedArtists) || hasNonElectronicCategorySignal(relevanceText, normalizedArtists);
  const relevance = assessRelevance({
    genre,
    hasExplicitElectronicAssertion: hasExplicitElectronicAssertion(relevanceText),
    hasTrustedElectronicTicketing,
    hasNonElectronicGenreSignal: nonElectronicSignal,
    hasExplicitNonElectronicIdentityAssertion: hasExplicitNonElectronicIdentityAssertion(relevanceText, normalizedArtists),
    hasCorroboratingArtistGenreEvidence: false, // no enrichment has run yet at this stage — see applyEnrichedGenre
    hasPopOrRnbSignal: hasPopOrRnbSignal(relevanceText, normalizedArtists),
    // Admin Discovery Queue cleanup quality audit, 2026-09-06: real evidence
    // (Nubiyan Twist UK — "jazz, hip hop, afrobeat, dancehall, soul, reggae
    // and electronic music", six non-electronic families against one
    // incidental mention) showed a single-word contradiction being treated
    // the same as an overwhelming multi-genre one — see
    // countNonElectronicGenreFamilies's own doc comment.
    hasBroadNonElectronicGenreMix: countNonElectronicGenreFamilies(relevanceText, normalizedArtists) >= 3,
    // Admin Discovery Queue cleanup quality audit, 2026-09-06, final focused
    // pass (Daniel Sommer / Arve Henriksen / Johannes Lundberg root cause):
    // "electronics" named only as an instrument in the ensemble's own
    // lineup ("trumpet, voice and electronics") must not, on its own, keep
    // a genuine non-electronic contradiction (jazz/chamber music here) from
    // resolving to "none" — see hasElectronicsAsInstrumentationOnly's own
    // doc comment.
    hasElectronicsAsInstrumentationOnly: hasElectronicsAsInstrumentationOnly(relevanceText, normalizedArtists),
    // Round 3 part 3 (2026-09-06): scoped exclusively to the pop/R&B
    // crossover zone (see assessRelevance's own comment) — real evidence:
    // Roya (dk)'s bio, "house-inspireret popmusik... med elektroniske
    // trommer", was reaching "strong"/auto-credible relevance purely from a
    // non-rich "-inspired" genre mention, the same evidentiary shape the
    // codebase already documents (deterministicGenreMapping.ts's
    // INFLUENCE_QUALIFIER_RE) as NOT a direct claim about this event's own
    // sound.
    hasRichSpecificGenreEvidence: hasRichGenreEvidence(genreEvidenceText),
  });
  const gate = computeDecision(
    missingFields,
    resolvedVenue?.venue.id ?? null,
    genre,
    genreConfidence,
    duplicateConfidence,
    relevance,
    options.trustedElectronicSource ?? false,
    nonElectronicSignal,
    hasEvidenceText,
    duplicateIsAdminUnpublished,
  );
  const { holdReason } = gate;
  const decision = billettoLongDurationDecision(raw, gate.decision);
  const venueResolvedCounterfactual = computeVenueResolvedCounterfactual(
    resolvedVenue == null && raw.venueName != null,
    missingFields,
    genre,
    genreConfidence,
    duplicateConfidence,
    relevance,
    options.trustedElectronicSource ?? false,
    nonElectronicSignal,
    hasEvidenceText,
    duplicateIsAdminUnpublished,
  );

  return {
    decision,
    holdReason,
    missingFields,
    resolvedVenueId: resolvedVenue?.venue.id ?? null,
    resolvedSubVenue: resolvedVenue?.subVenue ?? null,
    normalizedArtists,
    genre,
    genreConfidence,
    secondaryGenreSuggestion,
    relevance,
    duplicateOfEventId,
    duplicateConfidence,
    duplicateIsAdminUnpublished,
    venueResolvedCounterfactual,
  };
}

/**
 * Billetto only (QA 2026-12-19, approved scope C): a Billetto listing that
 * ends more than MAX_PLAUSIBLE_DURATION_HOURS (36 h, the existing
 * "end_far_after_start" data-quality threshold) after it starts is never
 * auto-published — it goes to Needs Review instead. Billetto reports a
 * listing with several separate dates as ONE record spanning all of them
 * (real case: DEEP TISSUE at Basement, 3 Feb / 3 Mar / 31 Mar 2027, arrived
 * as one 3 Feb 17:45 – 31 Mar 22:00 event). Downgrade only: never upgrades,
 * never holds, and every other source is untouched.
 */
export function billettoLongDurationDecision(
  raw: Pick<RawCandidateEvent, "sourceId" | "startDatetime" | "endDatetime">,
  decision: PublishDecision,
): PublishDecision {
  if (decision !== "auto_publish") return decision;
  if (raw.sourceId !== "src-billetto") return decision;
  return exceedsPlausibleDuration(raw.startDatetime, raw.endDatetime) ? "review_queue" : decision;
}

/**
 * Applies genre enrichment evidence (e.g. Discogs — src/db/enrichment.ts) to
 * a PipelineResult, in one of two conservative modes (follow-up review —
 * weak-evidence enrichment). Callers are responsible for never passing
 * "high" genreConfidence here (enrichment evidence is always at most
 * medium, per policy); this is enforced as an assertion, not silently
 * downgraded, so a violation is loud rather than silently miscategorized.
 *
 * CASE A — genre was fully unresolved (`result.genre === null`): enrichment
 * supplies the only genre evidence available. genreConfidence is capped
 * below "high", so the quality gate can never return "auto_publish" here —
 * at most "review_queue". Admin Discovery Queue cleanup quality audit,
 * 2026-09-06: computeDecision's relevance check now also runs for a
 * "review_queue" decision (previously "auto_publish" only), so this branch
 * computes a REAL assessRelevance verdict from the enriched genre and the
 * enrichment-time evidence text rather than passing a "none" placeholder —
 * a genuine contradiction in that text (e.g. the artist's own Discogs-
 * corroborated genre sits alongside explicit non-electronic identity text)
 * can now correctly hold the candidate instead of always landing in review.
 *
 * CASE B — genre already resolved to the generic category floor
 * (electronic-other) and this run's relevance verdict was "weak" (a broad
 * venue/platform tag with no event-specific corroboration): Discogs
 * enrichment is used to CORROBORATE relevance rather than replace anything.
 * enrichEventGenre (src/lib/enrichment/genreEnrichment.ts) is already
 * conservative by construction — requires unanimous per-artist agreement,
 * withholds a genre on an ambiguous/conflicting lineup, and a failed/
 * not-found lookup contributes nothing rather than counting against the
 * event — so this call site only needs to decide HOW to apply a genuine
 * result:
 *   - a SPECIFIC subgenre (e.g. "house") becomes the event's own genre,
 *     confidence unchanged from the event's own already-established floor
 *     (Discogs is corroborating relevance, not being asked to establish
 *     genre confidence on its own the way CASE A needs it to) — the exact
 *     same evidence shape as a first-party specific-genre keyword match, so
 *     it naturally counts as a strong signal on recompute.
 *   - a generic-but-CONFIRMED-electronic result (Discogs' own "Electronic"
 *     genre tag matched, but no specific style) leaves `genre` as
 *     electronic-other and instead sets
 *     hasCorroboratingArtistGenreEvidence, an independent strong signal in
 *     its own right — a second, different source confirming the lineup is
 *     genuinely electronic, distinct from the venue's own broad tag.
 * Either way, this can only ever strengthen a weak verdict toward "strong"
 * (auto-publish) or leave it exactly as weak (review) — it can never turn a
 * weak verdict into "none"/hold, and a candidate already carrying a real
 * negative signal is unaffected (see assessRelevance).
 *
 * Any other combination (a genre already resolved at high confidence with
 * adequate relevance, or genre resolved to a specific subgenre already) is
 * returned unchanged — enrichment never second-guesses an existing answer.
 */
export function applyEnrichedGenre(
  result: PipelineResult,
  genre: GenreSlug,
  genreConfidence: ConfidenceLevel,
  relevanceText: string,
  hasTrustedElectronicTicketing: boolean,
): PipelineResult {
  if (genreConfidence === "high") {
    throw new Error("applyEnrichedGenre: enrichment evidence must never be 'high' confidence.");
  }

  if (result.genre === null) {
    const nonElectronicSignal =
      hasNonElectronicGenreSignal(relevanceText, result.normalizedArtists) ||
      hasNonElectronicCategorySignal(relevanceText, result.normalizedArtists);
    // Real relevance, not a placeholder (admin Discovery Queue cleanup
    // quality audit, 2026-09-06): computeDecision now also consults
    // `relevance` for a "review_queue" decision, not only "auto_publish" —
    // genreConfidence is always capped below "high" here, so
    // evaluateQualityGate can still never return "auto_publish", but
    // "review_queue" is now reachable and DOES look at this value. A
    // generic-genre-only enrichment result is itself the corroborating
    // signal (hasCorroboratingArtistGenreEvidence), mirroring CASE B below;
    // a specific subgenre already counts via `genre` inside assessRelevance.
    const relevance = assessRelevance({
      genre,
      hasExplicitElectronicAssertion: hasExplicitElectronicAssertion(relevanceText),
      hasTrustedElectronicTicketing,
      hasNonElectronicGenreSignal: nonElectronicSignal,
      hasExplicitNonElectronicIdentityAssertion: hasExplicitNonElectronicIdentityAssertion(relevanceText, result.normalizedArtists),
      hasCorroboratingArtistGenreEvidence: genre === GENERIC_ELECTRONIC_GENRE,
      hasPopOrRnbSignal: hasPopOrRnbSignal(relevanceText, result.normalizedArtists),
      hasBroadNonElectronicGenreMix: countNonElectronicGenreFamilies(relevanceText, result.normalizedArtists) >= 3,
      hasElectronicsAsInstrumentationOnly: hasElectronicsAsInstrumentationOnly(relevanceText, result.normalizedArtists),
      hasRichSpecificGenreEvidence: hasRichGenreEvidence(relevanceText),
    });
    // hasEvidenceText's true/false distinction only matters inside
    // computeDecision's genre==null branch (see hasCoreRecordFields there) —
    // `genre` here is always the just-enriched, non-null value (this whole
    // CASE A branch is guarded on `enrichment.genre` being truthy at the
    // db/sync.ts call site), so that branch is structurally unreachable and
    // this placeholder `true` is never actually consulted.
    const { decision, holdReason } = computeDecision(
      result.missingFields,
      result.resolvedVenueId,
      genre,
      genreConfidence,
      result.duplicateConfidence,
      relevance,
      false, // unreachable for a trusted-electronic source — see db/sync.ts's needsEnrichment guard
      nonElectronicSignal,
      true,
      result.duplicateIsAdminUnpublished,
    );
    // Re-derives the counterfactual with the newly-enriched genre (venue-block
    // visibility precision fix) — applicability itself never changes here
    // (enrichment never touches venue resolution), so it's carried over from
    // whatever the pre-enrichment pass already determined.
    const venueResolvedCounterfactual = computeVenueResolvedCounterfactual(
      result.venueResolvedCounterfactual != null,
      result.missingFields,
      genre,
      genreConfidence,
      result.duplicateConfidence,
      relevance,
      false,
      nonElectronicSignal,
      true,
      result.duplicateIsAdminUnpublished,
    );
    return { ...result, genre, genreConfidence, decision, holdReason, venueResolvedCounterfactual };
  }

  if (result.genre === GENERIC_ELECTRONIC_GENRE && result.relevance === "weak") {
    const isSpecificSubgenre = genre !== GENERIC_ELECTRONIC_GENRE;
    const finalGenre = isSpecificSubgenre ? genre : result.genre;
    // Confidence stays tied to the event's own already-established floor
    // (the venue's own high-confidence category tag) in EITHER sub-case —
    // Discogs corroborates RELEVANCE here, it is never asked to carry
    // genre-confidence on its own the way it is in CASE A (there, Discogs
    // is the ONLY evidence for genre at all, hence capped at medium; here,
    // the high-confidence floor already exists independently of Discogs).
    const finalGenreConfidence = result.genreConfidence;
    const nonElectronicSignal =
      hasNonElectronicGenreSignal(relevanceText, result.normalizedArtists) ||
      hasNonElectronicCategorySignal(relevanceText, result.normalizedArtists);
    const relevance = assessRelevance({
      genre: finalGenre,
      hasExplicitElectronicAssertion: hasExplicitElectronicAssertion(relevanceText),
      hasTrustedElectronicTicketing,
      hasNonElectronicGenreSignal: nonElectronicSignal,
      hasExplicitNonElectronicIdentityAssertion: hasExplicitNonElectronicIdentityAssertion(relevanceText, result.normalizedArtists),
      hasCorroboratingArtistGenreEvidence: !isSpecificSubgenre,
      hasPopOrRnbSignal: hasPopOrRnbSignal(relevanceText, result.normalizedArtists),
      hasBroadNonElectronicGenreMix: countNonElectronicGenreFamilies(relevanceText, result.normalizedArtists) >= 3,
      hasElectronicsAsInstrumentationOnly: hasElectronicsAsInstrumentationOnly(relevanceText, result.normalizedArtists),
      hasRichSpecificGenreEvidence: hasRichGenreEvidence(relevanceText),
    });
    // Same placeholder reasoning as CASE A above: `finalGenre` is always
    // non-null here (this branch only runs when result.genre was already
    // the generic electronic-other floor), so hasEvidenceText is never
    // actually consulted.
    const { decision, holdReason } = computeDecision(
      result.missingFields,
      result.resolvedVenueId,
      finalGenre,
      finalGenreConfidence,
      result.duplicateConfidence,
      relevance,
      false, // unreachable for a trusted-electronic source — see db/sync.ts's needsEnrichment guard
      nonElectronicSignal,
      true,
      result.duplicateIsAdminUnpublished,
    );
    // See CASE A's identical comment — applicability carries over unchanged.
    const venueResolvedCounterfactual = computeVenueResolvedCounterfactual(
      result.venueResolvedCounterfactual != null,
      result.missingFields,
      finalGenre,
      finalGenreConfidence,
      result.duplicateConfidence,
      relevance,
      false,
      nonElectronicSignal,
      true,
      result.duplicateIsAdminUnpublished,
    );
    return { ...result, genre: finalGenre, genreConfidence: finalGenreConfidence, decision, holdReason, relevance, venueResolvedCounterfactual };
  }

  return result;
}
