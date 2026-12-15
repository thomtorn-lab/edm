import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  parsePumpehusetConcertsJson,
  parseDanishDate,
  parseDotTime,
  extractEventDateAndTime,
  extractLineupFromBodyLines,
  extractGenreTags,
  isLikelyDanish,
  createPumpehusetAdapter,
  PUMPEHUSET_SOURCE_ID,
  PUMPEHUSET_AJAX_URL,
} from "./pumpehusetAdapter";

/**
 * `pumpehuset-fetch-concerts.json` is a real, unmodified recording of a
 * POST to https://pumpehuset.dk/wp-admin/admin-ajax.php
 * (action=fetch_concerts&genres=Elektronisk&sort=concert_date&pageAmount=50)
 * — fetched via inspect-source.yml's reachability mode (2026-08-20), since
 * this is the exact call the site's own frontend (a Vue app) makes to
 * render its genre-filtered programme. Not fabricated: every value
 * asserted below is exactly what the live source returned.
 *
 * `pumpehuset-detail-witchz.html` is a real, unmodified recording of
 * https://pumpehuset.dk/koncerter/witchz/, one of the events in the fixture
 * above — carries the door/show time this adapter needs but the listing
 * response doesn't.
 */
const CONCERTS_FIXTURE_PATH = path.join(__dirname, "__fixtures__", "pumpehuset-fetch-concerts.json");
const CONCERTS_JSON = readFileSync(CONCERTS_FIXTURE_PATH, "utf-8");
const WITCHZ_DETAIL_HTML = readFileSync(path.join(__dirname, "__fixtures__", "pumpehuset-detail-witchz.html"), "utf-8");
/**
 * `pumpehuset-detail-byhaven-love-rave.html` is a real, unmodified
 * recording of https://pumpehuset.dk/koncerter/byhaven-love-rave-16/ — a
 * free-entry "Byhaven" pop-up night, structurally different in kind from a
 * ticketed show (Fri entré instead of a kr. price), used to confirm the
 * same door/show-time card exists and parses correctly for this event type
 * too.
 */
const BYHAVEN_DETAIL_HTML = readFileSync(path.join(__dirname, "__fixtures__", "pumpehuset-detail-byhaven-love-rave.html"), "utf-8");
/**
 * `pumpehuset-detail-afro-sundown-fest.html` is a real, unmodified recording
 * of https://pumpehuset.dk/koncerter/byhaven-afro-sundown-fest/ (fetched via
 * inspect-source.yml's reachability mode, 2026-08-21 — Data Quality & Trust
 * follow-up review) — its own body text states its lineup as "DJ lineup:"
 * followed by a single comma-separated line ("Bullet, Panda, Sule, Xzyl,
 * Ynxg Irie, Jayce + MC Mazi"), a shape the original one-name-per-line
 * "Line-Up:" extractor didn't recognize at all, so this adapter previously
 * only ever extracted the generic title-derived placeholder "Afro Sundown
 * Fest" as the sole "artist".
 */
const AFRO_SUNDOWN_DETAIL_HTML = readFileSync(path.join(__dirname, "__fixtures__", "pumpehuset-detail-afro-sundown-fest.html"), "utf-8");
/**
 * `pumpehuset-detail-shrek-rave.html` is a real, unmodified recording of
 * https://pumpehuset.dk/koncerter/shrek-rave/ (fetched via inspect-source.yml's
 * reachability mode, 2026-08-30 — first-party source completeness audit).
 * This event is the real, live counterexample that exposed the Pumpehuset
 * multi-genre-tag completeness bug: fetch_concerts' own listing record
 * reduces it to a single genre, "Pop" (confirmed via this same page's own
 * GTM dataLayer marker, `genreName: 'Pop'`), even though this exact page
 * itself links three real tags — Pop, Indie, and Elektronisk (see
 * parsePumpehusetConcertsJson's and extractGenreTags's doc comments).
 */
const SHREK_RAVE_DETAIL_HTML = readFileSync(path.join(__dirname, "__fixtures__", "pumpehuset-detail-shrek-rave.html"), "utf-8");

describe("parseDanishDate", () => {
  it("parses a real listing date", () => {
    expect(parseDanishDate("20. aug 2026")).toEqual({ year: 2026, month: 8, day: 20 });
  });
  it("parses a real detail-page date", () => {
    expect(parseDanishDate("13. sep 2026")).toEqual({ year: 2026, month: 9, day: 13 });
  });
  it("parses every Danish month abbreviation", () => {
    expect(parseDanishDate("1. jan 2027")).toEqual({ year: 2027, month: 1, day: 1 });
    expect(parseDanishDate("1. maj 2027")).toEqual({ year: 2027, month: 5, day: 1 });
    expect(parseDanishDate("1. okt 2027")).toEqual({ year: 2027, month: 10, day: 1 });
  });
  it("returns null for unrecognized text, never guesses", () => {
    expect(parseDanishDate("TBA")).toBeNull();
    expect(parseDanishDate("")).toBeNull();
    expect(parseDanishDate("32. aug 2026")).toBeNull();
  });
});

describe("parseDotTime", () => {
  it("parses a real door/show time", () => {
    expect(parseDotTime("20.00")).toEqual({ hour: 20, minute: 0 });
    expect(parseDotTime("21.00")).toEqual({ hour: 21, minute: 0 });
  });
  it("returns null for unrecognized text, never guesses", () => {
    expect(parseDotTime("TBA")).toBeNull();
    expect(parseDotTime("25.00")).toBeNull();
    expect(parseDotTime("20:00")).toBeNull(); // colon, not this site's dot format
  });
});

describe("extractEventDateAndTime — real detail-page fixtures", () => {
  it("extracts the real date and prefers the show-start time over doors (ticketed show, WITCHZ)", () => {
    const result = extractEventDateAndTime(WITCHZ_DETAIL_HTML);
    expect(result).toEqual({ dateKey: { year: 2026, month: 9, day: 13 }, hour: 21, minute: 0 });
  });

  it("parses a free-entry Byhaven pop-up night the same way", () => {
    const result = extractEventDateAndTime(BYHAVEN_DETAIL_HTML);
    expect(result).toEqual({ dateKey: { year: 2026, month: 8, day: 23 }, hour: 15, minute: 0 });
  });
});

describe("extractGenreTags — real detail-page fixture (multi-genre completeness fix)", () => {
  // Admin Discovery Queue cleanup quality audit, 2026-09-06 — corrected: the
  // fixture's "Indie" and "Elektronisk" tags were never Shrek Rave's own —
  // real evidence (both the fixture's own `dataLayer.push({'event':
  // 'Genre', 'genreName': 'Pop'})` line AND its own single tag button, both
  // well before the `related-events` marker) shows Shrek Rave's own tag is
  // "Pop" alone; "Indie" belongs to a related "twilight-rave" suggestion and
  // "Elektronisk" to a related "byhaven-sonicfest-2" suggestion, further
  // down the SAME page — a real, live MNEK/The EPIC Drag Show bug (both
  // similarly credited with a related suggestion's "Elektronisk" tag) traced
  // back to this same fixture's original, unscoped read.
  it("reads only the tags an event's own detail page states for ITSELF, not a related-event suggestion elsewhere on the same page (Shrek Rave's own tag is just Pop; Indie/Elektronisk belong to two different suggested events further down)", () => {
    const tags = extractGenreTags(SHREK_RAVE_DETAIL_HTML);
    expect(tags).toEqual(["Pop"]);
  });

  it("still reads every genre tag a real detail page links when they all sit before the related-events marker (multi-tag completeness, unaffected by the scoping fix)", () => {
    const html =
      '<a href="/program?genre=Pop">Pop</a><a href="/program?genre=Indie">Indie</a><a href="/program?genre=Elektronisk">Elektronisk</a><div class="related-events default-grid"><a href="/program?genre=Rock">Rock</a></div>';
    const tags = extractGenreTags(html);
    expect(tags).toEqual(expect.arrayContaining(["Pop", "Indie", "Elektronisk"]));
    expect(tags).not.toContain("Rock");
    expect(tags.length).toBe(3);
  });

  it("returns an empty array when a page has no genre tag links", () => {
    expect(extractGenreTags("<html><body>No genre links here.</body></html>")).toEqual([]);
  });
});

describe("parsePumpehusetConcertsJson — real fetch_concerts fixture", () => {
  const events = parsePumpehusetConcertsJson(CONCERTS_JSON);

  it("parses every genre-filtered concert in the fixture", () => {
    expect(events.length).toBe(27);
  });

  it("every candidate carries this source's id and a null startDatetime (resolved later from the detail page)", () => {
    for (const e of events) {
      expect(e.sourceId).toBe(PUMPEHUSET_SOURCE_ID);
      expect(e.startDatetime).toBeNull();
      expect(e.venueName).toBe("Pumpehuset");
    }
  });

  it("extracts a single-headliner show with a ticket link (WITCHZ)", () => {
    const e = events.find((ev) => ev.officialEventUrl === "https://pumpehuset.dk/koncerter/witchz/");
    expect(e).toBeDefined();
    expect(e!.title).toBe("WITCHZ");
    expect(e!.artists).toEqual(["WITCHZ"]);
    expect(e!.ticketUrl).toBe("https://www.ticketmaster.dk/event/670950875?language=da-dk&brand=dk_livenation");
    expect(e!.priceFrom).toBe(260);
    expect(e!.description).toBeNull(); // no support_bands bios for this event — never invented
  });

  it("extracts support-band names and bios as artists/description when present (MASTER BOOT RECORD + Fulci)", () => {
    const e = events.find((ev) => ev.officialEventUrl === "https://pumpehuset.dk/koncerter/master-boot-record-fulci/");
    expect(e).toBeDefined();
    expect(e!.artists).toEqual(["Fulci", "MASTER BOOT RECORD", "arottenbit"]);
    expect(e!.description).toContain("Master Boot Record");
  });

  it("recognizes free-entry events and reports priceFrom 0 (Byhaven pop-up nights)", () => {
    const e = events.find((ev) => ev.officialEventUrl === "https://pumpehuset.dk/koncerter/byhaven-love-rave-16/");
    expect(e).toBeDefined();
    expect(e!.priceFrom).toBe(0);
  });

  it("keeps the headliner when the venue labels its support acts 'Support:' (MPH 360° XP)", () => {
    // Real fixture record: support_bands = [{ band_name: "Support: Parashoot + Lisa Fosmark" }].
    // Previously that label string became the event's ONLY artist and the headliner was dropped.
    const e = events.find((ev) => ev.officialEventUrl === "https://pumpehuset.dk/koncerter/mph-360-xp-guests/");
    expect(e!.artists).toEqual(["MPH 360° XP", "Parashoot", "Lisa Fosmark"]);
  });

  it("puts the title headliner first and strips the 'Support:' label for a single labelled support act (nimino shape)", () => {
    const json = JSON.stringify([
      {
        title: "nimino",
        image: false,
        support_bands: [{ band_name: "Support: Montee", band_description: "", image: false, spotify: "" }],
        custom_support_title: "",
        hide_support_title: false,
        date: "15. okt",
        date_list: "15. okt",
        year_list: "2026",
        price: "300 kr.",
        ticket_link: "",
        ticket_status: "",
        link: "https://pumpehuset.dk/koncerter/nimino/",
        genre: "Elektronisk",
      },
    ]);
    const [e] = parsePumpehusetConcertsJson(json);
    expect(e.artists).toEqual(["nimino", "Montee"]);
  });

  it("parses a 'fra <n>' (from) price as its numeric floor (MPH 360° XP)", () => {
    const e = events.find((ev) => ev.officialEventUrl === "https://pumpehuset.dk/koncerter/mph-360-xp-guests/");
    expect(e).toBeDefined();
    expect(e!.priceFrom).toBe(225);
  });

  it("credits the venue's own genre field as official-source-metadata evidence when no specific subgenre is named (WITCHZ)", () => {
    const e = events.find((ev) => ev.officialEventUrl === "https://pumpehuset.dk/koncerter/witchz/");
    expect(e!.genreHint).toBe("electronic-other");
    expect(e!.genreConfidenceHint).toBe("high");
  });

  it("sharpens to a specific subgenre when the venue's own title text names one, still at high confidence (Origin Of Trance)", () => {
    const e = events.find((ev) => ev.officialEventUrl === "https://pumpehuset.dk/koncerter/origin-of-trance-30-years-of-etnica-celebration/");
    expect(e).toBeDefined();
    expect(e!.genreHint).toBe("trance");
    expect(e!.genreConfidenceHint).toBe("high");
  });

  it("recognizes a Resident Advisor ticket link (MPH 360° XP)", () => {
    const e = events.find((ev) => ev.officialEventUrl === "https://pumpehuset.dk/koncerter/mph-360-xp-guests/");
    expect(e!.residentAdvisorUrl).toBe("https://ra.co/events/2464279");
  });

  it("never throws on malformed input", () => {
    expect(parsePumpehusetConcertsJson("not json")).toEqual([]);
    expect(parsePumpehusetConcertsJson("{}")).toEqual([]);
    expect(parsePumpehusetConcertsJson("[{}]")).toEqual([]); // missing title/link — skipped, not thrown
  });
});

describe("parsePumpehusetConcertsJson — role-labelled support_bands keep the headliner (Otto Knows, Omar S, Elsked)", () => {
  // support_bands values below are exactly what Pumpehuset's live
  // fetch_concerts returned on 2026-12-15 (read via inspect-source.yml's
  // reachability mode); Otto Knows (5 Dec 2026) had left the listing by
  // then, and its single "Efterfest" entry is taken from its own detail
  // page (https://pumpehuset.dk/koncerter/otto-knows/), which shows the
  // role with no act named.
  function concert(title: string, slug: string, bandNames: string[] | false) {
    return {
      title,
      image: false,
      support_bands: bandNames === false ? false : bandNames.map((band_name) => ({ band_name, band_description: "", image: false, spotify: "" })),
      custom_support_title: "",
      hide_support_title: false,
      date: "30. jan",
      date_list: "30. jan",
      year_list: "2027",
      price: "350 kr.",
      ticket_link: "",
      ticket_status: "",
      link: `https://pumpehuset.dk/koncerter/${slug}/`,
      genre: "Elektronisk",
    };
  }
  const parseOne = (c: ReturnType<typeof concert>) => parsePumpehusetConcertsJson(JSON.stringify([c]))[0];

  it("keeps the headliner and drops a role word with no act named (Otto Knows: [\"Efterfest\"])", () => {
    expect(parseOne(concert("Otto Knows", "otto-knows", ["Efterfest"])).artists).toEqual(["Otto Knows"]);
  });

  it("keeps the headliner and adds the after-party act without its label (Omar S: [\"Efterfest: Klaus Boss\"])", () => {
    expect(parseOne(concert("Omar S", "omar-s", ["Efterfest: Klaus Boss"])).artists).toEqual(["Omar S", "Klaus Boss"]);
  });

  it("keeps the headliner and adds pre- and after-party acts individually (Elsked)", () => {
    expect(parseOne(concert("Elsked", "elsked", ["Preparty: Talons", "Afterparty: ELOQ"])).artists).toEqual(["Elsked", "Talons", "ELOQ"]);
    expect(parseOne(concert("Elsked", "elsked-2", ["Preparty: Dokkedal ", "Afterparty: Farveblind"])).artists).toEqual(["Elsked", "Dokkedal", "Farveblind"]);
  });

  it("keeps unlabelled acts and adds the title headliner when another entry carries a role (SHERELLE)", () => {
    expect(parseOne(concert("SHERELLE", "sherelle", ["Deb Foam ", "N.E.GIRL", "Afters: Gavnlig "])).artists).toEqual(["SHERELLE", "Deb Foam", "N.E.GIRL", "Gavnlig"]);
  });

  it("removes standalone role words and duplicates", () => {
    expect(parseOne(concert("Omar S", "omar-s", ["Support:", "Omar S", "Efterfest: Klaus Boss", "Efterfest: klaus boss", "Afterparty"])).artists).toEqual(["Omar S", "Klaus Boss"]);
  });

  it("does not make an event or festival name an artist when the title is not a real act", () => {
    expect(parseOne(concert("Relevance 2027 - Ten Year Anniversary", "relevance-2027", ["Efterfest: Klaus Boss"])).artists).toEqual(["Klaus Boss"]);
    expect(parseOne(concert("Relevance 2027 - Ten Year Anniversary", "relevance-2027", ["Efterfest"])).artists).toEqual([]);
  });

  it("leaves an unlabelled lineup list exactly as the venue gives it — the title is not added", () => {
    expect(parseOne(concert("Vinterbyhaven 2027", "vinterbyhaven-2027", ["Klara Vibeke", "GIMI", "xenia", "Pen Gutt"])).artists).toEqual(["Klara Vibeke", "GIMI", "xenia", "Pen Gutt"]);
    expect(parseOne(concert("Byhaven: tusind.tanker + e.r.a.s.e.r.h.e.ad", "byhaven-tusind-tanker", ["tusind.tanker", "e.r.a.s.e.r.h.e.ad"])).artists).toEqual(["tusind.tanker", "e.r.a.s.e.r.h.e.ad"]);
  });

  it("still falls back to the title when there are no support_bands (unchanged)", () => {
    expect(parseOne(concert("Mala", "mala", false)).artists).toEqual(["Mala"]);
  });

  it("keeps the recorded fixture's Support-labelled, unlabelled and title-only shapes unchanged", () => {
    const byUrl = new Map(parsePumpehusetConcertsJson(CONCERTS_JSON).map((e) => [e.officialEventUrl, e.artists]));
    expect(byUrl.get("https://pumpehuset.dk/koncerter/mph-360-xp-guests/")).toEqual(["MPH 360° XP", "Parashoot", "Lisa Fosmark"]);
    expect(byUrl.get("https://pumpehuset.dk/koncerter/master-boot-record-fulci/")).toEqual(["Fulci", "MASTER BOOT RECORD", "arottenbit"]);
    expect(byUrl.get("https://pumpehuset.dk/koncerter/witchz/")).toEqual(["WITCHZ"]);
  });
});

describe("parsePumpehusetConcertsJson — multi-genre completeness fix (Shrek Rave root cause)", () => {
  it("keeps a candidate whose listing genre isn't Elektronisk, instead of dropping it — genreHint left null for enrichWithShowTimes to resolve from the real detail-page tag list", () => {
    const json = JSON.stringify([
      {
        title: "Shrek Rave",
        link: "https://pumpehuset.dk/koncerter/shrek-rave/",
        genre: "Pop", // the listing's own single primary genre — real, live value
      },
    ]);
    const [e] = parsePumpehusetConcertsJson(json);
    expect(e).toBeDefined();
    expect(e.title).toBe("Shrek Rave");
    expect(e.genreHint).toBeNull();
    expect(e.genreConfidenceHint).toBeNull();
  });

  it("still credits genre immediately when the listing's own genre field already says Elektronisk (no regression for the common case)", () => {
    const json = JSON.stringify([
      {
        title: "Test Show",
        link: "https://pumpehuset.dk/koncerter/test-show/",
        genre: "Elektronisk",
      },
    ]);
    const [e] = parsePumpehusetConcertsJson(json);
    expect(e.genreHint).toBe("electronic-other");
    expect(e.genreConfidenceHint).toBe("high");
  });

  it("keeps a candidate with a missing/empty genre field the same way — never drops on genre alone at listing time", () => {
    const json = JSON.stringify([{ title: "No Genre Listed", link: "https://pumpehuset.dk/koncerter/no-genre-listed/" }]);
    const [e] = parsePumpehusetConcertsJson(json);
    expect(e).toBeDefined();
    expect(e.genreHint).toBeNull();
  });
});

describe("parsePumpehusetConcertsJson — ticket_status lifecycle signal (event lifecycle/status handling, 2026-08-28)", () => {
  const events = parsePumpehusetConcertsJson(CONCERTS_JSON);

  it("does not flag soldOut/cancelled for a real 'Få tilbage' (few tickets left) concert — still purchasable, not sold out", () => {
    const e = events.find((ev) => ev.officialEventUrl === "https://pumpehuset.dk/koncerter/mph-360-xp-guests/");
    expect(e).toBeDefined();
    expect(e!.soldOutHint).toBeNull();
    expect(e!.cancelledHint).toBeNull();
  });

  it("does not flag soldOut/cancelled for a real 'Flyttet' (moved) concert — ambiguous on its own, left to the generic date-diff mechanism instead of guessed here", () => {
    const e = events.find((ev) => ev.officialEventUrl === "https://pumpehuset.dk/koncerter/tonser/");
    expect(e).toBeDefined();
    expect(e!.soldOutHint).toBeNull();
    expect(e!.cancelledHint).toBeNull();
  });

  it("every normally-on-sale concert in the fixture has null soldOut/cancelled hints — never guessed from an unrecognized status", () => {
    for (const e of events) {
      expect(e.soldOutHint).toBeNull();
      expect(e.cancelledHint).toBeNull();
    }
  });

  it("recognizes an explicit 'Udsolgt' (sold out) ticket_status", () => {
    const json = JSON.stringify([
      {
        title: "Test Show",
        link: "https://pumpehuset.dk/koncerter/test-show/",
        genre: "Elektronisk",
        ticket_status: "Udsolgt",
      },
    ]);
    const [e] = parsePumpehusetConcertsJson(json);
    expect(e.soldOutHint).toBe(true);
    expect(e.cancelledHint).toBeNull();
  });

  it("recognizes an explicit 'Aflyst' (cancelled) ticket_status", () => {
    const json = JSON.stringify([
      {
        title: "Test Show",
        link: "https://pumpehuset.dk/koncerter/test-show/",
        genre: "Elektronisk",
        ticket_status: "Aflyst",
      },
    ]);
    const [e] = parsePumpehusetConcertsJson(json);
    expect(e.cancelledHint).toBe(true);
    expect(e.soldOutHint).toBeNull();
  });
});

describe("createPumpehusetAdapter", () => {
  it("posts the genre-filtered fetch_concerts action and resolves each candidate's startDatetime from its detail page", async () => {
    const fetchImpl = async (url: string | URL, init?: RequestInit) => {
      const urlStr = url.toString();
      if (urlStr === PUMPEHUSET_AJAX_URL) {
        expect(init?.method).toBe("POST");
        const body = String(init?.body);
        expect(body).toContain("action=fetch_concerts");
        // Deliberately unfiltered (multi-genre completeness fix): requesting
        // genres=Elektronisk server-side would silently re-introduce the
        // Shrek Rave root cause — see fetchAllConcerts's doc comment.
        expect(body).toContain("genres=");
        expect(body).not.toContain("genres=Elektronisk");
        // Simulate real pagination: page 1 returns the fixture (fewer than
        // pageAmount, since the fixture is the full real result set), which
        // ends the pagination loop after one page.
        return new Response(CONCERTS_JSON, { status: 200 });
      }
      if (urlStr === "https://pumpehuset.dk/koncerter/witchz/") {
        return new Response(WITCHZ_DETAIL_HTML, { status: 200 });
      }
      if (urlStr === "https://pumpehuset.dk/koncerter/byhaven-love-rave-16/") {
        return new Response(BYHAVEN_DETAIL_HTML, { status: 200 });
      }
      if (urlStr === "https://pumpehuset.dk/koncerter/byhaven-afro-sundown-fest/") {
        return new Response(AFRO_SUNDOWN_DETAIL_HTML, { status: 200 });
      }
      // Every other event's detail page: no recorded fixture, so degrade
      // gracefully to startDatetime: null for it, same as a real 404 would.
      return new Response("<html></html>", { status: 404 });
    };

    const adapter = createPumpehusetAdapter(fetchImpl as unknown as typeof fetch, 0, 0);
    const results = await adapter.fetchCandidates();

    expect(results.length).toBe(27);
    const witchz = results.find((e) => e.officialEventUrl === "https://pumpehuset.dk/koncerter/witchz/");
    expect(witchz!.startDatetime).toBe("2026-09-13T19:00:00.000Z"); // 21:00 CEST (UTC+2)

    const byhaven = results.find((e) => e.officialEventUrl === "https://pumpehuset.dk/koncerter/byhaven-love-rave-16/");
    expect(byhaven!.startDatetime).toBe("2026-08-23T13:00:00.000Z"); // 15:00 CEST (UTC+2)

    const other = results.find(
      (e) => e.officialEventUrl !== "https://pumpehuset.dk/koncerter/witchz/" && e.officialEventUrl !== "https://pumpehuset.dk/koncerter/byhaven-love-rave-16/",
    );
    expect(other!.startDatetime).toBeNull(); // detail page unavailable — never guessed

    // Pumpehuset information-gap fix (data-quality follow-up review): the
    // detail page's own written description is read as real evidence for
    // genre resolution below — WITCHZ's real page explicitly says his own
    // sound is electronic ("elektroniske lyd" / "mørk electronica"). But
    // that text is Danish (editorial-description follow-up: English-language
    // guard), so it's never shown as the public description — only used
    // internally as genre evidence.
    expect(witchz!.description).toBeNull();
    // Since 2026-10-25 the Danish text is kept (with its line breaks) for
    // admin and the editorial audit, outside the public `description`.
    expect(witchz!.withheldDescription).toMatch(/^Den amerikanske artist WITCHZ står klar/);
    expect(witchz!.relevanceText).not.toBeNull();
    expect(witchz!.genreHint).toBe("electronic-other"); // no NAMED specific subgenre — the assertion signal (relevance.ts) is what carries it, not genre precision
    expect(witchz!.genreConfidenceHint).toBe("high");

    // Byhaven Love.Rave's fetch_concerts JSON carried no support_bands data
    // at all, so this adapter previously extracted only the promoter/event
    // name itself as the "artist". The real detail page's own body text
    // both names the genre ("house-leverandørerne") and states a real
    // "Line-Up:" list this adapter now also extracts.
    expect(byhaven!.genreHint).toBe("house");
    expect(byhaven!.genreConfidenceHint).toBe("high");
    expect(byhaven!.artists).toEqual(["Leeni & Danilo Kupfernagel", "Lush", "NILU"]);

    // Editorial-description follow-up: real Byhaven copy is Danish, so the
    // English-language guard suppresses it entirely here regardless of the
    // lineup-duplication fix (see the dedicated lineup-range-exclusion unit
    // test below, using English text, for that mechanism in isolation).
    expect(byhaven!.description).toBeNull();

    // Afro Sundown Fest data-quality gap fix (Round 5): the fetch_concerts
    // JSON carries no support_bands data (support_bands: false), so the
    // only "artist" this adapter previously extracted was the generic
    // title-derived placeholder "Afro Sundown Fest". The real detail page's
    // own body states its lineup as "DJ lineup:" followed by one
    // comma-separated line — a shape the original extractor didn't
    // recognize (a "DJ "-prefixed marker, and every name on one line rather
    // than one per line) — now correctly parsed into the real per-artist
    // lineup, keeping the combined act "Jayce + MC Mazi" as one entry.
    const afroSundown = results.find((e) => e.officialEventUrl === "https://pumpehuset.dk/koncerter/byhaven-afro-sundown-fest/");
    expect(afroSundown!.artists).toEqual(["Bullet", "Panda", "Sule", "Xzyl", "Ynxg Irie", "Jayce + MC Mazi"]);
    // Also real Danish copy — suppressed by the same English-language guard.
    expect(afroSundown!.description).toBeNull();
  });
});

describe("createPumpehusetAdapter — multi-genre completeness fix (Shrek Rave, first-party source completeness audit 2026-08-30; corrected admin Discovery Queue cleanup quality audit, 2026-09-06)", () => {
  // Corrected: Shrek Rave's own detail page — its `dataLayer.push({'event':
  // 'Genre', 'genreName': 'Pop'})` line and its own single tag button, both
  // well before the page's `related-events` suggestions — never actually
  // confirms Elektronisk; that tag belonged to a different, merely-suggested
  // event ("byhaven-sonicfest-2") on the same page (see extractGenreTags's
  // doc comment — the same real bug that credited MNEK and The EPIC Drag
  // Show with an unrelated suggested event's tag). This event genuinely
  // isn't Elektronisk-confirmed, so this discovery-only, Elektronisk-scoped
  // adapter correctly excludes it, per its own documented "drop unconfirmed"
  // design (see fetchAllConcerts's doc comment) — it never silently
  // guesses.
  it("does not discover an event whose own detail page confirms a different genre (Pop), even when an unrelated suggested event elsewhere on the same page happens to be tagged Elektronisk (Shrek Rave)", async () => {
    const concertsJson = JSON.stringify([
      {
        title: "Shrek Rave",
        link: "https://pumpehuset.dk/koncerter/shrek-rave/",
        genre: "Pop", // real, live listing value
      },
    ]);
    const fetchImpl = async (url: string | URL) => {
      const urlStr = url.toString();
      if (urlStr === PUMPEHUSET_AJAX_URL) {
        return new Response(concertsJson, { status: 200 });
      }
      if (urlStr === "https://pumpehuset.dk/koncerter/shrek-rave/") {
        return new Response(SHREK_RAVE_DETAIL_HTML, { status: 200 });
      }
      return new Response("<html></html>", { status: 404 });
    };

    const adapter = createPumpehusetAdapter(fetchImpl as unknown as typeof fetch, 0, 0);
    const results = await adapter.fetchCandidates();

    expect(results.length).toBe(0);
  });

  it("drops a candidate whose detail page never confirms Elektronisk either — the fix does not flood non-electronic shows into the pipeline", async () => {
    const concertsJson = JSON.stringify([
      {
        title: "Some Metal Show",
        link: "https://pumpehuset.dk/koncerter/some-metal-show/",
        genre: "Metal",
      },
    ]);
    const fetchImpl = async (url: string | URL) => {
      const urlStr = url.toString();
      if (urlStr === PUMPEHUSET_AJAX_URL) {
        return new Response(concertsJson, { status: 200 });
      }
      if (urlStr === "https://pumpehuset.dk/koncerter/some-metal-show/") {
        // A real detail page for a genuinely non-electronic show: its own
        // /program?genre= links never include Elektronisk.
        return new Response('<a href="/program?genre=Metal">Metal</a><a href="/program?genre=Rock">Rock</a>', { status: 200 });
      }
      return new Response("<html></html>", { status: 404 });
    };

    const adapter = createPumpehusetAdapter(fetchImpl as unknown as typeof fetch, 0, 0);
    const results = await adapter.fetchCandidates();

    expect(results).toEqual([]);
  });

  it("drops a candidate whose detail page fetch fails outright and was never confirmed electronic at listing time", async () => {
    const concertsJson = JSON.stringify([
      {
        title: "Unreachable Show",
        link: "https://pumpehuset.dk/koncerter/unreachable-show/",
        genre: "Pop",
      },
    ]);
    const fetchImpl = async (url: string | URL) => {
      const urlStr = url.toString();
      if (urlStr === PUMPEHUSET_AJAX_URL) {
        return new Response(concertsJson, { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    };

    const adapter = createPumpehusetAdapter(fetchImpl as unknown as typeof fetch, 0, 0);
    const results = await adapter.fetchCandidates();

    expect(results).toEqual([]);
  });
});

describe("extractLineupFromBodyLines — consumedRange exclusion (editorial-description follow-up)", () => {
  it("reports the exact line range a one-name-per-line list occupies, so it can be excluded from the stored description", () => {
    const lines = [
      "An English test night with a great lineup, entirely in English for this test.",
      "Line-Up:",
      "Artist One",
      "Artist Two",
      "Artist Three",
      "Tickets purchased in advance remain valid until 00:30.",
    ];
    const { artists, consumedRange } = extractLineupFromBodyLines(lines);
    expect(artists).toEqual(["Artist One", "Artist Two", "Artist Three"]);
    expect(consumedRange).toEqual([1, 5]);

    // Excluding exactly that range keeps the intro AND the trailing prose,
    // dropping only the marker + name lines that became `artists`.
    const withoutLineup = [...lines.slice(0, consumedRange![0]), ...lines.slice(consumedRange![1])];
    expect(withoutLineup).toEqual([
      "An English test night with a great lineup, entirely in English for this test.",
      "Tickets purchased in advance remain valid until 00:30.",
    ]);
  });

  it("reports a 2-line range for the single-line comma-separated shape", () => {
    const lines = ["Intro text.", "DJ lineup:", "Artist One, Artist Two, Artist Three"];
    const { artists, consumedRange } = extractLineupFromBodyLines(lines);
    expect(artists).toEqual(["Artist One", "Artist Two", "Artist Three"]);
    expect(consumedRange).toEqual([1, 3]);
  });

  it("returns a null range when there's no Line-Up marker at all", () => {
    expect(extractLineupFromBodyLines(["Just some prose.", "No marker here."])).toEqual({ artists: [], consumedRange: null });
  });
});

describe("isLikelyDanish — English-language guard (editorial-description follow-up)", () => {
  it("treats real Danish prose (æ/ø/å) as Danish", () => {
    expect(isLikelyDanish("Vi åbner kl. 15.00 og baren bugner af lækre øl.")).toBe(true);
    expect(isLikelyDanish("Forbered dig på årets største dansefest med kæmpe stemning.")).toBe(true);
  });

  it("treats plain English prose as not Danish", () => {
    expect(isLikelyDanish("Doors open at 21:00 and the lineup is stacked with techno DJs.")).toBe(false);
  });

  it("is a narrow heuristic, not full language detection — English text is only flagged if it happens to contain æ/ø/å", () => {
    expect(isLikelyDanish("A short quote with no special characters at all.")).toBe(false);
  });
});
