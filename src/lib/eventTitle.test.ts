import { describe, expect, it } from "vitest";
import { normalizeEventTitle } from "./eventTitle";
import { eventSlugWithId } from "./slug";
import { sanitizeExtractedTitle } from "./adapters/htmlExtraction";

describe("normalizeEventTitle", () => {
  it("turns mathematical bold letters into plain text (real QA case)", () => {
    expect(normalizeEventTitle("𝐎𝐮𝐫 𝐇𝐨𝐮𝐬𝐞 𝐍𝐘𝐄 𝐏𝐚𝐫𝐭𝐲")).toBe("Our House NYE Party");
  });

  it("turns other compatibility forms into plain text", () => {
    expect(normalizeEventTitle("ＴＥＣＨＮＯ Ｎｉｇｈｔ")).toBe("TECHNO Night"); // fullwidth
    expect(normalizeEventTitle("𝘐𝘵𝘢𝘭𝘪𝘤 𝙎𝙖𝙣𝙨")).toBe("Italic Sans");
    expect(normalizeEventTitle("Oﬀ the ﬁeld")).toBe("Off the field"); // ligatures
  });

  it("keeps ordinary letters, Danish letters and accents as written", () => {
    expect(normalizeEventTitle("Rødt Lys på Vesterbro: Ærø Æble Åben")).toBe("Rødt Lys på Vesterbro: Ærø Æble Åben");
    expect(normalizeEventTitle("Café Techno")).toBe("Café Techno"); // decomposed é is composed
    expect(normalizeEventTitle("KASST b2b DJ Name (DK)")).toBe("KASST b2b DJ Name (DK)");
  });

  it("removes invisible format characters and collapses whitespace", () => {
    expect(normalizeEventTitle("  Our​ House  NYE﻿  ")).toBe("Our House NYE");
  });

  it("is idempotent", () => {
    const once = normalizeEventTitle("𝐎𝐮𝐫 ＨＯＵＳＥ ﬁ​");
    expect(normalizeEventTitle(once)).toBe(once);
  });
});

describe("sanitizeExtractedTitle (pipeline choke point) applies NFKC", () => {
  it("normalizes a styled source title", () => {
    expect(sanitizeExtractedTitle("𝐎𝐮𝐫 𝐇𝐨𝐮𝐬𝐞 𝐍𝐘𝐄 𝐏𝐚𝐫𝐭𝐲")).toBe("Our House NYE Party");
  });
});

describe("eventSlugWithId", () => {
  it("gives a styled title a readable slug (was '-e-f8d6e73e')", () => {
    expect(eventSlugWithId("𝐎𝐮𝐫 𝐇𝐨𝐮𝐬𝐞 𝐍𝐘𝐄 𝐏𝐚𝐫𝐭𝐲", "e-f8d6e73e")).toBe("our-house-nye-party-e-f8d6e73e");
  });

  it("matches the previous slug shape for plain ASCII titles", () => {
    expect(eventSlugWithId("KASST: Night Shift!", "e-12345678")).toBe("kasst-night-shift-e-12345678");
  });

  it("falls back to 'event' when the title has no slug-able characters", () => {
    expect(eventSlugWithId("🔥🔥🔥", "e-12345678")).toBe("event-e-12345678");
    expect(eventSlugWithId("", "e-12345678")).toBe("event-e-12345678");
    expect(eventSlugWithId(null, "e-12345678")).toBe("event-e-12345678");
  });
});
