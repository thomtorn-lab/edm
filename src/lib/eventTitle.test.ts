import { describe, expect, it } from "vitest";
import { normalizeEventTitle } from "./eventTitle";
import { eventSlugWithId } from "./slug";
import { sanitizeExtractedTitle } from "./adapters/htmlExtraction";

// "Our House NYE Party" in mathematical bold (the real QA case, event e-f8d6e73e).
const STYLED = "\u{1D40E}\u{1D42E}\u{1D42B} \u{1D407}\u{1D428}\u{1D42E}\u{1D42C}\u{1D41E} \u{1D40D}\u{1D418}\u{1D404} \u{1D40F}\u{1D41A}\u{1D42B}\u{1D42D}\u{1D432}";

describe("normalizeEventTitle", () => {
  it("turns mathematical bold letters into plain text (real QA case)", () => {
    expect(normalizeEventTitle(STYLED)).toBe("Our House NYE Party");
  });

  it("turns other compatibility forms into plain text", () => {
    expect(normalizeEventTitle("ＴＥＣＨＮＯ Night")).toBe("TECHNO Night"); // fullwidth
    expect(normalizeEventTitle("Oﬀ the ﬁeld")).toBe("Off the field"); // ligatures
  });

  it("keeps capitalization, Danish letters and accents as written", () => {
    expect(normalizeEventTitle("Rødt Lys på Vesterbro: ÆRØ æble Åben")).toBe("Rødt Lys på Vesterbro: ÆRØ æble Åben");
    expect(normalizeEventTitle("KASST b2b DJ Name (DK) w/ dEEP")).toBe("KASST b2b DJ Name (DK) w/ dEEP");
    expect(normalizeEventTitle("Café Techno")).toBe("Café Techno"); // decomposed é is composed, as NFC
  });

  it("removes zero-width space, word joiner and BOM, and collapses whitespace", () => {
    expect(normalizeEventTitle("  Our​ House  NYE﻿ Pa⁠rty ")).toBe("Our House NYE Party");
  });

  it("keeps legitimate invisible characters: ZWJ in emoji sequences, ZWNJ, direction marks", () => {
    const family = "\u{1F468}‍\u{1F469}‍\u{1F467}";
    expect(normalizeEventTitle(`Family Rave ${family}`)).toBe(`Family Rave ${family}`);
    expect(normalizeEventTitle("می‌خواهم")).toBe("می‌خواهم");
    expect(normalizeEventTitle("Night ‏לילה")).toBe("Night ‏לילה");
  });

  it("is idempotent", () => {
    const once = normalizeEventTitle(`${STYLED} ＨＯＵＳＥ ﬁ​`);
    expect(normalizeEventTitle(once)).toBe(once);
  });
});

describe("sanitizeExtractedTitle (pipeline choke point) applies NFKC", () => {
  it("normalizes a styled source title", () => {
    expect(sanitizeExtractedTitle(STYLED)).toBe("Our House NYE Party");
  });
});

describe("eventSlugWithId", () => {
  it("gives a styled title a readable slug (was '-e-f8d6e73e')", () => {
    expect(eventSlugWithId(STYLED, "e-f8d6e73e")).toBe("our-house-nye-party-e-f8d6e73e");
  });

  it("keeps the previous slug convention for every other title", () => {
    const previous = (title: string, id: string) => `${(title || "event").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}-${id}`;
    for (const title of ["KASST: Night Shift!", "Drum & Bass", "Rødt Lys på Vesterbro", "Café Techno", "  Late -- Night  "]) {
      expect(eventSlugWithId(title, "e-12345678")).toBe(previous(title, "e-12345678"));
    }
  });

  it("falls back to 'event' when the title has nothing slug-able", () => {
    expect(eventSlugWithId("\u{1F525}\u{1F525}\u{1F525}", "e-12345678")).toBe("event-e-12345678");
    expect(eventSlugWithId("", "e-12345678")).toBe("event-e-12345678");
    expect(eventSlugWithId(null, "e-12345678")).toBe("event-e-12345678");
  });
});
