import { describe, expect, it } from "vitest";
import { billettoLongDurationDecision } from "./pipeline";
import { exceedsPlausibleDuration, MAX_PLAUSIBLE_DURATION_HOURS } from "../dataQuality";

// QA 2026-12-19, approved scope C: one Billetto listing for DEEP TISSUE at
// Basement (3 Feb, 3 Mar, 31 Mar 2027) arrived as a single record spanning
// 3 Feb 17:45 – 31 Mar 22:00 and auto-published.
const DEEP_TISSUE = { sourceId: "src-billetto", startDatetime: "2027-02-03T16:45:00.000Z", endDatetime: "2027-03-31T20:00:00.000Z" };

describe("billettoLongDurationDecision", () => {
  it("sends the DEEP TISSUE multi-date Billetto record to Needs Review instead of auto-publishing", () => {
    expect(billettoLongDurationDecision(DEEP_TISSUE, "auto_publish")).toBe("review_queue");
  });

  it("uses the existing 36-hour data-quality threshold, exclusive", () => {
    expect(MAX_PLAUSIBLE_DURATION_HOURS).toBe(36);
    const start = "2027-02-03T20:00:00.000Z";
    expect(billettoLongDurationDecision({ sourceId: "src-billetto", startDatetime: start, endDatetime: "2027-02-05T08:00:00.000Z" }, "auto_publish")).toBe("auto_publish"); // exactly 36 h
    expect(billettoLongDurationDecision({ sourceId: "src-billetto", startDatetime: start, endDatetime: "2027-02-05T08:01:00.000Z" }, "auto_publish")).toBe("review_queue");
  });

  it("leaves an ordinary Billetto club night, and a record without an end time, alone", () => {
    expect(billettoLongDurationDecision({ sourceId: "src-billetto", startDatetime: "2027-02-05T22:00:00.000Z", endDatetime: "2027-02-06T05:00:00.000Z" }, "auto_publish")).toBe("auto_publish");
    expect(billettoLongDurationDecision({ sourceId: "src-billetto", startDatetime: "2027-02-05T22:00:00.000Z", endDatetime: null }, "auto_publish")).toBe("auto_publish");
  });

  it("is scoped to Billetto: the same span from any other source is untouched", () => {
    for (const sourceId of ["src-poolen", "src-pumpehuset", "src-hvaderpaa", "admin-paste"]) {
      expect(billettoLongDurationDecision({ ...DEEP_TISSUE, sourceId }, "auto_publish")).toBe("auto_publish");
    }
  });

  it("only ever downgrades auto_publish — never touches review_queue or hold", () => {
    expect(billettoLongDurationDecision(DEEP_TISSUE, "review_queue")).toBe("review_queue");
    expect(billettoLongDurationDecision(DEEP_TISSUE, "hold")).toBe("hold");
  });
});

describe("exceedsPlausibleDuration", () => {
  it("is false for missing or invalid times and for an end before the start", () => {
    expect(exceedsPlausibleDuration(null, "2027-01-01T00:00:00Z")).toBe(false);
    expect(exceedsPlausibleDuration("2027-01-01T00:00:00Z", undefined)).toBe(false);
    expect(exceedsPlausibleDuration("nonsense", "2027-01-01T00:00:00Z")).toBe(false);
    expect(exceedsPlausibleDuration("2027-01-05T00:00:00Z", "2027-01-01T00:00:00Z")).toBe(false);
  });
});
