import { describe, expect, it, vi } from "vitest";

vi.mock("./client", () => ({ db: {} }));

import { planTitleCorrections } from "./eventTitleCapitalization";

const now = new Date("2026-12-29T12:00:00Z");
const upcoming = { startDatetime: new Date("2027-01-08T21:00:00Z"), endDatetime: null };

describe("planTitleCorrections", () => {
  it("lists all-capitals titles, marks locked ones, and skips everything else", () => {
    expect(
      planTitleCorrections([
        { id: "e-1", title: "CORRIDOR AT MODULE", overriddenFields: [], ...upcoming },
        { id: "e-2", title: "MODULE X DAY PEOPLE", overriddenFields: ["title", "artists"], ...upcoming },
        { id: "e-3", title: "Our House NYE Party", overriddenFields: [], ...upcoming },
        { id: "e-4", title: "SHERELLE", overriddenFields: [], ...upcoming },
        { id: "e-5", title: "ＴＥＣＨＮＯ Night", overriddenFields: [], ...upcoming }, // more than letter case would change
      ], now),
    ).toEqual([
      { id: "e-1", from: "CORRIDOR AT MODULE", to: "Corridor At Module", locked: false },
      { id: "e-2", from: "MODULE X DAY PEOPLE", to: "Module X Day People", locked: true },
    ]);
  });

  it("includes an event in progress and skips one that is over", () => {
    const event = (id: string, start: string, end: string) => ({ id, title: "DEEP TISSUE", overriddenFields: [], startDatetime: new Date(start), endDatetime: new Date(end) });
    expect(
      planTitleCorrections([event("running", "2026-12-29T10:00:00Z", "2026-12-29T14:00:00Z"), event("over", "2026-12-28T10:00:00Z", "2026-12-28T14:00:00Z")], now).map((c) => c.id),
    ).toEqual(["running"]);
  });
});
