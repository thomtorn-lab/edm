import { describe, expect, it } from "vitest";
import { classifyEdition, matchEdition, sourceReusesEventUrls, type KnownEdition } from "./reusedSourceUrl";

const NOW = new Date("2026-12-29T18:00:00Z");
const RA = (id: number) => `https://ra.co/events/${id}`;

const known = (over: Partial<KnownEdition> = {}): KnownEdition => ({
  title: "MIAW",
  startDatetime: "2027-01-08T22:59:00.000Z",
  endDatetime: "2027-01-09T09:00:00.000Z",
  residentAdvisorUrl: null,
  ...over,
});
const candidate = (over: Partial<Parameters<typeof classifyEdition>[0]> = {}) => ({
  title: "Miaw",
  description: null,
  startDatetime: "2027-03-05T22:59:00.000Z",
  residentAdvisorUrl: null,
  ...over,
});
const held = { startDatetime: "2026-10-17T21:59:00.000Z", endDatetime: "2026-10-18T09:00:00.000Z" };

it("only applies to HvadErPå", () => {
  expect(sourceReusesEventUrls("src-hvaderpaa")).toBe(true);
  for (const id of ["src-pylonen", "src-culture-box", "src-billetto", "src-kultunaut"]) {
    expect(sourceReusesEventUrls(id)).toBe(false);
  }
});

describe("classifyEdition", () => {
  it("same night is the same edition, across midnight and whatever the links say", () => {
    // 23:59 against 00:30 the next calendar day is one club night.
    expect(classifyEdition(candidate({ startDatetime: "2027-01-08T23:30:00.000Z", residentAdvisorUrl: RA(2) }), known({ residentAdvisorUrl: RA(1) }), NOW)).toBe("same");
  });

  it("a later date than an edition already held is a new edition", () => {
    expect(classifyEdition(candidate(), known(held), NOW)).toBe("new");
    expect(classifyEdition(candidate({ residentAdvisorUrl: RA(2) }), known({ ...held, residentAdvisorUrl: RA(1) }), NOW)).toBe("new");
  });

  it("the previous edition is not held yet, and Resident Advisor lists the new one separately: new", () => {
    expect(classifyEdition(candidate({ residentAdvisorUrl: RA(2) }), known({ residentAdvisorUrl: RA(1) }), NOW)).toBe("new");
    // Also one night later, and when the text happens to mention a move.
    expect(classifyEdition(candidate({ startDatetime: "2027-01-09T22:59:00.000Z", residentAdvisorUrl: RA(2), description: "flyttet" }), known({ residentAdvisorUrl: RA(1) }), NOW)).toBe("new");
  });

  it("the previous edition is not held yet and nothing tells the two apart: uncertain", () => {
    expect(classifyEdition(candidate(), known(), NOW)).toBe("uncertain");
    // A club or promoter page is not an event id.
    expect(classifyEdition(candidate({ residentAdvisorUrl: "https://ra.co/clubs/1" }), known({ residentAdvisorUrl: "https://ra.co/clubs/1" }), NOW)).toBe("uncertain");
  });

  it("real date changes stay the same edition", () => {
    expect(classifyEdition(candidate({ residentAdvisorUrl: "https://dk.ra.co/events/1?x=1" }), known({ residentAdvisorUrl: RA(1) }), NOW)).toBe("same");
    expect(classifyEdition(candidate({ description: "Festen er udskudt. Ny dato: 5. marts." }), known(), NOW)).toBe("same");
    expect(classifyEdition(candidate(), known({ postponed: true }), NOW)).toBe("same");
    expect(classifyEdition(candidate(), known({ ...held, postponed: true }), NOW)).toBe("same");
  });

  it("one night's difference and the same title is not evidence of a move", () => {
    expect(classifyEdition(candidate({ startDatetime: "2027-01-09T22:59:00.000Z" }), known(), NOW)).toBe("uncertain");
    expect(classifyEdition(candidate({ startDatetime: "2027-01-07T22:59:00.000Z" }), known(), NOW)).toBe("uncertain");
  });

  it("move wording or an adjacent night does not join two differently named events", () => {
    expect(classifyEdition(candidate({ title: "Whipped #8", description: "New date" }), known(), NOW)).toBe("uncertain");
    expect(classifyEdition(candidate({ title: "Whipped #8", startDatetime: "2027-01-09T22:59:00.000Z" }), known(), NOW)).toBe("uncertain");
  });

  it("never rewrites an edition already held: evidence of a move is reviewed instead", () => {
    expect(classifyEdition(candidate({ startDatetime: "2026-10-18T21:59:00.000Z", residentAdvisorUrl: RA(1) }), known({ ...held, residentAdvisorUrl: RA(1) }), NOW)).toBe("uncertain");
    expect(classifyEdition(candidate({ residentAdvisorUrl: RA(1) }), known({ ...held, residentAdvisorUrl: RA(1) }), NOW)).toBe("uncertain");
    expect(classifyEdition(candidate({ description: "udskudt" }), known(held), NOW)).toBe("uncertain");
  });

  it("falls back to the URL when a date is missing", () => {
    expect(classifyEdition(candidate(), known({ startDatetime: null }), NOW)).toBe("same");
    expect(classifyEdition(candidate({ startDatetime: null }), known(), NOW)).toBe("same");
  });
});

it("matchEdition prefers the edition of the same night over one that could have moved", () => {
  const moved = known({ postponed: true });
  const sameNight = known({ startDatetime: "2027-03-05T22:00:00.000Z" });
  const result = matchEdition(candidate(), [moved, known(held), sameNight], (e) => e, NOW);
  expect(result).toEqual({ same: sameNight, uncertain: null });
  expect(matchEdition(candidate(), [known(held)], (e) => e, NOW)).toEqual({ same: null, uncertain: null });
});
