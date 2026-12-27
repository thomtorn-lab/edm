import { describe, expect, it } from "vitest";
import { getCopenhagenParts } from "@/lib/datetime";
import { evaluateTargets, referenceProblems, TARGETS, TICKET_URL, type ReferenceEvent } from "./createDeepTissueMarchEvents";

const reference: ReferenceEvent & { id: string; artists: string[]; startDatetime: string } = {
  id: "e-0190f2bb",
  title: "DEEP TISSUE",
  venueId: "v-basement",
  published: true,
  primaryGenre: "techno",
  description: "DEEP TISSUE is an early, sober rave at Basement, combining …",
  ticketUrl: `${TICKET_URL}?utm_source=x`,
  artists: [],
  startDatetime: "2027-02-03T16:45:00.000Z",
};

describe("createDeepTissueMarchEvents", () => {
  it("runs 17:45–22:00 Copenhagen time on 3 and 31 March, across the DST change", () => {
    const local = (iso: string) => {
      const p = getCopenhagenParts(new Date(iso));
      return [p.year, p.month, p.day, p.hour, p.minute];
    };
    expect(TARGETS.map((t) => [local(t.start), local(t.end)])).toEqual([
      [[2027, 3, 3, 17, 45], [2027, 3, 3, 22, 0]],
      [[2027, 3, 31, 17, 45], [2027, 3, 31, 22, 0]],
    ]);
  });

  it("creates both when only the 3 February event exists, despite the shared ticket link", () => {
    expect(evaluateTargets([reference]).map((v) => v.action)).toEqual(["create", "create"]);
  });

  it("skips a date already created and blocks one another event already covers", () => {
    const created = { ...reference, id: TARGETS[0].id, startDatetime: TARGETS[0].start };
    const other = { ...reference, id: "e-other", startDatetime: "2027-03-31T16:00:00.000Z", ticketUrl: null };
    expect(evaluateTargets([reference, created, other]).map((v) => v.action)).toEqual(["skip", "block"]);
  });

  it("refuses a missing or changed reference event", () => {
    expect(referenceProblems(reference)).toEqual([]);
    expect(referenceProblems(null)).toHaveLength(1);
    expect(referenceProblems({ ...reference, venueId: "v-vega", published: false })).toHaveLength(2);
  });
});
