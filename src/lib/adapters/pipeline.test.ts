import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runIngestionPipeline, applyEnrichedGenre, type ExistingEventForDedup } from "./pipeline";
import { VENUES } from "../data/venues";
import type { RawCandidateEvent } from "./types";

function raw(overrides: Partial<RawCandidateEvent> = {}): RawCandidateEvent {
  return {
    sourceId: "src-culture-box",
    sourceUrl: "https://culture-box.com/events/example",
    title: "Box Standard",
    description: "A night of techno and melodic techno.",
    artists: ["NAILS", "TEODORA LUX"],
    startDatetime: "2026-08-14T23:30:00+02:00",
    endDatetime: "2026-08-15T06:00:00+02:00",
    venueName: "Culture Box",
    officialEventUrl: "https://culture-box.com/events/example",
    ticketUrl: null,
    facebookUrl: null,
    residentAdvisorUrl: null,
    imageUrl: null,
    priceFrom: 120,
    genreHint: "techno",
    genreConfidenceHint: "high",
    ...overrides,
  };
}

describe("runIngestionPipeline", () => {
  it("auto-publishes a complete, high-confidence, non-duplicate record", () => {
    const result = runIngestionPipeline(raw(), { venues: VENUES, existingEvents: [] });
    expect(result.decision).toBe("auto_publish");
    expect(result.resolvedVenueId).toBe("v-culture-box");
    expect(result.missingFields).toHaveLength(0);
  });

  it("holds a record missing required fields", () => {
    const result = runIngestionPipeline(raw({ venueName: null }), { venues: VENUES, existingEvents: [] });
    expect(result.decision).toBe("hold");
    expect(result.missingFields).toContain("venue");
  });

  it("falls back to deterministic keyword mapping when no genre hint is present", () => {
    const result = runIngestionPipeline(raw({ genreHint: null, genreConfidenceHint: null, title: "Hard Techno Night" }), {
      venues: VENUES,
      existingEvents: [],
    });
    expect(result.genre).toBe("hard-techno");
    expect(result.genreConfidence).toBe("medium");
    expect(result.decision).toBe("review_queue");
  });

  it("holds when genre cannot be determined at all", () => {
    const result = runIngestionPipeline(
      raw({ venueName: "Pumpehuset", genreHint: null, genreConfidenceHint: null, title: "Friday Night Out", description: "Drinks and vibes." }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.genre).toBeNull();
    expect(result.decision).toBe("hold");
  });

  describe("secondaryGenreSuggestion (Discovery secondary-genre V1, revised 2026-10-08: structured-field-only)", () => {
    const FUTURE = "2027-06-19T22:00:00+02:00";
    const PAST = "2026-01-10T22:00:00+01:00";

    it("suggests a secondary genre for a future event with a verified structured genre field", () => {
      const result = runIngestionPipeline(
        raw({
          startDatetime: FUTURE,
          genreHint: "house",
          genreConfidenceHint: "high",
          structuredGenreField: "House, Techno",
        }),
        { venues: VENUES, existingEvents: [] },
      );
      expect(result.genre).toBe("house");
      expect(result.secondaryGenreSuggestion).toBe("techno");
    });

    it("suggests the second genre from the same family too, and changes nothing else about the decision", () => {
      const candidate = { startDatetime: FUTURE, genreHint: "melodic-techno", genreConfidenceHint: "high" } as const;
      const withField = runIngestionPipeline(raw({ ...candidate, structuredGenreField: "Techno, Melodic Techno" }), { venues: VENUES, existingEvents: [] });
      const withoutField = runIngestionPipeline(raw(candidate), { venues: VENUES, existingEvents: [] });
      expect(withField.secondaryGenreSuggestion).toBe("techno");
      expect({ ...withField, secondaryGenreSuggestion: null }).toEqual(withoutField);
    });

    it("future-only: the identical candidate, dated in the past, never gets a secondary suggestion", () => {
      const result = runIngestionPipeline(
        raw({
          startDatetime: PAST,
          genreHint: "house",
          genreConfidenceHint: "high",
          structuredGenreField: "House, Techno",
        }),
        { venues: VENUES, existingEvents: [] },
      );
      expect(result.genre).toBe("house"); // primary resolution itself is unaffected by date
      expect(result.secondaryGenreSuggestion).toBeNull();
    });

    it("no startDatetime at all never gets a secondary suggestion (nothing to confirm is a future event)", () => {
      const result = runIngestionPipeline(
        raw({
          startDatetime: null,
          genreHint: "house",
          genreConfidenceHint: "high",
          structuredGenreField: "House, Techno",
        }),
        { venues: VENUES, existingEvents: [] },
      );
      expect(result.secondaryGenreSuggestion).toBeNull();
    });

    it("free-text description/relevanceText co-mentions are never consulted, even when they contain a clean two-genre clause", () => {
      // The exact wording that drove the ORIGINAL (reverted) same-clause
      // free-text rule — now must abstain, because no structuredGenreField
      // was supplied, proving the pipeline no longer reads relevanceText/
      // description for this feature at all.
      const result = runIngestionPipeline(
        raw({
          startDatetime: FUTURE,
          genreHint: "house",
          genreConfidenceHint: "high",
          description: "A multi-room journey through house and techno.",
          relevanceText: "A multi-room journey through house and techno.",
        }),
        { venues: VENUES, existingEvents: [] },
      );
      expect(result.genre).toBe("house");
      expect(result.secondaryGenreSuggestion).toBeNull();
    });

    it("the resolved primary genre, confidence and decision are byte-identical whether or not a secondary is suggested", () => {
      const withoutSecondary = runIngestionPipeline(
        raw({ startDatetime: FUTURE, genreHint: "house", genreConfidenceHint: "high", description: "A great night out, doors at 22:00." }),
        { venues: VENUES, existingEvents: [] },
      );
      const withSecondary = runIngestionPipeline(
        raw({
          startDatetime: FUTURE,
          genreHint: "house",
          genreConfidenceHint: "high",
          description: "A great night out, doors at 22:00.",
          structuredGenreField: "House, Techno",
        }),
        { venues: VENUES, existingEvents: [] },
      );
      expect(withSecondary.secondaryGenreSuggestion).toBe("techno");
      expect(withoutSecondary.secondaryGenreSuggestion).toBeNull();
      // Everything about the PRIMARY classification is identical regardless —
      // the secondary suggestion is a pure addition, never a side effect on it.
      expect(withSecondary.genre).toBe(withoutSecondary.genre);
      expect(withSecondary.genreConfidence).toBe(withoutSecondary.genreConfidence);
      expect(withSecondary.decision).toBe(withoutSecondary.decision);
    });

    it("never suggests a secondary when the primary genre is unresolved", () => {
      const result = runIngestionPipeline(
        raw({
          startDatetime: FUTURE,
          genreHint: null,
          genreConfidenceHint: null,
          title: "Friday Night Out",
          description: "Drinks and vibes.",
          structuredGenreField: "House, Techno",
        }),
        { venues: VENUES, existingEvents: [] },
      );
      expect(result.genre).toBeNull();
      expect(result.secondaryGenreSuggestion).toBeNull();
    });

    it("applyEnrichedGenre never produces a secondary suggestion out of thin air (enrichment only ever touches null/generic-floor primaries, which this module structurally never pairs against)", () => {
      const unresolved = runIngestionPipeline(
        raw({ startDatetime: FUTURE, genreHint: null, genreConfidenceHint: null, title: "Friday Night Out", description: "Drinks and vibes." }),
        { venues: VENUES, existingEvents: [] },
      );
      const enriched = applyEnrichedGenre(unresolved, "house", "medium", "", false);
      expect(enriched.genre).toBe("house");
      expect(enriched.secondaryGenreSuggestion).toBeNull();
    });

    describe("former free-text false-positive shapes, now routed through description/relevanceText only (no structuredGenreField) — must all abstain end-to-end", () => {
      it("support-act biography co-mentioning two genres", () => {
        const text = "Headliner X plays techno all night. Support act Y is known for blending techno and trance influences in her sets.";
        const result = runIngestionPipeline(
          raw({ startDatetime: FUTURE, genreHint: "techno", genreConfidenceHint: "high", description: text, relevanceText: text }),
          { venues: VENUES, existingEvents: [] },
        );
        expect(result.genre).toBe("techno");
        expect(result.secondaryGenreSuggestion).toBeNull();
      });

      it("artist biography co-mentioning two genres", () => {
        const text = "Nico Moreno is known for his hard techno sound, blending techno and trance across his sets.";
        const result = runIngestionPipeline(
          raw({ startDatetime: FUTURE, genreHint: "hard-techno", genreConfidenceHint: "medium", description: text, relevanceText: text }),
          { venues: VENUES, existingEvents: [] },
        );
        expect(result.genre).toBe("hard-techno");
        expect(result.secondaryGenreSuggestion).toBeNull();
      });

      it("venue boilerplate co-mentioning two genres", () => {
        const text = "This club regularly hosts a mix of house and techno. Tonight's lineup TBA.";
        const result = runIngestionPipeline(
          raw({ startDatetime: FUTURE, genreHint: "house", genreConfidenceHint: "medium", description: text, relevanceText: text }),
          { venues: VENUES, existingEvents: [] },
        );
        expect(result.genre).toBe("house");
        expect(result.secondaryGenreSuggestion).toBeNull();
      });

      it("venue boilerplate containing a literal 'Music:' label embedded in free prose", () => {
        const text = "Music: this venue's regular programme spans house and techno depending on the week.";
        const result = runIngestionPipeline(
          raw({ startDatetime: FUTURE, genreHint: "house", genreConfidenceHint: "medium", description: text, relevanceText: text }),
          { venues: VENUES, existingEvents: [] },
        );
        expect(result.genre).toBe("house");
        expect(result.secondaryGenreSuggestion).toBeNull();
      });

      it("venue boilerplate containing a literal 'Genre:' label embedded in free prose", () => {
        const text = "Genre: a general mix of house and techno is typical for this room, exact lineup varies.";
        const result = runIngestionPipeline(
          raw({ startDatetime: FUTURE, genreHint: "house", genreConfidenceHint: "medium", description: text, relevanceText: text }),
          { venues: VENUES, existingEvents: [] },
        );
        expect(result.genre).toBe("house");
        expect(result.secondaryGenreSuggestion).toBeNull();
      });

      it("artist bio containing a literal 'Music:' label embedded mid-paragraph", () => {
        const text = "About the artist. Music: her sound draws equally on techno and trance influences from her Berlin years.";
        const result = runIngestionPipeline(
          raw({ startDatetime: FUTURE, genreHint: "techno", genreConfidenceHint: "high", description: text, relevanceText: text }),
          { venues: VENUES, existingEvents: [] },
        );
        expect(result.genre).toBe("techno");
        expect(result.secondaryGenreSuggestion).toBeNull();
      });
    });
  });

  it("routes a likely duplicate to the review queue instead of auto-publishing", () => {
    const existing: ExistingEventForDedup[] = [
      { id: "e-existing", title: "Box Standard", artists: ["NAILS", "TEODORA LUX"], venueId: "v-culture-box", startDatetime: "2026-08-14T23:00:00+02:00", adminUnpublished: false },
    ];
    const result = runIngestionPipeline(raw(), { venues: VENUES, existingEvents: existing });
    expect(result.duplicateOfEventId).toBe("e-existing");
    expect(result.duplicateConfidence).toBe("high");
    expect(result.decision).toBe("review_queue");
  });

  describe("admin unpublish safety — a suspected duplicate of an admin-unpublished event never auto-publishes (2026-09-06)", () => {
    it("downgrades what would otherwise be a HIGH-confidence auto-publish to review_queue when the duplicate is admin-unpublished", () => {
      const existing: ExistingEventForDedup[] = [
        {
          id: "e-jasho",
          title: "Box Standard",
          artists: ["NAILS", "TEODORA LUX"],
          venueId: "v-culture-box",
          startDatetime: "2026-08-14T23:00:00+02:00",
          adminUnpublished: true,
        },
      ];
      const result = runIngestionPipeline(raw(), { venues: VENUES, existingEvents: existing });
      expect(result.duplicateOfEventId).toBe("e-jasho");
      expect(result.duplicateIsAdminUnpublished).toBe(true);
      expect(result.decision).toBe("review_queue");
    });

    it("also downgrades a MEDIUM-confidence duplicate match against an admin-unpublished event (not just high) — belt-and-suspenders alongside decideDuplicateAction's own pre-existing medium->review_queue rule", () => {
      // Partial title overlap, no artist overlap, no shared URL -> "medium",
      // per src/lib/dedup.ts::assessDuplicate's same-venue/same-night branch.
      const raw2 = raw({ title: "Box Standard: Late Session", artists: [], officialEventUrl: null, ticketUrl: null });
      const existing: ExistingEventForDedup[] = [
        { id: "e-jasho", title: "Box Standard", artists: [], venueId: "v-culture-box", startDatetime: "2026-08-14T23:00:00+02:00", adminUnpublished: true },
      ];
      const result = runIngestionPipeline(raw2, { venues: VENUES, existingEvents: existing });
      expect(result.duplicateConfidence).toBe("medium");
      expect(result.duplicateIsAdminUnpublished).toBe(true);
      expect(result.decision).toBe("review_queue");
    });

    it("duplicateIsAdminUnpublished is false and has no effect when there is no duplicate at all", () => {
      const result = runIngestionPipeline(raw(), { venues: VENUES, existingEvents: [] });
      expect(result.duplicateOfEventId).toBeNull();
      expect(result.duplicateIsAdminUnpublished).toBe(false);
      expect(result.decision).toBe("auto_publish");
    });

    it("also downgrades via the moved/rescheduled-event match path (findBestMovedEventMatch), not just the normal dedup path", () => {
      const existing: ExistingEventForDedup[] = [
        {
          id: "e-jasho-moved",
          title: "Box Standard",
          artists: ["NAILS", "TEODORA LUX"],
          venueId: "v-culture-box",
          startDatetime: "2026-09-01T23:30:00+02:00", // different date -> normal dedup finds nothing, falls to moved-event check
          sourceId: "src-culture-box",
          officialEventUrl: "https://culture-box.com/events/example",
          ticketUrl: null,
          residentAdvisorUrl: null,
          adminUnpublished: true,
        },
      ];
      const result = runIngestionPipeline(raw(), { venues: VENUES, existingEvents: existing });
      expect(result.duplicateOfEventId).toBe("e-jasho-moved");
      expect(result.duplicateIsAdminUnpublished).toBe(true);
      expect(result.decision).toBe("review_queue");
    });
  });

  it("does not treat an unresolvable venue name as a pass", () => {
    const result = runIngestionPipeline(raw({ venueName: "Some Unknown Bar" }), { venues: VENUES, existingEvents: [] });
    expect(result.resolvedVenueId).toBeNull();
    expect(result.decision).toBe("hold");
  });

  describe("resolvedSubVenue (generalized sub-venue model, 2026-09-06)", () => {
    it("is null for a venue with no rooms configured (existing behavior, e.g. Culture Box)", () => {
      const result = runIngestionPipeline(raw({ venueName: "Culture Box" }), { venues: VENUES, existingEvents: [] });
      expect(result.resolvedVenueId).toBe("v-culture-box");
      expect(result.resolvedSubVenue).toBeNull();
    });

    it("is null when the raw venue text names the parent itself with no room (bare 'VEGA')", () => {
      const result = runIngestionPipeline(raw({ venueName: "VEGA" }), { venues: VENUES, existingEvents: [] });
      expect(result.resolvedVenueId).toBe("v-vega");
      expect(result.resolvedSubVenue).toBeNull();
    });

    it("reports the room when the raw venue text names one ('Store VEGA')", () => {
      const result = runIngestionPipeline(raw({ venueName: "Store VEGA" }), { venues: VENUES, existingEvents: [] });
      expect(result.resolvedVenueId).toBe("v-vega");
      expect(result.resolvedSubVenue).toBe("Store VEGA");
    });

    it("reports the other room distinctly ('Lille VEGA')", () => {
      const result = runIngestionPipeline(raw({ venueName: "Lille VEGA" }), { venues: VENUES, existingEvents: [] });
      expect(result.resolvedVenueId).toBe("v-vega");
      expect(result.resolvedSubVenue).toBe("Lille VEGA");
    });

    it("threads subVenue into dedup: a Store VEGA candidate is NOT auto-merged against an existing Lille VEGA event, even with an otherwise strong match", () => {
      const existing: ExistingEventForDedup[] = [
        {
          id: "e-lille-vega-night",
          title: "Solar Flare",
          artists: ["KASST", "MRK."],
          venueId: "v-vega",
          subVenue: "Lille VEGA",
          startDatetime: "2026-08-14T23:30:00+02:00",
          adminUnpublished: false,
        },
      ];
      const result = runIngestionPipeline(
        raw({ venueName: "Store VEGA", title: "Solar Flare", artists: ["KASST", "MRK."] }),
        { venues: VENUES, existingEvents: existing },
      );
      expect(result.resolvedSubVenue).toBe("Store VEGA");
      expect(result.duplicateOfEventId).toBeNull();
      expect(result.duplicateConfidence).toBe("none");
    });

    it("threads subVenue into dedup: a Store VEGA candidate IS still eligible for normal dedup evaluation against an existing bare-VEGA (subVenue null) event", () => {
      const existing: ExistingEventForDedup[] = [
        {
          id: "e-vega-night",
          title: "Solar Flare",
          artists: ["KASST", "MRK."],
          venueId: "v-vega",
          subVenue: null,
          startDatetime: "2026-08-14T23:30:00+02:00",
          adminUnpublished: false,
        },
      ];
      const result = runIngestionPipeline(
        raw({ venueName: "Store VEGA", title: "Solar Flare", artists: ["KASST", "MRK."] }),
        { venues: VENUES, existingEvents: existing },
      );
      expect(result.resolvedSubVenue).toBe("Store VEGA");
      expect(result.duplicateOfEventId).toBe("e-vega-night");
      expect(result.duplicateConfidence).toBe("high");
    });
  });

  // Public event-integrity audit (2026-09-04): title sanitization is applied
  // exactly once, here, by mutating the candidate object in place — every
  // downstream consumer (src/db/sync.ts's create/patch writes, discovery-
  // queue insert) reads raw.title from this SAME object afterwards, so this
  // proves the fix actually reaches storage rather than only existing as an
  // unused helper. See sanitizeExtractedTitle in htmlExtraction.ts.
  it("sanitizes a contaminated title in place, before it's used for dedup or storage", () => {
    const candidate = raw({
      title: "Endurance One last Hangaren session in 2026, do not miss out — grab your presale tickets. View Event →",
    });
    runIngestionPipeline(candidate, { venues: VENUES, existingEvents: [] });
    expect(candidate.title).not.toContain("View Event");
    expect(candidate.title.startsWith("Endurance")).toBe(true);
  });

  it("leaves an already-clean title byte-for-byte unchanged", () => {
    const candidate = raw({ title: "Endurance" });
    runIngestionPipeline(candidate, { venues: VENUES, existingEvents: [] });
    expect(candidate.title).toBe("Endurance");
  });
});

describe("source-aware relevance evidence (data-quality Workstream A — a generalist venue's broad category tag is never conclusive on its own)", () => {
  it("does not auto-publish a non-electronic headliner just because the venue's own broad 'electronic-other' category says so (Dizzee Rascal-type regression case)", () => {
    // Mirrors what a generalist venue adapter (e.g. Pumpehuset) supplies when
    // its only evidence is a broad, venue-wide "Elektronisk" filter tag: the
    // generic electronic-other floor at official-source-metadata/high
    // confidence, with no specific subgenre match — and the venue's own bio
    // text is centered on a different genre (grime/rap).
    const result = runIngestionPipeline(
      raw({
        title: "Dizzee Rascal",
        description: "Dizzee Rascal is a pioneering grime and hip hop MC, headlining a huge live show.",
        artists: ["Dizzee Rascal"],
        genreHint: "electronic-other",
        genreConfidenceHint: "high",
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.decision).not.toBe("auto_publish");
  });

  it("does not auto-publish a metal show just because an isolated electronic-sounding keyword appears in otherwise non-electronic copy (MASTER BOOT RECORD + Fulci-type regression case)", () => {
    // "industrial" is genuinely matched (a specific, non-generic subgenre) at
    // official-description/high tier — exactly what a source's own support-
    // band-bio text evidence would credit — but the same official text is
    // centered on metal: an isolated word in otherwise non-electronic artist
    // copy must never carry an auto-publish on its own, no matter how "high"
    // the claimed confidence.
    const result = runIngestionPipeline(
      raw({
        title: "MASTER BOOT RECORD + Fulci",
        description:
          "MASTER BOOT RECORD blends chiptune and industrial metal soundscapes. Fulci is an Italian death metal band.",
        artists: ["MASTER BOOT RECORD", "Fulci"],
        genreHint: "industrial",
        genreConfidenceHint: "high",
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.genre).toBe("industrial"); // evidence is real, just not sufficient alone
    expect(result.decision).not.toBe("auto_publish");
  });

  it("still auto-publishes a genuine electronic event even from a generalist-venue-style source, when a specific subgenre is corroborated in the venue's own official text (official-description/high tier, like Pumpehuset/Hangaren's own bio-text credit)", () => {
    const result = runIngestionPipeline(
      raw({
        title: "Amelie Lens",
        description: "An unmissable night of hard techno from one of the scene's leading names.",
        artists: ["Amelie Lens"],
        genreHint: "hard-techno",
        genreConfidenceHint: "high",
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.genre).toBe("hard-techno");
    expect(result.decision).toBe("auto_publish");
  });

  it("does not downgrade a genuinely industrial-techno event just because 'industrial' was matched (Intercell-type case: industrial alone, no metal/punk/etc. signal, is not a negative signal)", () => {
    const result = runIngestionPipeline(
      raw({
        title: "Intercell",
        description: "A night of driving industrial techno.",
        artists: ["Intercell"],
        genreHint: "industrial",
        genreConfidenceHint: "high",
      }),
      { venues: VENUES, existingEvents: [] },
    );
    // Genre system revision (2026-10-24): the text names Industrial Techno,
    // the techno subgenre, so the "industrial" hint is refined to it.
    expect(result.genre).toBe("industrial-techno");
    expect(result.decision).toBe("auto_publish");
  });

  it("caps a bare 'industrial' hint at medium confidence so it always gets a human look — Industrial (industrial/EBM line) and Industrial Techno are easily confused in event copy (genre system revision, 2026-10-24)", () => {
    const result = runIngestionPipeline(
      raw({
        title: "Kontravoid + Spike Hellis",
        description: "A night of industrial and EBM club sounds.",
        artists: ["Kontravoid", "Spike Hellis"],
        genreHint: "industrial",
        genreConfidenceHint: "high",
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.genre).toBe("industrial");
    expect(result.genreConfidence).toBe("medium");
    expect(result.decision).not.toBe("auto_publish");
  });

  it("never assigns the legacy 'ambient-experimental' value: a stale legacy hint is re-derived from the event's own text (genre system revision, 2026-10-24)", () => {
    const result = runIngestionPipeline(
      raw({
        title: "Drone Night",
        description: "Long-form ambient drone sets on a club soundsystem.",
        artists: ["Somebody"],
        genreHint: "ambient-experimental",
        genreConfidenceHint: "medium",
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.genre).toBe("ambient");
  });

  it("caps a bare, uncorroborated generic electronic tag at review_queue even with no negative genre signal present at all", () => {
    const result = runIngestionPipeline(
      raw({
        title: "Friday Club Night",
        description: "Doors at 11pm, resident DJs all night.",
        artists: [],
        genreHint: "electronic-other",
        genreConfidenceHint: "high",
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.decision).not.toBe("auto_publish");
  });

  it("auto-publishes a genuine electronic event on a generic category floor when the venue's own text explicitly asserts the artist/event's sound is electronic, even without a named specific subgenre (WITCHZ-type case, real Pumpehuset evidence)", () => {
    const result = runIngestionPipeline(
      raw({
        title: "WITCHZ",
        description:
          "Den amerikanske artist WITCHZ står klar til at forvandle Pumpehuset til et univers af dybe baslinjer, luftige vokaler og sin dragende, elektroniske lyd. En lyd der bevæger sig mellem alternativ pop, mørk electronica og industriel phonk.",
        artists: ["WITCHZ"],
        genreHint: "electronic-other",
        genreConfidenceHint: "high",
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.genre).toBe("electronic-other");
    expect(result.decision).toBe("auto_publish");
  });

  it("auto-publishes on a generic category floor when the source's own ticket link corroborates via Resident Advisor, a trusted electronic-music-specific aggregator (Cassius/MPH-type case)", () => {
    const result = runIngestionPipeline(
      raw({
        title: "Cassius CLUB 360°",
        description: "Special guest announced later.",
        artists: ["Cassius"],
        genreHint: "electronic-other",
        genreConfidenceHint: "high",
        residentAdvisorUrl: "https://ra.co/events/2489286",
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.decision).toBe("auto_publish");
  });

  it("assesses a real UK Garage/bassline act from its own official text, not artist-name hardcoding (Silva Bumpa-type case)", () => {
    // genreHint/genreConfidenceHint set the way the real adapter's own
    // resolveGenre() would: a specific keyword genuinely matched in the
    // venue's own official text is official-description/high tier, not the
    // pipeline's own medium-confidence deterministic-mapping fallback.
    const result = runIngestionPipeline(
      raw({
        title: "Silva Bumpa",
        description: "Klar til at indtage Danmark med sin energiske blanding af UK Garage, bassline og speed garage.",
        artists: ["Silva Bumpa"],
        genreHint: "garage",
        genreConfidenceHint: "high",
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.genre).toBe("garage");
    expect(result.decision).toBe("auto_publish");
  });
});

describe("relevance check reaches medium-confidence (review_queue) candidates too (admin Discovery Queue cleanup quality audit, 2026-09-06)", () => {
  // Real gap found auditing the admin Needs Review tab: computeDecision only
  // ever consulted assessRelevance's verdict when evaluateQualityGate had
  // already picked "auto_publish" (genreConfidence "high"). A genreConfidence
  // "medium" candidate — the deterministic-mapping/bare-keyword tier every
  // adapter's own genericElectronic fallback and kultunautAdapter's
  // non-"rich" match land on — went straight to "review_queue" with its
  // relevance verdict computed but never looked at: a real, one-sided
  // non-electronic identity in the event's own text, with no offsetting
  // electronic evidence at all, sailed into the human review queue exactly
  // the same as a genuinely ambiguous crossover candidate would.

  it("holds, rather than review-queues, a medium-confidence generic-electronic candidate whose own text carries a one-sided non-electronic signal with no offsetting evidence", () => {
    const result = runIngestionPipeline(
      raw({ venueName: "Pumpehuset",
        title: "Support Act Night",
        description: "A DJ-led electronic warm-up, followed by the headline act — a well-known local jazz trio.",
        artists: [],
        genreHint: "electronic-other",
        genreConfidenceHint: "medium",
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.decision).toBe("hold");
    expect(result.holdReason).toBe("negative_relevance");
  });

  it("still review-queues a genuinely weak-but-real medium-confidence generic-electronic candidate with no contradicting signal at all (regression: the fix must not make the gate stricter for real ambiguous cases)", () => {
    const result = runIngestionPipeline(
      raw({
        title: "Friday Club Night",
        description: "Doors at 11pm, resident DJs all night, electronic sounds until close.",
        artists: [],
        genreHint: "electronic-other",
        genreConfidenceHint: "medium",
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.decision).toBe("review_queue");
  });

  it("still review-queues (never over-corrects to hold) a medium-confidence SPECIFIC-subgenre candidate with no contradicting signal (Kenton Slash Demon-type real case)", () => {
    const result = runIngestionPipeline(
      raw({
        title: "Kenton Slash Demon",
        description: "A night of driving house music.",
        artists: ["Kenton Slash Demon"],
        genreHint: "house",
        genreConfidenceHint: "medium",
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.genre).toBe("house");
    expect(result.decision).toBe("review_queue");
  });

  it("still review-queues a genuine electronic/indie-rock crossover with real corroboration on the electronic side too (real KultuNaut evidence, Mikael Simpson: 'vender ... tilbage til det elektroniske lydlandskab ... elektroniske, knitrende beats og stemningsfuld indierock' — a genuine mixed bill, not a one-sided false positive, so this correctly stays a human's call rather than auto-holding)", () => {
    const result = runIngestionPipeline(
      raw({
        title: "Mikael Simpson",
        description:
          "Med sit live-setup vender Mikael Simpson nu tilbage til det elektroniske lydlandskab, som mange kender og elsker fra hans pladeudgivelser. Med elektroniske, knitrende beats og stemningsfuld indierock leverer Simpson forunderlige dansk lyrik.",
        artists: ["Mikael Simpson"],
        genreHint: "electronic-other",
        genreConfidenceHint: "medium",
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.relevance).toBe("weak");
    expect(result.decision).toBe("review_queue");
  });
});

describe("generalized relevance fixes for real Needs Review false positives (round 3 quality audit, 2026-09-06)", () => {
  // Real live ALICE evidence (fetched via the read-only reachability
  // diagnostic against the actual current pages) showed the fix above was
  // NOT sufficient on its own: several rows still landed in review_queue
  // with relevance "weak" even though a human reading the same bio would
  // never call them EDM candidates. Each test below quotes the real text
  // that exposed the gap.

  it("holds a bossa nova/MPB artist whose only 'electronic' evidence is one incidental production adjective (real ALICE evidence: Bruno Berle BR's own bio explicitly self-identifies as 'Música Popular Brasileira (MPB)', with 'subtle electronic textures' as the sole electronic mention)", () => {
    const result = runIngestionPipeline(
      raw({ venueName: "Pumpehuset",
        title: "Bruno Berle BR",
        description:
          "With a voice of pure gold and a featherlight, deeply sensitive take on samba and bossa nova, Bruno Berle has emerged as one of the leading names in a new wave of Brazilian artists. Alongside names such as Bala Desejo, Zé Ibarra and Ana Frango Elétrico, the composer, singer and multi-instrumentalist is gently expanding the boundaries of Música Popular Brasileira (MPB) — the influential movement that emerged in the 1960s, blending traditional Brazilian genres like samba and bossa nova with pop, jazz and rock. His music effortlessly weaves together indie pop and subtle electronic textures.",
        artists: ["Bruno Berle"],
        genreHint: "electronic-other",
        genreConfidenceHint: "high",
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.decision).toBe("hold");
    expect(result.holdReason).toBe("negative_relevance");
  });

  it("holds a flamenco guitarist whose only 'electronic' mention names a DIFFERENT collaborator, never the event's own sound (real ALICE evidence: Yerai Cortés ES — 'collaborating with contemporary artists such as icon C. Tangana, pop star Judeline, and electronic musician Floating Points')", () => {
    const result = runIngestionPipeline(
      raw({ venueName: "Pumpehuset",
        title: "Yerai Cortés ES",
        description:
          "With his masterful guitar playing, Yerai Cortés has established himself as one of the most distinctive voices of flamenco's new generation. He has performed with many of flamenco's great masters while also collaborating with contemporary artists such as icon C. Tangana, pop star Judeline, and electronic musician Floating Points. His playing is elegant, expressive, and profoundly moving.",
        artists: ["Yerai Cortés"],
        genreHint: "electronic-other",
        genreConfidenceHint: "high",
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.decision).toBe("hold");
    expect(result.holdReason).toBe("negative_relevance");
  });

  it("holds a nine-piece afrojazz/funk/soul ensemble whose bio names six non-electronic genre families against one incidental 'electronic music' mention tacked onto the end of that list (real ALICE evidence: Nubiyan Twist UK — 'genre-blending sound drawing on jazz, hip hop, afrobeat, dancehall, soul, reggae and electronic music')", () => {
    const result = runIngestionPipeline(
      raw({ venueName: "Pumpehuset",
        title: "Nubiyan Twist UK",
        description:
          "Nubiyan Twist deliver an energetic fusion of jazz, funk and soul that is nearly impossible to stand still to. Nubiyan Twist was formed in 2011 at Leeds College of Music, where they developed their expansive, genre-blending sound drawing on jazz, hip hop, afrobeat, dancehall, soul, reggae and electronic music. The nine-piece ensemble spans saxophone, trumpet, vocals and percussion.",
        artists: ["Nubiyan Twist"],
        genreHint: "electronic-other",
        genreConfidenceHint: "high",
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.decision).toBe("hold");
    expect(result.holdReason).toBe("negative_relevance");
  });

  // Final focused pass (round 3, part 2, 2026-09-06): the first attempt at
  // fixing this exact case — gating a specific-genre match's "strong
  // signal" status on deterministicGenreMapping.ts's hasRichGenreEvidence
  // (a bare, single "ambient" keyword isn't "rich") — was reverted after it
  // caused two regressions elsewhere (Mærk. Bemærk.'s vernissage-context
  // case; Tinie Tempah's metadata-only-hint case — see the two regression
  // tests immediately below, which prove both stay correct under THIS
  // fix). The actual, narrower fix: hasElectronicsAsInstrumentationOnly —
  // "electronics" named only as one instrument among trumpet/voice/bass/
  // drums is not genre evidence, distinct from a bare "ambient" keyword
  // match, which is what actually let this row through before.
  it("holds a jazz/chamber-ensemble show whose only specific-genre match is a bare, non-rich 'ambient' keyword, once 'electronics' is recognized as pure instrumentation (real ALICE evidence: Daniel Sommer/Arve Henriksen/Johannes Lundberg)", () => {
    const result = runIngestionPipeline(
      raw({ venueName: "Pumpehuset",
        title: "Daniel Sommer / Arve Henriksen / Johannes Lundberg: Sounds & Sequences",
        description:
          "Sounds & Sequences brings together three distinctive voices from the Nordic improvised music scene. Drawing on jazz, chamber music, ambient and free improvisation, the trio creates a shared musical language where acoustic instruments and electronics open up new sonic possibilities. Arve Henriksen's trumpet, voice and electronics, Johannes Lundberg's double bass and Daniel Sommer's drumming move between simple melodies, open improvisation and rhythmic passages.",
        artists: ["Daniel Sommer", "Arve Henriksen", "Johannes Lundberg"],
        genreHint: null,
        genreConfidenceHint: null,
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.genre).toBe("ambient"); // confirms this test exercises the real mis-mapping, not a different code path
    expect(result.decision).toBe("hold");
    expect(result.holdReason).toBe("negative_relevance");
  });

  it("regression: still review-queues (never holds) the vernissage-context case — a genuine specific-genre match (drum-and-bass) inside a gallery vernissage, no 'electronics' word at all, so hasElectronicsAsInstrumentationOnly must stay false and not interact with this case (real Mærk. Bemærk. evidence, gap 4C)", () => {
    const result = runIngestionPipeline(
      raw({
        sourceId: "src-kultunaut",
        title: "Mærk. Bemærk.",
        description: "En vernissage på det nye galleri, med drum and bass fra en lokal DJ i baggrunden.",
        genreHint: "drum-and-bass",
        genreConfidenceHint: "high",
        artists: [],
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.genre).toBe("drum-and-bass");
    expect(result.decision).toBe("review_queue");
  });

  it("regression: still auto-publishes the metadata-only-hint case — no description/relevanceText at all, so there is nothing for hasElectronicsAsInstrumentationOnly to match (real Tinie Tempah evidence)", () => {
    const result = runIngestionPipeline(
      raw({
        sourceId: "src-pumpehuset",
        title: "Tinie Tempah",
        description: null,
        genreHint: "house",
        genreConfidenceHint: "high",
        artists: ["Tinie Tempah"],
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.decision).toBe("auto_publish");
  });

  it("still review-queues a genuine ambient-electronic artist with a REPEATED, explicit first-party 'electronic music' self-description (regression: richness-gating must not over-tighten a real case — real ALICE evidence, Beverly Glenn-Copeland CA: 'a singular sonic universe where folk, electronic music, and spiritual traditions merge' ... 'folk, meditative electronics, and spiritual reflection meet in compositions of otherworldly beauty')", () => {
    const result = runIngestionPipeline(
      raw({
        title: "Beverly Glenn-Copeland CA",
        description:
          "Glenn-Copeland has created a singular sonic universe where folk, electronic music, and spiritual traditions merge into deeply human stories of community, care, and hope. He has over the decades built a unique body of work where folk, meditative electronics, and spiritual reflection meet in compositions of otherworldly beauty, achieving iconic status within ambient and experimental music communities around the world.",
        artists: ["Beverly Glenn-Copeland"],
        genreHint: null,
        genreConfidenceHint: null,
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.decision).toBe("review_queue");
  });

  it("no longer resolves 'strong' relevance for a pop act whose only genre evidence is a non-rich 'house-inspired' qualifier (round 3 part 3, real KultuNaut evidence: Roya (dk) — 'house-inspireret popmusik... med elektroniske trommer', no direct claim the show itself is house; still review-queues, just no longer as an over-confident auto-credible match)", () => {
    const result = runIngestionPipeline(
      raw({
        sourceId: "src-kultunaut",
        title: "Roya (dk)",
        description:
          "TikTok-virale ROYA vender triumferende tilbage til VEGA. Med deres intime univers af house-inspireret popmusik - spækket med elektroniske trommer og effektfyldte vokaler - har de opnået international berømmelse.",
        genreHint: "house",
        genreConfidenceHint: "medium",
        artists: ["Roya (dk)"],
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.genre).toBe("house");
    expect(result.relevance).toBe("weak"); // was "strong" before this fix — confirms it now goes through the pop/RnB non-rich cap, not the naive genre-present-alone floor
    expect(result.decision).toBe("review_queue"); // downgraded from an over-confident match to a genuine human-review case, not silently excluded — see assessRelevance's documented "never forces none on its own" invariant for the pop/R&B zone
  });
});

describe("moved/rescheduled first-party events (data-quality Workstream C)", () => {
  const existingSameSource: ExistingEventForDedup = {
    id: "e-tonser-old",
    title: "tonser",
    artists: ["tonser"],
    venueId: "v-pumpehuset",
    startDatetime: "2026-09-19T21:00:00+02:00",
    sourceId: "src-pumpehuset",
    officialEventUrl: "https://pumpehuset.dk/koncerter/tonser-2026/",
    ticketUrl: "https://www.ticketmaster.dk/event/tonser-billetter/123456",
    residentAdvisorUrl: null,
    adminUnpublished: false,
  };

  it("attaches a same-source candidate at a new date/URL to the existing published event when it shares a ticket URL (tonser-type regression case) — never leaves a stale canonical alongside its replacement", () => {
    const result = runIngestionPipeline(
      raw({
        sourceId: "src-pumpehuset",
        title: "tonser",
        artists: ["tonser"],
        venueName: "Pumpehuset",
        startDatetime: "2027-02-20T21:00:00+01:00",
        officialEventUrl: "https://pumpehuset.dk/koncerter/tonser-2027-flyttet/",
        ticketUrl: "https://www.ticketmaster.dk/event/tonser-billetter/123456",
        genreHint: "electronic-other",
        genreConfidenceHint: "high",
      }),
      { venues: VENUES, existingEvents: [existingSameSource] },
    );
    expect(result.duplicateOfEventId).toBe("e-tonser-old");
    expect(result.duplicateConfidence).toBe("high");
  });

  it("never merges/hides solely because artist/title happens to match — no shared URL, no reschedule wording", () => {
    const result = runIngestionPipeline(
      raw({
        sourceId: "src-pumpehuset",
        title: "tonser",
        artists: ["tonser"],
        venueName: "Pumpehuset",
        startDatetime: "2027-02-20T21:00:00+01:00",
        officialEventUrl: "https://pumpehuset.dk/koncerter/tonser-2027-new-show/",
        ticketUrl: "https://www.ticketmaster.dk/event/tonser-new-billetter/999999",
        genreHint: "electronic-other",
        genreConfidenceHint: "high",
      }),
      { venues: VENUES, existingEvents: [existingSameSource] },
    );
    expect(result.duplicateOfEventId).toBeNull();
  });

  it("never checks a moved-event match across a different source", () => {
    const differentSourceExisting: ExistingEventForDedup = { ...existingSameSource, sourceId: "src-hangaren" };
    const result = runIngestionPipeline(
      raw({
        sourceId: "src-pumpehuset",
        title: "tonser",
        artists: ["tonser"],
        venueName: "Pumpehuset",
        startDatetime: "2027-02-20T21:00:00+01:00",
        ticketUrl: "https://www.ticketmaster.dk/event/tonser-billetter/123456",
        genreHint: "electronic-other",
        genreConfidenceHint: "high",
      }),
      { venues: VENUES, existingEvents: [differentSourceExisting] },
    );
    expect(result.duplicateOfEventId).toBeNull();
  });
});

describe("applyEnrichedGenre", () => {
  function unresolvedResult() {
    return runIngestionPipeline(
      raw({ venueName: "Pumpehuset", genreHint: null, genreConfidenceHint: null, title: "Friday Night Out", description: "Drinks and vibes." }),
      { venues: VENUES, existingEvents: [] },
    );
  }

  it("moves an unresolved (hold) record into review_queue at medium confidence — never auto_publish", () => {
    const held = unresolvedResult();
    expect(held.decision).toBe("hold");

    const enriched = applyEnrichedGenre(held, "house", "medium", "", false);
    expect(enriched.genre).toBe("house");
    expect(enriched.genreConfidence).toBe("medium");
    expect(enriched.decision).toBe("review_queue");
  });

  it("throws rather than silently accept 'high' confidence from an enrichment source", () => {
    const held = unresolvedResult();
    expect(() => applyEnrichedGenre(held, "house", "high", "", false)).toThrow();
  });

  it("never overrides genre evidence the deterministic classifier already found", () => {
    // genreHint: techno/high, refined to melodic-techno by the genre-precision
    // text refinement (the fixture's own description says "melodic techno").
    const resolved = runIngestionPipeline(raw(), { venues: VENUES, existingEvents: [] });
    expect(resolved.genre).toBe("melodic-techno");
    const result = applyEnrichedGenre(resolved, "house", "medium", "", false);
    expect(result).toBe(resolved); // untouched — same object, not just same values
  });

  it("still holds if enrichment resolves nothing new (a low-confidence caller should never call this, but stay safe if it did)", () => {
    const held = unresolvedResult();
    const enriched = applyEnrichedGenre(held, "house", "low", "", false);
    // low confidence still doesn't clear the gate — same as the deterministic path would.
    expect(enriched.decision).toBe("hold");
  });
});

describe("applyEnrichedGenre — CASE B: weak-evidence corroboration (follow-up review, weak-evidence enrichment)", () => {
  function weakFloorResult() {
    // A broad-category-only event: genre resolves to the generic floor at
    // high confidence (mirrors Pumpehuset's own "Elektronisk" filter), but
    // no event-specific text corroborates relevance — same shape as the
    // real Byhaven free-entry review cases.
    return runIngestionPipeline(
      raw({
        genreHint: "electronic-other",
        genreConfidenceHint: "high",
        title: "Byhaven: Some Free Night",
        description: "Free entry. DJ sets all night.",
        artists: ["DJ One", "DJ Two"],
      }),
      { venues: VENUES, existingEvents: [] },
    );
  }

  it("is a genuine setup precondition: category floor genre, 'weak' relevance, review_queue", () => {
    const weak = weakFloorResult();
    expect(weak.genre).toBe("electronic-other");
    expect(weak.relevance).toBe("weak");
    expect(weak.decision).toBe("review_queue");
  });

  it("upgrades weak to strong (auto_publish) when Discogs resolves a SPECIFIC subgenre — becomes the event's own genre, same as a first-party keyword match", () => {
    const weak = weakFloorResult();
    const enriched = applyEnrichedGenre(weak, "house", "medium", "Free entry. DJ sets all night.", false);
    expect(enriched.genre).toBe("house");
    expect(enriched.genreConfidence).toBe("high"); // stays tied to the event's own already-high-confidence floor, not Discogs's own (capped) confidence
    expect(enriched.relevance).toBe("strong");
    expect(enriched.decision).toBe("auto_publish");
  });

  it("upgrades weak to strong when Discogs only confirms generic 'electronic' (no specific style) — genre stays electronic-other, but the independent corroboration itself is the strong signal", () => {
    const weak = weakFloorResult();
    const enriched = applyEnrichedGenre(weak, "electronic-other", "medium", "Free entry. DJ sets all night.", false);
    expect(enriched.genre).toBe("electronic-other");
    expect(enriched.genreConfidence).toBe("high"); // unchanged — Discogs added a relevance signal, not new genre precision
    expect(enriched.relevance).toBe("strong");
    expect(enriched.decision).toBe("auto_publish");
  });

  it("leaves a weak verdict exactly as weak when enrichment resolves nothing (never called at all when the Discogs lookup itself failed/found nothing — absence of Discogs data must never become negative evidence)", () => {
    const weak = weakFloorResult();
    // Mirrors the real call site: enrichEventGenre returning no genre means
    // sync.ts never calls applyEnrichedGenre at all — the record is simply
    // untouched, still "weak"/review_queue.
    expect(weak.relevance).toBe("weak");
    expect(weak.decision).toBe("review_queue");
  });

  it("never turns weak into 'none'/hold — enrichment can only strengthen, never weaken", () => {
    const weak = weakFloorResult();
    const enriched = applyEnrichedGenre(weak, "house", "medium", "Free entry. DJ sets all night.", false);
    expect(enriched.decision).not.toBe("hold");
  });

  it("does not touch an event whose relevance is already strong (nothing to corroborate)", () => {
    const strong = runIngestionPipeline(
      raw({
        genreHint: "electronic-other",
        genreConfidenceHint: "high",
        title: "WITCHZ",
        description: "sin dragende, elektroniske lyd",
        artists: ["WITCHZ"],
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(strong.decision).toBe("auto_publish");
    const result = applyEnrichedGenre(strong, "house", "medium", "sin dragende, elektroniske lyd", false);
    expect(result).toBe(strong); // untouched — same object
  });

  it("does not touch an already-genuinely-specific genre (nothing to corroborate)", () => {
    const specific = runIngestionPipeline(raw(), { venues: VENUES, existingEvents: [] }); // melodic-techno, per the fixture
    expect(specific.genre).toBe("melodic-techno");
    const result = applyEnrichedGenre(specific, "house", "medium", "", false);
    expect(result).toBe(specific); // untouched — same object
  });
});

describe("Final EDM Relevance Rule (2026-08-30) — relevanceText must carry the same evidence genre resolution itself used", () => {
  // Real production incident, exactly as it happened on the 2026-08-30
  // Pumpehuset sync: Käärijä's own detail-page bio is Danish, so the
  // adapter's English-language guard nulls `description` for public
  // display — but genre resolution (and Discogs enrichment afterward) had
  // already used the FULL bio as evidence, including "...Pumpehuset bliver
  // fyldt af hans karakteristiske mix af elektroniske beats, punk-rap og
  // energifyldt klublyd" (his own description of his sound, naming
  // punk-rap as part of the mix — a real non-electronic signal). Before
  // this fix, that evidence was silently discarded before relevance ever
  // saw it (relevanceText was reconstructed from `description`, already
  // null), so a Discogs "Electro" style match on one of his releases sailed
  // through unopposed to auto_publish. Käärijä is fundamentally a pop/rap
  // crossover artist (Eurovision 2023 viral hit "Cha Cha Cha") — not
  // defined by EDM — so this must never reach auto_publish.
  //
  // With BOTH fixes in place (relevanceText carrying his real bio, and
  // "beats" no longer alone sufficient for hasExplicitElectronicAssertion —
  // see relevance.ts's EXPLICIT_ELECTRONIC_ASSERTION_RE doc comment), his
  // own bio's only textual evidence is "elektroniske beats" (no longer a
  // strong signal) contradicted by "punk-rap" (still a real negative
  // signal) — so the pipeline now holds him with negative_relevance at
  // initial classification, BEFORE Discogs enrichment ever runs (see
  // db/sync.ts's needsEnrichment guard, which deliberately skips enrichment
  // once holdReason is already "negative_relevance" — a stronger, cheaper
  // fix than relying on relevance being merely "weak" post-enrichment).
  const kaarijaBio =
    'Finsk Eurovision-superstjerne kommer forbi Danmark. Efter at have lanceret det største show i sin karriere i Veikkaus Arena i Helsinki næste forår, fortsætter Käärijä sit store koncertår med at indtage Europa på sin hidtil mest omfattende turné i efteråret 2026. Eurodisko Tour byder på 24 shows. Käärijä er blevet et internationalt fænomen og har modtaget fem finske Grammy-priser samt prisen som Best Nordic Artist ved MTV EMA. Han skrev finsk musikhistorie ved at vinde publikumsafstemningen ved Eurovision Song Contest 2023 med sangen "Cha Cha Cha". Pumpehuset bliver fyldt af hans karakteristiske mix af elektroniske beats, punk-rap og energifyldt klublyd.';

  it("Käärijä: real bio surfaces a genuine 'punk-rap' negative signal once relevanceText carries it, holding a Discogs-corroborated specific genre instead of letting it auto_publish", () => {
    const withoutRelevanceText = runIngestionPipeline(
      raw({ venueName: "Pumpehuset",
        sourceId: "src-pumpehuset",
        title: "Käärijä",
        description: null, // nulled by the adapter's English-language guard, same as real Production
        genreHint: "electronic-other",
        genreConfidenceHint: "high",
        artists: ["Käärijä"],
      }),
      { venues: VENUES, existingEvents: [] },
    );
    // The Discogs corroboration step (applyEnrichedGenre) as sync.ts calls
    // it — BEFORE the fix, its relevanceText argument was reconstructed
    // from `description` alone (null here), so it never saw the negative
    // "punk-rap" signal either.
    const enrichedWithoutRelevanceText = applyEnrichedGenre(withoutRelevanceText, "electro", "medium", "Käärijä", false);
    expect(enrichedWithoutRelevanceText.decision).toBe("auto_publish"); // the real, now-fixed bug — documents the failure mode this test guards against

    const withRelevanceText = runIngestionPipeline(
      raw({
        venueName: "Pumpehuset",
        sourceId: "src-pumpehuset",
        title: "Käärijä",
        description: null,
        relevanceText: kaarijaBio, // what pumpehusetAdapter.ts now populates before nulling description
        genreHint: "electronic-other",
        genreConfidenceHint: "high",
        artists: ["Käärijä"],
      }),
      { venues: VENUES, existingEvents: [] },
    );
    // "punk-rap" is real, unsuppressed negative evidence, and "elektroniske
    // beats" no longer counts as a strong offsetting signal — genuinely no
    // evidence left to justify publishing, so this holds outright rather
    // than merely landing in review.
    expect(withRelevanceText.relevance).toBe("none");
    expect(withRelevanceText.decision).toBe("hold");
    expect(withRelevanceText.holdReason).toBe("negative_relevance");
    expect(withRelevanceText.decision).not.toBe("auto_publish");
  });

  // Real production incident: Tinie Tempah's own Danish bio says "Hans
  // ørehængende blanding af hiphop, grime og pop..." (his own genre, in his
  // own words) in the same paragraph that name-drops collaborator "Swedish
  // House Mafia" — whose own name contains the bare word "house", producing
  // a false-positive deterministic genre match with nothing to do with
  // Tinie Tempah's own sound. Before this fix, the Danish bio (including
  // the real "hiphop, grime og pop" self-description) was nulled for
  // display and never reached relevance assessment at all.
  const tinieTempahBio =
    "Den britiske rapstjerne og hitmager Tinie Tempah rammer Pumpehuset med et katalog fyldt med internationale hits. Hans ørehængende blanding af hiphop, grime og pop krydret med en karismatisk scenetilstedeværelse har resulteret i samarbejder med blandt andre Calvin Harris, Zara Larsson, Wiz Khalifa, Ellie Goulding, Swedish House Mafia, Jess Glynne og Kelly Rowland.";

  it("Tinie Tempah: a collaborator name-drop ('Swedish House Mafia') produces a false 'house' genre match, but relevanceText now also carries his own 'hiphop, grime og pop' self-description to weigh against it", () => {
    const withoutRelevanceText = runIngestionPipeline(
      raw({
        sourceId: "src-pumpehuset",
        title: "Tinie Tempah",
        description: null,
        genreHint: "house", // the real false-positive deterministicGenreFromText match on "Swedish House Mafia"
        genreConfidenceHint: "high",
        artists: ["Tinie Tempah"],
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(withoutRelevanceText.decision).toBe("auto_publish"); // the real, now-fixed bug

    const withRelevanceText = runIngestionPipeline(
      raw({
        sourceId: "src-pumpehuset",
        title: "Tinie Tempah",
        description: null,
        relevanceText: tinieTempahBio,
        genreHint: "house",
        genreConfidenceHint: "high",
        artists: ["Tinie Tempah"],
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(withRelevanceText.relevance).toBe("weak"); // his own "hiphop, grime og pop" is real, unsuppressed negative evidence
    expect(withRelevanceText.decision).toBe("review_queue"); // fixed: no longer auto-published
  });

  it("does not suppress a genuinely EDM-crossover borderline artist just because pop/R&B is mentioned as an INFLUENCE alongside a real specific-genre match (MNEK-type reference case — house/UK garage genuinely substantial to the artist's identity stays reviewable, not auto-excluded)", () => {
    const result = runIngestionPipeline(
      raw({
        sourceId: "src-pumpehuset",
        title: "MNEK",
        description: null,
        relevanceText:
          "MNEK er en britisk sanger og producer, hvis egen lyd bevæger sig i krydsfeltet mellem UK garage, house og pop-krydsfelt-hits.",
        genreHint: "house",
        genreConfidenceHint: "high",
        artists: ["MNEK"],
      }),
      { venues: VENUES, existingEvents: [] },
    );
    // A real specific-genre match (house) with no contradicting negative
    // signal in this text stays a genuine strong signal — still correctly
    // publishable/reviewable, not wrongly held, unlike Käärijä/Tinie Tempah
    // above where a real negative signal was present.
    expect(result.relevance).toBe("strong");
    expect(result.decision).toBe("auto_publish");
  });
});

describe("Binding reference regression suite — Final EDM Relevance Rule (2026-08-30 audit)", () => {
  // Every case below exercises the GENERAL pipeline/relevance functions —
  // none of them special-case an artist or event name. Byhaven: Juno +
  // MONSUN, the two EPIC Drag Show fixtures, and Twilight Rave don't have a
  // captured detail-page fixture the way Käärijä/Tinie Tempah/WITCHZ do, so
  // their bio text below is realistic constructed copy built directly from
  // the user's own binding characterization of each ("synth-pop/alt-pop",
  // "drag/performance core, music supports the show", "mainly soundtracks/
  // dark pop/emo/indie/2000s hits") — the same technique already used for
  // the MNEK positive control above.

  it("Byhaven: Juno + MONSUN — a synth-pop/alt-pop bill stays capped below auto_publish even with a broad venue-level 'Elektronisk' tag and no contradicting genre-word", () => {
    const result = runIngestionPipeline(
      raw({
        sourceId: "src-pumpehuset",
        title: "Byhaven: Juno + MONSUN",
        description: null,
        // A broad venue/platform tag alone (medium confidence, per the genre
        // evidence hierarchy) — the same kind of secondary "Elektronisk" tag
        // that legitimately justifies DISCOVERY (Pumpehuset completeness
        // fix), not yet event-specific corroboration.
        genreHint: "electronic-other",
        genreConfidenceHint: "medium",
        relevanceText:
          "Byhaven byder på en aften med MONSUN og Juno, to af den danske alt-pop-scenes mest efterspurgte navne. MONSUN er kendt for sine melankolske synths og fængende omkvæd, mens Juno bidrager med sin egen blanding af dreampop og introspektiv sangskrivning.",
        artists: ["MONSUN", "Juno"],
      }),
      { venues: VENUES, existingEvents: [] },
    );
    // No specific EDM subgenre keyword and no first-party "this is
    // electronic music" self-description anywhere in the text — only the
    // generic category floor, so relevance can never clear "strong".
    expect(result.relevance).not.toBe("strong");
    expect(result.decision).not.toBe("auto_publish");
  });

  it("The EPIC Drag Show — DJ presence and pop/R&B hits are not, on their own, EDM evidence (music supports the show, not the reverse)", () => {
    const result = runIngestionPipeline(
      raw({
        sourceId: "src-pumpehuset",
        title: "The EPIC Drag Show",
        description: null,
        genreHint: null, // let deterministic keyword mapping run — nothing in this text should match
        relevanceText:
          "The EPIC Drag Show er en overdådig aften med Danmarks skarpeste dragqueens, kostumeskift og liveoptrædener. DJ'en holder gulvet fyldt hele natten med et miks af pop- og R&B-hits, mens værterne guider publikum gennem showets numre.",
        artists: [],
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.genre).toBeNull(); // no EDM subgenre keyword anywhere — "DJ" and "pop/R&B hits" alone never resolve one
    expect(result.decision).not.toBe("auto_publish");
  });

  it("The EPIC Halloween Drag Show — same drag/performance-core pattern under different seasonal copy, confirming this is a general rule and not a fixed phrase match", () => {
    const result = runIngestionPipeline(
      raw({
        sourceId: "src-pumpehuset",
        title: "The EPIC Halloween Drag Show",
        description: null,
        genreHint: null,
        relevanceText:
          "Tag kostumet på og mød op til årets uhyggeligste dragshow. The EPIC Halloween Drag Show byder på gyseragtige looks, konkurrencer om bedste kostume, og en DJ der spiller de største Halloween-hits og pop-klassikere hele aftenen.",
        artists: [],
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.genre).toBeNull();
    expect(result.decision).not.toBe("auto_publish");
  });

  it("KLIKEN — 'electronic beats' alone (no named subgenre) is not sufficient EDM evidence", () => {
    const result = runIngestionPipeline(
      raw({
        sourceId: "src-pumpehuset",
        title: "KLIKEN",
        description: null,
        genreHint: null,
        relevanceText: "KLIKEN spiller elektroniske beats hele natten på Pumpehusets ståendegulv.",
        artists: ["KLIKEN"],
      }),
      { venues: VENUES, existingEvents: [] },
    );
    // "elektroniske beats" is deliberately excluded from
    // hasExplicitElectronicAssertion's qualifying-noun list (see
    // EXPLICIT_ELECTRONIC_ASSERTION_RE's doc comment) and no specific
    // subgenre keyword (house/techno/trance/etc.) appears, so nothing here
    // resolves a genre or a strong signal at all.
    expect(result.genre).toBeNull();
    expect(result.decision).not.toBe("auto_publish");
  });

  it("Twilight Rave — 'rave' in the title alone is not EDM evidence when the actual content is soundtracks/dark pop/emo/indie/2000s hits", () => {
    const result = runIngestionPipeline(
      raw({
        sourceId: "src-pumpehuset",
        title: "Twilight Rave",
        description: null,
        genreHint: null, // "rave" is not a keyword deterministicGenreFromText recognizes at all
        relevanceText:
          "Twilight Rave tager dig tilbage til 2000'erne med en aften fyldt af filmmusik, mørk pop, emo-klassikere og indie-hits. Syng med på dine yndlingssoundtracks og nostalgiske ørehængere fra ungdomsårene.",
        artists: [],
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.genre).toBeNull(); // the word "rave" in the title never substitutes for real genre evidence
    expect(result.decision).not.toBe("auto_publish");
  });

  it("a bare source-level 'Elektronisk' tag with no event-specific corroboration at all stays capped at the generic floor — never auto_publish, but still enters the pipeline (discovery vs. publication stay separate)", () => {
    const result = runIngestionPipeline(
      raw({
        sourceId: "src-pumpehuset",
        title: "Untitled Club Night",
        description: null,
        genreHint: "electronic-other", // the venue's own broad secondary tag — discovery-level evidence only
        genreConfidenceHint: "medium",
        relevanceText: "Dørene åbner kl. 23 og der er baradgang hele aftenen. Billetter kan afhentes ved indgangen.",
        artists: [],
      }),
      { venues: VENUES, existingEvents: [] },
    );
    // Genre resolves (so this candidate is genuinely DISCOVERED — the
    // Pumpehuset completeness fix stays intact), but with zero event-
    // specific corroboration relevance can only ever be the generic-floor
    // "weak", never "strong" — publication relevance is a separate,
    // stricter bar.
    expect(result.genre).toBe("electronic-other");
    expect(result.relevance).toBe("weak");
    expect(result.decision).toBe("review_queue");
    expect(result.decision).not.toBe("auto_publish");
  });
});

describe("Billetto Discovery Queue noise (data-quality Workstream, 2026-08-24 queue audit — a general aggregator's own inventory is mostly not music at all, not just wrong-genre)", () => {
  function billettoRaw(overrides: Partial<RawCandidateEvent> = {}): RawCandidateEvent {
    return raw({
      sourceId: "src-billetto",
      genreHint: null,
      genreConfidenceHint: null,
      description: "",
      artists: [],
      venueName: "Pumpehuset", // resolved (and not an editorial-priority venue), so the negative-signal branch (not "incomplete_data") is what's under test
      ...overrides,
    });
  }

  it("holds and never queues the real 'SpeedDating i København 25-35 år' Billetto candidate — no genre evidence at all, and a strong non-music-event signal", () => {
    const result = runIngestionPipeline(billettoRaw({ title: "SpeedDating i København 25-35 år" }), { venues: VENUES, existingEvents: [] });
    expect(result.genre).toBeNull();
    expect(result.decision).toBe("hold");
    expect(result.holdReason).toBe("negative_relevance");
  });

  it("holds real observed non-music Billetto titles the same way: chamber music, flea market, wine tasting, makeup class, guided walk", () => {
    const titles = [
      "Unge Talenter // Kammermusikforeningen af 1911",
      "Byens Lopper X Trianglen",
      "Ølsmagning med Brygmester",
      "DRAG MAKEUP MASTERCLASS",
      "By, brand og borgere – en byvandring i Københavns Kulturkvarter",
    ];
    for (const title of titles) {
      const result = runIngestionPipeline(billettoRaw({ title }), { venues: VENUES, existingEvents: [] });
      expect(result.decision, title).toBe("hold");
      expect(result.holdReason, title).toBe("negative_relevance");
    }
  });

  it("does NOT discard a genuinely electronic candidate merely because an incidental word overlaps a negative pattern (false-negative safety)", () => {
    // Real specific-genre keyword evidence present — must never be treated
    // as irrelevant, even though the description also happens to mention a
    // wine reception (an unrelated, incidental detail of the night).
    const result = runIngestionPipeline(
      billettoRaw({
        title: "Techno Warehouse Night",
        description: "A night of techno. Doors open early with a complimentary wine tasting before the DJs start.",
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.genre).toBe("techno");
    expect(result.holdReason).not.toBe("negative_relevance");
  });

  it("still holds a plausible-but-unclear Billetto title as ordinary 'incomplete_data' (no strong signal either way) rather than discarding it", () => {
    const result = runIngestionPipeline(billettoRaw({ title: "Melting Monday" }), { venues: VENUES, existingEvents: [] });
    expect(result.decision).toBe("hold");
    expect(result.holdReason).toBe("incomplete_data"); // reaches the queue — a human can judge it, unlike the negative-relevance cases above
  });
});

describe("trusted-electronic sources (Section 6 — corrected per explicit product decision 2026-08-24: source identity is DEFINITIVE relevance evidence, not a safety-net-gated bypass)", () => {
  function hangarenRaw(overrides: Partial<RawCandidateEvent> = {}): RawCandidateEvent {
    return raw({
      sourceId: "src-hangaren",
      genreHint: null,
      genreConfidenceHint: null,
      description: "",
      artists: ["Miley Serious"],
      venueName: "Hangaren",
      title: "Miley Serious",
      ...overrides,
    });
  }

  function cultureBoxRaw(overrides: Partial<RawCandidateEvent> = {}): RawCandidateEvent {
    return raw({
      sourceId: "src-culture-box",
      genreHint: null,
      genreConfidenceHint: null,
      description: "",
      artists: ["Black Box: BIESMANS, KAWUN, WILLE"],
      venueName: "Culture Box",
      title: "Black Box: BIESMANS, KAWUN, WILLE",
      ...overrides,
    });
  }

  it("Hangaren: auto-publishes a complete, valid candidate even with zero genre keyword evidence at all (the real 'Miley Serious' case)", () => {
    const result = runIngestionPipeline(hangarenRaw(), { venues: VENUES, existingEvents: [], trustedElectronicSource: true });
    expect(result.genre).toBeNull(); // stays honest — sync.ts falls back to "electronic-other" at creation time
    expect(result.decision).toBe("auto_publish");
    expect(result.holdReason).toBeNull();
  });

  it("Hangaren: auto-publishes even when a genre keyword resolves at only medium/low confidence — exact genre confidence alone is never a reason to review a trusted-electronic source", () => {
    const result = runIngestionPipeline(
      hangarenRaw({ title: "Oliver Koletzki", description: "A night of tech house." }),
      { venues: VENUES, existingEvents: [], trustedElectronicSource: true },
    );
    expect(result.genreConfidence).toBe("medium");
    expect(result.decision).toBe("auto_publish");
  });

  it("Hangaren: still publishes even with a misleading/non-electronic text phrase — source identity is definitive, not a safety-net-gated bypass (explicit product decision: 'a generic/non-electronic text-signal must NOT by itself send these sources to Discovery Queue')", () => {
    const result = runIngestionPipeline(
      hangarenRaw({ title: "Comedy Night at Hangaren", description: "An evening of stand-up comedy." }),
      { venues: VENUES, existingEvents: [], trustedElectronicSource: true },
    );
    expect(result.decision).toBe("auto_publish");
    expect(result.holdReason).toBeNull();
  });

  it("Hangaren: still holds on a genuine operational blocker (unresolved venue) even for a trusted-electronic source", () => {
    const result = runIngestionPipeline(hangarenRaw({ venueName: "Some Totally Unknown Bar" }), {
      venues: VENUES,
      existingEvents: [],
      trustedElectronicSource: true,
    });
    expect(result.decision).toBe("hold");
    expect(result.holdReason).toBe("incomplete_data");
  });

  it("Hangaren: still holds on a missing required field (no date) even for a trusted-electronic source", () => {
    const result = runIngestionPipeline(hangarenRaw({ startDatetime: null }), {
      venues: VENUES,
      existingEvents: [],
      trustedElectronicSource: true,
    });
    expect(result.decision).toBe("hold");
    expect(result.holdReason).toBe("incomplete_data");
  });

  it("Culture Box: auto-publishes a complete, valid candidate with low genre confidence (mirrors Hangaren)", () => {
    const result = runIngestionPipeline(cultureBoxRaw(), { venues: VENUES, existingEvents: [], trustedElectronicSource: true });
    expect(result.genre).toBeNull();
    expect(result.decision).toBe("auto_publish");
    expect(result.holdReason).toBeNull();
  });

  it("Culture Box: still publishes even with a misleading/non-electronic text phrase (mirrors Hangaren)", () => {
    const result = runIngestionPipeline(
      cultureBoxRaw({ title: "Quiz Night at Culture Box", description: "A pub quiz before the DJs take over." }),
      { venues: VENUES, existingEvents: [], trustedElectronicSource: true },
    );
    expect(result.decision).toBe("auto_publish");
    expect(result.holdReason).toBeNull();
  });

  it("Culture Box: still holds on a genuine operational blocker (unresolved venue)", () => {
    const result = runIngestionPipeline(cultureBoxRaw({ venueName: "Some Totally Unknown Bar" }), {
      venues: VENUES,
      existingEvents: [],
      trustedElectronicSource: true,
    });
    expect(result.decision).toBe("hold");
    expect(result.holdReason).toBe("incomplete_data");
  });

  it("Hangaren/Culture Box: still holds on a real duplicate/canonical conflict needing review — the trusted-source bypass never skips dedup", () => {
    const existing: ExistingEventForDedup = {
      id: "e-existing",
      title: "Miley Serious",
      artists: ["Miley Serious"],
      venueId: VENUES.find((v) => v.name === "Hangaren")!.id,
      startDatetime: hangarenRaw().startDatetime!,
      sourceId: "src-hangaren",
      officialEventUrl: hangarenRaw().officialEventUrl,
      ticketUrl: null,
      residentAdvisorUrl: null,
      adminUnpublished: false,
    };
    const result = runIngestionPipeline(hangarenRaw(), { venues: VENUES, existingEvents: [existing], trustedElectronicSource: true });
    expect(result.decision).not.toBe("auto_publish"); // exact match resolves via findSyncMatch's update path in db/sync.ts, never a second create
  });

  it("ALICE does NOT inherit trusted-electronic-source behavior — same candidate shape, trustedElectronicSource omitted", () => {
    const result = runIngestionPipeline(
      raw({
        sourceId: "src-alice",
        genreHint: null,
        genreConfidenceHint: null,
        description: "",
        artists: ["Some ALICE Act"],
        venueName: "ALICE",
        title: "Some ALICE Act",
      }),
      { venues: VENUES, existingEvents: [] }, // trustedElectronicSource omitted — defaults false
    );
    expect(result.decision).toBe("hold");
    expect(result.holdReason).toBe("incomplete_data"); // genre never resolved, and ALICE gets no relevance bypass
  });

  it("ALICE with a misleading/non-electronic text phrase is held, unlike Hangaren/Culture Box with the same shape (proves the rule is genuinely source-scoped, not accidentally global)", () => {
    const result = runIngestionPipeline(
      raw({
        sourceId: "src-alice",
        genreHint: null,
        genreConfidenceHint: null,
        artists: ["Some ALICE Act"],
        venueName: "ALICE",
        title: "Comedy Night at ALICE",
        description: "An evening of stand-up comedy.",
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.decision).toBe("hold");
    expect(result.holdReason).toBe("negative_relevance"); // genre still null, non-electronic category signal fires, ALICE gets no bypass
  });
});

describe("venueResolvedCounterfactual (venue-block visibility precision fix, follow-up to 2026-08-31's freshness work)", () => {
  it("1. venue is the ONLY blocker + would auto-publish once resolved -> counterfactual {auto_publish, null}, even though the real decision is 'hold'", () => {
    const result = runIngestionPipeline(raw({ venueName: "Some Unknown Bar" }), { venues: VENUES, existingEvents: [] });
    expect(result.resolvedVenueId).toBeNull();
    expect(result.decision).toBe("hold"); // real decision: still blocked, venue never resolved
    expect(result.venueResolvedCounterfactual).toEqual({ decision: "auto_publish", holdReason: null });
  });

  it("2. venue is the ONLY blocker + would reach review once resolved -> counterfactual {review_queue, null}", () => {
    const result = runIngestionPipeline(raw({ venueName: "Some Unknown Bar", genreConfidenceHint: "medium" }), {
      venues: VENUES,
      existingEvents: [],
    });
    expect(result.decision).toBe("hold");
    expect(result.venueResolvedCounterfactual).toEqual({ decision: "review_queue", holdReason: null });
  });

  it("3. venue unresolved AND another required field missing -> counterfactual stays 'hold' (venue is NOT the only blocker)", () => {
    const result = runIngestionPipeline(raw({ venueName: "Some Unknown Bar", title: "" }), { venues: VENUES, existingEvents: [] });
    expect(result.missingFields).toContain("title");
    expect(result.missingFields).toContain("venue (unresolved against registry)");
    expect(result.venueResolvedCounterfactual).toEqual({ decision: "hold", holdReason: "incomplete_data" });
  });

  it("4. venue unresolved AND genre confidence below the review bar -> counterfactual 'hold'/'low_confidence' (never presented as a valuable opportunity)", () => {
    const result = runIngestionPipeline(
      raw({ venueName: "Some Unknown Bar", genreHint: null, genreConfidenceHint: null, title: "Untitled Night", description: "" }),
      { venues: VENUES, existingEvents: [] },
    );
    // No genre evidence at all here (deliberately vague copy) — the real
    // decision AND the counterfactual both read as incomplete_data (missing
    // credible electronic relevance), not low_confidence — see case 6 for
    // the genuinely negative-relevance shape.
    expect(result.venueResolvedCounterfactual).toEqual({ decision: "hold", holdReason: "incomplete_data" });
  });

  it("5. venue unresolved AND a genuine negative-relevance signal -> counterfactual 'hold'/'negative_relevance' (never a valuable opportunity, matches test 3's real-decision case)", () => {
    const result = runIngestionPipeline(
      raw({
        venueName: "Some Unknown Bar",
        genreHint: null,
        genreConfidenceHint: null,
        title: "Wine Tasting Evening",
        description: "Join us for a wine tasting event, nothing to do with electronic music.",
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.decision).toBe("hold");
    expect(result.holdReason).toBe("negative_relevance");
    expect(result.venueResolvedCounterfactual).toEqual({ decision: "hold", holdReason: "negative_relevance" });
  });

  it("6. venue already resolves -> counterfactual is null (not applicable, the question itself doesn't apply)", () => {
    const result = runIngestionPipeline(raw(), { venues: VENUES, existingEvents: [] }); // default fixture's venueName resolves cleanly
    expect(result.resolvedVenueId).not.toBeNull();
    expect(result.venueResolvedCounterfactual).toBeNull();
  });

  it("7. no venueName provided at all -> counterfactual is null (nothing to hypothetically resolve)", () => {
    const result = runIngestionPipeline(raw({ venueName: null }), { venues: VENUES, existingEvents: [] });
    expect(result.missingFields).toContain("venue");
    expect(result.missingFields).not.toContain("venue (unresolved against registry)");
    expect(result.venueResolvedCounterfactual).toBeNull();
  });

  it("8. Discogs enrichment (applyEnrichedGenre CASE A) recomputes the counterfactual using the enriched genre, not the stale pre-enrichment one", () => {
    const held = runIngestionPipeline(
      raw({ venueName: "Some Unknown Bar", genreHint: null, genreConfidenceHint: null, title: "Untitled Night", description: "" }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(held.venueResolvedCounterfactual?.decision).toBe("hold"); // no genre evidence yet -> not applicable-quality, still "hold"

    const enriched = applyEnrichedGenre(held, "house", "medium", "", false);
    // The REAL decision stays "hold" — venue is still unresolved, enrichment
    // never touches venue resolution — but its holdReason narrows from
    // "incomplete_data" (no genre AND no venue) to reflect genre now being
    // resolved (venue is the sole remaining gap).
    expect(enriched.decision).toBe("hold");
    expect(enriched.resolvedVenueId).toBeNull();
    // The COUNTERFACTUAL is what actually improves, proving it recomputes
    // from the enriched genre rather than staying frozen at the
    // pre-enrichment ("no genre at all") snapshot.
    expect(enriched.venueResolvedCounterfactual).toEqual({ decision: "review_queue", holdReason: null });
  });
});

describe("KultuNaut publish work package (2026-09-05) — generalized relevance-gap regression suite", () => {
  it("gap 4C: downgrades from auto-publish to review when a strong, direct genre match sits inside a gallery vernissage, not a club night (real Mærk. Bemærk. evidence)", () => {
    const result = runIngestionPipeline(
      raw({
        genreHint: "drum-and-bass",
        genreConfidenceHint: "high",
        title: "Mærk. Bemærk.",
        description: "En vernissage på det nye galleri, med drum and bass fra en lokal DJ i baggrunden.",
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.genre).toBe("drum-and-bass");
    expect(result.decision).toBe("review_queue");
  });

  it("gap 4C does not touch the identical genre match when the same event is a genuine club night", () => {
    const result = runIngestionPipeline(
      raw({
        genreHint: "drum-and-bass",
        genreConfidenceHint: "high",
        title: "Teletech Copenhagen",
        description: "A club night of drum and bass at Poolen, straight to the dancefloor all night.",
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.decision).toBe("auto_publish");
  });

  it("preserves the core rule: an Electro Werkz-type event stays qualifying (review, not held/rejected) when one lineup act's rock crossover is mentioned alongside a strong, repeated electro/dancefloor identity", () => {
    const result = runIngestionPipeline(
      raw({
        genreHint: "electro",
        genreConfidenceHint: "high",
        title: "Electro Werkz",
        description:
          "The ultimate dancefloor experience — dancing all night to electro all evening. One support act brings a rock crossover set before the main room takes over.",
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.decision).not.toBe("hold");
  });

  it("preserves the core rule: a mixed Jersey club / jungle / baile funk / dancehall club night is never hard-rejected by a false non-electronic signal (real Jasho Club evidence)", () => {
    const result = runIngestionPipeline(
      raw({
        genreHint: null,
        genreConfidenceHint: null,
        title: "Jasho Club // Poolen Outside",
        description:
          "An open-air party on the soundsystem, blending jersey club, jungle, baile funk and dancehall on the outdoor floor.",
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.holdReason).not.toBe("negative_relevance");
  });
});

describe("generalized discovery-queue genre self-heal (2026-09-06) — authoritative vs unreliable null at the pipeline level", () => {
  it("full record + real evidence text + no genre + no negative signal -> holdReason 'no_genre_evidence' (authoritative)", () => {
    const result = runIngestionPipeline(
      raw({ venueName: "Pumpehuset",
        genreHint: null,
        genreConfidenceHint: null,
        title: "Wheelchair Access Notice",
        description: "Please email us in advance if you require wheelchair access. Companion tickets are free with a valid companion card.",
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.genre).toBeNull();
    expect(result.decision).toBe("hold");
    expect(result.holdReason).toBe("no_genre_evidence");
  });

  it("missing title/date (adapter fetch/parse failure) -> holdReason 'incomplete_data' (unreliable), never 'no_genre_evidence'", () => {
    const result = runIngestionPipeline(
      raw({ title: "", genreHint: null, genreConfidenceHint: null, description: "Some real body text with no genre in it." }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.genre).toBeNull();
    expect(result.holdReason).toBe("incomplete_data");
  });

  it("no evidence text at all this run (empty description/relevanceText) -> holdReason 'incomplete_data', not 'no_genre_evidence' — a real fetch/parse gap must not look authoritative just because the record's other fields are present", () => {
    const result = runIngestionPipeline(raw({ venueName: "Pumpehuset", genreHint: null, genreConfidenceHint: null, description: "" }), {
      venues: VENUES,
      existingEvents: [],
    });
    expect(result.genre).toBeNull();
    expect(result.holdReason).toBe("incomplete_data");
  });

  it("venue resolution is orthogonal to genre-evidence authority: an unresolved venue name does not downgrade an authoritative null genre back to 'incomplete_data' (real Silent Disco Fest shape — venue 'Folkehuset Absalon' never registers, but the genre text was fully evaluated)", () => {
    const result = runIngestionPipeline(
      raw({
        genreHint: null,
        genreConfidenceHint: null,
        venueName: "Some Totally Unregistered Venue Name",
        description: "Switch between three different channels with three different DJs, music universes and vibes. Bring your best dancing shoes.",
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.resolvedVenueId).toBeNull();
    expect(result.genre).toBeNull();
    expect(result.holdReason).toBe("no_genre_evidence");
  });

  it("the venue-resolved counterfactual also reports 'no_genre_evidence' rather than a stale/contradictory pre-fix state, for the same unresolved-venue + authoritative-null-genre shape", () => {
    const result = runIngestionPipeline(
      raw({
        genreHint: null,
        genreConfidenceHint: null,
        venueName: "Some Totally Unregistered Venue Name",
        description: "Switch between three different channels with three different DJs, music universes and vibes. Bring your best dancing shoes.",
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.venueResolvedCounterfactual).toEqual({ decision: "hold", holdReason: "no_genre_evidence" });
  });

  it("a real negative-relevance signal still wins over 'no_genre_evidence' — the two authoritative reasons are mutually exclusive per candidate", () => {
    const result = runIngestionPipeline(
      raw({
        venueName: "Pumpehuset",
        genreHint: null,
        genreConfidenceHint: null,
        description: "A night of pure heavy metal and hardcore punk, no electronic music whatsoever.",
      }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.holdReason).toBe("negative_relevance");
  });

  it("a genuine disco event with real evidence text keeps resolving 'disco', never regressed by the authoritative-null logic", () => {
    const result = runIngestionPipeline(
      raw({ genreHint: null, genreConfidenceHint: null, title: "Boogie Nights", description: "A night of classic disco and boogie." }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.genre).toBe("disco");
    expect(result.holdReason).toBeNull();
  });
});

// Generalized event description/text normalization work package,
// 2026-09-07 — runIngestionPipeline is the single shared choke point (same
// one sanitizeExtractedTitle already used for `title`) every source's
// description/relevanceText/venueName/artists pass through exactly once,
// so a source like Billetto that never decodes its own raw API text gets
// clean text without any adapter-specific code.
describe("runIngestionPipeline — text normalization at the shared choke point", () => {
  it("decodes an &nbsp; entity leaking into description — the real Billetto/Sparkling Sound Festival defect this fixes", () => {
    const candidate = raw({ description: "musik på&nbsp;KU.BE", relevanceText: null });
    runIngestionPipeline(candidate, { venues: VENUES, existingEvents: [] });
    expect(candidate.description).toBe("musik på KU.BE");
  });

  it("normalizes relevanceText the same way when the adapter supplies one", () => {
    const candidate = raw({ relevanceText: "house &amp; techno på&nbsp;Culture Box" });
    runIngestionPipeline(candidate, { venues: VENUES, existingEvents: [] });
    expect(candidate.relevanceText).toBe("house & techno på Culture Box");
  });

  it("normalizes venueName (collapsed to a single line)", () => {
    const candidate = raw({ venueName: "Culture\nBox" });
    runIngestionPipeline(candidate, { venues: VENUES, existingEvents: [] });
    expect(candidate.venueName).toBe("Culture Box");
  });

  it("normalizes each artist independently without merging or splitting entries", () => {
    const candidate = raw({ artists: ["DJ&nbsp;One", "DJ Two &amp; Friends", "DJ Three"] });
    runIngestionPipeline(candidate, { venues: VENUES, existingEvents: [] });
    expect(candidate.artists).toEqual(["DJ One", "DJ Two & Friends", "DJ Three"]);
  });

  it("leaves source-authored \"14'e\" completely unchanged", () => {
    const candidate = raw({ description: "14'e festival for ny hybrid dansk & international musik" });
    runIngestionPipeline(candidate, { venues: VENUES, existingEvents: [] });
    expect(candidate.description).toBe("14'e festival for ny hybrid dansk & international musik");
  });

  it("never rewrites ordinary wording — only encoding/whitespace artifacts", () => {
    const candidate = raw({ description: "A night of techno and melodic techno." });
    runIngestionPipeline(candidate, { venues: VENUES, existingEvents: [] });
    expect(candidate.description).toBe("A night of techno and melodic techno.");
  });

  it("is null-safe when description/relevanceText are absent", () => {
    const candidate = raw({ description: null, relevanceText: null });
    expect(() => runIngestionPipeline(candidate, { venues: VENUES, existingEvents: [] })).not.toThrow();
    expect(candidate.description).toBeNull();
  });
});

describe("lineup names are not genre evidence (genre QA, 2026-10-17)", () => {
  const pabDisco = (overrides: Partial<RawCandidateEvent> = {}) =>
    raw({
      title: "Black Box: FABIAN KROOSS, PAB DISCO",
      description: "Setting the tone is MISS ALBA, while Pab Disco takes the Black Box.",
      artists: ["FABIAN KROOSS", "PAB DISCO", "MISS ALBA"],
      genreHint: null,
      genreConfidenceHint: null,
      ...overrides,
    });

  it("with a structured lineup, the deterministic fallback never reads PAB DISCO as disco", () => {
    expect(runIngestionPipeline(pabDisco({ lineupNamesAreStructured: true }), { venues: VENUES, existingEvents: [] }).genre).toBeNull();
  });

  it("without the structured-lineup flag, classification is exactly as before (title-derived names are never masked)", () => {
    expect(runIngestionPipeline(pabDisco(), { venues: VENUES, existingEvents: [] }).genre).toBe("disco");
  });

  it("an independent genre word in the description still resolves, and refinement still reads the text", () => {
    const r = runIngestionPipeline(
      pabDisco({ lineupNamesAreStructured: true, description: "Pab Disco opens, then a night of deep house." }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(r.genre).toBe("deep-house");
  });

  it("an adapter's own genreHint is never changed by the mask", () => {
    const r = runIngestionPipeline(pabDisco({ lineupNamesAreStructured: true, genreHint: "house", genreConfidenceHint: "high" }), {
      venues: VENUES,
      existingEvents: [],
    });
    expect(r.genre).toBe("house");
  });
});

describe("runIngestionPipeline — Den Anden Side rooms (2026-10-27)", () => {
  beforeEach(() => {
    process.env.DAS_ROOMS_ENABLED = "true";
  });
  afterEach(() => {
    delete process.env.DAS_ROOMS_ENABLED;
  });

  const das = (overrides: Partial<RawCandidateEvent> = {}) =>
    raw({
      sourceId: "src-hvaderpaa",
      sourceUrl: "https://hvaderpaa.dk/da/event/21353/",
      officialEventUrl: "https://hvaderpaa.dk/da/event/21353/",
      venueName: "Den Anden Side",
      genreHint: "house",
      ...overrides,
    });

  it("files a 'Den Anden Ende' venue string under Den Anden Side, never a venue of its own", () => {
    const result = runIngestionPipeline(das({ venueName: "Den Anden Ende", title: "Open Decks", artists: [] }), { venues: VENUES, existingEvents: [] });
    expect(result.resolvedVenueId).toBe("v-den-anden-side");
    expect(result.missingFields).not.toContain("venue (unresolved against registry)");
  });

  it("gives a small-room night the Culture Box single-room shape", () => {
    const candidate = das({ title: "Kilele x DAS at Den Anden Ende", artists: ["Kilele"], description: "Afro house all night." });
    const result = runIngestionPipeline(candidate, { venues: VENUES, existingEvents: [] });
    expect(result.resolvedVenueId).toBe("v-den-anden-side");
    expect(candidate.title).toBe("Den Anden Ende: Kilele x DAS");
    expect(candidate.description).toBe("Afro house all night.\n\nDen Anden Ende\nKilele");
  });

  it("splits an explicit two-room lineup and keeps the event name", () => {
    const candidate = das({
      title: "GAG x DAS",
      artists: ["B1", "A1", "A2"],
      description: "Lineup\nDen Anden Side: A1, A2\nDen Anden Ende: B1",
    });
    runIngestionPipeline(candidate, { venues: VENUES, existingEvents: [] });
    expect(candidate.title).toBe("GAG x DAS");
    expect(candidate.artists).toEqual(["A1", "A2", "B1"]);
    expect(candidate.description).toContain("Den Anden Side\nA1, A2\n\nDen Anden Ende\nB1");
  });

  it("keeps an unverifiable lineup combined and untouched", () => {
    const candidate = das({ title: "Night", artists: ["A", "B"], description: "A in the main room, B on the small dancefloor." });
    runIngestionPipeline(candidate, { venues: VENUES, existingEvents: [] });
    expect(candidate.title).toBe("Night");
    expect(candidate.artists).toEqual(["A", "B"]);
    expect(candidate.description).toBe("A in the main room, B on the small dancefloor.");
  });

  it("leaves Culture Box candidates' rooms exactly as before", () => {
    const candidate = raw({ title: "Black Box: HYGGELIT · Red Box: X", description: "Black Box\nNAILS\n\nRed Box\nTEODORA LUX" });
    runIngestionPipeline(candidate, { venues: VENUES, existingEvents: [] });
    expect(candidate.title).toBe("Black Box: Hyggelit · Red Box: X");
    expect(candidate.description).toBe("Black Box\nNAILS\n\nRed Box\nTEODORA LUX");
  });
});

describe("runIngestionPipeline — Den Anden Side rooms ship inert (DAS_ROOMS_ENABLED unset)", () => {
  it("changes nothing until the flag is switched on", () => {
    const candidate = raw({
      sourceId: "src-hvaderpaa",
      venueName: "Den Anden Side",
      title: "Kilele x DAS at Den Anden Ende",
      artists: ["Kilele"],
      description: "Afro house all night.",
    });
    runIngestionPipeline(candidate, { venues: VENUES, existingEvents: [] });
    expect(candidate.title).toBe("Kilele x DAS at Den Anden Ende");
    expect(candidate.description).toBe("Afro house all night.");
  });
});

describe("editorial-priority venues (MODULE, Den Anden Side, Hangaren, Culture Box — 2026-11-06)", () => {
  // A HvadErPå-style MODULE candidate whose own text names no genre at all
  // (real shape: "TANZEN UND SPRINGEN X MODULE", "MODULE NYE 2027").
  function priorityRaw(venueName: string, overrides: Partial<RawCandidateEvent> = {}): RawCandidateEvent {
    return raw({
      sourceId: "src-hvaderpaa",
      title: "TANZEN UND SPRINGEN X MODULE",
      description: "TANZEN UND SPRINGEN præsenterer en lang nat.",
      artists: [],
      genreHint: null,
      genreConfidenceHint: null,
      venueName,
      ...overrides,
    });
  }

  it.each(["MODULE", "Den Anden Side", "Hangaren", "Culture Box"])("routes a genre-less event at %s to review instead of holding it", (venueName) => {
    const result = runIngestionPipeline(priorityRaw(venueName), { venues: VENUES, existingEvents: [] });
    expect(result.genre).toBeNull();
    expect(result.decision).toBe("review_queue");
    expect(result.holdReason).toBeNull();
  });

  it("never auto-publishes on the venue alone, and a genre-word contradiction still reaches a human instead of being rejected", () => {
    const result = runIngestionPipeline(priorityRaw("MODULE", { description: "Live jazz and folk night." }), { venues: VENUES, existingEvents: [] });
    expect(result.decision).toBe("review_queue");
    expect(result.holdReason).toBeNull();
  });

  it("keeps the required-data checks: a priority-venue event with no date still holds", () => {
    const result = runIngestionPipeline(priorityRaw("MODULE", { startDatetime: null as unknown as string }), { venues: VENUES, existingEvents: [] });
    expect(result.decision).toBe("hold");
  });

  it("does not apply to other venues", () => {
    const result = runIngestionPipeline(priorityRaw("Pumpehuset"), { venues: VENUES, existingEvents: [] });
    expect(result.decision).toBe("hold");
    expect(result.holdReason).toBe("no_genre_evidence");
  });
});

describe("artist entry cleanup (QA 2026-11-15)", () => {
  it("cleans role labels, status tails and country codes in place, keeping lineup order", () => {
    const result = runIngestionPipeline(
      raw({ artists: ["Trinix", "he is tall", "Efterfest: SKAI", "Dengue Dengue Dengue PE – NEW DATE", "Byetone DE"] }),
      { venues: VENUES, existingEvents: [] },
    );
    expect(result.normalizedArtists).toEqual(["Trinix", "he is tall", "SKAI", "Dengue Dengue Dengue", "Byetone"]);
  });

  it("folds an entry that becomes a repeat of an earlier one, keeping the first position", () => {
    const result = runIngestionPipeline(raw({ artists: ["SKAI", "Trinix", "Efterfest: SKAI"] }), { venues: VENUES, existingEvents: [] });
    expect(result.normalizedArtists).toEqual(["SKAI", "Trinix"]);
  });

  it("leaves real names and undocumented shapes unchanged", () => {
    const artists = ["Above & Beyond", "JAMIE XX", "Arcanum Collective: POSSESSED", "Black Box: TICON", "Shrek Rave"];
    const result = runIngestionPipeline(raw({ artists }), { venues: VENUES, existingEvents: [] });
    expect(result.normalizedArtists).toEqual(artists);
  });
});

describe("runIngestionPipeline — Billetto long-duration listing (QA 2026-12-19)", () => {
  const billetto = (overrides: Partial<RawCandidateEvent> = {}) =>
    raw({ sourceId: "src-billetto", sourceUrl: "https://billetto.dk/e/example", officialEventUrl: null, ticketUrl: "https://billetto.dk/e/example", ...overrides });

  it("auto-publishes an ordinary Billetto night as before", () => {
    expect(runIngestionPipeline(billetto(), { venues: VENUES, existingEvents: [] }).decision).toBe("auto_publish");
  });

  it("routes a Billetto record spanning several weeks to Needs Review, not auto-publish", () => {
    const result = runIngestionPipeline(billetto({ startDatetime: "2026-08-14T23:30:00+02:00", endDatetime: "2026-09-30T22:00:00+02:00" }), {
      venues: VENUES,
      existingEvents: [],
    });
    expect(result.decision).toBe("review_queue");
    expect(result.holdReason).toBeNull();
  });

  it("leaves the same span from a non-Billetto source unchanged", () => {
    const result = runIngestionPipeline(raw({ endDatetime: "2026-09-30T22:00:00+02:00" }), { venues: VENUES, existingEvents: [] });
    expect(result.decision).toBe("auto_publish");
  });
});

describe("slash-separated lineup entries (2026-12-20)", () => {
  // Pumpehuset stored this whole lineup as ONE entry, which Artist Alerts
  // then listed as one followable artist.
  const originOfTrance = () =>
    raw({
      sourceId: "src-pumpehuset",
      sourceUrl: "https://pumpehuset.dk/koncerter/origin-of-trance-raw/",
      officialEventUrl: "https://pumpehuset.dk/koncerter/origin-of-trance-raw/",
      title: "Origin of Trance - RAW",
      venueName: "Pumpehuset",
      artists: ["GOALIEN / JARALUCA / AUTOFLOW / BECKMANTRA / AMØUR / NOS / KRYPTONIX"],
    });

  it("stores Origin of Trance - RAW as seven individual acts, in order, with the title unchanged", () => {
    const candidate = originOfTrance();
    const result = runIngestionPipeline(candidate, { venues: VENUES, existingEvents: [] });
    expect(result.normalizedArtists).toEqual(["GOALIEN", "JARALUCA", "AUTOFLOW", "BECKMANTRA", "AMØUR", "NOS", "KRYPTONIX"]);
    expect(candidate.title).toBe("Origin of Trance - RAW");
    // Shown exactly as before: the site joins lineup entries with " / ".
    expect(result.normalizedArtists.join(" / ")).toBe("GOALIEN / JARALUCA / AUTOFLOW / BECKMANTRA / AMØUR / NOS / KRYPTONIX");
  });

  it("keeps names with an unspaced slash, B2B pairs and duo names as they are", () => {
    const result = runIngestionPipeline(raw({ artists: ["VE/RA", "AC/DC", "A b2b B / Chase & Status"] }), { venues: VENUES, existingEvents: [] });
    expect(result.normalizedArtists).toEqual(["VE/RA", "AC/DC", "A b2b B", "Chase & Status"]);
  });

  it("folds a split act that repeats another entry, and cleans each part like any entry", () => {
    const result = runIngestionPipeline(raw({ artists: ["Kallax", "Chlär / Kallax / Efterfest: SKAI"] }), { venues: VENUES, existingEvents: [] });
    expect(result.normalizedArtists).toEqual(["Kallax", "Chlär", "SKAI"]);
  });
});

describe("runIngestionPipeline — encoded markup in source text", () => {
  it("removes encoded script tags and leaves the publish decision unchanged", () => {
    const clean = raw({ description: "Techno all night" });
    const dirty = raw({ description: "Techno all night &lt;/script&gt;&lt;script&gt;alert(1)&lt;/script&gt;" });
    const expected = runIngestionPipeline(clean, { venues: VENUES, existingEvents: [] });
    const result = runIngestionPipeline(dirty, { venues: VENUES, existingEvents: [] });
    expect(dirty.description).toBe("Techno all night");
    expect(expected.decision).toBe("auto_publish");
    expect(result.decision).toBe("auto_publish");
    expect(result.genre).toBe(expected.genre);
  });
});
