import { describe, expect, it } from "vitest";
import { buildEventJsonLd, serializeJsonLd } from "./jsonld";
import type { EventWithVenue } from "./queries";
import type { GenreSlug } from "./taxonomy";

const VENUE = {
  id: "v-test",
  slug: "test-venue",
  name: "Test Venue",
  aliases: [],
  address: "Test St 1",
  city: "Copenhagen" as const,
  postalCode: "1000",
  websiteUrl: null,
  description: "",
  shortDescription: null,
  venueProfile: null,
};

function event(overrides: Partial<EventWithVenue> = {}): EventWithVenue {
  return {
    id: "e-1",
    title: "Test Event",
    slug: "test-event",
    description: null,
    artists: [],
    startDatetime: "2026-09-01T22:00:00.000Z",
    endDatetime: null,
    timezone: "Europe/Copenhagen",
    venueId: VENUE.id,
    subVenue: null,
    primaryGenre: "techno" as GenreSlug,
    subgenres: ["techno"] as GenreSlug[],
    genreConfidence: "high",
    officialEventUrl: null,
    ticketUrl: null,
    facebookUrl: null,
    residentAdvisorUrl: null,
    otherSourceUrls: [],
    imageUrl: null,
    priceFrom: null,
    currency: null,
    soldOut: false,
    cancelled: false,
    postponed: false,
    dateChanged: false,
    timeChanged: false,
    published: true,
    adminUnpublishReason: null,
    adminUnpublishNote: null,
    adminUnpublishedAt: null,
    sourceCancelledAt: null,
    sourceCancelledBySourceId: null,
    sourceCancellationEvidence: null,
    manualOverride: false,
    overriddenFields: [],
    confidence: "high",
    canonicalSourceId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    lastSourceCheck: null,
    lastChanged: null,
    venue: VENUE,
    ...overrides,
  };
}

describe("buildEventJsonLd — eventStatus (event lifecycle/status handling, 2026-08-28)", () => {
  it("defaults to EventScheduled for a normal event", () => {
    expect(buildEventJsonLd(event(), "https://electroniccph.com/events/test-event").eventStatus).toBe(
      "https://schema.org/EventScheduled",
    );
  });

  it("EventCancelled takes priority over everything else", () => {
    const jsonLd = buildEventJsonLd(
      event({ cancelled: true, postponed: true, dateChanged: true }),
      "https://electroniccph.com/events/test-event",
    );
    expect(jsonLd.eventStatus).toBe("https://schema.org/EventCancelled");
  });

  it("EventPostponed when postponed and not cancelled", () => {
    const jsonLd = buildEventJsonLd(event({ postponed: true, dateChanged: true }), "https://electroniccph.com/events/test-event");
    expect(jsonLd.eventStatus).toBe("https://schema.org/EventPostponed");
  });

  it("EventRescheduled when dateChanged and not cancelled/postponed", () => {
    const jsonLd = buildEventJsonLd(event({ dateChanged: true }), "https://electroniccph.com/events/test-event");
    expect(jsonLd.eventStatus).toBe("https://schema.org/EventRescheduled");
  });

  it("a bare timeChanged (no dateChanged) does not trigger EventRescheduled — internal same-day correction only", () => {
    const jsonLd = buildEventJsonLd(event({ timeChanged: true }), "https://electroniccph.com/events/test-event");
    expect(jsonLd.eventStatus).toBe("https://schema.org/EventScheduled");
  });

  it("offers.availability reflects soldOut independently of eventStatus", () => {
    const jsonLd = buildEventJsonLd(event({ soldOut: true, ticketUrl: "https://tickets.example/x" }), "https://electroniccph.com/events/test-event");
    expect(jsonLd.offers?.availability).toBe("https://schema.org/SoldOut");
    expect(jsonLd.eventStatus).toBe("https://schema.org/EventScheduled");
  });
});

describe("buildEventJsonLd — price", () => {
  const price = (description: string | null, priceFrom: number | null) =>
    buildEventJsonLd(event({ description, priceFrom, ticketUrl: "https://tickets.example/1" }), "https://example.com/e").offers?.price;

  it("keeps a stored price, but not a 0 the event's own text contradicts", () => {
    expect(price("Techno all night", 0)).toBe(0);
    expect(price("Techno all night", 120)).toBe(120);
    expect(price("Door: 120 DKK", 0)).toBeUndefined();
  });
});

describe("serializeJsonLd", () => {
  const url = "https://electroniccph.com/events/test-event";

  it("never lets event text end or open a script block", () => {
    const evil = '</script><script>alert(1)</script><!-- <SCRIPT';
    const data = buildEventJsonLd(
      event({ title: evil, description: evil, artists: [evil], venue: { ...VENUE, name: evil } as EventWithVenue["venue"] }),
      url,
    );
    const out = serializeJsonLd(data);
    expect(out).not.toContain("<");
    // Same data once parsed.
    expect(JSON.parse(out)).toEqual(JSON.parse(JSON.stringify(data)));
    expect(JSON.parse(out).name).toBe(evil);
  });

  it("is byte-identical to JSON.stringify for ordinary text", () => {
    const data = buildEventJsonLd(event({ title: "Ørsted & Æther > “Rave” 'n' Bass", description: "Line 1\n\nLine 2 — 14'e" }), url);
    expect(serializeJsonLd(data)).toBe(JSON.stringify(data));
  });
});
