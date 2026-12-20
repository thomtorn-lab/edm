import { describe, expect, it } from "vitest";
import { evaluateTargets, TARGETS, type TargetState } from "./slashLineupArtistReject";

const clean = (): TargetState[] =>
  TARGETS.map((t) => ({ id: t.id, display_name: t.displayName, status: "auto", merged_into_id: null, follows: 0, deliveries: 0, merged_from: 0 }));

describe("slashLineupArtistReject — checks before the one-off write (2026-12-20)", () => {
  it("targets exactly the eight combined lineups by id, all joined with ' / '", () => {
    expect(TARGETS).toHaveLength(8);
    expect(new Set(TARGETS.map((t) => t.id)).size).toBe(8);
    expect(TARGETS.every((t) => / \/ /.test(t.displayName))).toBe(true);
    expect(TARGETS.some((t) => t.displayName === "VE/RA")).toBe(false);
  });

  it("rejects all eight when nothing depends on them", () => {
    expect(evaluateTargets(clean()).map((v) => v.action)).toEqual(Array(8).fill("reject"));
  });

  it("blocks a record with any follow, delivery, merge, renamed or missing row, or another status", () => {
    const rows = clean();
    rows[0].follows = 1; // e.g. an unconfirmed follow from a pending signup
    rows[1].deliveries = 1;
    rows[2].merged_from = 1;
    rows[3].display_name = "Renamed";
    rows[4].status = "verified";
    rows[5].merged_into_id = "art_other";
    const verdicts = evaluateTargets(rows.slice(0, 7)); // the eighth is missing
    expect(verdicts.map((v) => v.action)).toEqual(["block", "block", "block", "block", "block", "block", "reject", "block"]);
    expect(verdicts[0].reasons).toEqual(["1 follow(s)"]);
    expect(verdicts[7].reasons).toEqual(["not found"]);
  });

  it("skips records that are already rejected", () => {
    const rows = clean();
    rows[0].status = "rejected";
    expect(evaluateTargets(rows)[0]).toEqual({ id: TARGETS[0].id, action: "skip", reasons: ["already rejected"] });
  });
});
