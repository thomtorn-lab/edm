import { describe, expect, it } from "vitest";
import { toCopenhagenDateTimeInput } from "./format";
import { MAX_RECURRENCE_OCCURRENCES, RecurrenceError, isRecurrenceFrequency, nthOccurrenceDate, planRecurrence } from "./recurrence";

const local = (d: Date | null) => (d ? toCopenhagenDateTimeInput(d.toISOString()) : null);

describe("nthOccurrenceDate", () => {
  it("steps weekly across month and year ends", () => {
    expect(nthOccurrenceDate({ year: 2026, month: 12, day: 26 }, "weekly", 1)).toEqual({ year: 2027, month: 1, day: 2 });
  });

  it("moves a monthly repeat on the 31st to the last day of shorter months", () => {
    const origin = { year: 2027, month: 1, day: 31 };
    expect(nthOccurrenceDate(origin, "monthly", 1)).toEqual({ year: 2027, month: 2, day: 28 });
    expect(nthOccurrenceDate(origin, "monthly", 2)).toEqual({ year: 2027, month: 3, day: 31 });
    expect(nthOccurrenceDate(origin, "monthly", 3)).toEqual({ year: 2027, month: 4, day: 30 });
  });

  it("moves a yearly repeat on 29 February to 28 February in other years", () => {
    expect(nthOccurrenceDate({ year: 2028, month: 2, day: 29 }, "yearly", 1)).toEqual({ year: 2029, month: 2, day: 28 });
    expect(nthOccurrenceDate({ year: 2028, month: 2, day: 29 }, "yearly", 4)).toEqual({ year: 2032, month: 2, day: 29 });
  });
});

describe("planRecurrence", () => {
  // Saturday 2027-03-20 23:00 → Sunday 06:00, winter time (UTC+1).
  const start = new Date("2027-03-20T22:00:00Z");
  const end = new Date("2027-03-21T05:00:00Z");

  it("repeats weekly up to and including the end date, keeping local times across the DST change", () => {
    const occurrences = planRecurrence({ startDatetime: start, endDatetime: end, frequency: "weekly", until: "2027-04-10" });
    expect(occurrences.map((o) => [local(o.startDatetime), local(o.endDatetime)])).toEqual([
      ["2027-03-27T23:00", "2027-03-28T06:00"], // DST starts during this night
      ["2027-04-03T23:00", "2027-04-04T06:00"],
      ["2027-04-10T23:00", "2027-04-11T06:00"],
    ]);
    // Summer time: 23:00 local is now 21:00 UTC.
    expect(occurrences[1].startDatetime.toISOString()).toBe("2027-04-03T21:00:00.000Z");
  });

  it("repeats monthly and yearly", () => {
    expect(
      planRecurrence({ startDatetime: start, endDatetime: null, frequency: "monthly", until: "2027-06-20" }).map((o) => local(o.startDatetime)),
    ).toEqual(["2027-04-20T23:00", "2027-05-20T23:00", "2027-06-20T23:00"]);
    expect(
      planRecurrence({ startDatetime: start, endDatetime: null, frequency: "yearly", until: "2029-12-31" }).map((o) => local(o.startDatetime)),
    ).toEqual(["2028-03-20T23:00", "2029-03-20T23:00"]);
  });

  it("leaves the end empty when the original has none", () => {
    const [first] = planRecurrence({ startDatetime: start, endDatetime: null, frequency: "weekly", until: "2027-03-27" });
    expect(first.endDatetime).toBeNull();
  });

  it("rejects an end date that gives no repeats", () => {
    expect(() => planRecurrence({ startDatetime: start, endDatetime: null, frequency: "monthly", until: "2027-04-19" })).toThrow(
      /first monthly repeat is 2027-04-20/,
    );
  });

  it("rejects an invalid end date", () => {
    expect(() => planRecurrence({ startDatetime: start, endDatetime: null, frequency: "weekly", until: "2027-02-30" })).toThrow(RecurrenceError);
    expect(() => planRecurrence({ startDatetime: start, endDatetime: null, frequency: "weekly", until: "soon" })).toThrow(RecurrenceError);
  });

  it(`allows at most ${MAX_RECURRENCE_OCCURRENCES} repeats`, () => {
    expect(planRecurrence({ startDatetime: start, endDatetime: null, frequency: "weekly", until: "2028-03-18" })).toHaveLength(52);
    expect(() => planRecurrence({ startDatetime: start, endDatetime: null, frequency: "weekly", until: "2028-03-25" })).toThrow(
      /more than 52 repeats/,
    );
  });
});

describe("isRecurrenceFrequency", () => {
  it("accepts only weekly, monthly and yearly", () => {
    expect(["weekly", "monthly", "yearly"].every(isRecurrenceFrequency)).toBe(true);
    expect(isRecurrenceFrequency("daily")).toBe(false);
    expect(isRecurrenceFrequency(undefined)).toBe(false);
  });
});
