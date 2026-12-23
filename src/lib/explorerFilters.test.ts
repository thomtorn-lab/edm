import { describe, expect, it } from "vitest";
import {
  DEFAULT_EXPLORER_URL_FILTERS,
  GENRE_FILTER_ORDER,
  LIST_RETURN_MAX_AGE_MS,
  isSafeListUrl,
  parseExplorerFilters,
  readListReturn,
  serializeExplorerFilters,
} from "./explorerFilters";

const parse = (search: string) => parseExplorerFilters(new URLSearchParams(search));

describe("parseExplorerFilters", () => {
  it("returns the defaults for no params, an empty query string, or null (outside the App Router)", () => {
    expect(parseExplorerFilters(null)).toEqual(DEFAULT_EXPLORER_URL_FILTERS);
    expect(parse("")).toEqual(DEFAULT_EXPLORER_URL_FILTERS);
  });

  it("reads every supported filter", () => {
    expect(parse("when=weekend&genre=house&venue=culture-box&q=tim%20andresen")).toEqual({
      mode: "weekend",
      genres: ["house"],
      venueSlug: "culture-box",
      query: "tim andresen",
    });
  });

  it("accepts each date mode", () => {
    expect(parse("when=tonight").mode).toBe("tonight");
    expect(parse("when=weekend").mode).toBe("weekend");
    expect(parse("when=next-weekend").mode).toBe("next-weekend");
  });

  it("ignores invalid values instead of failing — the rest of the view still applies", () => {
    expect(parse("when=yesterday&genre=polka&venue=Not%20A%20Slug&q=x")).toEqual({
      mode: "all",
      venueSlug: null,
      query: "x",
      unknownGenre: "polka",
    });
  });

  it("reports an unknown genre instead of silently dropping it, and never writes it back to the URL", () => {
    const filters = parse("genre=Polka&when=weekend");
    expect(filters.genres).toBeUndefined();
    expect(filters.unknownGenre).toBe("Polka");
    expect(serializeExplorerFilters(filters)).toBe("when=weekend");
    expect(parse("genre=all").unknownGenre).toBeUndefined();
    expect(parse("").unknownGenre).toBeUndefined();
  });

  it("keeps the two legacy group links working, and round-trips them", () => {
    expect(parse("genre=garage-bass").genres).toEqual(["garage-bass"]);
    expect(parse("genre=hardstyle-hardcore").genres).toEqual(["hardstyle-hardcore"]);
    expect(parse("genre=garage-bass").unknownGenre).toBeUndefined();
    expect(serializeExplorerFilters(parse("genre=hardstyle-hardcore"))).toBe("genre=hardstyle-hardcore");
  });

  it("accepts every admin genre, including precise subgenres", () => {
    expect(parse("genre=deep-house").genres).toEqual(["deep-house"]);
    expect(parse("genre=industrial").genres).toEqual(["industrial"]);
  });

  it("reads several genres — main genres and subgenres alike — in one canonical order, each once", () => {
    const filters = parse("genre=disco,deep-house,techno,hard-techno,techno");
    expect(filters.genres).toEqual(["techno", "hard-techno", "deep-house", "disco"]);
    expect(filters.unknownGenre).toBeUndefined();
    expect(serializeExplorerFilters(filters)).toBe("genre=techno%2Chard-techno%2Cdeep-house%2Cdisco");
    expect(parse(serializeExplorerFilters(filters))).toEqual(filters);
  });

  it("keeps the recognised genres of a partly unknown list and reports the rest", () => {
    const filters = parse("genre=polka,techno,all,,schlager");
    expect(filters.genres).toEqual(["techno"]);
    expect(filters.unknownGenre).toBe("polka, schlager");
    expect(serializeExplorerFilters(filters)).toBe("genre=techno");
  });

  it("combines aliases and legacy sets with other genres", () => {
    const filters = parse("genre=house,garage,garage-bass");
    expect(filters.genres).toEqual(["garage-bass", "house", "garage"]);
    expect(serializeExplorerFilters(filters)).toBe("genre=garage-bass%2Chouse%2Cuk-garage");
  });

  it("every genre selected at once still round-trips and fits a list-return URL", () => {
    const search = serializeExplorerFilters({ ...DEFAULT_EXPLORER_URL_FILTERS, genres: [...GENRE_FILTER_ORDER] });
    expect(parse(search).genres).toEqual(GENRE_FILTER_ORDER);
    expect(isSafeListUrl(`/?${search}`)).toBe(true);
  });

  it("caps an absurdly long search query", () => {
    expect(parse(`q=${"a".repeat(5000)}`).query).toHaveLength(200);
  });
});

describe("serializeExplorerFilters", () => {
  it("omits every default, giving an empty string for the plain homepage", () => {
    expect(serializeExplorerFilters(DEFAULT_EXPLORER_URL_FILTERS)).toBe("");
  });

  it("writes the filters in a fixed order", () => {
    expect(
      serializeExplorerFilters({ mode: "weekend", genres: ["house"], venueSlug: "culture-box", query: "tim andresen" }),
    ).toBe("when=weekend&genre=house&venue=culture-box&q=tim+andresen");
  });

  it("omits a whitespace-only search but keeps a real one exactly as typed", () => {
    expect(serializeExplorerFilters({ ...DEFAULT_EXPLORER_URL_FILTERS, query: "   " })).toBe("");
    expect(serializeExplorerFilters({ ...DEFAULT_EXPLORER_URL_FILTERS, query: "Kevin Di " })).toBe("q=Kevin+Di+");
  });

  it("keeps query keys it doesn't own (e.g. campaign tracking) and replaces the ones it does", () => {
    expect(
      serializeExplorerFilters(
        { ...DEFAULT_EXPLORER_URL_FILTERS, genres: ["techno"] },
        "?utm_source=newsletter&genre=house&q=old",
      ),
    ).toBe("utm_source=newsletter&genre=techno");
  });

  it("round-trips through parse", () => {
    const filters = { mode: "next-weekend" as const, genres: ["drum-and-bass" as const], venueSlug: "kb18", query: "æøå & co" };
    expect(parseExplorerFilters(new URLSearchParams(serializeExplorerFilters(filters)))).toEqual(filters);
  });
});

describe("list return target ('← All events')", () => {
  const NOW = 1_800_000_000_000;
  const record = (eventPath: string, listUrl: string, savedAt: number = NOW) => JSON.stringify({ eventPath, listUrl, savedAt });

  it("returns the recorded list URL only for the same event", () => {
    expect(readListReturn(record("/events/a", "/?q=tim"), "/events/a", NOW)).toBe("/?q=tim");
    expect(readListReturn(record("/events/a", "/?q=tim"), "/events/b", NOW)).toBeNull();
  });

  it("returns null when nothing (or garbage) is stored", () => {
    expect(readListReturn(null, "/events/a", NOW)).toBeNull();
    expect(readListReturn("not json", "/events/a", NOW)).toBeNull();
    expect(readListReturn(JSON.stringify({ eventPath: "/events/a" }), "/events/a", NOW)).toBeNull();
  });

  it("ignores an old-format record without a timestamp", () => {
    expect(readListReturn(JSON.stringify({ eventPath: "/events/a", listUrl: "/?q=tim" }), "/events/a", NOW)).toBeNull();
  });

  it("expires a record after LIST_RETURN_MAX_AGE_MS (and rejects one from the future)", () => {
    expect(readListReturn(record("/events/a", "/?q=tim", NOW - LIST_RETURN_MAX_AGE_MS), "/events/a", NOW)).toBe("/?q=tim");
    expect(readListReturn(record("/events/a", "/?q=tim", NOW - LIST_RETURN_MAX_AGE_MS - 1), "/events/a", NOW)).toBeNull();
    expect(readListReturn(record("/events/a", "/?q=tim", NOW + 60_000), "/events/a", NOW)).toBeNull();
  });

  it("never returns anything but a same-site homepage URL", () => {
    for (const bad of ["https://evil.example/", "//evil.example/", "/venues/x", "javascript:alert(1)", ""]) {
      expect(isSafeListUrl(bad)).toBe(false);
      expect(readListReturn(record("/events/a", bad), "/events/a", NOW)).toBeNull();
    }
    expect(isSafeListUrl("/")).toBe(true);
    expect(isSafeListUrl("/?when=weekend")).toBe(true);
  });
});

describe("Admission and Time of Day URL params", () => {
  it("reads both admission values and a time list, ignoring unknown values, and round-trips", () => {
    const filters = parse("admission=free-before,free,early-bird&time=night,evening,noon&genre=house");
    expect(filters.admission).toEqual(["free", "free-before"]);
    expect(filters.timeOfDay).toEqual(["evening", "night"]);
    expect(serializeExplorerFilters(filters)).toBe("genre=house&admission=free%2Cfree-before&time=evening%2Cnight");
    expect(parseExplorerFilters(new URLSearchParams(serializeExplorerFilters(filters)))).toEqual(filters);
  });

  it("omits both when nothing is selected", () => {
    expect(parse("admission=&time=bogus")).toEqual(DEFAULT_EXPLORER_URL_FILTERS);
    expect(serializeExplorerFilters({ ...DEFAULT_EXPLORER_URL_FILTERS, admission: [], timeOfDay: [] })).toBe("");
  });
});
