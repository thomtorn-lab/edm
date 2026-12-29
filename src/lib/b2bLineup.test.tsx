// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import EventRow from "@/components/EventRow";
import { parseCultureBoxEventsHtml } from "./adapters/cultureBoxAdapter";
import { runIngestionPipeline } from "./adapters/pipeline";
import { splitLineupEntry } from "./artistIdentity/lineupIdentity";
import { joinB2bEntries, lineupEntriesFor } from "./b2bLineup";
import { VENUES } from "./data/venues";
import { splitDescription } from "./enrichment/eventHeadliners";
import type { EventRowEvent } from "./homepageEvents";
import { normalizeEventTitle } from "./eventTitle";
import { stripLockedSyncFields } from "./override";
import { selectLineupSoundcloudLinks } from "./soundcloudLinks";
import { buildSyncPatch, type SyncTargetEvent } from "./sync";

/** The five documented pairs. `oldTitle`, `artists` and `locks` are what Production stored on 2026-12-23. */
const NIGHTS = [
  {
    id: "e-bf9d6551",
    date: "2026-12-31",
    locks: ["primaryGenre", "subgenres"],
    oldTitle: "CULTURE BOX NEW YEAR’S EVE",
    artists: ["TIM ANDRESEN", "NILU", "REXIE LEX", "AJA GULRIS", "GÆO", "ANA KARLA", "RYAN DANK", "MADURA", "ARTO", "MAX FINNEY", "RÓS"],
    roomPairs: ["RYAN DANK B2B MADURA", "ARTO B2B MAX FINNEY"],
    shown: ["Ryan Dank b2b Madura", "Arto b2b Max Finney"],
    links: 10,
  },
  {
    id: "e-e9032c0c",
    date: "2027-01-09",
    locks: ["primaryGenre", "subgenres"],
    oldTitle: "Black Box: SPADA, FREDE [NO], QAZI, BUSINESS RISKY, BÏRDIE",
    artists: ["SPADA", "FREDE [NO]", "QAZI", "BUSINESS RISKY", "BÏRDIE"],
    roomPairs: ["FREDE [NO] B2B QAZI"],
    shown: ["Frede [NO] b2b Qazi"], // in the title: it names the whole lineup, so no separate lineup line
    links: 4,
  },
  {
    id: "e-fab34c59",
    date: "2027-01-15",
    locks: [],
    oldTitle: "Black Box: RUHN MUSIC",
    artists: ["RAMY HASNAWE", "STEFAN SOARE", "TR1BU", "ELLE", "DJ MONTANA", "avoN", "VAZKEZ"],
    roomPairs: ["avoN B2B VAZKEZ"],
    shown: ["Avon b2b Vazkez"],
    links: 3,
  },
  {
    id: "e-eab96b27",
    date: "2027-02-27",
    locks: ["primaryGenre", "subgenres"],
    oldTitle: "n00n IN THE BOX",
    artists: ["CONVINZED", "REXIE LEX", "MONOPOLY", "JACK LAI", "THOR CALIN", "THE JUICE", "CORNELIUS", "ALEXANDER DESCROIX", "DISFUNCTIONAL DISCO", "CARBALIDO", "TOBIAS TT"],
    roomPairs: ["CARBALIDO B2B TOBIAS TT"],
    shown: ["Carbalido b2b Tobias Tt"],
    links: 11,
  },
];

const listing = parseCultureBoxEventsHtml(
  readFileSync(path.join(__dirname, "adapters/__fixtures__/culture-box-events-2026-12-23-b2b.html"), "utf-8"),
);
const nightOf = (date: string) => listing.find((c) => new Date(c.startDatetime as string).toISOString().startsWith(date))!;

/** One sync of an already stored event: the fields left after admin locks are applied. */
function syncStored(n: (typeof NIGHTS)[number]) {
  const raw = { ...nightOf(n.date) };
  const result = runIngestionPipeline(raw, { venues: VENUES, existingEvents: [], trustedElectronicSource: true });
  const stored: SyncTargetEvent = {
    id: n.id,
    title: n.oldTitle,
    description: "stored before the fix",
    artists: n.artists,
    venueId: result.resolvedVenueId,
    subVenue: result.resolvedSubVenue ?? null,
    startDatetime: raw.startDatetime as string,
    endDatetime: raw.endDatetime as string,
    officialEventUrl: raw.officialEventUrl,
    ticketUrl: raw.ticketUrl,
    facebookUrl: raw.facebookUrl,
    residentAdvisorUrl: raw.residentAdvisorUrl,
    imageUrl: raw.imageUrl,
    primaryGenre: result.genre,
    canonicalSourceId: "src-culture-box",
    overriddenFields: n.locks,
    soldOut: false,
    cancelled: false,
    postponed: false,
  };
  const { patch } = buildSyncPatch(
    raw,
    { resolvedVenueId: result.resolvedVenueId, resolvedSubVenue: result.resolvedSubVenue, normalizedArtists: result.normalizedArtists, genre: result.genre, genreConfidence: result.genreConfidence },
    stored,
  );
  const { safePatch } = stripLockedSyncFields(patch, stored.overriddenFields);
  return { raw, safePatch, after: { ...stored, ...safePatch } as { title: string; description: string; artists: string[]; canonicalSourceId: string } };
}

function rowFor(n: (typeof NIGHTS)[number], description: string | null): EventRowEvent {
  const { after, raw } = syncStored(n);
  return {
    id: n.id, slug: n.id, title: after.title, description, artists: after.artists, lineupEntries: lineupEntriesFor(after),
    startDatetime: raw.startDatetime as string, endDatetime: raw.endDatetime as string, subVenue: null, primaryGenre: "techno", subgenres: ["techno"],
    officialEventUrl: raw.officialEventUrl, ticketUrl: null, facebookUrl: null, residentAdvisorUrl: null, otherSourceUrls: [],
    canonicalSourceId: "src-culture-box", overriddenFields: n.locks, priceFrom: null, soldOut: false, postponed: false, dateChanged: false,
    venue: { id: "v-culture-box", slug: "culture-box", name: "Culture Box", address: "x", aliases: [] },
  } as EventRowEvent;
}

describe("the five documented Culture Box B2B performances (listing recorded 2026-12-23)", () => {
  afterEach(cleanup);

  it.each(NIGHTS)("$id: the next sync stores the pair in the text and leaves artists as individual names", (n) => {
    const { safePatch, after } = syncStored(n);
    const roomLines = after.description.split("\n");
    for (const pair of n.roomPairs) expect(roomLines.some((l) => l.split(", ").includes(pair))).toBe(true);
    expect(safePatch).not.toHaveProperty("artists"); // unchanged, so every consumer of artists sees what it saw before
    expect(after.artists).toEqual(n.artists);
    expect(after.artists.every((a) => splitLineupEntry(a).length === 1)).toBe(true);
  });

  it.each(NIGHTS)("$id: the listing row shows $shown, with and without an About text", (n) => {
    for (const description of [syncStored(n).after.description, null]) {
      const { container } = render(<EventRow event={rowFor(n, description)} />);
      const text = container.textContent!.replace(/\u00a0/g, " ");
      for (const pair of n.shown) expect(text.toLowerCase()).toContain(pair.toLowerCase());
      cleanup();
    }
  });

  it.each(NIGHTS)("$id: every SoundCloud link still belongs to one lineup name", (n) => {
    const { raw, after } = syncStored(n);
    const rows = raw.soundcloudLinkReport!.links.map((l) => ({ artistName: l.name, url: l.url }));
    expect(rows).toHaveLength(n.links);
    expect(selectLineupSoundcloudLinks(after.artists, rows)).toHaveLength(n.links);
  });

  it.each(NIGHTS)("$id: the room lines are still recognised as rooms with individual names", (n) => {
    const { after } = syncStored(n);
    expect(splitDescription(after.description, after.artists).rooms.flatMap((r) => r.artists)).toEqual(n.artists);
  });

  it("9 January: only the generated title changes, and the lineup line stays hidden because the title names everyone", () => {
    const n = NIGHTS[1];
    expect(syncStored(n).after.title).toBe("Black Box: Spada, Frede [NO] B2B Qazi, Business Risky, Bïrdie");
    render(<EventRow event={rowFor(n, null)} />);
    expect(screen.queryByText("Lineup:")).toBeNull();
    // The other nights keep their title; only the capitalization rule (2026-12-29) may apply.
    for (const other of [NIGHTS[0], NIGHTS[2], NIGHTS[3]]) {
      const { after } = syncStored(other);
      expect(after.title).toBe(normalizeEventTitle(other.oldTitle));
    }
  });
});

describe("joinB2bEntries", () => {
  it("joins chains, and across a label note; case, accents and line breaks follow the text", () => {
    expect(joinB2bEntries(["A", "B", "C", "D"], "a b2b B B2B C, D")).toEqual(["A B2B B B2B C", "D"]);
    expect(joinB2bEntries(["ARTO", "MAX FINNEY"], "ARTO (BAD DEAL RECORDS) B2B MAX\nFINNEY")).toEqual(["ARTO B2B MAX FINNEY"]);
  });

  it("no other connector joins anything", () => {
    for (const c of ["&", "x", "X", "vs", "vs.", "+", ",", "and", "b3b"]) expect(joinB2bEntries(["A", "B"], `A ${c} B`)).toEqual(["A", "B"]);
  });

  it("needs whole names, in lineup order, next to each other", () => {
    expect(joinB2bEntries(["ANNA", "LEX"], "JOANNA B2B LEX")).toEqual(["ANNA", "LEX"]);
    expect(joinB2bEntries(["ANNA", "LEX"], "ANNA B2B LEXIE")).toEqual(["ANNA", "LEX"]);
    expect(joinB2bEntries(["A", "B", "C"], "A B2B C")).toEqual(["A", "B", "C"]);
    expect(joinB2bEntries(["A", "B"], null)).toEqual(["A", "B"]);
  });
});

describe("lineupEntriesFor", () => {
  const event = { canonicalSourceId: "src-culture-box", title: "Night", description: "Red Box\nA B2B B, C", artists: ["A", "B", "C"] };
  it("Culture Box only, and only when something is joined", () => {
    expect(lineupEntriesFor(event)).toEqual(["A B2B B", "C"]);
    expect(lineupEntriesFor({ ...event, canonicalSourceId: "src-hangaren" })).toBeUndefined();
    expect(lineupEntriesFor({ ...event, description: "Red Box\nA, B, C" })).toBeUndefined();
    // an entry an admin already stored as a pair is left as it is
    expect(lineupEntriesFor({ ...event, artists: ["A B2B B", "C"] })).toBeUndefined();
  });
});
