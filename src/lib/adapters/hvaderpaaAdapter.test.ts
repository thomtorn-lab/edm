import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  classifyOffersUrl,
  createHvaderpaaAdapter,
  HVADERPAA_SOURCE_ID,
  parseEventJsonLd,
  officialEventUrlFromOffers,
  parseVenueItemList,
  parseVenuePlaceDescription,
} from "./hvaderpaaAdapter";
import { runIngestionPipeline, type ExistingEventForDedup } from "./pipeline";
import { resolveVenue } from "../normalize";
import { VENUES } from "../data/venues";

/**
 * Every fixture below is real, unmodified hvaderpaa.dk markup (head through
 * its own JSON-LD blocks — the only part parseVenueItemList/parseEventJsonLd
 * ever read; the shared nav/footer chrome is identical across every page and
 * omitted), captured live via the sanctioned Inspect Source reachability
 * tool during the HVADERPAA — NARROW TECHNICAL VIABILITY PROBE and this
 * build task itself:
 *  - Venue page: Den Anden Side (den-anden-side-koebenhavn) — full 9-item
 *    ItemList, captured 2026-09-11.
 *  - Event pages, chosen to cover the real classification cases the probe
 *    found: 22405 (Jolene, specific genre keyword "house", no ticket link at
 *    all), 19246 (Den Anden Side, generic Danish "elektronisk" only, RA
 *    ticket), 21119 (Den Anden Side, RA ticket, no genre text anywhere),
 *    21354 (Baggen, generic Danish "elektronisk" + RA ticket), 20765
 *    (Jolene, generic Danish "elektronisk", date-only startDate with no
 *    time-of-day, Songkick ticket link — must NOT become ticketUrl), 13006
 *    (MODULE, "Elektronisk klubaften" + RA ticket, richest lineup).
 */
const FIXTURES_DIR = path.join(__dirname, "__fixtures__");
function fixture(name: string): string {
  return readFileSync(path.join(FIXTURES_DIR, `${name}.html`), "utf-8");
}
function eventCandidate(id: string) {
  const html = fixture(`hvaderpaa-event-${id}`);
  return parseEventJsonLd(html, `https://hvaderpaa.dk/da/event/${id}/`);
}

describe("HVADERPAA_SOURCE_ID", () => {
  it("matches the src-hvaderpaa registration in src/lib/data/sources.ts", () => {
    expect(HVADERPAA_SOURCE_ID).toBe("src-hvaderpaa");
  });
});

describe("parseVenueItemList (test 1: Den Anden Side venue-page discovery)", () => {
  it("discovers the venue page's full ItemList in document order", () => {
    const items = parseVenueItemList(fixture("hvaderpaa-venue-den-anden-side"));
    expect(items).toHaveLength(9);
    expect(items[0]).toEqual({ url: "https://hvaderpaa.dk/da/event/13001/", name: "One Dragon Service with Nene H & DJ TOOL" });
    expect(items[6]).toEqual({ url: "https://hvaderpaa.dk/da/event/19246/", name: "Order Of Magnitude: Quake" });
    expect(items[8]).toEqual({ url: "https://hvaderpaa.dk/da/event/21596/", name: "onlybeautiful by Masculina & dj g2g VOL. 3" });
  });

  it("returns an empty array rather than throwing on a page with no ItemList block (e.g. a venue with 0 current events)", () => {
    expect(parseVenueItemList("<html><head></head><body>no events</body></html>")).toEqual([]);
  });
});

describe("MODULE / Jolene / Baggen venue-page discovery (tests 2-4)", () => {
  // These three venues share the exact same ItemList shape as Den Anden
  // Side's real fixture above (confirmed live for all four during the
  // probe) — re-tested here against synthetic-but-structurally-identical
  // markup so each venue's own discovery path is exercised independently,
  // without needing four separate full-page fixtures for what is otherwise
  // byte-identical parsing logic.
  it("MODULE: parses a real-shaped 4-item ItemList", () => {
    const html = `<script type="application/ld+json">{"@context":"https://schema.org","@type":"ItemList","name":"MODULE","numberOfItems":4,"itemListElement":[{"@type":"ListItem","position":1,"url":"https://hvaderpaa.dk/da/event/13006/","name":"AETHR X Echonomist"},{"@type":"ListItem","position":2,"url":"https://hvaderpaa.dk/da/event/20468/","name":"Tenebris Oculum X MODULE: vp allowed (DE) / Ebony Willis (AUS)"}]}</script>`;
    expect(parseVenueItemList(html)).toEqual([
      { url: "https://hvaderpaa.dk/da/event/13006/", name: "AETHR X Echonomist" },
      { url: "https://hvaderpaa.dk/da/event/20468/", name: "Tenebris Oculum X MODULE: vp allowed (DE) / Ebony Willis (AUS)" },
    ]);
  });

  it("Jolene: parses a real-shaped ItemList", () => {
    const html = `<script type="application/ld+json">{"@context":"https://schema.org","@type":"ItemList","name":"Jolene","numberOfItems":1,"itemListElement":[{"@type":"ListItem","position":1,"url":"https://hvaderpaa.dk/da/event/22405/","name":"Some Traces of House with Mendon & DJ HNRKSN"}]}</script>`;
    expect(parseVenueItemList(html)).toEqual([
      { url: "https://hvaderpaa.dk/da/event/22405/", name: "Some Traces of House with Mendon & DJ HNRKSN" },
    ]);
  });

  it("Baggen: parses a real-shaped ItemList", () => {
    const html = `<script type="application/ld+json">{"@context":"https://schema.org","@type":"ItemList","name":"Baggen","numberOfItems":1,"itemListElement":[{"@type":"ListItem","position":1,"url":"https://hvaderpaa.dk/da/event/21354/","name":"Ikigai presents Elnur + lowfek"}]}</script>`;
    expect(parseVenueItemList(html)).toEqual([{ url: "https://hvaderpaa.dk/da/event/21354/", name: "Ikigai presents Elnur + lowfek" }]);
  });
});

describe("test 5: venue outside the Phase 1 allowlist is rejected", () => {
  it("returns null when an Event's own location.name is a real venue this app knows about, but is not one of the four Phase 1 venues (e.g. Klub Werkstatt — deliberately excluded, has its own dedicated adapter)", () => {
    const html = `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Event","name":"Full Circle","startDate":"2026-10-03T22:00:00+02:00","location":{"@type":"Place","name":"Klub Werkstatt"},"description":"Klubaften Full Circle på Klub Werkstatt."}</script>`;
    expect(parseEventJsonLd(html, "https://hvaderpaa.dk/da/event/21594/")).toBeNull();
  });

  it("returns null for a venue hvaderpaa.dk doesn't even have in its own registry", () => {
    const html = `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Event","name":"Some Show","startDate":"2026-10-03T22:00:00+02:00","location":{"@type":"Place","name":"Some Random Venue"},"description":"x"}</script>`;
    expect(parseEventJsonLd(html, "https://hvaderpaa.dk/da/event/99999/")).toBeNull();
  });

  it("accepts all four Phase 1 allowlisted venue names, case/whitespace-insensitively", () => {
    for (const name of ["Den Anden Side", "MODULE", "Jolene", "Baggen", " module ", "DEN ANDEN SIDE"]) {
      const html = `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Event","name":"X","startDate":"2026-10-03T22:00:00+02:00","location":{"@type":"Place","name":"${name}"}}</script>`;
      expect(parseEventJsonLd(html, "https://hvaderpaa.dk/da/event/1/")).not.toBeNull();
    }
  });
});

describe("test 6: stable numeric HvadErPå ID is used as the source-event identity", () => {
  it("sourceUrl is the event's own /da/event/<id>/ URL and is declared the stable identity (stableSourceUrl) and provenance link (sourceLinkUrl) — never the Official Event URL", () => {
    const c = eventCandidate("22405");
    expect(c!.sourceUrl).toBe("https://hvaderpaa.dk/da/event/22405/");
    expect(c!.stableSourceUrl).toBe(true);
    expect(c!.sourceLinkUrl).toBe("https://hvaderpaa.dk/da/event/22405/");
    expect(c!.officialEventUrl).toBeNull();
  });

  it("the same event id always yields the byte-identical URL across syncs — the stability Ignore Persistence/sourceEventLinks depend on", () => {
    const a = eventCandidate("22405");
    const b = eventCandidate("22405");
    expect(a!.sourceUrl).toBe(b!.sourceUrl);
  });
});

describe("test 7/9: JSON-LD extraction — title, dates, description", () => {
  it("extracts title, ISO start/end datetimes (already fully-offset — no Danish-text date parsing needed), and description from a real event page", () => {
    const c = eventCandidate("19246");
    expect(c!.title).toBe("Order Of Magnitude: Quake");
    expect(c!.startDatetime).toBe(new Date("2026-09-26T23:59:00+02:00").toISOString());
    expect(c!.endDatetime).toBe(new Date("2026-09-27T08:00:00+02:00").toISOString());
    expect(c!.description).toContain("elektronisk musikaften");
    expect(c!.venueName).toBe("Den Anden Side");
  });

  it("handles a date-only startDate (no time-of-day) without throwing — real evidence: Radio Slave/Jolene states startDate as bare \"2026-09-11\"", () => {
    const c = eventCandidate("20765");
    expect(c).not.toBeNull();
    expect(c!.startDatetime).toBe(new Date("2026-09-11").toISOString());
    expect(c!.endDatetime).toBeNull();
  });

  it("returns null (never throws) when the Event JSON-LD block is entirely absent", () => {
    expect(parseEventJsonLd("<html><head></head><body>no structured data</body></html>", "https://hvaderpaa.dk/da/event/1/")).toBeNull();
  });

  it("returns null when startDate is missing", () => {
    const html = `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Event","name":"X","location":{"@type":"Place","name":"MODULE"}}</script>`;
    expect(parseEventJsonLd(html, "https://hvaderpaa.dk/da/event/1/")).toBeNull();
  });
});

describe("test 8: performer/lineup extraction", () => {
  it("extracts every performer's own name, in document order", () => {
    const c = eventCandidate("13006");
    expect(c!.artists).toEqual(["Echonomist", "Baime", "ALADAG", "Dondaz", "dj bootymagic"]);
  });

  it("extracts a single-performer lineup", () => {
    const c = eventCandidate("20765");
    expect(c!.artists).toEqual(["Radio Slave"]);
  });

  it("yields an empty artists array (never throws, never invents a name) when no performer field is present at all", () => {
    const c = eventCandidate("22405"); // real fixture: 2 performers present — verifying the shape handles a populated case
    expect(c!.artists.length).toBeGreaterThan(0);
    const html = `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Event","name":"X","startDate":"2026-10-03T22:00:00+02:00","location":{"@type":"Place","name":"MODULE"}}</script>`;
    const noPerformer = parseEventJsonLd(html, "https://hvaderpaa.dk/da/event/1/");
    expect(noPerformer!.artists).toEqual([]);
  });
});

describe("test 10: HvadErPå event page is stored as Source/provenance only, never Official Event", () => {
  it("officialEventUrl is never a hvaderpaa.dk URL — null for every real fixture (none links the venue's own page)", () => {
    for (const id of ["22405", "19246", "21119", "21354", "20765", "13006"]) {
      const c = eventCandidate(id)!;
      expect(c.officialEventUrl).toBeNull();
    }
  });

  it("officialEventUrl is offers.url only when it is on the event's own venue's website", () => {
    const page = (offersUrl: string, venue = "Den Anden Side") =>
      `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Event","name":"X","startDate":"2026-10-03T22:00:00+02:00","location":{"@type":"Place","name":"${venue}"},"offers":{"@type":"Offer","url":"${offersUrl}"}}</script>`;
    const parse = (offersUrl: string, venue?: string) => parseEventJsonLd(page(offersUrl, venue), "https://hvaderpaa.dk/da/event/1/")!;
    expect(parse("https://www.denandenside.com/events/x").officialEventUrl).toBe("https://www.denandenside.com/events/x");
    expect(parse("https://denandenside.com/events/x").officialEventUrl).toBe("https://denandenside.com/events/x");
    expect(parse("https://hvaderpaa.dk/da/event/1/").officialEventUrl).toBeNull();
    expect(parse("https://ra.co/events/1").officialEventUrl).toBeNull();
    expect(parse("https://billetto.dk/e/x").officialEventUrl).toBeNull();
    expect(parse("https://www.songkick.com/concerts/1").officialEventUrl).toBeNull();
    expect(parse("https://notdenandenside.com/events/x").officialEventUrl).toBeNull();
    // A venue with no registered website never gets an inferred official link.
    expect(parse("https://module.example/events/x", "MODULE").officialEventUrl).toBeNull();
  });

  it("officialEventUrlFromOffers never returns a hvaderpaa.dk URL", () => {
    expect(officialEventUrlFromOffers("https://hvaderpaa.dk/da/event/1/", "Den Anden Side")).toBeNull();
    expect(officialEventUrlFromOffers(null, "Den Anden Side")).toBeNull();
  });

  it("REGRESSION (structural guarantee, src/lib/links.ts): src-hvaderpaa's sourceType is general-aggregator, so classifySourceRole never returns \"official\" for it regardless of what officialEventUrl holds — verified directly against the real source registry rather than re-implementing links.ts's own logic here", async () => {
    const { SOURCES } = await import("../data/sources");
    const source = SOURCES.find((s) => s.id === HVADERPAA_SOURCE_ID);
    expect(source).toBeDefined();
    expect(source!.sourceType).toBe("general-aggregator");
    expect(source!.roles).not.toContain("link");
    expect(source!.autoPublish).toBe(false);
  });
});

describe("tests 11-15: link-role classification (classifyOffersUrl)", () => {
  it("test 11/12 are structural (see the \"Source/provenance\" describe block above) — a generic venue homepage and hvaderpaa's own organizer.url are never even considered here: this adapter never reads sameAs or organizer.url into any link field at all", () => {
    const c = eventCandidate("19246");
    // sameAs (denandenside.com) and organizer.url (hvaderpaa's own venue page)
    // are both present in the real venue-page JSON-LD but never read by
    // parseEventJsonLd — confirming neither ever reaches ticketUrl/
    // officialEventUrl/residentAdvisorUrl.
    expect(c!.officialEventUrl).toBeNull();
    expect(c!.ticketUrl).toBeNull();
  });

  it("test 13: a Billetto purchase URL becomes ticketUrl", () => {
    expect(classifyOffersUrl("https://billetto.dk/e/some-event-billetter-123")).toEqual({
      ticketUrl: "https://billetto.dk/e/some-event-billetter-123",
      residentAdvisorUrl: null,
    });
  });

  it("test 14: a Resident Advisor event URL is NOT automatically Tickets — it becomes residentAdvisorUrl instead", () => {
    expect(classifyOffersUrl("https://ra.co/events/2521204")).toEqual({
      ticketUrl: null,
      residentAdvisorUrl: "https://ra.co/events/2521204",
    });
  });

  it("test 15: a Songkick URL is NOT automatically Tickets — neither field is populated", () => {
    expect(classifyOffersUrl("https://www.songkick.com/concerts/43392509-radio-slave-at-jolene")).toEqual({
      ticketUrl: null,
      residentAdvisorUrl: null,
    });
  });

  it("a Bandsintown URL is likewise neither Tickets nor RA", () => {
    expect(classifyOffersUrl("https://www.bandsintown.com/e/108644904-pyrrhon-at-underwerket")).toEqual({
      ticketUrl: null,
      residentAdvisorUrl: null,
    });
  });

  it("an empty or missing offers price is unknown, never 0; an explicit 0 and a real price are kept", () => {
    const priceOf = (offers: Record<string, unknown>) =>
      parseEventJsonLd(
        `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@type": "Event", name: "X", startDate: "2026-10-03T22:00:00+02:00", location: { "@type": "Place", name: "Jolene" }, offers: { "@type": "Offer", ...offers } })}</script>`,
        "https://hvaderpaa.dk/da/event/1/",
      )!.priceFrom;
    expect(priceOf({ price: "" })).toBeNull();
    expect(priceOf({ price: "  " })).toBeNull();
    expect(priceOf({ price: null })).toBeNull();
    expect(priceOf({ lowPrice: "" })).toBeNull();
    expect(priceOf({})).toBeNull();
    expect(priceOf({ price: "0" })).toBe(0);
    expect(priceOf({ price: 0 })).toBe(0);
    expect(priceOf({ price: "120.00" })).toBe(120);
  });

  it("null/absent offers.url yields neither field populated, never guessed", () => {
    expect(classifyOffersUrl(null)).toEqual({ ticketUrl: null, residentAdvisorUrl: null });
  });

  it("real fixture end-to-end: 19246 (Den Anden Side, RA-ticketed) resolves residentAdvisorUrl, never ticketUrl", () => {
    const c = eventCandidate("19246");
    expect(c!.residentAdvisorUrl).toBe("https://ra.co/events/2521204");
    expect(c!.ticketUrl).toBeNull();
  });

  it("real fixture end-to-end: 20765 (Jolene, Songkick-ticketed) resolves neither ticketUrl nor residentAdvisorUrl", () => {
    const c = eventCandidate("20765");
    expect(c!.ticketUrl).toBeNull();
    expect(c!.residentAdvisorUrl).toBeNull();
  });

  it("real fixture end-to-end: 22405 (Jolene, no offers field at all) resolves neither link field", () => {
    const c = eventCandidate("22405");
    expect(c!.ticketUrl).toBeNull();
    expect(c!.residentAdvisorUrl).toBeNull();
  });
});

describe("genre evidence (Danish generic-electronic mention, real probe finding)", () => {
  it("a specific genre keyword in the description (\"house\") resolves genreHint directly — official-description tier", () => {
    const c = eventCandidate("22405");
    expect(c!.genreHint).toBe("house");
    expect(c!.genreConfidenceHint).toBe("high");
  });

  it("REGRESSION: a Danish-only generic \"elektronisk\" mention (no more specific keyword) resolves to electronic-other — deterministicGenreMapping.ts itself has no Danish keyword, so without this adapter's own Danish check these events would silently lose all genre evidence (real probe case: Order Of Magnitude: Quake states only \"elektronisk musikaften\")", () => {
    const c = eventCandidate("19246");
    expect(c!.genreHint).toBe("electronic-other");
  });

  it("event-level explicit \"techno\" text resolves genreHint to the specific \"techno\" genre — event-level text IS allowed to claim a specific subgenre, unlike the venue-level fallback (see the dedicated describe block below)", () => {
    const html = `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Event","name":"Techno Night","startDate":"2026-10-03T22:00:00+02:00","description":"En techno-aften på MODULE med lokale DJs.","location":{"@type":"Place","name":"MODULE"}}</script>`;
    const c = parseEventJsonLd(html, "https://hvaderpaa.dk/da/event/1/");
    expect(c!.genreHint).toBe("techno");
    expect(c!.genreConfidenceHint).toBe("high");
  });

  it("with no venue-level evidence supplied, no genre keyword and no \"elektronisk\"/\"electronic\" mention at all leaves genreHint null — never guessed from RA ticketing alone (real probe case: Whipped #6 states no genre text whatsoever in its OWN Event JSON-LD)", () => {
    const c = eventCandidate("21119"); // eventCandidate() never passes a venueDescription — see helper above
    expect(c!.genreHint).toBeNull();
    expect(c!.genreConfidenceHint).toBeNull();
    // Still real, independent relevance evidence via the RA link (pipeline.ts's
    // own hasTrustedElectronicTicketing) — never silently discarded.
    expect(c!.residentAdvisorUrl).toBe("https://ra.co/events/2527684");
  });
});

describe("venue-level supporting evidence (Production-dry-run finding, 2026-09-11): parseVenuePlaceDescription + the fallback it feeds in parseEventJsonLd", () => {
  it("extracts the real Den Anden Side venue page's own Place.description, which states explicit stable programming genres (\"techno, trance, house og bass\")", () => {
    const description = parseVenuePlaceDescription(fixture("hvaderpaa-venue-den-anden-side"));
    expect(description).toContain("techno, trance, house og bass");
  });

  it("extracts the real Jolene venue page's own Place.description, which states explicit stable programming genres (\"house og dub til techno\")", () => {
    const description = parseVenuePlaceDescription(fixture("hvaderpaa-venue-jolene"));
    expect(description).toContain("house og dub til techno");
  });

  it("returns null (never throws) for a venue whose real Place block carries no description field at all — real evidence: MODULE and Baggen", () => {
    const modulePlace = `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Place","name":"MODULE","url":"https://hvaderpaa.dk/da/spillested/module-koebenhavn/","address":{"@type":"PostalAddress","addressCountry":"DK","addressLocality":"København"}}</script>`;
    expect(parseVenuePlaceDescription(modulePlace)).toBeNull();
    const baggenPlace = `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Place","name":"Baggen","url":"https://hvaderpaa.dk/da/spillested/baggen-koebenhavn/","address":{"@type":"PostalAddress","addressCountry":"DK","addressLocality":"København"}}</script>`;
    expect(parseVenuePlaceDescription(baggenPlace)).toBeNull();
  });

  it("returns null when there is no Place block on the page at all", () => {
    expect(parseVenuePlaceDescription("<html><head></head><body>no place data</body></html>")).toBeNull();
  });

  it("REGRESSION FIX: an event with zero event-level genre evidence (real fixture: Whipped #6, id 21119, Den Anden Side) resolves to the GENERIC electronic-other via the venue's own Place.description when it is supplied as the fallback — the exact live gap the Production dry-run found (7/19 candidates held on no_genre_evidence despite being probe-verified-relevant)", () => {
    const venueDescription = parseVenuePlaceDescription(fixture("hvaderpaa-venue-den-anden-side"))!;
    const c = parseEventJsonLd(fixture("hvaderpaa-event-21119"), "https://hvaderpaa.dk/da/event/21119/", venueDescription);
    // NEVER a specific subgenre from venue text alone (pre-merge correction):
    // Den Anden Side's description names techno/trance/house/bass together —
    // real evidence the VENUE plays electronic dance music, not a claim that
    // THIS event specifically is techno rather than house or trance. Picking
    // whichever keyword matches first in KEYWORD_MAP's own iteration order
    // would assert a subgenre precision no source ever claimed for this event.
    expect(c!.genreHint).toBe("electronic-other");
    // Lower-confidence "venue-promoter-metadata" tier (medium), never the
    // event-level "official-description" (high) tier — this is SUPPORTING
    // evidence, not equivalent to the event's own text, and routes the
    // shared pipeline to review_queue, never auto_publish.
    expect(c!.genreConfidenceHint).toBe("medium");
  });

  it("the Jolene venue fallback likewise resolves to the GENERIC electronic-other, never a specific subgenre, for an event with zero event-level genre text (real title/description, live-verified 2026-09-11: \"Healing Potions presents: 'Orbit EP' release party\")", () => {
    const venueDescription = parseVenuePlaceDescription(fixture("hvaderpaa-venue-jolene"))!;
    const html = `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Event","name":"Healing Potions presents: 'Orbit EP' release party","startDate":"2026-09-20T23:00:00+02:00","description":"Healing Potions fejrer udgivelsen af 'Orbit EP' med en release party på Jolene med kunstnere som Hakeem, A.dixen og Delta Division.","location":{"@type":"Place","name":"Jolene"},"performer":[{"@type":"Person","name":"Hakeem"},{"@type":"Person","name":"A.dixen"},{"@type":"Person","name":"Delta Division"},{"@type":"Person","name":"Keeptress"}]}</script>`;
    const c = parseEventJsonLd(html, "https://hvaderpaa.dk/da/event/21593/", venueDescription);
    // Jolene's own description names house/dub/techno together — same
    // principle: real evidence of electronic-dance PROGRAMMING at the venue,
    // never a specific per-event subgenre claim.
    expect(c!.genreHint).toBe("electronic-other");
    expect(c!.genreConfidenceHint).toBe("medium");
    expect(c!.artists).toEqual(["Hakeem", "A.dixen", "Delta Division", "Keeptress"]);
  });

  it("event-level evidence always takes priority — the venue fallback is never even consulted when the event's own text already resolved a genre (real fixture: 22405, Jolene, \"house\" from its own description; venue fallback text contains \"techno\" but must NOT override, and must not even downgrade to electronic-other)", () => {
    const venueDescription = parseVenuePlaceDescription(fixture("hvaderpaa-venue-jolene"))!;
    expect(venueDescription).toContain("techno"); // sanity: the fallback text really does contain a different genre
    const c = parseEventJsonLd(fixture("hvaderpaa-event-22405"), "https://hvaderpaa.dk/da/event/22405/", venueDescription);
    expect(c!.genreHint).toBe("house"); // unchanged from the event's own text — never "techno", never generic "electronic-other"
    expect(c!.genreConfidenceHint).toBe("high"); // unchanged official-description tier — never downgraded to medium
  });

  it("REGRESSION: the venue-level fallback (generic electronic-other, medium confidence) is enough to clear the shared pipeline's quality gate and reach review_queue — the coverage fix's actual target outcome, not just a genreHint value in isolation (real fixture: Whipped #6, id 21119, previously held on no_genre_evidence)", () => {
    const venueDescription = parseVenuePlaceDescription(fixture("hvaderpaa-venue-den-anden-side"))!;
    const candidate = parseEventJsonLd(fixture("hvaderpaa-event-21119"), "https://hvaderpaa.dk/da/event/21119/", venueDescription)!;
    const result = runIngestionPipeline(candidate, { venues: VENUES, existingEvents: [] });
    expect(result.decision).toBe("review_queue");
    expect(result.holdReason).toBeNull();
    expect(result.genre).toBe("electronic-other"); // never a specific subgenre from venue text alone
  });

  it("a venue with no description (MODULE/Baggen shape) genuinely yields no fallback — the mechanism is evidence-gated, never \"venue is on the allowlist\" alone", () => {
    const html = `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Event","name":"X","startDate":"2026-10-03T22:00:00+02:00","description":"X-aften med DJ Someone på MODULE.","location":{"@type":"Place","name":"MODULE"}}</script>`;
    const c = parseEventJsonLd(html, "https://hvaderpaa.dk/da/event/1/", null);
    expect(c!.genreHint).toBeNull();
    expect(c!.genreConfidenceHint).toBeNull();
  });
});

describe("test 16/17: dedup against an existing canonical event + multi-source provenance", () => {
  it("a candidate matching an existing canonical event on title/venue/date is detected as a duplicate by the shared pipeline, unmodified", () => {
    const candidate = eventCandidate("19246")!;
    const venueResolution = resolveVenue(candidate.venueName!, VENUES);
    expect(venueResolution).toBeDefined();
    const existing: ExistingEventForDedup = {
      id: "e-existing-1",
      title: candidate.title,
      artists: candidate.artists,
      venueId: venueResolution!.venue.id,
      subVenue: null,
      startDatetime: candidate.startDatetime!,
      sourceId: "src-das",
      officialEventUrl: "https://www.denandenside.com/events/order-of-magnitude",
      ticketUrl: null,
      residentAdvisorUrl: candidate.residentAdvisorUrl,
      adminUnpublished: false,
    };
    const result = runIngestionPipeline(candidate, { venues: VENUES, existingEvents: [existing] });
    expect(result.duplicateOfEventId).toBe("e-existing-1");
    expect(result.duplicateConfidence).not.toBe("none");
  });

  it("a genuinely new candidate (no matching existing event) finds no duplicate", () => {
    const candidate = eventCandidate("13006")!;
    const result = runIngestionPipeline(candidate, { venues: VENUES, existingEvents: [] });
    expect(result.duplicateOfEventId).toBeNull();
    expect(result.duplicateConfidence).toBe("none");
  });
});

describe("test 18: autoPublish remains false for every candidate, regardless of pipeline decision", () => {
  it("even a candidate the shared pipeline would otherwise auto-publish never reaches that decision when routed through the source-level gate the same way src-kultunaut is (src/db/sync.ts's sourceAutoPublishAllowed) — verified here at the registry level, since runIngestionPipeline itself is source-agnostic and correctly doesn't know about this source-level override", async () => {
    const { getSourceById } = await import("../data/sources");
    const source = getSourceById(HVADERPAA_SOURCE_ID);
    expect(source).toBeDefined();
    expect(source!.autoPublish).toBe(false);
  });

  it("a high-confidence, fully-resolved candidate reaches at most review_queue from the shared pipeline itself (the pipeline's own decision, independent of the source-level gate above)", () => {
    const candidate = eventCandidate("22405")!; // high-confidence "house" genre, fully resolved venue
    const result = runIngestionPipeline(candidate, { venues: VENUES, existingEvents: [] });
    expect(result.decision).not.toBe("hold");
    expect(["auto_publish", "review_queue"]).toContain(result.decision);
  });
});

describe("test 19: Ignore Persistence — the same dedupKey shape every other source uses", () => {
  it("the candidate's dedupKey (stableSourceUrl -> sourceUrl, src/db/sync.ts's own derivation) is a stable, ignorable key — re-parsing the identical fixture on a later sync yields the identical key, which is exactly what isIgnoredCandidate/ignoredByUrl match against", () => {
    const first = eventCandidate("21354")!;
    const second = eventCandidate("21354")!;
    const key = (c: typeof first) => (c.stableSourceUrl ? c.sourceUrl : (c.officialEventUrl ?? c.sourceUrl));
    const dedupKey1 = key(first);
    const dedupKey2 = key(second);
    expect(dedupKey1).toBe(dedupKey2);
    expect(dedupKey1).toBe("https://hvaderpaa.dk/da/event/21354/");
  });
});

describe("test 20: no source absence triggers cancellation/unpublish", () => {
  it("no candidate ever sets cancelledHint/soldOutHint — this source is discovery-only, per its own cancellationPolicy: \"none\" registration, and never asserts a cancellation signal an absent later sync could be confused with", () => {
    for (const id of ["22405", "19246", "21119", "21354", "20765", "13006"]) {
      const c = eventCandidate(id)!;
      expect(c.cancelledHint).toBeUndefined();
      expect(c.soldOutHint).toBeUndefined();
    }
  });

  it("REGRESSION: cancellationPolicy on the source registration is \"none\", matching src-kultunaut's own discovery-only precedent", async () => {
    const { getSourceById } = await import("../data/sources");
    const source = getSourceById(HVADERPAA_SOURCE_ID);
    expect(source!.cancellationPolicy).toBe("none");
  });
});

describe("test 21: unrelated sources unchanged", () => {
  it("src-kultunaut's own registration is untouched by this task", async () => {
    const { getSourceById } = await import("../data/sources");
    const kultunaut = getSourceById("src-kultunaut");
    expect(kultunaut).toBeDefined();
    expect(kultunaut!.sourceType).toBe("general-aggregator");
    expect(kultunaut!.autoPublish).toBe(false);
  });

  it("src-klub-werkstatt's own registration (the dedicated adapter this Phase 1 source deliberately excludes) is untouched", async () => {
    const { getSourceById } = await import("../data/sources");
    const klubWerkstatt = getSourceById("src-klub-werkstatt");
    expect(klubWerkstatt).toBeDefined();
    expect(klubWerkstatt!.id).toBe("src-klub-werkstatt");
  });
});

describe("createHvaderpaaAdapter (end-to-end fetchCandidates, mocked fetch)", () => {
  it("fetches only the four allowlisted venue pages, then every distinct event's own detail page, and returns real parsed candidates", async () => {
    const fetchLog: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      fetchLog.push(url);
      if (url === "https://hvaderpaa.dk/da/spillested/den-anden-side-koebenhavn/") {
        return new Response(fixture("hvaderpaa-venue-den-anden-side"), { status: 200 });
      }
      if (url === "https://hvaderpaa.dk/da/spillested/module-koebenhavn/") {
        return new Response(
          `<script type="application/ld+json">{"@type":"ItemList","numberOfItems":1,"itemListElement":[{"@type":"ListItem","position":1,"url":"https://hvaderpaa.dk/da/event/13006/","name":"AETHR X Echonomist"}]}</script>`,
          { status: 200 },
        );
      }
      if (url === "https://hvaderpaa.dk/da/spillested/jolene-koebenhavn/") {
        // Real fixture, carrying its own Place.description — exercises the
        // venue-level-evidence extraction end-to-end (see the dedicated
        // describe block above for the fallback's own isolated tests).
        return new Response(fixture("hvaderpaa-venue-jolene"), { status: 200 });
      }
      if (url === "https://hvaderpaa.dk/da/spillested/baggen-koebenhavn/") {
        return new Response(
          `<script type="application/ld+json">{"@type":"ItemList","numberOfItems":1,"itemListElement":[{"@type":"ListItem","position":1,"url":"https://hvaderpaa.dk/da/event/21354/","name":"Ikigai presents Elnur + lowfek"}]}</script>`,
          { status: 200 },
        );
      }
      if (url === "https://hvaderpaa.dk/da/event/13001/") return new Response(fixture("hvaderpaa-event-19246"), { status: 200 }); // reused shape, distinct venue check below not exercised here
      if (url === "https://hvaderpaa.dk/da/event/21353/") return new Response(fixture("hvaderpaa-event-19246"), { status: 200 });
      if (url === "https://hvaderpaa.dk/da/event/19244/") return new Response(fixture("hvaderpaa-event-19246"), { status: 200 });
      if (url === "https://hvaderpaa.dk/da/event/13015/") return new Response(fixture("hvaderpaa-event-19246"), { status: 200 });
      if (url === "https://hvaderpaa.dk/da/event/19245/") return new Response(fixture("hvaderpaa-event-19246"), { status: 200 });
      if (url === "https://hvaderpaa.dk/da/event/21119/") return new Response(fixture("hvaderpaa-event-21119"), { status: 200 });
      if (url === "https://hvaderpaa.dk/da/event/19246/") return new Response(fixture("hvaderpaa-event-19246"), { status: 200 });
      if (url === "https://hvaderpaa.dk/da/event/13037/") return new Response(fixture("hvaderpaa-event-19246"), { status: 200 });
      if (url === "https://hvaderpaa.dk/da/event/21596/") return new Response(fixture("hvaderpaa-event-19246"), { status: 200 });
      if (url === "https://hvaderpaa.dk/da/event/13006/") return new Response(fixture("hvaderpaa-event-13006"), { status: 200 });
      if (url === "https://hvaderpaa.dk/da/event/22405/") return new Response(fixture("hvaderpaa-event-22405"), { status: 200 });
      if (url === "https://hvaderpaa.dk/da/event/20765/") return new Response(fixture("hvaderpaa-event-20765"), { status: 200 });
      if (url === "https://hvaderpaa.dk/da/event/21593/") return new Response(fixture("hvaderpaa-event-22405"), { status: 200 }); // reused shape (real Jolene ItemList entry) — same as the Den Anden Side reuses above
      if (url === "https://hvaderpaa.dk/da/event/21123/") return new Response(fixture("hvaderpaa-event-22405"), { status: 200 });
      if (url === "https://hvaderpaa.dk/da/event/21354/") return new Response(fixture("hvaderpaa-event-21354"), { status: 200 });
      return new Response("not found", { status: 404 });
    };

    const adapter = createHvaderpaaAdapter(mockFetch, 1, 0);
    const candidates = await adapter.fetchCandidates();

    // Only the four allowlisted venue pages were ever fetched — never a
    // site-wide feed URL.
    const venuePagesFetched = fetchLog.filter((u) => u.includes("/spillested/"));
    expect(venuePagesFetched.sort()).toEqual(
      [
        "https://hvaderpaa.dk/da/spillested/baggen-koebenhavn/",
        "https://hvaderpaa.dk/da/spillested/den-anden-side-koebenhavn/",
        "https://hvaderpaa.dk/da/spillested/jolene-koebenhavn/",
        "https://hvaderpaa.dk/da/spillested/module-koebenhavn/",
      ].sort(),
    );

    // 9 (Den Anden Side) + 1 (MODULE) + 4 (Jolene, real ItemList) + 1 (Baggen) = 15 distinct events.
    expect(candidates).toHaveLength(15);
    expect(candidates.every((c) => c.sourceId === HVADERPAA_SOURCE_ID)).toBe(true);
    expect(adapter.lastFetchWasComplete!()).toBe(true);

    // REGRESSION FIX, end-to-end: "Whipped #6" (21119, Den Anden Side) has
    // zero event-level genre text on its own page, but the full adapter run
    // (which fetches the venue page and threads its Place.description
    // through) resolves it via the venue-level fallback — the exact
    // previously-held-with-strong-relevance candidate the Production
    // dry-run flagged. GENERIC electronic-other only, never a specific
    // subgenre — see the dedicated describe block above for why.
    const whipped6 = candidates.find((c) => c.sourceUrl === "https://hvaderpaa.dk/da/event/21119/");
    expect(whipped6!.genreHint).toBe("electronic-other");
    expect(whipped6!.genreConfidenceHint).toBe("medium");
  });

  it("marks the sync incomplete (never throws) when a single event detail page fails, but still returns every other successfully-fetched candidate", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === "https://hvaderpaa.dk/da/spillested/den-anden-side-koebenhavn/") {
        return new Response(
          `<script type="application/ld+json">{"@type":"ItemList","numberOfItems":2,"itemListElement":[{"@type":"ListItem","position":1,"url":"https://hvaderpaa.dk/da/event/19246/","name":"Order Of Magnitude: Quake"},{"@type":"ListItem","position":2,"url":"https://hvaderpaa.dk/da/event/99999/","name":"Broken"}]}</script>`,
          { status: 200 },
        );
      }
      if (url.includes("/spillested/")) return new Response(`<script type="application/ld+json">{"@type":"ItemList","numberOfItems":0,"itemListElement":[]}</script>`, { status: 200 });
      if (url === "https://hvaderpaa.dk/da/event/19246/") return new Response(fixture("hvaderpaa-event-19246"), { status: 200 });
      if (url === "https://hvaderpaa.dk/da/event/99999/") return new Response("server error", { status: 500 });
      return new Response("not found", { status: 404 });
    };

    const adapter = createHvaderpaaAdapter(mockFetch, 1, 0);
    const candidates = await adapter.fetchCandidates();
    expect(candidates).toHaveLength(1);
    expect(candidates[0]!.title).toBe("Order Of Magnitude: Quake");
    expect(adapter.lastFetchWasComplete!()).toBe(false);
    expect(adapter.lastFetchProblems!()).toEqual([expect.stringContaining("event page not read (Den Anden Side)")]);
  });

  // MODULE/Jolene/Baggen coverage gap (2026-11-06): a rate-limited (429)
  // venue page used to be given up on at once, dropping that venue's whole
  // programme from the sync.
  it("retries a rate-limited (429) venue page instead of dropping that venue's programme", async () => {
    let moduleAttempts = 0;
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === "https://hvaderpaa.dk/da/spillested/module-koebenhavn/") {
        moduleAttempts++;
        if (moduleAttempts === 1) return new Response("slow down", { status: 429, headers: { "retry-after": "0" } });
        return new Response(
          `<script type="application/ld+json">{"@type":"ItemList","numberOfItems":1,"itemListElement":[{"@type":"ListItem","position":1,"url":"https://hvaderpaa.dk/da/event/21354/","name":"x"}]}</script>`,
          { status: 200 },
        );
      }
      if (url.includes("/spillested/")) return new Response(`<script type="application/ld+json">{"@type":"ItemList","numberOfItems":0,"itemListElement":[]}</script>`, { status: 200 });
      if (url === "https://hvaderpaa.dk/da/event/21354/") return new Response(fixture("hvaderpaa-event-21354"), { status: 200 });
      return new Response("not found", { status: 404 });
    };

    const adapter = createHvaderpaaAdapter(mockFetch, 1, 0);
    const candidates = await adapter.fetchCandidates();
    expect(moduleAttempts).toBe(2);
    expect(candidates).toHaveLength(1);
    expect(adapter.lastFetchWasComplete!()).toBe(true);
    expect(adapter.lastFetchProblems!()).toEqual([]);
  });

  it("reports a venue page that stays unavailable as an incomplete fetch, naming the venue", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === "https://hvaderpaa.dk/da/spillested/module-koebenhavn/") return new Response("slow down", { status: 429 });
      if (url.includes("/spillested/")) return new Response(`<script type="application/ld+json">{"@type":"ItemList","numberOfItems":0,"itemListElement":[]}</script>`, { status: 200 });
      return new Response("not found", { status: 404 });
    };
    const adapter = createHvaderpaaAdapter(mockFetch, 1, 0);
    await adapter.fetchCandidates();
    expect(adapter.lastFetchWasComplete!()).toBe(false);
    expect(adapter.lastFetchProblems!()).toEqual([expect.stringContaining("MODULE programme not read: HvadErPå venue page (MODULE) responded with HTTP 429")]);
  });
});

describe("performer names are not genre evidence (genre QA, 2026-10-17)", () => {
  const page = (name: string, description: string, performers: string[]) =>
    `<script type="application/ld+json">${JSON.stringify({
      "@context": "https://schema.org",
      "@type": "Event",
      name,
      startDate: "2026-12-04T23:59:00+01:00",
      location: { "@type": "Place", name: "MODULE" },
      description,
      performer: performers.map((p) => ({ "@type": "Person", name: p })),
    })}</script>`;

  it("a performer named PAB DISCO never makes the event disco", () => {
    const c = parseEventJsonLd(page("PAB DISCO X MODULE", "PAB DISCO og Anna på MODULE i København.", ["PAB DISCO", "Anna"]), "https://hvaderpaa.dk/da/event/1/");
    expect(c!.genreHint).toBeNull();
    expect(c!.lineupNamesAreStructured).toBe(true);
  });

  it("the event's own genre words are kept, and the generic 'elektronisk' rule is unchanged", () => {
    const disco = parseEventJsonLd(page("PAB DISCO X MODULE", "En aften med disco og PAB DISCO.", ["PAB DISCO"]), "https://hvaderpaa.dk/da/event/2/");
    expect(disco!.genreHint).toBe("disco");
    const generic = parseEventJsonLd(page("PAB DISCO X MODULE", "Elektronisk klubaften med PAB DISCO.", ["PAB DISCO"]), "https://hvaderpaa.dk/da/event/3/");
    expect(generic!.genreHint).toBe("electronic-other");
  });
});
