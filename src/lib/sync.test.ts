import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildDiscoveryQueueClassificationPatch,
  buildSyncPatch,
  classifyVenueBlock,
  decidePublishedEventSyncAction,
  decideSourceCancellationSyncAction,
  decideSyncLeaseAcquisition,
  findPendingRowToResolve,
  indexPendingRowsForSource,
  findSyncMatch,
  isDiscoveryRowCurrent,
  isIgnoredCandidate,
  summarizeWriteErrors,
  type DiscoveryQueueTarget,
  type SyncTargetEvent,
} from "./sync";
import { stripLockedSyncFields, stripOverriddenFields } from "./override";
import type { RawCandidateEvent } from "./adapters/types";
import { runIngestionPipeline } from "./adapters/pipeline";
import { VENUES } from "./data/venues";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseKultunautDetailHtml } from "./adapters/kultunautAdapter";
import { scoreReviewPriority } from "./reviewPriority";

function raw(overrides: Partial<RawCandidateEvent> = {}): RawCandidateEvent {
  return {
    sourceId: "src-hangaren",
    sourceUrl: "https://www.hangaren.dk/events",
    title: "Kander",
    description: "Hard Bounce, Schranz and Techno.",
    artists: ["Kander"],
    startDatetime: "2026-08-15T18:00:00.000Z",
    endDatetime: "2026-08-16T04:00:00.000Z",
    venueName: "Hangaren",
    officialEventUrl: "https://www.hangaren.dk/events/20268/0815/kander",
    ticketUrl: "https://ra.co/events/2461529",
    facebookUrl: null,
    residentAdvisorUrl: "https://ra.co/events/2461529",
    imageUrl: "https://images.squarespace-cdn.com/kander.png",
    priceFrom: null,
    genreHint: null,
    genreConfidenceHint: null,
    ...overrides,
  };
}

function target(overrides: Partial<SyncTargetEvent> = {}): SyncTargetEvent {
  return {
    id: "e-kander",
    title: "Kander",
    description: "Hard Bounce, Schranz and Techno.",
    artists: ["Kander"],
    venueId: "v-hangaren",
    subVenue: null,
    startDatetime: "2026-08-15T18:00:00.000Z",
    endDatetime: "2026-08-16T04:00:00.000Z",
    officialEventUrl: "https://www.hangaren.dk/events/20268/0815/kander",
    ticketUrl: "https://ra.co/events/2461529",
    facebookUrl: null,
    residentAdvisorUrl: "https://ra.co/events/2461529",
    imageUrl: "https://images.squarespace-cdn.com/kander.png",
    primaryGenre: "techno",
    canonicalSourceId: "src-hangaren",
    overriddenFields: [],
    soldOut: false,
    cancelled: false,
    postponed: false,
    ...overrides,
  };
}

const resolved = { resolvedVenueId: "v-hangaren", normalizedArtists: ["Kander"], genre: "techno" as const, genreConfidence: "medium" as const };

describe("findSyncMatch", () => {
  it("prefers a direct provenance link over a fuzzy duplicate", () => {
    const m = findSyncMatch("e-linked", "e-fuzzy", "high");
    expect(m).toEqual({ kind: "linked", eventId: "e-linked" });
  });

  it("falls back to a high-confidence duplicate when there's no direct link", () => {
    const m = findSyncMatch(null, "e-fuzzy", "high");
    expect(m).toEqual({ kind: "high-confidence-duplicate", eventId: "e-fuzzy" });
  });

  it("does not auto-attach a medium or low confidence duplicate — leaves it for review", () => {
    expect(findSyncMatch(null, "e-fuzzy", "medium")).toBeNull();
    expect(findSyncMatch(null, "e-fuzzy", "low")).toBeNull();
  });

  it("returns null when nothing matches at all", () => {
    expect(findSyncMatch(null, null, "none")).toBeNull();
  });
});

describe("findPendingRowToResolve", () => {
  // Regression coverage: Culture Box publishing diagnosis, orphaned
  // discovery_queue rows fix. A candidate that reaches auto_publish on a
  // later sync than the one that first queued it (e.g. Culture Box's own
  // detail-page evidence arriving after an earlier listing-only sync) must
  // have its earlier pending row resolved, not left behind as a stale
  // "needs review" duplicate of an already-published event.

  it("finds the pending row keyed to exactly this candidate's dedupKey", () => {
    const pendingByUrl = new Map([
      ["https://culture-box.com/event/fri-28-august/#black-box", { id: "dq-target" }],
    ]);
    expect(findPendingRowToResolve("https://culture-box.com/event/fri-28-august/#black-box", pendingByUrl)).toBe(
      "dq-target",
    );
  });

  it("returns null when no pending row exists for this dedupKey — nothing to resolve, nothing touched", () => {
    const pendingByUrl = new Map([["https://culture-box.com/event/fri-28-august/#black-box", { id: "dq-target" }]]);
    expect(findPendingRowToResolve("https://culture-box.com/event/sat-22-august-2026/#black-box", pendingByUrl)).toBeNull();
  });

  it("never returns an unrelated candidate's row — only an exact dedupKey match, even when many rows are pending", () => {
    const pendingByUrl = new Map([
      ["https://culture-box.com/event/fri-28-august/#black-box", { id: "dq-black-box" }],
      ["https://culture-box.com/event/fri-28-august/#red-box", { id: "dq-red-box" }],
      ["https://culture-box.com/event/sat-22-august-2026/#black-box", { id: "dq-other-night" }],
    ]);
    expect(findPendingRowToResolve("https://culture-box.com/event/fri-28-august/#red-box", pendingByUrl)).toBe(
      "dq-red-box",
    );
  });

  it("empty pending map -> null", () => {
    expect(findPendingRowToResolve("https://culture-box.com/event/fri-28-august/#black-box", new Map())).toBeNull();
  });

  describe("indexPendingRowsForSource (cross-source queue collision fix, 2026-10-10)", () => {
    const URL = "https://poolen.dk/concerts/yousuke-yukimatsu/";

    it("keys only this source's own rows; an admin row (sourceId null) for the same URL can no longer displace it, in either order", () => {
      for (const rows of [
        [{ id: "dq-poolen", sourceId: "src-poolen", sourceUrl: URL }, { id: "dq-admin", sourceId: null, sourceUrl: URL }],
        [{ id: "dq-admin", sourceId: null, sourceUrl: URL }, { id: "dq-poolen", sourceId: "src-poolen", sourceUrl: URL }],
      ]) {
        const { ownPendingByUrl, otherOwnerPendingUrls } = indexPendingRowsForSource(rows, "src-poolen");
        expect(findPendingRowToResolve(URL, ownPendingByUrl)).toBe("dq-poolen");
        expect(otherOwnerPendingUrls.has(URL)).toBe(true);
      }
    });

    it("another registered source's row is reported as an other-owner URL, never as this source's own", () => {
      const { ownPendingByUrl, otherOwnerPendingUrls } = indexPendingRowsForSource(
        [{ id: "dq-kultunaut", sourceId: "src-kultunaut", sourceUrl: URL }],
        "src-poolen",
      );
      expect(ownPendingByUrl.size).toBe(0);
      expect([...otherOwnerPendingUrls]).toEqual([URL]);
    });

    it("unrelated URLs from this source are all indexed — normal single-source behavior is unchanged", () => {
      const { ownPendingByUrl, otherOwnerPendingUrls } = indexPendingRowsForSource(
        [
          { id: "dq-a", sourceId: "src-poolen", sourceUrl: "https://poolen.dk/concerts/a/" },
          { id: "dq-b", sourceId: "src-poolen", sourceUrl: "https://poolen.dk/concerts/b/" },
        ],
        "src-poolen",
      );
      expect([...ownPendingByUrl.keys()]).toEqual(["https://poolen.dk/concerts/a/", "https://poolen.dk/concerts/b/"]);
      expect(otherOwnerPendingUrls.size).toBe(0);
    });
  });
});

describe("isIgnoredCandidate (Ignore Persistence fix, 2026-09-11)", () => {
  it("true when this exact dedupKey was already explicitly ignored", () => {
    const ignoredByUrl = new Set(["https://billetto.dk/e/melting-monday-1"]);
    expect(isIgnoredCandidate("https://billetto.dk/e/melting-monday-1", ignoredByUrl)).toBe(true);
  });

  it("false when the ignored set is empty", () => {
    expect(isIgnoredCandidate("https://billetto.dk/e/melting-monday-1", new Set())).toBe(false);
  });

  it("false for an unrelated dedupKey, even when other rows are ignored", () => {
    const ignoredByUrl = new Set([
      "https://billetto.dk/e/melting-monday-1",
      "https://billetto.dk/e/tuesday-tech-house-1",
    ]);
    expect(isIgnoredCandidate("https://billetto.dk/e/wednesday-warehouse-1", ignoredByUrl)).toBe(false);
  });

  it("is an exact-match check, not a prefix/substring match — a new edition's distinct URL is never accidentally caught", () => {
    const ignoredByUrl = new Set(["https://billetto.dk/e/melting-monday-1"]);
    expect(isIgnoredCandidate("https://billetto.dk/e/melting-monday-2", ignoredByUrl)).toBe(false);
  });
});

describe("buildSyncPatch", () => {
  it("produces an empty patch when nothing actually changed (a routine no-op re-sync)", () => {
    const { patch, dateChanged, timeChanged } = buildSyncPatch(raw(), resolved, target());
    expect(patch).toEqual({});
    expect(dateChanged).toBe(false);
    expect(timeChanged).toBe(false);
  });

  it("flags a full date change (moved to a different calendar day)", () => {
    const moved = raw({ startDatetime: "2026-08-22T18:00:00.000Z", endDatetime: "2026-08-23T04:00:00.000Z" });
    const { patch, dateChanged, timeChanged } = buildSyncPatch(moved, resolved, target());
    expect(patch.startDatetime).toEqual(new Date("2026-08-22T18:00:00.000Z"));
    expect(patch.dateChanged).toBe(true);
    expect(dateChanged).toBe(true);
    expect(timeChanged).toBe(false);
  });

  it("flags a time-only change (same night, different door time)", () => {
    const laterDoors = raw({ startDatetime: "2026-08-15T20:00:00.000Z" }); // same date, +2h
    const { patch, dateChanged, timeChanged } = buildSyncPatch(laterDoors, resolved, target());
    expect(patch.timeChanged).toBe(true);
    expect(dateChanged).toBe(false);
    expect(timeChanged).toBe(true);
  });

  it("detects a lineup change", () => {
    const newLineup = { ...resolved, normalizedArtists: ["Kander", "Guest DJ"] };
    const { patch } = buildSyncPatch(raw(), newLineup, target());
    expect(patch.artists).toEqual(["Kander", "Guest DJ"]);
  });

  it("replaces a stored whole-lineup entry with the individual acts on the next sync, unless an admin locked the lineup (2026-12-20)", () => {
    const combined = ["GOALIEN / JARALUCA / AUTOFLOW / BECKMANTRA / AMØUR / NOS / KRYPTONIX"];
    const candidate = raw({ title: "Origin of Trance - RAW", artists: [...combined] });
    const result = runIngestionPipeline(candidate, { venues: VENUES, existingEvents: [] });
    const { patch } = buildSyncPatch(candidate, { ...resolved, normalizedArtists: result.normalizedArtists }, target({ title: "Origin of Trance - RAW", artists: combined }));
    expect(patch.artists).toEqual(["GOALIEN", "JARALUCA", "AUTOFLOW", "BECKMANTRA", "AMØUR", "NOS", "KRYPTONIX"]);
    expect(patch.title).toBeUndefined();
    expect(stripOverriddenFields(patch, ["artists"]).artists).toBeUndefined();
  });

  it("never proposes overridden fields — the caller (applySourceSyncPatch) strips them, but the patch itself still reflects the source's current value", () => {
    // buildSyncPatch itself is override-agnostic by design: stripping happens
    // one layer down (src/lib/override.ts) so this stays a pure "what does
    // the source say now" function, independent of admin edit history.
    const renamed = raw({ title: "Kander (rescheduled)" });
    const { patch } = buildSyncPatch(renamed, resolved, target({ overriddenFields: ["title"] }));
    expect(patch.title).toBe("Kander (rescheduled)");
  });

  describe("officialEventUrl multi-source merge precedence (event-link-role follow-up, 2026-09-05)", () => {
    // src-hangaren is sourceType "official-venue" (a genuine first-party
    // page); src-billetto is "ticketing" (never a first-party record — see
    // src/lib/links.ts's officialUrlRole). A lower-authority source must
    // never silently overwrite a higher-authority source's officialEventUrl.
    it("8. a later ticketing-source sync does not downgrade an existing official-venue-sourced officialEventUrl", () => {
      const existing = target({ canonicalSourceId: "src-hangaren", officialEventUrl: "https://www.hangaren.dk/events/kander" });
      const fromBilletto = raw({ sourceId: "src-billetto", officialEventUrl: "https://billetto.dk/e/kander-billetter-1" });
      const { patch } = buildSyncPatch(fromBilletto, resolved, existing);
      expect(patch.officialEventUrl).toBeUndefined();
    });

    it("a higher-or-equal-authority source's update IS still applied (not a permanent freeze)", () => {
      const existing = target({ canonicalSourceId: "src-billetto", officialEventUrl: "https://billetto.dk/e/old-url-1" });
      const fromHangaren = raw({ sourceId: "src-hangaren", officialEventUrl: "https://www.hangaren.dk/events/new-page" });
      const { patch } = buildSyncPatch(fromHangaren, resolved, existing);
      expect(patch.officialEventUrl).toBe("https://www.hangaren.dk/events/new-page");
    });

    it("the SAME source correcting its own previously-supplied officialEventUrl is always applied — not a cross-source conflict", () => {
      const existing = target({ canonicalSourceId: "src-hangaren", officialEventUrl: "https://www.hangaren.dk/events/old-slug" });
      const fromSameSource = raw({ sourceId: "src-hangaren", officialEventUrl: "https://www.hangaren.dk/events/new-slug" });
      const { patch } = buildSyncPatch(fromSameSource, resolved, existing);
      expect(patch.officialEventUrl).toBe("https://www.hangaren.dk/events/new-slug");
    });

    it("no existing canonicalSourceId (e.g. admin-added event) — no contradicting evidence, so the fresh value is still taken", () => {
      const existing = target({ canonicalSourceId: null, officialEventUrl: "https://example.com/admin-added" });
      const fromBilletto = raw({ sourceId: "src-billetto", officialEventUrl: "https://billetto.dk/e/some-event-1" });
      const { patch } = buildSyncPatch(fromBilletto, resolved, existing);
      expect(patch.officialEventUrl).toBe("https://billetto.dk/e/some-event-1");
    });
  });

  it("does not null out a known end time when the source omits it on this pass", () => {
    const noEnd = raw({ endDatetime: null });
    const { patch } = buildSyncPatch(noEnd, resolved, target());
    expect(patch.endDatetime).toBeUndefined();
  });

  it("a manually-corrected genre survives a sync even when Discogs enrichment proposes a different one", () => {
    // Simulates: admin previously hand-set primaryGenre (overriddenFields
    // includes "primaryGenre"/"subgenres"), then a later sync's genre
    // enrichment (src/db/enrichment.ts) resolves a DIFFERENT genre for this
    // same event's artist. buildSyncPatch itself is override-agnostic (see
    // the test above) — the actual protection is stripOverriddenFields,
    // exercised here exactly as applySourceSyncPatch (src/db/writes.ts)
    // calls it in production.
    const enrichmentResolved = { ...resolved, genre: "psytrance" as const, genreConfidence: "medium" as const };
    const existing = target({ primaryGenre: "techno", overriddenFields: ["primaryGenre", "subgenres"] });
    const { patch } = buildSyncPatch(raw(), enrichmentResolved, existing);
    expect(patch.primaryGenre).toBe("psytrance"); // buildSyncPatch still proposes it...

    const safePatch = stripOverriddenFields(patch, existing.overriddenFields);
    expect(safePatch.primaryGenre).toBeUndefined(); // ...but the admin's choice is never actually written
    expect(safePatch.subgenres).toBeUndefined();
  });

  describe("soldOut/cancelled hints (event lifecycle/status handling, 2026-08-28)", () => {
    it("most sources report null hints — no soldOut/cancelled patch at all", () => {
      const { patch } = buildSyncPatch(raw(), resolved, target());
      expect(patch).not.toHaveProperty("soldOut");
      expect(patch).not.toHaveProperty("cancelled");
    });

    it("normal -> sold out: a true soldOutHint proposes soldOut:true on the same canonical event", () => {
      const { patch } = buildSyncPatch(raw({ soldOutHint: true }), resolved, target({ soldOut: false }));
      expect(patch.soldOut).toBe(true);
    });

    it("sold out -> available again: a false soldOutHint clears a previously-true soldOut", () => {
      const { patch } = buildSyncPatch(raw({ soldOutHint: false }), resolved, target({ soldOut: true }));
      expect(patch.soldOut).toBe(false);
    });

    it("normal -> cancelled: a true cancelledHint proposes cancelled:true, retaining the same event (no new id, no delete)", () => {
      const { patch } = buildSyncPatch(raw({ cancelledHint: true }), resolved, target({ cancelled: false }));
      expect(patch.cancelled).toBe(true);
    });

    it("a cancellation retracted by the source (cancelledHint reverses to false) clears cancelled", () => {
      const { patch } = buildSyncPatch(raw({ cancelledHint: false }), resolved, target({ cancelled: true }));
      expect(patch.cancelled).toBe(false);
    });

    it("no patch when the hint already matches the stored value — idempotent re-sync", () => {
      const { patch } = buildSyncPatch(raw({ soldOutHint: true, cancelledHint: true }), resolved, target({ soldOut: true, cancelled: true }));
      expect(patch).not.toHaveProperty("soldOut");
      expect(patch).not.toHaveProperty("cancelled");
    });

    describe("admin override protection (Section 7 — reuses the existing stripOverriddenFields guarantee, exercised through the real buildSyncPatch -> stripOverriddenFields flow, exactly as applySourceSyncPatch calls it in production)", () => {
      it("admin manually set soldOut=true; source now reports soldOutHint=false — the source's contradicting value is proposed by buildSyncPatch but stripped before it would ever reach the database", () => {
        const existing = target({ soldOut: true, overriddenFields: ["soldOut"] });
        const { patch } = buildSyncPatch(raw({ soldOutHint: false }), resolved, existing);
        expect(patch.soldOut).toBe(false); // buildSyncPatch itself is override-agnostic by design (see the title test above)

        const safePatch = stripOverriddenFields(patch, existing.overriddenFields);
        expect(safePatch).not.toHaveProperty("soldOut"); // ...but the admin's true is never actually overwritten
      });

      it("admin manually set soldOut=false; source now reports soldOutHint=true — same protection in the other direction", () => {
        const existing = target({ soldOut: false, overriddenFields: ["soldOut"] });
        const { patch } = buildSyncPatch(raw({ soldOutHint: true }), resolved, existing);
        expect(patch.soldOut).toBe(true);

        const safePatch = stripOverriddenFields(patch, existing.overriddenFields);
        expect(safePatch).not.toHaveProperty("soldOut");
      });

      it("admin manually set cancelled=true; source now reports cancelledHint=false — protected", () => {
        const existing = target({ cancelled: true, overriddenFields: ["cancelled"] });
        const { patch } = buildSyncPatch(raw({ cancelledHint: false }), resolved, existing);
        expect(patch.cancelled).toBe(false);

        const safePatch = stripOverriddenFields(patch, existing.overriddenFields);
        expect(safePatch).not.toHaveProperty("cancelled");
      });

      it("admin manually set cancelled=false; source now reports cancelledHint=true — protected in the other direction", () => {
        const existing = target({ cancelled: false, overriddenFields: ["cancelled"] });
        const { patch } = buildSyncPatch(raw({ cancelledHint: true }), resolved, existing);
        expect(patch.cancelled).toBe(true);

        const safePatch = stripOverriddenFields(patch, existing.overriddenFields);
        expect(safePatch).not.toHaveProperty("cancelled");
      });

      it("un-overridden fields in the same patch are unaffected — override protection is per-field, not all-or-nothing", () => {
        const existing = target({ cancelled: true, overriddenFields: ["cancelled"] });
        const { patch } = buildSyncPatch(raw({ cancelledHint: false, startDatetime: "2026-09-22T18:00:00.000Z" }), resolved, existing);

        const safePatch = stripOverriddenFields(patch, existing.overriddenFields);
        expect(safePatch).not.toHaveProperty("cancelled");
        expect(safePatch.startDatetime).toEqual(new Date("2026-09-22T18:00:00.000Z"));
      });
    });
  });

  describe("postponed -> rescheduled (event lifecycle/status handling, 2026-08-28)", () => {
    it("clears postponed the moment a genuine new date arrives for a postponed event — same canonical event, confirmed date applied", () => {
      const newDate = raw({ startDatetime: "2026-09-22T18:00:00.000Z", endDatetime: "2026-09-23T04:00:00.000Z" });
      const { patch, dateChanged } = buildSyncPatch(newDate, resolved, target({ postponed: true }));
      expect(dateChanged).toBe(true);
      expect(patch.startDatetime).toEqual(new Date("2026-09-22T18:00:00.000Z"));
      expect(patch.postponed).toBe(false);
    });

    it("does not touch postponed when the event isn't currently postponed", () => {
      const newDate = raw({ startDatetime: "2026-09-22T18:00:00.000Z" });
      const { patch } = buildSyncPatch(newDate, resolved, target({ postponed: false }));
      expect(patch).not.toHaveProperty("postponed");
    });

    it("does not touch postponed on a routine re-sync with no date change", () => {
      const { patch } = buildSyncPatch(raw(), resolved, target({ postponed: true }));
      expect(patch).not.toHaveProperty("postponed");
    });

    it("a mere same-night time change ALSO clears postponed — for a postponed event the stored startDatetime is itself stale/untrusted, so any concrete time the source now provides is new information, not a minor door-time tweak (see buildSyncPatch's own comment for the non-postponed contrast)", () => {
      const laterDoors = raw({ startDatetime: "2026-08-15T20:00:00.000Z" }); // same date, +2h
      const { patch, dateChanged, timeChanged } = buildSyncPatch(laterDoors, resolved, target({ postponed: true }));
      expect(dateChanged).toBe(false);
      expect(timeChanged).toBe(true);
      expect(patch.postponed).toBe(false);
    });

    it("does not touch postponed when startDatetime is provided but unchanged from what's already stored — no new information arrived", () => {
      const { patch, dateChanged, timeChanged } = buildSyncPatch(raw(), resolved, target({ postponed: true }));
      expect(dateChanged).toBe(false);
      expect(timeChanged).toBe(false);
      expect(patch).not.toHaveProperty("postponed");
    });

    it("admin manually set postponed=true; a later sync brings a new date (which would normally clear postponed) — protected, same stripOverriddenFields flow as soldOut/cancelled above", () => {
      const existing = target({ postponed: true, overriddenFields: ["postponed"] });
      const newDate = raw({ startDatetime: "2026-09-22T18:00:00.000Z", endDatetime: "2026-09-23T04:00:00.000Z" });
      const { patch } = buildSyncPatch(newDate, resolved, existing);
      expect(patch.postponed).toBe(false); // buildSyncPatch still proposes clearing it...

      const safePatch = stripOverriddenFields(patch, existing.overriddenFields);
      expect(safePatch).not.toHaveProperty("postponed"); // ...but the admin's postponed=true is never actually overwritten
      // The date itself is a DIFFERENT field (startDatetime, not in
      // overriddenFields here) and is correctly still applied — override
      // protection is per-field, not all-or-nothing.
      expect(safePatch.startDatetime).toEqual(new Date("2026-09-22T18:00:00.000Z"));
    });

    describe("Rescheduled-status correction, end-to-end (pre-PR final verification, 2026-10-06)", () => {
      // Composes the real pure functions a clear + two subsequent syncs would
      // actually go through (adminClearRescheduledStatus itself is a thin DB
      // write already covered in writes.test.ts — see that file for proof it
      // never adds "dateChanged"/"timeChanged" to overriddenFields). This
      // proves the full lifecycle the task asked to re-verify before PR.
      it("1) clearing survives a routine sync with no real date change", () => {
        // Post-clear state: overriddenFields never gained "dateChanged" — the
        // clear only reset the stored flag itself, which buildSyncPatch never
        // reads as an input in the first place (it only compares startDatetime
        // values and computes dateChanged as an OUTPUT), so this is really the
        // same no-op-sync guarantee "produces an empty patch" above already
        // proves, restated explicitly for the post-clear scenario.
        const afterClear = target({ overriddenFields: [] });
        const { patch, dateChanged } = buildSyncPatch(raw(), resolved, afterClear);
        expect(dateChanged).toBe(false);
        expect(patch).not.toHaveProperty("dateChanged"); // no mismatch -> no key proposed at all
      });

      it("2) a subsequent GENUINE date change still sets Rescheduled again, because the clear never protected the field", () => {
        const afterClear = target({ overriddenFields: [] });
        const genuineReschedule = raw({ startDatetime: "2026-10-30T18:00:00.000Z", endDatetime: "2026-10-31T04:00:00.000Z" });
        const { patch, dateChanged } = buildSyncPatch(genuineReschedule, resolved, afterClear);
        expect(dateChanged).toBe(true);
        expect(patch.dateChanged).toBe(true);
        // stripOverriddenFields is the real enforcement point applySourceSyncPatch
        // runs this patch through — confirm it is NOT stripped, i.e. it would
        // actually reach the database.
        const applied = stripOverriddenFields(patch, afterClear.overriddenFields);
        expect(applied.dateChanged).toBe(true);
      });

      it("3) Postponed stays fully independent of the clear — untouched either way", () => {
        const afterClear = target({ postponed: true, overriddenFields: [] });
        const { patch } = buildSyncPatch(raw(), resolved, afterClear);
        expect(patch).not.toHaveProperty("postponed"); // no new date info arrived, so postponed is never touched
      });

      it("4) an unrelated existing manual override (e.g. a hand-edited title) is still respected after the clear, alongside the now-unprotected dateChanged field", () => {
        const afterClear = target({ overriddenFields: ["title"] });
        const genuineReschedule = raw({ startDatetime: "2026-10-30T18:00:00.000Z", endDatetime: "2026-10-31T04:00:00.000Z", title: "Source's Own New Title" });
        const { patch } = buildSyncPatch(genuineReschedule, resolved, afterClear);
        const applied = stripOverriddenFields(patch, afterClear.overriddenFields);
        expect(applied).not.toHaveProperty("title"); // the admin's manual title correction is still protected
        expect(applied.dateChanged).toBe(true); // dateChanged is unaffected by an override on a different field
      });
    });
  });

  describe("locked start holds back its derived status flags (editorial screening, Gap B — 2026-10-23)", () => {
    const otherDate = raw({ startDatetime: "2026-09-22T18:00:00.000Z" });
    const laterDoors = raw({ startDatetime: "2026-08-15T20:00:00.000Z" }); // same night, +2h

    function syncWith(source: RawCandidateEvent, existing: SyncTargetEvent) {
      const { patch } = buildSyncPatch(source, resolved, existing);
      return { patch, ...stripLockedSyncFields(patch, existing.overriddenFields) };
    }

    it("locked start, different date: neither the start nor dateChanged is written", () => {
      const { patch, safePatch, heldBack } = syncWith(otherDate, target({ overriddenFields: ["startDatetime"] }));
      expect(patch.dateChanged).toBe(true); // proposed...
      expect(safePatch).not.toHaveProperty("startDatetime");
      expect(safePatch).not.toHaveProperty("dateChanged"); // ...but no Rescheduled badge on an unchanged date
      expect(heldBack).toEqual(["dateChanged"]);
    });

    it("locked start, same-night time change: timeChanged is held back too", () => {
      const { safePatch, heldBack } = syncWith(laterDoors, target({ overriddenFields: ["startDatetime"] }));
      expect(safePatch).not.toHaveProperty("timeChanged");
      expect(heldBack).toEqual(["timeChanged"]);
    });

    it("locked start on a postponed event: postponed stays true, since the new date was never applied", () => {
      const { patch, safePatch, heldBack } = syncWith(otherDate, target({ postponed: true, overriddenFields: ["startDatetime"] }));
      expect(patch.postponed).toBe(false);
      expect(safePatch).not.toHaveProperty("postponed");
      expect(heldBack).toEqual(["dateChanged", "postponed"]);
    });

    it("unlocked start: start and its derived flags are all written, as before", () => {
      const { safePatch, heldBack } = syncWith(otherDate, target({ postponed: true }));
      expect(safePatch.startDatetime).toEqual(new Date("2026-09-22T18:00:00.000Z"));
      expect(safePatch.dateChanged).toBe(true);
      expect(safePatch.postponed).toBe(false);
      expect(heldBack).toEqual([]);
    });

    it("unlocked start, same-night time change: timeChanged and postponed=false are written, as before", () => {
      const { safePatch, heldBack } = syncWith(laterDoors, target({ postponed: true }));
      expect(safePatch.timeChanged).toBe(true);
      expect(safePatch.postponed).toBe(false);
      expect(heldBack).toEqual([]);
    });

    it("locked start does not hide independent signals: a cancellation, sold-out and end-time change still apply", () => {
      const source = raw({ startDatetime: "2026-09-22T18:00:00.000Z", endDatetime: "2026-09-23T04:00:00.000Z", cancelledHint: true, soldOutHint: true });
      const { safePatch, heldBack } = syncWith(source, target({ postponed: true, overriddenFields: ["startDatetime"] }));
      expect(safePatch.cancelled).toBe(true);
      expect(safePatch.soldOut).toBe(true);
      expect(safePatch.endDatetime).toEqual(new Date("2026-09-23T04:00:00.000Z"));
      expect(heldBack).toEqual(["dateChanged", "postponed"]);
    });

    it("locked start does not hide a reversed cancellation or tickets back on sale", () => {
      const source = raw({ startDatetime: "2026-09-22T18:00:00.000Z", cancelledHint: false, soldOutHint: false });
      const { safePatch } = syncWith(source, target({ cancelled: true, soldOut: true, overriddenFields: ["startDatetime"] }));
      expect(safePatch.cancelled).toBe(false);
      expect(safePatch.soldOut).toBe(false);
    });

    it("locked start with no start change proposed: nothing is held back and other fields apply", () => {
      const { safePatch, heldBack } = syncWith(raw({ title: "Kander (Live)" }), target({ postponed: true, overriddenFields: ["startDatetime"] }));
      expect(safePatch).toEqual({ title: "Kander (Live)" });
      expect(heldBack).toEqual([]);
    });

    it("locked start and locked postponed together: the lock list explains both, nothing is reported as held back twice", () => {
      const { safePatch, heldBack } = syncWith(otherDate, target({ postponed: true, overriddenFields: ["startDatetime", "postponed"] }));
      expect(safePatch).not.toHaveProperty("postponed");
      expect(safePatch).not.toHaveProperty("dateChanged");
      expect(heldBack).toEqual(["dateChanged"]);
    });

    it("a locked field other than the start leaves the derived flags alone", () => {
      const { safePatch, heldBack } = syncWith(otherDate, target({ overriddenFields: ["title", "endDatetime"] }));
      expect(safePatch.dateChanged).toBe(true);
      expect(heldBack).toEqual([]);
    });

    it("a proposed postponed=true is not start-derived and is never held back", () => {
      const { safePatch, heldBack } = stripLockedSyncFields(
        { startDatetime: new Date("2026-09-22T18:00:00.000Z"), postponed: true },
        ["startDatetime"],
      );
      expect(safePatch).toEqual({ postponed: true });
      expect(heldBack).toEqual([]);
    });
  });

  describe("subVenue self-heal (generalized sub-venue model, 2026-09-06)", () => {
    it("proposes a subVenue patch when venue resolution succeeded and the room changed", () => {
      const withRoom = { ...resolved, resolvedSubVenue: "Store VEGA" };
      const { patch } = buildSyncPatch(raw(), withRoom, target({ venueId: "v-hangaren", subVenue: null }));
      expect(patch.subVenue).toBe("Store VEGA");
    });

    it("can clear a stale room back to null once resolution succeeds and says there isn't one — authoritative, not one-directional like the missing-venue self-heal", () => {
      const noRoom = { ...resolved, resolvedSubVenue: null };
      const { patch } = buildSyncPatch(raw(), noRoom, target({ venueId: "v-hangaren", subVenue: "Store VEGA" }));
      expect(patch.subVenue).toBeNull();
    });

    it("never proposes a subVenue patch when venue resolution itself did not succeed this run — a transient miss must never erase a previously-known room", () => {
      const unresolvedVenue = { ...resolved, resolvedVenueId: null, resolvedSubVenue: null };
      const { patch } = buildSyncPatch(raw(), unresolvedVenue, target({ venueId: "v-hangaren", subVenue: "Store VEGA" }));
      expect(patch).not.toHaveProperty("subVenue");
    });

    it("omitting resolvedSubVenue entirely (pre-existing call sites that never had a room concept) never touches subVenue", () => {
      const { patch } = buildSyncPatch(raw(), resolved, target({ venueId: "v-hangaren", subVenue: "Store VEGA" }));
      expect(patch).not.toHaveProperty("subVenue");
    });
  });
});

function pendingDiscoveryTarget(overrides: Partial<DiscoveryQueueTarget> = {}): DiscoveryQueueTarget {
  return {
    status: "pending",
    predictedGenre: null,
    genreConfidence: "low",
    overriddenFields: [],
    overallConfidence: "low",
    missingFields: [],
    probableSubVenue: null,
    suspectedDuplicateOfEventId: null,
    venueResolvedDecision: null,
    venueResolvedHoldReason: null,
    holdReason: null,
    probableTicketUrl: null,
    probableOfficialEventUrl: null,
    ...overrides,
  };
}

describe("buildDiscoveryQueueClassificationPatch — RA-REFERENCE FILL (RA link integrity, 2026-10-17)", () => {
  const RA = "https://ra.co/events/2521204";
  const sameGenre = { genre: "psytrance", genreConfidence: "medium", decision: "review_queue" } as const;
  const settled = { predictedGenre: "psytrance" as const, genreConfidence: "medium" as const, overallConfidence: "medium" as const };

  it("fills an empty probableResidentAdvisorUrl from this run's adapter (e.g. HvadErPå offers.url)", () => {
    const patch = buildDiscoveryQueueClassificationPatch(
      { ...sameGenre, residentAdvisorUrl: RA },
      pendingDiscoveryTarget({ ...settled, probableResidentAdvisorUrl: null }),
    );
    expect(patch).toEqual({ probableResidentAdvisorUrl: RA });
    expect(patch).not.toHaveProperty("probableTicketUrl"); // a reference, never a ticket link
  });

  it("never replaces a stored value (may be admin-entered), never clears one", () => {
    expect(
      buildDiscoveryQueueClassificationPatch(
        { ...sameGenre, residentAdvisorUrl: RA },
        pendingDiscoveryTarget({ ...settled, probableResidentAdvisorUrl: "https://ra.co/events/1" }),
      ),
    ).toEqual({});
    expect(
      buildDiscoveryQueueClassificationPatch(
        { ...sameGenre, residentAdvisorUrl: null },
        pendingDiscoveryTarget({ ...settled, probableResidentAdvisorUrl: "https://ra.co/events/1" }),
      ),
    ).toEqual({});
  });

  it("respects an admin override even when the column is empty (admin deliberately cleared it)", () => {
    expect(
      buildDiscoveryQueueClassificationPatch(
        { ...sameGenre, residentAdvisorUrl: RA },
        pendingDiscoveryTarget({ ...settled, probableResidentAdvisorUrl: null, overriddenFields: ["probableResidentAdvisorUrl"] }),
      ),
    ).toEqual({});
  });

  it("call sites that pass no stored value (undefined) never fill", () => {
    expect(buildDiscoveryQueueClassificationPatch({ ...sameGenre, residentAdvisorUrl: RA }, pendingDiscoveryTarget(settled))).toEqual({});
  });
});

describe("buildSyncPatch — artists guessed from the title (2026-10-23)", () => {
  it("never rewrites an existing event's artists from title-guessed names", () => {
    const existing = target({ title: "Woesum (SE) + Europa (DE)", artists: ["Woesum (SE) + Europa (DE)"] });
    const { patch } = buildSyncPatch(
      raw({ sourceId: "src-kultunaut", title: "Woesum (SE) + Europa (DE)", artists: ["Woesum (SE)", "Europa (DE)"], artistsGuessedFromTitle: true }),
      { ...resolved, normalizedArtists: ["Woesum (SE)", "Europa (DE)"] },
      existing,
    );
    expect(patch).not.toHaveProperty("artists");
  });

  it("never writes a genre that came from Discogs via title-guessed names onto an existing event", () => {
    const { patch } = buildSyncPatch(
      raw({ sourceId: "src-kultunaut", artistsGuessedFromTitle: true }),
      { ...resolved, genre: "house", genreFromTitleGuessedArtists: true },
      target({ primaryGenre: "techno" }),
    );
    expect(patch).not.toHaveProperty("primaryGenre");
    expect(patch).not.toHaveProperty("subgenres");
  });

  it("still updates the genre from other evidence, e.g. the event's own text", () => {
    const { patch } = buildSyncPatch(raw({ sourceId: "src-kultunaut", artistsGuessedFromTitle: true }), { ...resolved, genre: "house" }, target({ primaryGenre: "techno" }));
    expect(patch.primaryGenre).toBe("house");
  });

  it("still updates artists from a source whose lineup is not guessed from the title", () => {
    const { patch } = buildSyncPatch(raw({ artists: ["Kander", "Ruby My Dear"] }), { ...resolved, normalizedArtists: ["Kander", "Ruby My Dear"] }, target());
    expect(patch.artists).toEqual(["Kander", "Ruby My Dear"]);
  });
});

describe("buildDiscoveryQueueClassificationPatch — DESCRIPTION FILL (2026-10-23)", () => {
  const fixture = (arrNr: string) =>
    parseKultunautDetailHtml(readFileSync(path.join(__dirname, "adapters", "__fixtures__", `kultunaut-detail-${arrNr}.html`), "utf-8"), arrNr);
  const NYX = fixture("20035096").description!;
  const AMAGER_BIO_BOILERPLATE = fixture("19456289").description!;
  const sameGenre = { genre: null, genreConfidence: "low", decision: "hold", holdReason: "no_genre_evidence" } as const;
  const settled = { holdReason: "no_genre_evidence" as const };

  it("fills an empty description from this run's adapter text, and nothing else", () => {
    expect(buildDiscoveryQueueClassificationPatch({ ...sameGenre, description: NYX }, pendingDiscoveryTarget({ ...settled, description: null }))).toEqual({
      description: NYX,
    });
    expect(buildDiscoveryQueueClassificationPatch({ ...sameGenre, description: NYX }, pendingDiscoveryTarget({ ...settled, description: "  " }))).toEqual({
      description: NYX,
    });
  });

  it("never overwrites an existing description", () => {
    expect(
      buildDiscoveryQueueClassificationPatch({ ...sameGenre, description: NYX }, pendingDiscoveryTarget({ ...settled, description: "Stored text" })),
    ).toEqual({});
  });

  it("never fills a description an admin edited or deliberately cleared", () => {
    for (const description of [null, "Admin's own text"]) {
      expect(
        buildDiscoveryQueueClassificationPatch(
          { ...sameGenre, description: NYX },
          pendingDiscoveryTarget({ ...settled, description, overriddenFields: ["description"] }),
        ),
      ).toEqual({});
    }
  });

  it("never stores the venue's practical boilerplate alone (Gloryhammer at Amager Bio)", () => {
    expect(
      buildDiscoveryQueueClassificationPatch({ ...sameGenre, description: AMAGER_BIO_BOILERPLATE }, pendingDiscoveryTarget({ ...settled, description: null })),
    ).toEqual({});
  });

  it("an empty fresh description, or a call site that passes no stored value, never fills", () => {
    expect(buildDiscoveryQueueClassificationPatch({ ...sameGenre, description: null }, pendingDiscoveryTarget({ ...settled, description: null }))).toEqual({});
    expect(buildDiscoveryQueueClassificationPatch({ ...sameGenre, description: NYX }, pendingDiscoveryTarget(settled))).toEqual({});
  });

  it("never touches genre, confidence or hold reason, and never fills a resolved (non-pending) row", () => {
    const patch = buildDiscoveryQueueClassificationPatch(
      { ...sameGenre, description: NYX },
      pendingDiscoveryTarget({ ...settled, predictedGenre: "techno", genreConfidence: "medium", overriddenFields: ["predictedGenre"], description: null }),
    );
    // An admin-chosen genre freezes the classification refresh entirely; the fill rides along with it.
    expect(patch).toEqual({});
    expect(
      buildDiscoveryQueueClassificationPatch({ ...sameGenre, description: NYX }, pendingDiscoveryTarget({ ...settled, status: "ignored", description: null })),
    ).toEqual({});
  });

  it("a filled description reaches the review-priority signals that read it", () => {
    const slayyyter = fixture("19768459").description!;
    const { description } = buildDiscoveryQueueClassificationPatch(
      { ...sameGenre, description: slayyyter },
      pendingDiscoveryTarget({ ...settled, description: null }),
    );
    const row = {
      id: "dq-x",
      probableTitle: "Slayyyter - wor$t girl in the world tour",
      probableStart: "2026-10-22T19:00:00+02:00",
      probableEnd: null,
      probableVenueName: "VEGA",
      sourceId: "src-kultunaut",
      detectedLineup: [],
      predictedGenre: null,
    };
    const ctx = { venues: [], sourceTrust: new Map(), now: new Date("2026-10-01T12:00:00+02:00") };
    expect(scoreReviewPriority({ ...row, description: null }, ctx).relevanceState).toBe("missing_genre_info");
    expect(scoreReviewPriority({ ...row, description: description ?? null }, ctx).relevanceState).toBe("uncertain_relevance");
  });
});

describe("genre QA (2026-10-17): no automatic change to an already-published genre", () => {
  it("a re-sync whose genre no longer resolves (artist-name keyword removed) leaves the published genre untouched", () => {
    // e-3699a789 (Culture Box, 5 Dec) is published as disco from "PAB DISCO".
    // After the fix the night resolves to no genre; sync only ever patches a
    // genre it actually resolved, so the editorial correction stays manual.
    const existing = target({ canonicalSourceId: "src-culture-box", primaryGenre: "disco" });
    const { patch } = buildSyncPatch(raw({ sourceId: "src-culture-box" }), { ...resolved, genre: null }, existing);
    expect(patch).not.toHaveProperty("primaryGenre");
    expect(patch).not.toHaveProperty("subgenres");
  });
});

describe("buildDiscoveryQueueClassificationPatch", () => {
  // Real production cases (verified against the live Preview database): both
  // rows sat unresolved (predicted_genre: null) across a prior sync because
  // src/db/sync.ts used to just `continue` on an already-pending duplicate,
  // discarding a freshly-resolved genre instead of ever persisting it.

  it("Sunday Psy: an existing pending item receives a newly-available predicted genre (deterministic 'psy' mapping)", () => {
    // Was queued with no genre evidence at all (predictedGenre null,
    // overallConfidence "low" — a "hold" outcome). A later sync resolves a
    // medium-confidence genre, so the decision is now "review_queue": both
    // genreConfidence AND overallConfidence move together.
    const patch = buildDiscoveryQueueClassificationPatch(
      { genre: "psytrance", genreConfidence: "medium", decision: "review_queue" },
      pendingDiscoveryTarget({ predictedGenre: null, overallConfidence: "low" }),
    );
    expect(patch).toEqual({ predictedGenre: "psytrance", genreConfidence: "medium", overallConfidence: "medium" });
  });

  it("Oliver Koletzki: an existing pending item receives a newly-available predicted genre (Discogs enrichment)", () => {
    const patch = buildDiscoveryQueueClassificationPatch(
      { genre: "tech-house", genreConfidence: "medium", decision: "review_queue" },
      pendingDiscoveryTarget({ predictedGenre: null, overallConfidence: "low" }),
    );
    expect(patch).toEqual({ predictedGenre: "tech-house", genreConfidence: "medium", overallConfidence: "medium" });
  });

  it("second identical sync is idempotent — no patch when the fresh genre already matches what's stored", () => {
    const patch = buildDiscoveryQueueClassificationPatch(
      { genre: "psytrance", genreConfidence: "medium", decision: "review_queue" },
      pendingDiscoveryTarget({ predictedGenre: "psytrance", genreConfidence: "medium", overallConfidence: "medium" }),
    );
    expect(patch).toEqual({});
  });

  describe("REGRESSION (KultuNaut's first live Production sync, 2026-09-05): an auto-publish-quality candidate from a discovery-only source (autoPublish:false) must keep overallConfidence 'high' on a re-sync, not silently downgrade to 'low'", () => {
    // Real bug found live: 'Elements - halloween Night 2026' and 'Teletech
    // Copenhagen' both inserted at overallConfidence "high" (db/sync.ts's own
    // insert-path ternary), then flipped to "low" on the immediate second
    // sync — this function's own decision->confidence rule predated
    // KultuNaut and only knew "review_queue"/"hold", because decision
    // "auto_publish" reaching an EXISTING pending row was believed
    // impossible for every source before KultuNaut.
    it("decision 'auto_publish' + sourceAutoPublishAllowed:false stays 'high' on a re-sync", () => {
      const patch = buildDiscoveryQueueClassificationPatch(
        { genre: "psytrance", genreConfidence: "high", decision: "auto_publish", sourceAutoPublishAllowed: false },
        pendingDiscoveryTarget({ predictedGenre: "psytrance", genreConfidence: "high", overallConfidence: "high" }),
      );
      expect(patch).toEqual({});
    });

    it("a first-ever patch onto a row that was somehow stored as 'medium'/'low' self-heals to 'high' once sourceAutoPublishAllowed:false + decision 'auto_publish' is known", () => {
      const patch = buildDiscoveryQueueClassificationPatch(
        { genre: "techno", genreConfidence: "high", decision: "auto_publish", sourceAutoPublishAllowed: false },
        pendingDiscoveryTarget({ predictedGenre: "techno", genreConfidence: "high", overallConfidence: "low" }),
      );
      expect(patch).toEqual({ overallConfidence: "high" });
    });

    it("sourceAutoPublishAllowed:true (every source before KultuNaut) with decision 'auto_publish' falls through to 'low' — this branch is structurally unreachable in production for those sources (they publish directly and never leave a pending row), but the rule itself must not be KultuNaut-hardcoded", () => {
      const patch = buildDiscoveryQueueClassificationPatch(
        { genre: "techno", genreConfidence: "high", decision: "auto_publish", sourceAutoPublishAllowed: true },
        pendingDiscoveryTarget({ predictedGenre: "techno", genreConfidence: "high", overallConfidence: "high" }),
      );
      expect(patch).toEqual({ overallConfidence: "low" });
    });

    it("omitting sourceAutoPublishAllowed (every pre-existing call site/test) is unaffected — those never pass decision 'auto_publish' in the first place", () => {
      const patch = buildDiscoveryQueueClassificationPatch(
        { genre: "psytrance", genreConfidence: "medium", decision: "review_queue" },
        pendingDiscoveryTarget({ predictedGenre: "psytrance", genreConfidence: "medium", overallConfidence: "medium" }),
      );
      expect(patch).toEqual({});
    });
  });

  it("a transient lookup failure (fresh genre unresolved) never clears a previously-resolved genre", () => {
    const patch = buildDiscoveryQueueClassificationPatch(
      { genre: null, genreConfidence: "low", decision: "hold" },
      pendingDiscoveryTarget({ predictedGenre: "psytrance", overallConfidence: "medium" }),
    );
    expect(patch).toEqual({});
  });

  it("never overwrites an admin's manual predictedGenre correction", () => {
    const patch = buildDiscoveryQueueClassificationPatch(
      { genre: "tech-house", genreConfidence: "medium", decision: "review_queue" },
      pendingDiscoveryTarget({ predictedGenre: "house", overriddenFields: ["predictedGenre"], overallConfidence: "low" }),
    );
    expect(patch).toEqual({});
  });

  it(
    "Discovery two-genre support (2026-10-06): also skips the entire classification refresh when only " +
      "predictedSecondaryGenre is overridden — protects an admin's primary/secondary genre pairing even when " +
      "they never touched the (still auto-classified) primary genre directly",
    () => {
      const patch = buildDiscoveryQueueClassificationPatch(
        { genre: "tech-house", genreConfidence: "medium", decision: "review_queue" },
        pendingDiscoveryTarget({ predictedGenre: "techno", overriddenFields: ["predictedSecondaryGenre"], overallConfidence: "low" }),
      );
      expect(patch).toEqual({});
    },
  );

  it("a manual edit to an unrelated field (e.g. probableTitle) does not block a genre refresh", () => {
    const patch = buildDiscoveryQueueClassificationPatch(
      { genre: "tech-house", genreConfidence: "medium", decision: "review_queue" },
      pendingDiscoveryTarget({ predictedGenre: null, overriddenFields: ["probableTitle"], overallConfidence: "low" }),
    );
    expect(patch).toEqual({ predictedGenre: "tech-house", genreConfidence: "medium", overallConfidence: "medium" });
  });

  it("never proposes a status change — the patch shape can only ever contain classification fields, so a medium-confidence suggestion keeps the item in review", () => {
    const patch = buildDiscoveryQueueClassificationPatch(
      { genre: "psytrance", genreConfidence: "medium", decision: "review_queue" },
      pendingDiscoveryTarget({ predictedGenre: null, overallConfidence: "low" }),
    );
    expect(Object.keys(patch).sort()).toEqual(["genreConfidence", "overallConfidence", "predictedGenre"]);
    expect(patch).not.toHaveProperty("status");
  });

  it("published rows are unaffected — a non-pending item never receives a patch even with a differing fresh genre", () => {
    const patch = buildDiscoveryQueueClassificationPatch(
      { genre: "tech-house", genreConfidence: "medium", decision: "review_queue" },
      pendingDiscoveryTarget({ status: "published", predictedGenre: null }),
    );
    expect(patch).toEqual({});
  });

  it("ignored and merged rows are equally frozen", () => {
    expect(
      buildDiscoveryQueueClassificationPatch(
        { genre: "tech-house", genreConfidence: "medium", decision: "review_queue" },
        pendingDiscoveryTarget({ status: "ignored" }),
      ),
    ).toEqual({});
    expect(
      buildDiscoveryQueueClassificationPatch(
        { genre: "tech-house", genreConfidence: "medium", decision: "review_queue" },
        pendingDiscoveryTarget({ status: "merged" }),
      ),
    ).toEqual({});
  });

  // ---- Regression coverage: Culture Box publishing diagnosis, Phase 2 Part A ----
  // Live Production bug: 6 src-culture-box discovery_queue rows had
  // genre_confidence "medium" (correctly resolved by a later Discogs pass)
  // sitting next to overall_confidence still stuck at "low" (from the
  // original insert, when genre was still unresolved). E.g. "Red Box: WHAT
  // HAPPENS" (2026-09-19): predictedGenre resolved to "electronic-other" at
  // medium confidence, but overallConfidence never moved off "low".

  it("bug repro: a stale 'low' overallConfidence recovers to 'medium' when a later sync resolves genre at medium confidence (Culture Box 'Red Box: WHAT HAPPENS' case)", () => {
    const staleRow = pendingDiscoveryTarget({ predictedGenre: null, overallConfidence: "low" });
    const patch = buildDiscoveryQueueClassificationPatch(
      { genre: "electronic-other", genreConfidence: "medium", decision: "review_queue" },
      staleRow,
    );
    expect(patch).toEqual({
      predictedGenre: "electronic-other",
      genreConfidence: "medium",
      overallConfidence: "medium",
    });
  });

  it("bug repro: still recovers when the row already had SOME genre guess (not just null) but the wrong overallConfidence", () => {
    // Guards against a narrower fix that only checked `predictedGenre === null`
    // instead of comparing overallConfidence directly.
    const staleRow = pendingDiscoveryTarget({ predictedGenre: "house", overallConfidence: "low" });
    const patch = buildDiscoveryQueueClassificationPatch(
      { genre: "tech-house", genreConfidence: "medium", decision: "review_queue" },
      staleRow,
    );
    expect(patch.overallConfidence).toBe("medium");
  });

  it("existing correct rows remain unchanged: overallConfidence is omitted from the patch when it already matches the fresh decision", () => {
    // The row was already correctly "medium" (review_queue) from a prior
    // sync; this sync just swaps which medium-confidence genre applies.
    // Only the genre fields should move — overallConfidence must NOT appear
    // in the patch (it's already right, so no write is proposed for it).
    const alreadyCorrectRow = pendingDiscoveryTarget({ predictedGenre: "techno", overallConfidence: "medium" });
    const patch = buildDiscoveryQueueClassificationPatch(
      { genre: "tech-house", genreConfidence: "medium", decision: "review_queue" },
      alreadyCorrectRow,
    );
    expect(patch).toEqual({ predictedGenre: "tech-house", genreConfidence: "medium" });
    expect(patch).not.toHaveProperty("overallConfidence");
  });

  it("existing correct rows remain unchanged: a 'hold' row with an already-correct 'low' overallConfidence gets no overallConfidence write even as its (still low-confidence) genre guess changes", () => {
    const alreadyCorrectRow = pendingDiscoveryTarget({ predictedGenre: "house", overallConfidence: "low" });
    // Note: genreConfidence "low" candidates never reach this function with a
    // non-null genre in production (see pipeline.ts), but the pure function
    // itself must still behave correctly if it did.
    const patch = buildDiscoveryQueueClassificationPatch(
      { genre: "techno", genreConfidence: "low", decision: "hold" },
      alreadyCorrectRow,
    );
    expect(patch).toEqual({ predictedGenre: "techno", genreConfidence: "low" });
    expect(patch).not.toHaveProperty("overallConfidence");
  });

  it("confidence-only self-heal (QA audit, 2026-08-29): a resync that keeps the same genre word but resolves a lower confidence still repatches genreConfidence", () => {
    // Real Production case: several Billetto rows were classified "house" via
    // a bare-keyword text fallback and stored at genre_confidence "high"
    // before that fallback was corrected to only ever produce "medium". The
    // genre word itself ("house") never changes on resync — only its
    // evidence tier should — so the old `fresh.genre !== existing.predictedGenre`
    // gate alone could never catch this; the stale "high" label persisted
    // indefinitely across every subsequent sync.
    const staleConfidenceRow = pendingDiscoveryTarget({ predictedGenre: "house", genreConfidence: "high", overallConfidence: "low" });
    const patch = buildDiscoveryQueueClassificationPatch(
      { genre: "house", genreConfidence: "medium", decision: "review_queue" },
      staleConfidenceRow,
    );
    expect(patch.genreConfidence).toBe("medium");
    expect(patch).not.toHaveProperty("predictedGenre");
  });

  it("confidence-only self-heal: no-op when the resolved confidence already matches (no spurious write)", () => {
    const alreadyCorrectRow = pendingDiscoveryTarget({ predictedGenre: "house", genreConfidence: "medium", overallConfidence: "medium" });
    const patch = buildDiscoveryQueueClassificationPatch(
      { genre: "house", genreConfidence: "medium", decision: "review_queue" },
      alreadyCorrectRow,
    );
    expect(patch).not.toHaveProperty("genreConfidence");
    expect(patch).not.toHaveProperty("predictedGenre");
  });

  it("no candidate can ever move to ACTUALLY being published solely because of this fix — the patch never contains a status/published field, regardless of decision or sourceAutoPublishAllowed", () => {
    // UPDATED (KultuNaut first-sync bug fix, 2026-09-05): this test used to
    // also assert overallConfidence could never become "high" for a
    // decision:"auto_publish" candidate — that assumption was WRONG (see
    // buildDiscoveryQueueClassificationPatch's own doc comment for the real
    // regression it caused) and has been corrected: "high" is now the
    // correct output for a discovery-only source's auto-publish-quality
    // candidate. What remains permanently true, and is what this test now
    // actually guards, is the one real safety invariant: this function's
    // return shape can NEVER include a status/published key — recomputing
    // overallConfidence's LABEL is never the same thing as actually
    // publishing anything (that write path is entirely separate, gated by
    // db/sync.ts's own `if` branch, never reachable from here).
    const row = pendingDiscoveryTarget({ predictedGenre: null, overallConfidence: "low" });
    const blockedPatch = buildDiscoveryQueueClassificationPatch(
      { genre: "techno", genreConfidence: "high", decision: "auto_publish", sourceAutoPublishAllowed: false },
      row,
    );
    expect(blockedPatch.overallConfidence).toBe("high"); // correct now — see comment above
    expect(blockedPatch).not.toHaveProperty("status");
    expect(blockedPatch).not.toHaveProperty("published");
    expect(Object.keys(blockedPatch).every((k) => ["predictedGenre", "genreConfidence", "overallConfidence"].includes(k))).toBe(true);

    const allowedPatch = buildDiscoveryQueueClassificationPatch(
      { genre: "techno", genreConfidence: "high", decision: "auto_publish", sourceAutoPublishAllowed: true },
      row, // row.overallConfidence is already "low" — recompute agrees, so the patch omits the field (idempotent no-op), never "high"
    );
    expect(allowedPatch.overallConfidence).not.toBe("high");
    expect(allowedPatch).not.toHaveProperty("status");
    expect(allowedPatch).not.toHaveProperty("published");
  });

  // ---- Regression coverage: closing the remaining stale overallConfidence
  // gap (Culture Box publishing diagnosis, follow-up fix). Part A only
  // recomputed overallConfidence as a side effect of predictedGenre also
  // changing on that same sync — a row whose genre was already correct
  // BEFORE Part A shipped (so genre never changes again on a later sync)
  // stayed stuck at its stale overallConfidence forever. These 4 real live
  // Culture Box rows (e.g. "Red Box: WHAT HAPPENS") had exactly this shape:
  // genre_confidence "medium", overall_confidence stuck at "low".

  it("recovers a stale overallConfidence on a plain re-sync even when predictedGenre is UNCHANGED", () => {
    const staleRow = pendingDiscoveryTarget({ predictedGenre: "electronic-other", genreConfidence: "medium", overallConfidence: "low" });
    const patch = buildDiscoveryQueueClassificationPatch(
      { genre: "electronic-other", genreConfidence: "medium", decision: "review_queue" },
      staleRow,
    );
    expect(patch).toEqual({ overallConfidence: "medium" });
    expect(patch).not.toHaveProperty("predictedGenre");
    expect(patch).not.toHaveProperty("genreConfidence");
  });

  it("does not change genre when only overallConfidence needed correcting — genre patch logic is untouched", () => {
    // Same scenario as above, phrased the other way: the genre-patch
    // condition (`fresh.genre !== existing.predictedGenre`) is false here,
    // so predictedGenre/genreConfidence must never appear in the patch,
    // regardless of what overallConfidence does.
    const staleRow = pendingDiscoveryTarget({ predictedGenre: "techno", genreConfidence: "medium", overallConfidence: "low" });
    const patch = buildDiscoveryQueueClassificationPatch(
      { genre: "techno", genreConfidence: "medium", decision: "review_queue" },
      staleRow,
    );
    expect(Object.keys(patch)).toEqual(["overallConfidence"]);
  });

  it("a transient lookup failure this run still freezes the ENTIRE row, overallConfidence included — not just predictedGenre", () => {
    // Guards the exact regression this fix could have introduced: without
    // the `!fresh.genre` short-circuit staying a full early return, a
    // failed lookup (fresh.genre null) would compute freshOverallConfidence
    // from decision "hold" -> "low" and silently downgrade an
    // already-correct medium/medium row on a transient blip.
    const healthyRow = pendingDiscoveryTarget({ predictedGenre: "techno", overallConfidence: "medium" });
    const patch = buildDiscoveryQueueClassificationPatch({ genre: null, genreConfidence: "low", decision: "hold" }, healthyRow);
    expect(patch).toEqual({});
  });

  it("still a no-op when both predictedGenre and overallConfidence already correctly match — fully idempotent", () => {
    const correctRow = pendingDiscoveryTarget({ predictedGenre: "techno", genreConfidence: "medium", overallConfidence: "medium" });
    const patch = buildDiscoveryQueueClassificationPatch(
      { genre: "techno", genreConfidence: "medium", decision: "review_queue" },
      correctRow,
    );
    expect(patch).toEqual({});
  });

  it("an admin's manual predictedGenre override still freezes overallConfidence too — the override guard applies to the whole row, not just the genre fields", () => {
    const overriddenRow = pendingDiscoveryTarget({
      predictedGenre: "house",
      overriddenFields: ["predictedGenre"],
      overallConfidence: "low",
    });
    const patch = buildDiscoveryQueueClassificationPatch(
      { genre: "techno", genreConfidence: "medium", decision: "review_queue" },
      overriddenRow,
    );
    expect(patch).toEqual({});
  });

  // ---- Regression coverage: stale discovery-queue self-healing (2026-08-25) ----
  // Real Production case: src-billetto's "ETNICA 30 Years — Origin Of
  // Trance" was queued with missingFields including "venue (unresolved
  // against registry)" for "Pumpehuset" — a venue that in fact resolves
  // cleanly, and whose same event is already published via Pumpehuset's own
  // first-party adapter (medium-confidence dedup match, confirmed live). The
  // stored row never updated because missingFields/suspectedDuplicateOfEventId
  // were only ever written once, at insert time.

  it("ETNICA-style case: venue resolves and a medium-confidence canonical duplicate is found — missingFields loses the unresolved entry, suspectedDuplicateOfEventId is filled in, status/overallConfidence untouched by this alone", () => {
    const staleRow = pendingDiscoveryTarget({
      predictedGenre: "psytrance",
      overallConfidence: "medium",
      missingFields: ["venue (unresolved against registry)"],
      suspectedDuplicateOfEventId: null,
    });
    const patch = buildDiscoveryQueueClassificationPatch(
      {
        genre: "psytrance",
        genreConfidence: "high",
        decision: "review_queue",
        resolvedVenueId: "v-pumpehuset",
        duplicateOfEventId: "e-ea497ba4",
        duplicateConfidence: "medium",
      },
      staleRow,
    );
    expect(patch.missingFields).toEqual([]);
    expect(patch.suspectedDuplicateOfEventId).toBe("e-ea497ba4");
    expect(patch).not.toHaveProperty("status");
  });

  it("unresolved venue remains unresolved — no missingFields patch when the fresh run still can't resolve it", () => {
    const row = pendingDiscoveryTarget({
      missingFields: ["venue (unresolved against registry)"],
    });
    const patch = buildDiscoveryQueueClassificationPatch(
      { genre: "electro", genreConfidence: "high", decision: "review_queue", resolvedVenueId: null },
      row,
    );
    expect(patch).not.toHaveProperty("missingFields");
  });

  it("a transient venue-resolution miss this run never re-adds or otherwise touches missingFields on an already-clean row", () => {
    const cleanRow = pendingDiscoveryTarget({ missingFields: [] });
    const patch = buildDiscoveryQueueClassificationPatch(
      { genre: "techno", genreConfidence: "high", decision: "review_queue", resolvedVenueId: null },
      cleanRow,
    );
    expect(patch).not.toHaveProperty("missingFields");
  });

  it("weak/ambiguous (low-confidence) dedup never populates suspectedDuplicateOfEventId — only a medium-confidence match does", () => {
    const row = pendingDiscoveryTarget({ suspectedDuplicateOfEventId: null });
    const patch = buildDiscoveryQueueClassificationPatch(
      { genre: "house", genreConfidence: "medium", decision: "review_queue", duplicateOfEventId: "e-someid", duplicateConfidence: "low" },
      row,
    );
    expect(patch).not.toHaveProperty("suspectedDuplicateOfEventId");
  });

  it("no dedup match this run never populates suspectedDuplicateOfEventId", () => {
    const row = pendingDiscoveryTarget({ suspectedDuplicateOfEventId: null });
    const patch = buildDiscoveryQueueClassificationPatch(
      { genre: "house", genreConfidence: "medium", decision: "review_queue", duplicateOfEventId: null, duplicateConfidence: "none" },
      row,
    );
    expect(patch).not.toHaveProperty("suspectedDuplicateOfEventId");
  });

  it("a high-confidence duplicate never reaches this function in production (src/db/sync.ts's `if (match)` branch intercepts it first), and even if it did, this function would not surface it as a suspicion here", () => {
    const row = pendingDiscoveryTarget({ suspectedDuplicateOfEventId: null });
    const patch = buildDiscoveryQueueClassificationPatch(
      { genre: "house", genreConfidence: "high", decision: "review_queue", duplicateOfEventId: "e-someid", duplicateConfidence: "high" },
      row,
    );
    expect(patch).not.toHaveProperty("suspectedDuplicateOfEventId");
  });

  it("never overwrites or clears an already-suspected duplicate, even when a fresh run finds a different one", () => {
    const row = pendingDiscoveryTarget({ suspectedDuplicateOfEventId: "e-original" });
    const patch = buildDiscoveryQueueClassificationPatch(
      { genre: "house", genreConfidence: "medium", decision: "review_queue", duplicateOfEventId: "e-different", duplicateConfidence: "medium" },
      row,
    );
    expect(patch).not.toHaveProperty("suspectedDuplicateOfEventId");
  });

  it("manual override/edit is not overwritten: an admin who has already hand-corrected the venue (probableVenueName in overriddenFields) keeps their missingFields exactly as they left it, even once the venue would otherwise resolve", () => {
    const adminEditedRow = pendingDiscoveryTarget({
      overriddenFields: ["probableVenueName"],
      missingFields: ["venue (unresolved against registry)"],
    });
    const patch = buildDiscoveryQueueClassificationPatch(
      { genre: "techno", genreConfidence: "high", decision: "review_queue", resolvedVenueId: "v-pumpehuset" },
      adminEditedRow,
    );
    expect(patch).not.toHaveProperty("missingFields");
  });

  it("a manual edit to an unrelated field (e.g. probableTitle) does not block the venue-resolution self-heal", () => {
    const row = pendingDiscoveryTarget({
      overriddenFields: ["probableTitle"],
      missingFields: ["venue (unresolved against registry)"],
    });
    const patch = buildDiscoveryQueueClassificationPatch(
      { genre: "techno", genreConfidence: "high", decision: "review_queue", resolvedVenueId: "v-pumpehuset" },
      row,
    );
    expect(patch.missingFields).toEqual([]);
  });

  it("every pre-existing call site (genre-only fresh classification, no venue/dedup fields given) behaves exactly as before — omitting the new optional fields never touches missingFields or suspectedDuplicateOfEventId", () => {
    const row = pendingDiscoveryTarget({
      missingFields: ["venue (unresolved against registry)"],
      suspectedDuplicateOfEventId: null,
    });
    const patch = buildDiscoveryQueueClassificationPatch(
      { genre: "psytrance", genreConfidence: "medium", decision: "review_queue" },
      row,
    );
    expect(patch).not.toHaveProperty("missingFields");
    expect(patch).not.toHaveProperty("suspectedDuplicateOfEventId");
  });

  it("a genuinely auto-publish-quality candidate from a discovery-only source, with venue/dedup fields also present, still never gets a status/published field — only overallConfidence's label reflects the auto-publish-quality evidence (KultuNaut first-sync bug fix, 2026-09-05 — see the REGRESSION block above for the full story)", () => {
    const row = pendingDiscoveryTarget({ predictedGenre: null, overallConfidence: "low" });
    const patch = buildDiscoveryQueueClassificationPatch(
      {
        genre: "techno",
        genreConfidence: "high",
        decision: "auto_publish",
        sourceAutoPublishAllowed: false,
        resolvedVenueId: "v-hangaren",
        duplicateOfEventId: null,
        duplicateConfidence: "none",
      },
      row,
    );
    expect(patch).not.toHaveProperty("status");
    expect(patch).not.toHaveProperty("published");
    expect(patch.overallConfidence).toBe("high");
  });

  describe("AUTHORITATIVE NULL vs UNRELIABLE NULL (generalized discovery-queue genre self-heal, 2026-09-06 — not KultuNaut-specific: every source reaches this same check)", () => {
    it("existing genre + authoritative same genre: still refreshes overallConfidence/other fields normally, exactly like any non-null-genre re-sync", () => {
      const row = pendingDiscoveryTarget({ predictedGenre: "house", genreConfidence: "medium", overallConfidence: "low" });
      const patch = buildDiscoveryQueueClassificationPatch(
        { genre: "house", genreConfidence: "medium", decision: "review_queue", holdReason: null },
        row,
      );
      expect(patch).toEqual({ overallConfidence: "medium" });
    });

    it("existing genre + authoritative different genre: updates normally", () => {
      const row = pendingDiscoveryTarget({ predictedGenre: "house", genreConfidence: "medium", overallConfidence: "medium" });
      const patch = buildDiscoveryQueueClassificationPatch(
        { genre: "techno", genreConfidence: "medium", decision: "review_queue", holdReason: null },
        row,
      );
      expect(patch).toEqual({ predictedGenre: "techno", genreConfidence: "medium" });
    });

    it("existing genre + authoritative null (holdReason 'no_genre_evidence'): the stale genre is cleared", () => {
      const row = pendingDiscoveryTarget({ predictedGenre: "disco", genreConfidence: "high", overallConfidence: "high" });
      const patch = buildDiscoveryQueueClassificationPatch(
        { genre: null, genreConfidence: "low", decision: "hold", holdReason: "no_genre_evidence" },
        row,
      );
      expect(patch.predictedGenre).toBeNull();
      expect(patch.genreConfidence).toBe("low");
    });

    it("authoritative null also recomputes overallConfidence and the venue-resolved counterfactual — no contradictory leftover state (Section 5: predictedGenre null must never sit next to a stale auto-publish/review counterfactual)", () => {
      const row = pendingDiscoveryTarget({
        predictedGenre: "disco",
        genreConfidence: "high",
        overallConfidence: "high",
        venueResolvedDecision: "auto_publish",
        venueResolvedHoldReason: null,
      });
      const patch = buildDiscoveryQueueClassificationPatch(
        {
          genre: null,
          genreConfidence: "low",
          decision: "hold",
          holdReason: "no_genre_evidence",
          venueResolvedDecision: "hold",
          venueResolvedHoldReason: "no_genre_evidence",
        },
        row,
      );
      expect(patch).toEqual({
        predictedGenre: null,
        genreConfidence: "low",
        overallConfidence: "low",
        venueResolvedDecision: "hold",
        venueResolvedHoldReason: "no_genre_evidence",
        holdReason: "no_genre_evidence",
      });
    });

    it("null -> valid genre: classification is added normally regardless of holdReason (genre itself is non-null, so the authority check never even applies)", () => {
      const row = pendingDiscoveryTarget({ predictedGenre: null, overallConfidence: "low" });
      const patch = buildDiscoveryQueueClassificationPatch(
        { genre: "psytrance", genreConfidence: "medium", decision: "review_queue", holdReason: null },
        row,
      );
      expect(patch).toEqual({ predictedGenre: "psytrance", genreConfidence: "medium", overallConfidence: "medium" });
    });

    it("detail-fetch/parse failure producing no genre (holdReason 'incomplete_data'): the existing genre is preserved, exactly like the pre-fix behavior", () => {
      const row = pendingDiscoveryTarget({ predictedGenre: "disco", genreConfidence: "high", overallConfidence: "high" });
      const patch = buildDiscoveryQueueClassificationPatch(
        { genre: null, genreConfidence: "low", decision: "hold", holdReason: "incomplete_data" },
        row,
      );
      expect(patch).toEqual({});
    });

    it("holdReason omitted entirely (every pre-existing call site) behaves exactly like 'incomplete_data' — still frozen, never treated as authoritative by accident", () => {
      const row = pendingDiscoveryTarget({ predictedGenre: "disco", genreConfidence: "high", overallConfidence: "high" });
      const patch = buildDiscoveryQueueClassificationPatch({ genre: null, genreConfidence: "low", decision: "hold" }, row);
      expect(patch).toEqual({});
    });

    it("holdReason 'low_confidence' alongside a null genre stays frozen — a confidence gap is never itself authoritative", () => {
      const row = pendingDiscoveryTarget({ predictedGenre: "disco", genreConfidence: "high", overallConfidence: "high" });
      expect(
        buildDiscoveryQueueClassificationPatch({ genre: null, genreConfidence: "low", decision: "hold", holdReason: "low_confidence" }, row),
      ).toEqual({});
    });

    it("holdReason 'negative_relevance' alongside a null genre IS authoritative and clears a stale genre — full evidence text was evaluated and found an explicit non-electronic signal, a stronger conclusion than mere absence of signal (no_genre_evidence); the codebase already trusts this same holdReason enough to unpublish a LIVE published event (decidePublishedEventSyncAction), so freezing a merely-pending row's stale genre under it would be inconsistent", () => {
      const row = pendingDiscoveryTarget({ predictedGenre: "house", genreConfidence: "high", overallConfidence: "high" });
      const patch = buildDiscoveryQueueClassificationPatch(
        { genre: null, genreConfidence: "low", decision: "hold", holdReason: "negative_relevance" },
        row,
      );
      expect(patch).toEqual({ predictedGenre: null, genreConfidence: "low", overallConfidence: "low", holdReason: "negative_relevance" });
    });

    it("negative_relevance self-heal also recomputes the venue-resolved counterfactual consistently, exactly like no_genre_evidence — no leftover auto_publish/review counterfactual based on the cleared genre", () => {
      const row = pendingDiscoveryTarget({
        predictedGenre: "techno",
        genreConfidence: "high",
        overallConfidence: "high",
        venueResolvedDecision: "auto_publish",
        venueResolvedHoldReason: null,
      });
      const patch = buildDiscoveryQueueClassificationPatch(
        {
          genre: null,
          genreConfidence: "low",
          decision: "hold",
          holdReason: "negative_relevance",
          venueResolvedDecision: "hold",
          venueResolvedHoldReason: "negative_relevance",
        },
        row,
      );
      expect(patch).toEqual({
        predictedGenre: null,
        genreConfidence: "low",
        overallConfidence: "low",
        venueResolvedDecision: "hold",
        venueResolvedHoldReason: "negative_relevance",
        holdReason: "negative_relevance",
      });
    });

    it("holdReason 'source_cancelled' (source-driven cancellation safety, 2026-09-07) alongside a null genre IS ALSO authoritative — cancellation is orthogonal to genre resolution, so a candidate can self-heal into/out of this state whether or not its genre ever resolved", () => {
      const row = pendingDiscoveryTarget({ predictedGenre: null, genreConfidence: "low", overallConfidence: "low" });
      const patch = buildDiscoveryQueueClassificationPatch(
        { genre: null, genreConfidence: "low", decision: "hold", holdReason: "source_cancelled" },
        row,
      );
      expect(patch).toEqual({ holdReason: "source_cancelled" });
    });

    it("'source_cancelled' clears once a later sync both stops reporting the signal AND reaches a fresh authoritative classification (here: genre resolves)", () => {
      const row = pendingDiscoveryTarget({ holdReason: "source_cancelled", overallConfidence: "low" });
      const patch = buildDiscoveryQueueClassificationPatch(
        { genre: "techno", genreConfidence: "high", decision: "review_queue", holdReason: null },
        row,
      );
      expect(patch).toEqual({ predictedGenre: "techno", genreConfidence: "high", overallConfidence: "medium", holdReason: null });
    });

    it("Silent Disco Fest-shaped case: a row previously stored as disco/high self-heals to no genre once the source authoritatively reports none (real reference case — see pipeline.ts's HoldReason doc comment)", () => {
      const silentDiscoFestRow = pendingDiscoveryTarget({
        predictedGenre: "disco",
        genreConfidence: "high",
        overallConfidence: "low", // venue-blocked in real Production (Folkehuset Absalon unresolved)
        missingFields: ["venue (unresolved against registry)"],
      });
      const patch = buildDiscoveryQueueClassificationPatch(
        { genre: null, genreConfidence: "low", decision: "hold", holdReason: "no_genre_evidence" },
        silentDiscoFestRow,
      );
      expect(patch.predictedGenre).toBeNull();
      expect(patch.genreConfidence).toBe("low");
      // Venue resolution is a separate, orthogonal blocker — this row stays
      // venue-blocked (missingFields untouched: fresh.resolvedVenueId isn't
      // set in this fresh classification) even though its genre self-heals.
      expect(patch).not.toHaveProperty("missingFields");
    });

    it("a genuine disco event (authoritative, non-null 'disco' genre) is unaffected by the authoritative-null logic and remains disco", () => {
      const row = pendingDiscoveryTarget({ predictedGenre: "disco", genreConfidence: "medium", overallConfidence: "medium" });
      const patch = buildDiscoveryQueueClassificationPatch(
        { genre: "disco", genreConfidence: "high", decision: "review_queue", holdReason: null },
        row,
      );
      expect(patch).toEqual({ genreConfidence: "high" });
    });

    it("nothing to clear: an already-null predictedGenre with an authoritative null classification proposes no genre-field change (idempotent)", () => {
      const row = pendingDiscoveryTarget({ predictedGenre: null, genreConfidence: "low", overallConfidence: "low" });
      const patch = buildDiscoveryQueueClassificationPatch(
        { genre: null, genreConfidence: "low", decision: "hold", holdReason: "no_genre_evidence" },
        row,
      );
      expect(patch).not.toHaveProperty("predictedGenre");
      expect(patch).not.toHaveProperty("genreConfidence");
    });

    it("this is a generalized fix, not KultuNaut-specific: the same authoritative-null clearing behavior applies with no source identity anywhere in these inputs", () => {
      // buildDiscoveryQueueClassificationPatch never receives a sourceId at
      // all — proving structurally that this logic cannot be source-keyed.
      const row = pendingDiscoveryTarget({ predictedGenre: "house", genreConfidence: "high", overallConfidence: "high" });
      const patch = buildDiscoveryQueueClassificationPatch(
        { genre: null, genreConfidence: "low", decision: "hold", holdReason: "no_genre_evidence" },
        row,
      );
      expect(patch.predictedGenre).toBeNull();
    });
  });

  describe("probableSubVenue self-heal (generalized sub-venue model, 2026-09-06)", () => {
    it("sets probableSubVenue when this run's venue resolution succeeded and found a room", () => {
      const row = pendingDiscoveryTarget({ probableSubVenue: null });
      const patch = buildDiscoveryQueueClassificationPatch(
        { genre: "techno", genreConfidence: "high", decision: "review_queue", holdReason: null, resolvedVenueId: "v-vega", resolvedSubVenue: "Store VEGA" },
        row,
      );
      expect(patch.probableSubVenue).toBe("Store VEGA");
    });

    it("clears a stale probableSubVenue back to null once resolution succeeds and says there isn't one — bidirectional, unlike missingFields' one-way self-heal", () => {
      const row = pendingDiscoveryTarget({ probableSubVenue: "Store VEGA" });
      const patch = buildDiscoveryQueueClassificationPatch(
        { genre: "techno", genreConfidence: "high", decision: "review_queue", holdReason: null, resolvedVenueId: "v-vega", resolvedSubVenue: null },
        row,
      );
      expect(patch.probableSubVenue).toBeNull();
    });

    it("never touches probableSubVenue when venue resolution did not succeed this run — a transient miss must never erase a previously-known room", () => {
      const row = pendingDiscoveryTarget({ probableSubVenue: "Store VEGA" });
      const patch = buildDiscoveryQueueClassificationPatch(
        { genre: "techno", genreConfidence: "high", decision: "review_queue", holdReason: null, resolvedVenueId: null, resolvedSubVenue: null },
        row,
      );
      expect(patch).not.toHaveProperty("probableSubVenue");
    });

    it("an admin-overridden probableVenueName blocks the room self-heal too, same guard as the missingFields self-heal", () => {
      const row = pendingDiscoveryTarget({ probableSubVenue: null, overriddenFields: ["probableVenueName"] });
      const patch = buildDiscoveryQueueClassificationPatch(
        { genre: "techno", genreConfidence: "high", decision: "review_queue", holdReason: null, resolvedVenueId: "v-vega", resolvedSubVenue: "Store VEGA" },
        row,
      );
      expect(patch).not.toHaveProperty("probableSubVenue");
    });

    it("omitting resolvedSubVenue entirely (pre-existing call sites) never touches probableSubVenue", () => {
      const row = pendingDiscoveryTarget({ probableSubVenue: "Store VEGA" });
      const patch = buildDiscoveryQueueClassificationPatch(
        { genre: "techno", genreConfidence: "high", decision: "review_queue", holdReason: null, resolvedVenueId: "v-vega" },
        row,
      );
      expect(patch).not.toHaveProperty("probableSubVenue");
    });
  });

  describe("TICKET-URL SELF-HEAL (KultuNaut link-role integrity fix, 2026-09-08): a stale same-host ticket URL a pre-fix adapter run wrote must clear on the next sync, since a code-only fix can never touch a row already sitting in discovery_queue", () => {
    // Real Production case, confirmed live post-merge (two full syncs of the
    // fixed adapter): dq-68a3bb93 ("The Prodigy") kept
    // probableTicketUrl "https://www.kultunaut.dk/perl/billet/type-nynaut?ArrNr=19834743"
    // across both post-fix syncs — the adapter fix alone (isSameHost) only
    // stops a NEW bad value from being written; it does nothing for a value
    // already stored from before the fix shipped.

    it("clears a stale same-host ticket URL once this run's fresh extraction (from the same page) authoritatively finds none", () => {
      const row = pendingDiscoveryTarget({
        predictedGenre: null,
        overallConfidence: "low",
        holdReason: "no_genre_evidence",
        probableTicketUrl: "https://www.kultunaut.dk/perl/billet/type-nynaut?ArrNr=19834743",
      });
      const patch = buildDiscoveryQueueClassificationPatch(
        { genre: null, genreConfidence: "low", decision: "hold", holdReason: "no_genre_evidence", ticketUrl: null },
        row,
      );
      expect(patch.probableTicketUrl).toBeNull();
    });

    it("idempotent — no patch proposed when the stored value is already null", () => {
      const row = pendingDiscoveryTarget({
        holdReason: "no_genre_evidence",
        probableTicketUrl: null,
      });
      const patch = buildDiscoveryQueueClassificationPatch(
        { genre: null, genreConfidence: "low", decision: "hold", holdReason: "no_genre_evidence", ticketUrl: null },
        row,
      );
      expect(patch).not.toHaveProperty("probableTicketUrl");
    });

    it("one-directional like the missingFields self-heal — a genuine fresh ticket URL never overwrites what's already stored (out of scope for this self-heal; a real URL change is a separate concern)", () => {
      const row = pendingDiscoveryTarget({
        holdReason: "no_genre_evidence",
        probableTicketUrl: "https://billetto.dk/e/some-real-ticket-link",
      });
      const patch = buildDiscoveryQueueClassificationPatch(
        {
          genre: null,
          genreConfidence: "low",
          decision: "hold",
          holdReason: "no_genre_evidence",
          ticketUrl: "https://billetto.dk/e/a-different-real-ticket-link",
        },
        row,
      );
      expect(patch).not.toHaveProperty("probableTicketUrl");
    });

    it("never clears an admin's manual ticket-URL edit, same overriddenFields guard as every other self-heal field", () => {
      const row = pendingDiscoveryTarget({
        holdReason: "no_genre_evidence",
        probableTicketUrl: "https://www.kultunaut.dk/perl/billet/type-nynaut?ArrNr=19834743",
        overriddenFields: ["probableTicketUrl"],
      });
      const patch = buildDiscoveryQueueClassificationPatch(
        { genre: null, genreConfidence: "low", decision: "hold", holdReason: "no_genre_evidence", ticketUrl: null },
        row,
      );
      expect(patch).not.toHaveProperty("probableTicketUrl");
    });

    it("omitting ticketUrl entirely (every pre-existing call site/test) never touches probableTicketUrl", () => {
      const row = pendingDiscoveryTarget({
        holdReason: "no_genre_evidence",
        probableTicketUrl: "https://www.kultunaut.dk/perl/billet/type-nynaut?ArrNr=19834743",
      });
      const patch = buildDiscoveryQueueClassificationPatch(
        { genre: null, genreConfidence: "low", decision: "hold", holdReason: "no_genre_evidence" },
        row,
      );
      expect(patch).not.toHaveProperty("probableTicketUrl");
    });
  });
});

describe("summarizeWriteErrors", () => {
  it("is ok with no error message when nothing failed", () => {
    expect(summarizeWriteErrors([], 9)).toEqual({ outcome: "ok", lastErrorMessage: null });
  });

  it("degrades to partial_failure and surfaces a count + detail when any candidate failed to write", () => {
    const result = summarizeWriteErrors(["Kander: duplicate key value violates unique constraint"], 9);
    expect(result.outcome).toBe("partial_failure");
    expect(result.lastErrorMessage).toContain("1/9");
    expect(result.lastErrorMessage).toContain("duplicate key value violates unique constraint");
  });

  it("reports the full failure count against the total candidates found, not just the failed ones", () => {
    const result = summarizeWriteErrors(["A: boom", "B: boom"], 9);
    expect(result.lastErrorMessage).toContain("2/9");
  });
});

describe("decideSyncLeaseAcquisition", () => {
  const now = new Date("2026-08-19T12:00:00Z");

  it("grants when no lease row exists for this source", () => {
    expect(decideSyncLeaseAcquisition(null, now)).toBe(true);
  });

  it("denies when an existing lease has not yet expired", () => {
    const stillValid = { lockToken: "held-by-someone-else", expiresAt: new Date("2026-08-19T12:04:59Z") };
    expect(decideSyncLeaseAcquisition(stillValid, now)).toBe(false);
  });

  it("grants once an existing lease's expiry has passed — the mechanism that guarantees no permanent lock survives a crashed sync", () => {
    const expired = { lockToken: "abandoned-by-a-crashed-request", expiresAt: new Date("2026-08-19T11:59:00Z") };
    expect(decideSyncLeaseAcquisition(expired, now)).toBe(true);
  });

  it("grants exactly at the expiry instant (matches the real SQL's <= boundary)", () => {
    const expiringNow = { lockToken: "expiring-right-now", expiresAt: now };
    expect(decideSyncLeaseAcquisition(expiringNow, now)).toBe(true);
  });
});

describe("decidePublishedEventSyncAction (data-quality Workstream A follow-up — existing published events that now resolve to HOLD)", () => {
  it("published + AUTO -> remains published (no_change)", () => {
    expect(
      decidePublishedEventSyncAction({ published: true, manualOverride: false }, { decision: "auto_publish", holdReason: null }),
    ).toBe("no_change");
  });

  it("published + REVIEW -> remains published (no_change) — ambiguity alone must never automatically remove an already-live event", () => {
    expect(
      decidePublishedEventSyncAction({ published: true, manualOverride: false }, { decision: "review_queue", holdReason: null }),
    ).toBe("no_change");
  });

  it("published + HOLD (negative_relevance) -> unpublished — the one HOLD reason that represents genuine, complete-data evidence the event fails inclusion", () => {
    expect(
      decidePublishedEventSyncAction(
        { published: true, manualOverride: false },
        { decision: "hold", holdReason: "negative_relevance" },
      ),
    ).toBe("unpublish");
  });

  it("published + HOLD + manualOverride -> remains published — manual override always wins over an automated sync", () => {
    expect(
      decidePublishedEventSyncAction(
        { published: true, manualOverride: true },
        { decision: "hold", holdReason: "negative_relevance" },
      ),
    ).toBe("no_change");
  });

  it("already-unpublished + HOLD -> unchanged (idempotent no-op, nothing to protect)", () => {
    expect(
      decidePublishedEventSyncAction(
        { published: false, manualOverride: false },
        { decision: "hold", holdReason: "negative_relevance" },
      ),
    ).toBe("no_change");
  });

  it("admin-unpublished + AUTO -> stays unpublished (admin unpublish/cancellation safety, 2026-09-06) — a fresh 'auto_publish' quality-gate verdict for an admin-unpublished event (e.g. the source later stops saying 'cancelled') must never flip it back live on its own; !current.published short-circuits before manualOverride/holdReason are even consulted, exactly as for any other already-unpublished event", () => {
    expect(
      decidePublishedEventSyncAction({ published: false, manualOverride: true }, { decision: "auto_publish", holdReason: null }),
    ).toBe("no_change");
  });

  it("source failure / incomplete candidate -> no unpublish (HOLD via 'incomplete_data', e.g. a per-event detail-page fetch that failed just this cycle, must never be read as evidence the event fails inclusion)", () => {
    expect(
      decidePublishedEventSyncAction({ published: true, manualOverride: false }, { decision: "hold", holdReason: "incomplete_data" }),
    ).toBe("no_change");
  });

  it("HOLD via 'low_confidence' also never unpublishes — a confidence gap is not a relevance judgment", () => {
    expect(
      decidePublishedEventSyncAction({ published: true, manualOverride: false }, { decision: "hold", holdReason: "low_confidence" }),
    ).toBe("no_change");
  });

  it("is idempotent: running the same fresh 'hold'/negative_relevance decision against an already-unpublished event (e.g. a second sync after the first one already unpublished it) never re-triggers anything new", () => {
    const current = { published: false, manualOverride: false };
    const fresh = { decision: "hold" as const, holdReason: "negative_relevance" as const };
    expect(decidePublishedEventSyncAction(current, fresh)).toBe("no_change");
    expect(decidePublishedEventSyncAction(current, fresh)).toBe("no_change");
  });
});

describe("decideSourceCancellationSyncAction (source-driven cancellation safety, 2026-09-07; overriddenFields precision fixed 2026-09-07 cross-case follow-up)", () => {
  const trustedNoOverride = { published: true, overriddenFields: [] as string[], adminUnpublishReason: null, sourceCancelledBySourceId: null };

  it("trusted source, explicit true, published, no override -> unpublish", () => {
    expect(
      decideSourceCancellationSyncAction(trustedNoOverride, {
        cancelledHint: true,
        sourceId: "src-poolen",
        cancellationPolicy: "trusted",
      }),
    ).toBe("unpublish");
  });

  it("policy 'none' -> always no_change, even with an explicit true signal (no cancellation authority without an explicit policy grant)", () => {
    expect(
      decideSourceCancellationSyncAction(trustedNoOverride, {
        cancelledHint: true,
        sourceId: "src-kultunaut",
        cancellationPolicy: "none",
      }),
    ).toBe("no_change");
  });

  it("policy 'review' -> never unpublishes on its own, even with an explicit true signal — visible to admin only, per Section 8", () => {
    expect(
      decideSourceCancellationSyncAction(trustedNoOverride, {
        cancelledHint: true,
        sourceId: "src-hypothetical-review",
        cancellationPolicy: "review",
      }),
    ).toBe("no_change");
  });

  it("already unpublished -> no_change (idempotent, regardless of reason it's already down)", () => {
    expect(
      decideSourceCancellationSyncAction(
        { ...trustedNoOverride, published: false },
        { cancelledHint: true, sourceId: "src-poolen", cancellationPolicy: "trusted" },
      ),
    ).toBe("no_change");
  });

  it("a manual edit to an UNRELATED field (e.g. Tickets URL) never blocks a trusted cancellation — the precise 'published' check, not the generic manualOverride flag", () => {
    expect(
      decideSourceCancellationSyncAction(
        { ...trustedNoOverride, overriddenFields: ["ticketUrl"] },
        { cancelledHint: true, sourceId: "src-poolen", cancellationPolicy: "trusted" },
      ),
    ).toBe("unpublish");
  });

  it("a manual edit to the Official Event URL never blocks a trusted cancellation either", () => {
    expect(
      decideSourceCancellationSyncAction(
        { ...trustedNoOverride, overriddenFields: ["officialEventUrl"] },
        { cancelledHint: true, sourceId: "src-poolen", cancellationPolicy: "trusted" },
      ),
    ).toBe("unpublish");
  });

  it("multiple unrelated field overrides at once (title + description + venueId) still never block a trusted cancellation", () => {
    expect(
      decideSourceCancellationSyncAction(
        { ...trustedNoOverride, overriddenFields: ["title", "description", "venueId"] },
        { cancelledHint: true, sourceId: "src-poolen", cancellationPolicy: "trusted" },
      ),
    ).toBe("unpublish");
  });

  it("'published' itself in overriddenFields (an explicit publication/cancellation override) DOES block a trusted cancellation — the one field that legitimately protects publish state", () => {
    expect(
      decideSourceCancellationSyncAction(
        { ...trustedNoOverride, overriddenFields: ["published"] },
        { cancelledHint: true, sourceId: "src-poolen", cancellationPolicy: "trusted" },
      ),
    ).toBe("no_change");
  });

  it("'published' alongside other overridden fields still blocks — the check is inclusion, not exact match", () => {
    expect(
      decideSourceCancellationSyncAction(
        { ...trustedNoOverride, overriddenFields: ["ticketUrl", "published"] },
        { cancelledHint: true, sourceId: "src-poolen", cancellationPolicy: "trusted" },
      ),
    ).toBe("no_change");
  });

  it("cancelledHint null (no signal this run) -> no_change, never inferred as reinstatement from a signal merely disappearing", () => {
    expect(
      decideSourceCancellationSyncAction(trustedNoOverride, { cancelledHint: null, sourceId: "src-poolen", cancellationPolicy: "trusted" }),
    ).toBe("no_change");
  });

  it("explicit reversal (cancelledHint:false), currently unpublished, SAME source that caused it, not admin-unpublished -> restore", () => {
    expect(
      decideSourceCancellationSyncAction(
        { published: false, overriddenFields: [], adminUnpublishReason: null, sourceCancelledBySourceId: "src-billetto" },
        { cancelledHint: false, sourceId: "src-billetto", cancellationPolicy: "trusted" },
      ),
    ).toBe("restore");
  });

  it("explicit reversal from a DIFFERENT source than the one that caused the cancellation -> no_change (Section 7: never silently guess across sources)", () => {
    expect(
      decideSourceCancellationSyncAction(
        { published: false, overriddenFields: [], adminUnpublishReason: null, sourceCancelledBySourceId: "src-poolen" },
        { cancelledHint: false, sourceId: "src-billetto", cancellationPolicy: "trusted" },
      ),
    ).toBe("no_change");
  });

  it("explicit reversal on an event that was never cancelled by this mechanism (sourceCancelledBySourceId null) -> no_change, never invents a restore", () => {
    expect(
      decideSourceCancellationSyncAction(
        { published: false, overriddenFields: [], adminUnpublishReason: null, sourceCancelledBySourceId: null },
        { cancelledHint: false, sourceId: "src-billetto", cancellationPolicy: "trusted" },
      ),
    ).toBe("no_change");
  });

  it("explicit reversal on an ADMIN-unpublished event -> no_change — admin override always wins, even from the same source that originally caused it", () => {
    expect(
      decideSourceCancellationSyncAction(
        { published: false, overriddenFields: ["published"], adminUnpublishReason: "cancelled", sourceCancelledBySourceId: "src-billetto" },
        { cancelledHint: false, sourceId: "src-billetto", cancellationPolicy: "trusted" },
      ),
    ).toBe("no_change");
  });

  it("explicit reversal on an already-published event -> no_change (nothing to restore)", () => {
    expect(
      decideSourceCancellationSyncAction(
        { published: true, overriddenFields: [], adminUnpublishReason: null, sourceCancelledBySourceId: "src-billetto" },
        { cancelledHint: false, sourceId: "src-billetto", cancellationPolicy: "trusted" },
      ),
    ).toBe("no_change");
  });

  it("is idempotent: running the same fresh true signal against an already-unpublished event never re-triggers anything new", () => {
    const current = { ...trustedNoOverride, published: false };
    const fresh = { cancelledHint: true as const, sourceId: "src-poolen", cancellationPolicy: "trusted" as const };
    expect(decideSourceCancellationSyncAction(current, fresh)).toBe("no_change");
    expect(decideSourceCancellationSyncAction(current, fresh)).toBe("no_change");
  });
});

describe("isDiscoveryRowCurrent (unknown-venue visibility work package, 2026-08-31): derives current-vs-stale from two timestamps, never stored, never inferred from mere age", () => {
  it("current: lastSeenAt at or after lastCompleteSyncAt", () => {
    expect(isDiscoveryRowCurrent(new Date("2026-08-31T13:00:00Z"), new Date("2026-08-31T12:00:00Z"))).toBe(true);
  });

  it("equal timestamps still count as current (the common case: this exact row is what set lastCompleteSyncAt)", () => {
    const t = new Date("2026-08-31T13:00:00Z");
    expect(isDiscoveryRowCurrent(t, t)).toBe(true);
  });

  it("stale: lastSeenAt before the source's most recent complete sync — the source stopped returning this candidate", () => {
    expect(isDiscoveryRowCurrent(new Date("2026-08-20T09:59:00Z"), new Date("2026-08-31T12:00:00Z"))).toBe(false);
  });

  it("never current when lastSeenAt is null — a row from before this tracking existed must never default to fresh", () => {
    expect(isDiscoveryRowCurrent(null, new Date("2026-08-31T12:00:00Z"))).toBe(false);
  });

  it("never current when lastCompleteSyncAt is null — no confirmed-complete sync recorded yet for this source, nothing to compare against", () => {
    expect(isDiscoveryRowCurrent(new Date("2026-08-31T13:00:00Z"), null)).toBe(false);
  });

  it("never current when both are null", () => {
    expect(isDiscoveryRowCurrent(null, null)).toBe(false);
  });

  it("REGRESSION (real Billetto case, High Energy Movement/Rørt): a row last seen 2026-08-20 is correctly stale once the source has a confirmed complete sync on 2026-08-31 — proves age alone doesn't decide this, the comparison does", () => {
    const highEnergyMovementLastSeen = new Date("2026-08-20T09:59:08.917Z");
    const laterCompleteSync = new Date("2026-08-31T13:00:00.000Z");
    expect(isDiscoveryRowCurrent(highEnergyMovementLastSeen, laterCompleteSync)).toBe(false);
  });
});

describe("classifyVenueBlock (venue-block visibility precision fix, follow-up to 2026-08-31's freshness work) — three dimensions never conflated: source freshness, event time, pipeline block", () => {
  it("1. current + upcoming + venue-only + would auto-publish -> ACTIVE", () => {
    expect(classifyVenueBlock({ isCurrent: true, isPast: false, venueResolvedDecision: "auto_publish" })).toBe("active");
  });

  it("2. current + upcoming + venue-only + would reach review -> ACTIVE", () => {
    expect(classifyVenueBlock({ isCurrent: true, isPast: false, venueResolvedDecision: "review_queue" })).toBe("active");
  });

  it("3. current + upcoming + venue unresolved + another blocker remains (counterfactual 'hold') -> NOT ACTIVE (other_blockers)", () => {
    expect(classifyVenueBlock({ isCurrent: true, isPast: false, venueResolvedDecision: "hold" })).toBe("other_blockers");
  });

  it("3b. current + upcoming + counterfactual not yet computed (null, e.g. a pre-precision-fix row) -> NOT ACTIVE (other_blockers), never assumed harmless", () => {
    expect(classifyVenueBlock({ isCurrent: true, isPast: false, venueResolvedDecision: null })).toBe("other_blockers");
  });

  it("4. current upstream + a DEFINITE past date -> CURRENT_BUT_PAST, not ACTIVE, even though the counterfactual would auto-publish (event time and pipeline block are independent dimensions)", () => {
    expect(classifyVenueBlock({ isCurrent: true, isPast: true, venueResolvedDecision: "auto_publish" })).toBe("current_but_past");
  });

  it("4b. unknown event date (isPast null, no probableStart at all) falls through to the pipeline-block check rather than being called 'past' — a missing date already fails the counterfactual gate on its own, landing in other_blockers", () => {
    expect(classifyVenueBlock({ isCurrent: true, isPast: null, venueResolvedDecision: "hold" })).toBe("other_blockers");
  });

  it("5. stale (not seen in the latest complete sync) + upcoming + would auto-publish -> STALE, not ACTIVE — freshness wins outright, independent of everything else (real Rørt/High Energy Movement case)", () => {
    expect(classifyVenueBlock({ isCurrent: false, isPast: false, venueResolvedDecision: "auto_publish" })).toBe("stale");
  });

  it("5b. stale always wins even over a definite past date or any pipeline-block state — freshness is checked first, per Section 3's 'do not conflate'", () => {
    expect(classifyVenueBlock({ isCurrent: false, isPast: true, venueResolvedDecision: "hold" })).toBe("stale");
  });

  it("6. null/negative-relevance counterfactual is never ACTIVE (mirrors pipeline.test.ts's venueResolvedCounterfactual case 5)", () => {
    expect(classifyVenueBlock({ isCurrent: true, isPast: false, venueResolvedDecision: "hold" })).toBe("other_blockers");
  });
});

describe("withheld descriptions never reach events.description (Poolen/Pumpehuset, 2026-10-25)", () => {
  const DA = "Den amerikanske artist WITCHZ står klar til at forvandle Pumpehuset til et univers af dybe baslinjer.";
  const EN = "An American artist bringing deep basslines and dark techno to Copenhagen for one night.";
  const withheld = raw({ sourceId: "src-pumpehuset", description: null, withheldDescription: DA });
  const owned = (description: string | null) => target({ canonicalSourceId: "src-pumpehuset", description });

  it("proposes no description change, whether the stored one is empty, Danish or English", () => {
    for (const stored of [null, "Pumpehuset præsenterer en aften med elektronisk musik.", EN]) {
      expect(buildSyncPatch(withheld, resolved, owned(stored)).patch.description).toBeUndefined();
    }
  });

  it("a public description is still patched as before", () => {
    const both = raw({ sourceId: "src-pumpehuset", description: EN, withheldDescription: DA });
    expect(buildSyncPatch(both, resolved, owned(null)).patch.description).toBe(EN);
  });
});

describe("buildSyncPatch — Den Anden Side room split is kept (2026-10-27)", () => {
  beforeEach(() => {
    process.env.DAS_ROOMS_ENABLED = "true";
  });
  afterEach(() => {
    delete process.env.DAS_ROOMS_ENABLED;
  });

  const STRUCTURED = "Intro.\n\nDen Anden Side\nA1, A2\n\nDen Anden Ende\nB1";
  const existing = target({
    id: "e-gag",
    title: "GAG x DAS",
    description: STRUCTURED,
    artists: ["A1", "A2", "B1"],
    venueId: "v-den-anden-side",
    canonicalSourceId: "src-hvaderpaa",
  });
  const das = { resolvedVenueId: "v-den-anden-side", genre: "techno" as const, genreConfidence: "medium" as const };

  it("a source without room information does not flatten a verified split", () => {
    const { patch } = buildSyncPatch(
      raw({ sourceId: "src-billetto", title: "GAG x DAS (tickets)", description: "Intro.", artists: ["B1", "A1", "A2"], venueName: "Den Anden Side" }),
      { ...das, normalizedArtists: ["B1", "A1", "A2"] },
      existing,
    );
    expect(patch.title).toBeUndefined();
    expect(patch.description).toBeUndefined();
    expect(patch.artists).toBeUndefined();
  });

  it("appends a newly announced artist without placing it in a room", () => {
    const { patch } = buildSyncPatch(
      raw({ title: "GAG x DAS", description: "Intro.", artists: ["A1", "A2", "B1", "C1"], venueName: "Den Anden Side" }),
      { ...das, normalizedArtists: ["A1", "A2", "B1", "C1"] },
      existing,
    );
    expect(patch.artists).toEqual(["A1", "A2", "B1", "C1"]);
    expect(patch.description).toBeUndefined();
  });

  it("keeps a split shown under the source's own room headings, too", () => {
    const ownHeadings = target({
      ...existing,
      description: "Intro.\n\nLineup\nDen Anden Side\nA1\nA2\nsecret guest\n\nDen Anden Ende\nB1",
    });
    const { patch } = buildSyncPatch(
      raw({ sourceId: "src-billetto", title: "GAG x DAS (tickets)", description: "Intro.", artists: ["B1", "A1", "A2"], venueName: "Den Anden Side" }),
      { ...das, normalizedArtists: ["B1", "A1", "A2"] },
      ownHeadings,
    );
    expect(patch.description).toBeUndefined();
    expect(patch.artists).toBeUndefined();
  });

  it("a source that itself gives a (corrected) split still updates", () => {
    const corrected = "Intro.\n\nDen Anden Side\nA1\n\nDen Anden Ende\nA2, B1";
    const { patch } = buildSyncPatch(
      raw({ title: "GAG x DAS", description: corrected, artists: ["A1", "A2", "B1"], venueName: "Den Anden Side" }),
      { ...das, normalizedArtists: ["A1", "A2", "B1"] },
      existing,
    );
    expect(patch.description).toBe(corrected);
  });

  it("end to end: imported, stored, then re-synced from the same source and from a source without rooms — nothing doubled, nothing lost", () => {
    const sourceText = [
      "Fast Forward and Bassiani return.",
      "",
      "𝗟𝗶𝗻𝗲𝘂𝗽",
      "",
      "MAIN FLOOR:",
      "𝗞𝗮𝗻𝗰𝗵𝗲𝗹𝗶 [he/him]",
      "𝗦𝗰𝗵𝗮𝗰𝗸𝗲 𝗕𝟮𝗕 𝗩𝗶𝘅𝗲𝗻",
      "",
      "FEUM TAKEOVER @ DEN ANDEN ENDE:",
      "𝗡𝘆𝗴𝗺𝗮",
    ].join("\n");
    const artists = ["Kancheli", "Schacke", "B2B", "Vixen", "Nygma"];
    const fresh = () => raw({ sourceId: "src-hvaderpaa", title: "Fast Forward x Bassiani", description: sourceText, artists: [...artists], venueName: "Den Anden Side" });

    // First import -> stored event.
    const first = fresh();
    const r1 = runIngestionPipeline(first, { venues: VENUES, existingEvents: [] });
    const stored = target({
      id: "e-ff",
      title: first.title,
      description: first.description,
      artists: r1.normalizedArtists,
      venueId: "v-den-anden-side",
      canonicalSourceId: "src-hvaderpaa",
    });
    expect(stored.description).toContain("Den Anden Side\nKancheli [he/him], Schacke B2B Vixen\n\nDen Anden Ende (FEUM TAKEOVER)\nNygma");
    for (const a of ["Kancheli", "Nygma"]) expect(stored.description!.split(a).length - 1).toBe(1);

    // Same source again: no change at all to title/description/artists.
    const again = fresh();
    const r2 = runIngestionPipeline(again, { venues: VENUES, existingEvents: [] });
    const p2 = buildSyncPatch(again, { ...das, normalizedArtists: r2.normalizedArtists }, stored).patch;
    expect(p2.title).toBeUndefined();
    expect(p2.description).toBeUndefined();
    expect(p2.artists).toBeUndefined();

    // Another source with a flat lineup: split kept, no artist lost or moved.
    const flat = raw({ sourceId: "src-billetto", title: "Fast Forward x Bassiani", description: "Techno night.", artists: [...artists].reverse(), venueName: "Den Anden Side" });
    const r3 = runIngestionPipeline(flat, { venues: VENUES, existingEvents: [] });
    const p3 = buildSyncPatch(flat, { ...das, normalizedArtists: r3.normalizedArtists }, stored).patch;
    expect(p3.description).toBeUndefined();
    expect(p3.artists).toBeUndefined();
    expect(p3.title).toBeUndefined();
  });

  it("does not touch other venues", () => {
    const { patch } = buildSyncPatch(raw({ description: "New text." }), resolved, target({ description: STRUCTURED }));
    expect(patch.description).toBe("New text.");
  });
});

describe("buildSyncPatch — artist entry cleanup reaching existing events (QA 2026-11-15)", () => {
  const stored = ["Trinix", "he is tall", "Efterfest: SKAI"];
  const rawPumpehuset = () =>
    raw({ sourceId: "src-pumpehuset", title: "Trinix", venueName: "Pumpehuset", artists: [...stored] });

  it("proposes the cleaned lineup for an existing event whose source still lists it", () => {
    const candidate = rawPumpehuset();
    const result = runIngestionPipeline(candidate, { venues: VENUES, existingEvents: [] });
    const { patch } = buildSyncPatch(candidate, result, target({ title: "Trinix", artists: stored }));
    expect(patch.artists).toEqual(["Trinix", "he is tall", "SKAI"]);
  });

  it("never touches a lineup an admin has locked", () => {
    const candidate = rawPumpehuset();
    const result = runIngestionPipeline(candidate, { venues: VENUES, existingEvents: [] });
    const { patch } = buildSyncPatch(candidate, result, target({ title: "Trinix", artists: stored }));
    expect(stripOverriddenFields(patch, ["artists"])).not.toHaveProperty("artists");
  });

  it("never rewrites an existing event's lineup from title-guessed names", () => {
    const candidate = raw({ sourceId: "src-kultunaut", artists: ["Someone – udsolgt"], artistsGuessedFromTitle: true });
    const result = runIngestionPipeline(candidate, { venues: VENUES, existingEvents: [] });
    const { patch } = buildSyncPatch(candidate, result, target({ artists: ["Someone – udsolgt"] }));
    expect(patch).not.toHaveProperty("artists");
  });
});

describe("title capitalization survives source sync (2026-12-29)", () => {
  const sync = (sourceTitle: string, storedTitle: string) => {
    const candidate = raw({ title: sourceTitle });
    runIngestionPipeline(candidate, { venues: VENUES, existingEvents: [] });
    return buildSyncPatch(candidate, resolved, target({ title: storedTitle })).patch.title;
  };

  it("never proposes the source's capitals again, and corrects a stored all-capitals title", () => {
    expect(sync("OUR HOUSE NYE PARTY", "Our House NYE Party")).toBeUndefined();
    expect(sync("OUR HOUSE NYE PARTY", "OUR HOUSE NYE PARTY")).toBe("Our House NYE Party");
  });

  it("leaves a locked title alone", () => {
    const title = sync("OUR HOUSE NYE PARTY", "Our House");
    expect(stripLockedSyncFields({ title }, ["title"]).safePatch).toEqual({});
  });
});
