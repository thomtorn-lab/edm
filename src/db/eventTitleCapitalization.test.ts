import { describe, expect, it, vi } from "vitest";

vi.mock("./client", () => ({ db: {} }));

import { planTitleCorrections } from "./eventTitleCapitalization";

describe("planTitleCorrections", () => {
  it("lists all-capitals titles, marks locked ones, and skips everything else", () => {
    expect(
      planTitleCorrections([
        { id: "e-1", title: "CORRIDOR AT MODULE", overriddenFields: [] },
        { id: "e-2", title: "MODULE X DAY PEOPLE", overriddenFields: ["title", "artists"] },
        { id: "e-3", title: "Our House NYE Party", overriddenFields: [] },
        { id: "e-4", title: "SHERELLE", overriddenFields: [] },
        { id: "e-5", title: "ＴＥＣＨＮＯ Night", overriddenFields: [] }, // more than letter case would change
      ]),
    ).toEqual([
      { id: "e-1", from: "CORRIDOR AT MODULE", to: "Corridor At Module", locked: false },
      { id: "e-2", from: "MODULE X DAY PEOPLE", to: "Module X Day People", locked: true },
    ]);
  });
});
