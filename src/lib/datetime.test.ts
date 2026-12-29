import { describe, expect, it } from "vitest";
import {
  addDaysToDateKey,
  calendarDaySpan,
  compareDateKeys,
  effectiveEndInstant,
  groupByMonth,
  hasTrustworthyEndDatetime,
  isEndAfterStart,
  isEventInProgress,
  isMultiDayEvent,
  isNextWeekend,
  isPastEvent,
  isThisWeekend,
  isTonight,
  nightlifeDateKey,
  selectThisWeekendEvents,
  nextWeekendRange,
  sortByStart,
  thisWeekendRange,
  weekdayOfDateKey,
  type NightlifeEvent,
} from "./datetime";

// All fixture times use +02:00 (Danish summer time / CEST).

describe("nightlifeDateKey", () => {
  it("keeps an evening timestamp on its own calendar day", () => {
    const key = nightlifeDateKey(new Date("2026-08-15T23:59:00+02:00"));
    expect(key).toEqual({ year: 2026, month: 8, day: 15 });
  });

  it("rolls a post-midnight, pre-cutoff timestamp back to the previous night", () => {
    const key = nightlifeDateKey(new Date("2026-08-16T02:30:00+02:00"));
    expect(key).toEqual({ year: 2026, month: 8, day: 15 });
  });

  it("treats 06:00 and later as a new day", () => {
    const key = nightlifeDateKey(new Date("2026-08-16T06:00:00+02:00"));
    expect(key).toEqual({ year: 2026, month: 8, day: 16 });
  });

  it("rolls across a month boundary correctly", () => {
    const key = nightlifeDateKey(new Date("2026-09-01T01:00:00+02:00"));
    expect(key).toEqual({ year: 2026, month: 8, day: 31 });
  });

  it("rolls across a year boundary correctly", () => {
    const key = nightlifeDateKey(new Date("2027-01-01T03:00:00+01:00"));
    expect(key).toEqual({ year: 2026, month: 12, day: 31 });
  });
});

describe("isTonight", () => {
  it("matches an event later the same evening", () => {
    const now = new Date("2026-08-15T18:00:00+02:00");
    const event: NightlifeEvent = { startDatetime: "2026-08-15T23:00:00+02:00", endDatetime: null };
    expect(isTonight(event, now)).toBe(true);
  });

  it("still matches an overnight event when checked at 3am (same night)", () => {
    const now = new Date("2026-08-16T03:00:00+02:00");
    const event: NightlifeEvent = { startDatetime: "2026-08-15T23:59:00+02:00", endDatetime: "2026-08-16T06:00:00+02:00" };
    expect(isTonight(event, now)).toBe(true);
  });

  it("matches an event that itself starts after midnight but belongs to tonight's night", () => {
    const now = new Date("2026-08-15T20:00:00+02:00");
    const event: NightlifeEvent = { startDatetime: "2026-08-16T01:00:00+02:00", endDatetime: null };
    expect(isTonight(event, now)).toBe(true);
  });

  it("does not match tomorrow night's event", () => {
    const now = new Date("2026-08-15T18:00:00+02:00");
    const event: NightlifeEvent = { startDatetime: "2026-08-16T23:00:00+02:00", endDatetime: null };
    expect(isTonight(event, now)).toBe(false);
  });

  it("stops matching last night's event once past the 06:00 cutoff", () => {
    const now = new Date("2026-08-16T09:00:00+02:00");
    const event: NightlifeEvent = { startDatetime: "2026-08-15T23:59:00+02:00", endDatetime: "2026-08-16T06:00:00+02:00" };
    expect(isTonight(event, now)).toBe(false);
  });
});

describe("weekend ranges", () => {
  it("computes this-weekend range from a Wednesday as the upcoming Fri-Sun", () => {
    const now = new Date("2026-08-12T12:00:00+02:00"); // Wednesday
    const { friday, sunday } = thisWeekendRange(now);
    expect(friday).toEqual({ year: 2026, month: 8, day: 14 });
    expect(sunday).toEqual({ year: 2026, month: 8, day: 16 });
  });

  it("computes this-weekend range from within Saturday as already-started weekend", () => {
    const now = new Date("2026-08-15T12:00:00+02:00"); // Saturday
    const { friday, sunday } = thisWeekendRange(now);
    expect(friday).toEqual({ year: 2026, month: 8, day: 14 });
    expect(sunday).toEqual({ year: 2026, month: 8, day: 16 });
  });

  it("computes this-weekend range from Sunday correctly", () => {
    const now = new Date("2026-08-16T12:00:00+02:00"); // Sunday
    const { friday, sunday } = thisWeekendRange(now);
    expect(friday).toEqual({ year: 2026, month: 8, day: 14 });
    expect(sunday).toEqual({ year: 2026, month: 8, day: 16 });
  });

  it("next weekend is always 7 days after this weekend", () => {
    const now = new Date("2026-08-12T12:00:00+02:00");
    const { friday } = nextWeekendRange(now);
    expect(friday).toEqual({ year: 2026, month: 8, day: 21 });
  });

  it("isThisWeekend includes a Sunday-night event and excludes a Monday event", () => {
    const now = new Date("2026-08-12T12:00:00+02:00");
    const sundayEvent: NightlifeEvent = { startDatetime: "2026-08-16T22:00:00+02:00", endDatetime: null };
    const mondayEvent: NightlifeEvent = { startDatetime: "2026-08-17T22:00:00+02:00", endDatetime: null };
    expect(isThisWeekend(sundayEvent, now)).toBe(true);
    expect(isThisWeekend(mondayEvent, now)).toBe(false);
  });

  it("isThisWeekend includes an event that starts after midnight on Sunday morning (Sat-night carryover)", () => {
    const now = new Date("2026-08-12T12:00:00+02:00");
    const event: NightlifeEvent = { startDatetime: "2026-08-16T02:00:00+02:00", endDatetime: null };
    expect(isThisWeekend(event, now)).toBe(true);
  });

  // [label, now, last minute before, first minute in, last minute in, first minute after]
  it.each([
    ["ordinary weekend", "2026-08-12T12:00:00+02:00", "2026-08-13T23:59:00+02:00", "2026-08-14T00:00:00+02:00", "2026-08-17T05:59:00+02:00", "2026-08-17T06:00:00+02:00"],
    ["month rollover on the Friday (1 May 2026)", "2026-04-29T12:00:00+02:00", "2026-04-30T23:59:00+02:00", "2026-05-01T00:00:00+02:00", "2026-05-04T05:59:00+02:00", "2026-05-04T06:00:00+02:00"],
    ["year rollover on the Friday (1 Jan 2027)", "2026-12-29T12:00:00+01:00", "2026-12-31T23:59:00+01:00", "2027-01-01T00:00:00+01:00", "2027-01-04T05:59:00+01:00", "2027-01-04T06:00:00+01:00"],
    ["DST ends on the Sunday (25 Oct 2026)", "2026-10-21T12:00:00+02:00", "2026-10-22T23:59:00+02:00", "2026-10-23T00:00:00+02:00", "2026-10-26T05:59:00+01:00", "2026-10-26T06:00:00+01:00"],
    ["DST starts on the Sunday (28 Mar 2027)", "2027-03-24T12:00:00+01:00", "2027-03-25T23:59:00+01:00", "2027-03-26T00:00:00+01:00", "2027-03-29T05:59:00+02:00", "2027-03-29T06:00:00+02:00"],
  ])("weekend filters take starts from Friday 00:00 until Monday 06:00 (exclusive): %s", (_label, nowIso, before, first, last, after) => {
    const now = new Date(nowIso);
    const weekBefore = new Date(now.getTime() - 7 * 86_400_000);
    const starts = [before, first, last, after].map((startDatetime): NightlifeEvent => ({ startDatetime, endDatetime: null }));
    expect(starts.map((e) => isThisWeekend(e, now))).toEqual([false, true, true, false]);
    expect(starts.map((e) => isNextWeekend(e, weekBefore))).toEqual([false, true, true, false]);
    expect(starts.map((e) => isNextWeekend(e, now))).toEqual([false, false, false, false]);
  });

  it("an after-midnight Friday start is in This weekend while Tonight still counts it as Thursday's night", () => {
    const event: NightlifeEvent = { startDatetime: "2027-01-01T00:30:00+01:00", endDatetime: null };
    const thursdayEvening = new Date("2026-12-31T20:00:00+01:00");
    const fridayNoon = new Date("2027-01-01T12:00:00+01:00");
    expect(isThisWeekend(event, thursdayEvening)).toBe(true);
    expect(isTonight(event, thursdayEvening)).toBe(true);
    expect(isTonight(event, fridayNoon)).toBe(false);
  });

  it("isNextWeekend does not overlap isThisWeekend", () => {
    const now = new Date("2026-08-12T12:00:00+02:00");
    const event: NightlifeEvent = { startDatetime: "2026-08-21T23:00:00+02:00", endDatetime: null };
    expect(isThisWeekend(event, now)).toBe(false);
    expect(isNextWeekend(event, now)).toBe(true);
  });
});

describe("sorting", () => {
  it("sorts by real start instant, not by nightlife day string", () => {
    const events: NightlifeEvent[] = [
      { startDatetime: "2026-08-16T01:00:00+02:00", endDatetime: null }, // belongs to Aug 15 night, but later instant
      { startDatetime: "2026-08-15T22:00:00+02:00", endDatetime: null },
    ];
    const sorted = sortByStart(events);
    expect(sorted[0].startDatetime).toBe("2026-08-15T22:00:00+02:00");
    expect(sorted[1].startDatetime).toBe("2026-08-16T01:00:00+02:00");
  });
});

describe("groupByMonth", () => {
  it("buckets a post-midnight event into the calendar month it starts in, not the month of its nightlife day", () => {
    const events: NightlifeEvent[] = [
      { startDatetime: "2026-09-01T01:30:00+02:00", endDatetime: null }, // Aug 31 night
      { startDatetime: "2026-08-31T23:59:00+02:00", endDatetime: null },
      { startDatetime: "2026-09-05T23:00:00+02:00", endDatetime: null },
    ];
    const groups = groupByMonth(events);
    expect(groups.map((g) => [g.monthKey, g.events.length])).toEqual([["2026-08", 1], ["2026-09", 2]]);
  });

  it("splits New Year's night by start date, using the Copenhagen date rather than UTC's", () => {
    const events: NightlifeEvent[] = [
      { startDatetime: "2026-12-31T22:59:00.000Z", endDatetime: null }, // Thu 31 Dec 23:59
      { startDatetime: "2026-12-31T23:00:00.000Z", endDatetime: null }, // Fri 1 Jan 00:00
      { startDatetime: "2027-01-01T04:00:00.000Z", endDatetime: null }, // Fri 1 Jan 05:00
    ];
    expect(groupByMonth(events).map((g) => [g.monthKey, g.year, g.month, g.events.length])).toEqual([
      ["2026-12", 2026, 12, 1],
      ["2027-01", 2027, 1, 2],
    ]);
  });

  it("returns groups in chronological order", () => {
    const events: NightlifeEvent[] = [
      { startDatetime: "2026-10-01T22:00:00+02:00", endDatetime: null },
      { startDatetime: "2026-08-01T22:00:00+02:00", endDatetime: null },
      { startDatetime: "2026-09-01T22:00:00+02:00", endDatetime: null },
    ];
    const groups = groupByMonth(events);
    expect(groups.map((g) => g.monthKey)).toEqual(["2026-08", "2026-09", "2026-10"]);
  });
});

describe("archival / lifecycle", () => {
  it("an overnight event with an explicit end is not archived until that end", () => {
    const event: NightlifeEvent = { startDatetime: "2026-08-15T23:59:00+02:00", endDatetime: "2026-08-16T06:00:00+02:00" };
    expect(isPastEvent(event, new Date("2026-08-16T04:00:00+02:00"))).toBe(false);
    expect(isPastEvent(event, new Date("2026-08-16T07:00:00+02:00"))).toBe(true);
  });

  it("falls back to 06:00 the next day when no explicit end is given", () => {
    const event: NightlifeEvent = { startDatetime: "2026-08-15T23:00:00+02:00", endDatetime: null };
    const end = effectiveEndInstant(event);
    expect(end.toISOString()).toBe(new Date("2026-08-16T06:00:00+02:00").toISOString());
  });

  it("an in-progress overnight event is neither tonight-only-at-start nor archived", () => {
    const event: NightlifeEvent = { startDatetime: "2026-08-15T23:59:00+02:00", endDatetime: "2026-08-16T06:00:00+02:00" };
    const now = new Date("2026-08-16T02:00:00+02:00");
    expect(isEventInProgress(event, now)).toBe(true);
    expect(isPastEvent(event, now)).toBe(false);
  });

  it("archives immediately after a same-evening event with an explicit end passes", () => {
    const event: NightlifeEvent = { startDatetime: "2026-08-15T20:00:00+02:00", endDatetime: "2026-08-15T23:00:00+02:00" };
    expect(isPastEvent(event, new Date("2026-08-15T22:00:00+02:00"))).toBe(false);
    expect(isPastEvent(event, new Date("2026-08-15T23:30:00+02:00"))).toBe(true);
  });

  // Reproduction of a real-world report (2026-08-29 follow-up): a daytime,
  // non-overnight event — Fri 28 Aug 2026, 12:00-21:00 Copenhagen — that was
  // reported as still publicly visible the next day. With a correctly
  // stored startDatetime/endDatetime for that exact shape, isPastEvent
  // already archives it the moment 21:00 CEST passes and keeps it visible
  // right up to that instant, matching target behavior exactly — proving
  // the general archival logic itself was never the bug. (Root cause,
  // confirmed against real Hangaren source markup: this specific listing's
  // own stored endDatetime was genuinely wrong — Hangaren's own page and
  // Google Calendar export both state a 33-hour span, "Fri Aug 28, 12:00
  // PM" through "Sat Aug 29, 9:00 PM" — a source-data error our adapter
  // faithfully carried through, not a defect in this filtering logic. See
  // hangarenAdapter.test.ts's "known real-source anomaly" test for the
  // evidence trail.)
  it("a genuinely same-day daytime event (Fri 12:00-21:00, not overnight) archives exactly at its stated end, not before or after", () => {
    const event: NightlifeEvent = { startDatetime: "2026-08-28T12:00:00+02:00", endDatetime: "2026-08-28T21:00:00+02:00" };
    expect(isPastEvent(event, new Date("2026-08-28T20:59:00+02:00"))).toBe(false);
    expect(isPastEvent(event, new Date("2026-08-28T21:00:00+02:00"))).toBe(true);
    // The next day, it must never still read as current — this is exactly
    // the state a visitor checking the site "on 29 August" would observe.
    expect(isPastEvent(event, new Date("2026-08-29T12:00:00+02:00"))).toBe(true);
  });
});

describe("public event integrity — visibility regression suite (2026-09-04 title contamination + expired-event work package)", () => {
  it("is visible before its start time (no-end event)", () => {
    const event: NightlifeEvent = { startDatetime: "2026-08-15T23:00:00+02:00", endDatetime: null };
    expect(isPastEvent(event, new Date("2026-08-15T22:00:00+02:00"))).toBe(false);
  });

  it("no-end event stays visible right up to the fallback 06:00 cutoff", () => {
    const event: NightlifeEvent = { startDatetime: "2026-08-15T23:00:00+02:00", endDatetime: null };
    expect(isPastEvent(event, new Date("2026-08-16T05:59:00+02:00"))).toBe(false);
  });

  it("no-end event is hidden exactly at, and after, the fallback 06:00 cutoff", () => {
    const event: NightlifeEvent = { startDatetime: "2026-08-15T23:00:00+02:00", endDatetime: null };
    expect(isPastEvent(event, new Date("2026-08-16T06:00:00+02:00"))).toBe(true);
    expect(isPastEvent(event, new Date("2026-08-16T09:00:00+02:00"))).toBe(true);
  });

  it("an overnight no-end event stays visible after local midnight, right up to its fallback cutoff", () => {
    const event: NightlifeEvent = { startDatetime: "2026-08-15T22:00:00+02:00", endDatetime: null };
    expect(isPastEvent(event, new Date("2026-08-16T00:30:00+02:00"))).toBe(false); // just after midnight
    expect(isPastEvent(event, new Date("2026-08-16T05:00:00+02:00"))).toBe(false); // still before 06:00 cutoff
  });

  // DST: Denmark's clocks go back one hour at 03:00 CEST -> 02:00 CET on the
  // last Sunday of October (2026-10-25). An event starting the evening
  // before, with no explicit end, must still fall back to 06:00 LOCAL time
  // the next day — not 06:00 minus/plus an hour — proving the fallback goes
  // through the DST-safe copenhagenWallClockToUtc conversion rather than a
  // naive fixed-duration offset.
  it("no-end fallback lands on 06:00 local time even across the autumn DST transition", () => {
    const event: NightlifeEvent = { startDatetime: "2026-10-24T23:00:00+02:00", endDatetime: null }; // Sat evening, CEST
    const end = effectiveEndInstant(event);
    // 2026-10-25 06:00 is already CET (UTC+1) — the clocks fall back overnight.
    expect(end.toISOString()).toBe(new Date("2026-10-25T06:00:00+01:00").toISOString());
    expect(isPastEvent(event, new Date("2026-10-25T05:59:00+01:00"))).toBe(false);
    expect(isPastEvent(event, new Date("2026-10-25T06:00:00+01:00"))).toBe(true);
  });

  it("no-end fallback lands on 06:00 local time across the spring-forward DST transition too", () => {
    // 2027-03-28 is the last Sunday of March 2027 — clocks spring forward
    // 02:00 CET -> 03:00 CEST overnight.
    const event: NightlifeEvent = { startDatetime: "2027-03-27T23:00:00+01:00", endDatetime: null };
    const end = effectiveEndInstant(event);
    expect(end.toISOString()).toBe(new Date("2027-03-28T06:00:00+02:00").toISOString());
  });
});

describe("hasTrustworthyEndDatetime / untrustworthy explicit end times", () => {
  it("trusts a normal explicit end after start", () => {
    const event: NightlifeEvent = { startDatetime: "2026-08-15T20:00:00+02:00", endDatetime: "2026-08-15T23:00:00+02:00" };
    expect(hasTrustworthyEndDatetime(event)).toBe(true);
  });

  it("distrusts an end time at or before its own start time, falling back to the no-end rule instead", () => {
    const sameInstant: NightlifeEvent = { startDatetime: "2026-08-15T20:00:00+02:00", endDatetime: "2026-08-15T20:00:00+02:00" };
    const beforeStart: NightlifeEvent = { startDatetime: "2026-08-15T20:00:00+02:00", endDatetime: "2026-08-15T18:00:00+02:00" };
    expect(hasTrustworthyEndDatetime(sameInstant)).toBe(false);
    expect(hasTrustworthyEndDatetime(beforeStart)).toBe(false);
    // Both fall back exactly like a null endDatetime would.
    const fallback = effectiveEndInstant({ startDatetime: sameInstant.startDatetime, endDatetime: null });
    expect(effectiveEndInstant(sameInstant).toISOString()).toBe(fallback.toISOString());
    expect(effectiveEndInstant(beforeStart).toISOString()).toBe(fallback.toISOString());
  });

  // Real Production data (event-integrity diagnostic, 2026-09-04): a
  // genuine ~31h Billetto multi-day festival ("EleKtro Universal: Mini
  // Festival 9.-10. oktober") and a genuine but erroneous ~33h Hangaren
  // single-night listing ("KARRUSEL AFTERPARTY: TOCCORORO", corrected via
  // one-time canonical data cleanup, not a runtime rule — see
  // hangarenToccororoEndDatetimeCorrection.ts) sit only 2 hours apart in
  // duration. This test locks in the deliberate design decision: duration
  // alone, however long, is never treated as untrustworthy — only a
  // logically-impossible end (<= start) is. A duration-based cap was
  // evaluated and rejected specifically because it cannot separate these
  // two real, legitimate-vs-erroneous cases.
  it("trusts a long-but-plausible explicit end (e.g. a genuine multi-day festival) no matter how long, as long as it's after start", () => {
    const festival: NightlifeEvent = { startDatetime: "2026-10-09T22:00:00+02:00", endDatetime: "2026-10-11T05:00:00+02:00" }; // 31h
    expect(hasTrustworthyEndDatetime(festival)).toBe(true);
    expect(effectiveEndInstant(festival).toISOString()).toBe(new Date("2026-10-11T05:00:00+02:00").toISOString());
  });
});

describe("isEndAfterStart (ended-event write-path integrity, 2026-09-20)", () => {
  it("accepts an end strictly after start", () => {
    expect(isEndAfterStart("2026-09-19T22:00:00Z", "2026-09-20T04:00:00Z")).toBe(true);
  });

  it("rejects an end equal to start", () => {
    expect(isEndAfterStart("2026-09-19T22:00:00Z", "2026-09-19T22:00:00Z")).toBe(false);
  });

  it("rejects an end before start — the ASCEND/Disco Express shape (same calendar date, earlier clock time)", () => {
    expect(isEndAfterStart("2026-09-19T17:00:00Z", "2026-09-19T00:00:00Z")).toBe(false);
  });

  it("accepts a start with no end at all (null or undefined)", () => {
    expect(isEndAfterStart("2026-09-19T22:00:00Z", null)).toBe(true);
    expect(isEndAfterStart("2026-09-19T22:00:00Z", undefined)).toBe(true);
  });

  it("accepts an overnight event whose end carries the following calendar date", () => {
    expect(isEndAfterStart("2026-09-19T20:00:00Z", "2026-09-20T02:00:00Z")).toBe(true);
  });

  it("works with Date instances, not just ISO strings", () => {
    expect(isEndAfterStart(new Date("2026-09-19T22:00:00Z"), new Date("2026-09-20T04:00:00Z"))).toBe(true);
    expect(isEndAfterStart(new Date("2026-09-19T22:00:00Z"), new Date("2026-09-19T02:00:00Z"))).toBe(false);
  });
});

describe("calendarDaySpan / isMultiDayEvent", () => {
  it("returns 0 for a same-day event", () => {
    const event: NightlifeEvent = { startDatetime: "2026-08-15T20:00:00+02:00", endDatetime: "2026-08-15T23:00:00+02:00" };
    expect(calendarDaySpan(event)).toBe(0);
    expect(isMultiDayEvent(event)).toBe(false);
  });

  it("returns 1 for a normal overnight event ending the next calendar day — not a multi-day event", () => {
    const event: NightlifeEvent = { startDatetime: "2026-08-15T23:59:00+02:00", endDatetime: "2026-08-16T06:00:00+02:00" };
    expect(calendarDaySpan(event)).toBe(1);
    expect(isMultiDayEvent(event)).toBe(false);
  });

  it("returns 2 and flags multi-day exactly at the 2-calendar-day threshold", () => {
    const event: NightlifeEvent = { startDatetime: "2026-10-09T22:00:00+02:00", endDatetime: "2026-10-11T02:00:00+02:00" };
    expect(calendarDaySpan(event)).toBe(2);
    expect(isMultiDayEvent(event)).toBe(true);
  });

  it("returns 3+ for an event spanning several days", () => {
    const event: NightlifeEvent = { startDatetime: "2026-10-09T22:00:00+02:00", endDatetime: "2026-10-12T14:00:00+02:00" };
    expect(calendarDaySpan(event)).toBe(3);
    expect(isMultiDayEvent(event)).toBe(true);
  });

  it("returns 0 when there is no end datetime", () => {
    expect(calendarDaySpan({ startDatetime: "2026-08-15T20:00:00+02:00", endDatetime: null })).toBe(0);
    expect(isMultiDayEvent({ startDatetime: "2026-08-15T20:00:00+02:00", endDatetime: null })).toBe(false);
  });

  it("a month boundary counts as 1 (overnight) when it's just the next calendar day", () => {
    const event: NightlifeEvent = { startDatetime: "2026-10-31T22:00:00+01:00", endDatetime: "2026-11-01T05:00:00+01:00" };
    expect(calendarDaySpan(event)).toBe(1);
    expect(isMultiDayEvent(event)).toBe(false);
  });

  it("a year boundary counts as 1 (overnight) when it's just the next calendar day", () => {
    const event: NightlifeEvent = { startDatetime: "2026-12-31T23:00:00+01:00", endDatetime: "2027-01-01T05:00:00+01:00" };
    expect(calendarDaySpan(event)).toBe(1);
    expect(isMultiDayEvent(event)).toBe(false);
  });

  it("DST fall-back trap: elapsed real time is 35h (would floor to 1 under a naive duration/24 check) but the correct Copenhagen calendar-day span is 2 — correctly flagged multi-day", () => {
    // Fri 23 Oct 22:00 CEST -> Sun 25 Oct 08:00 CET. Denmark's DST fall-back happens overnight
    // 24->25 Oct 2026 (03:00 CEST -> 02:00 CET), adding an hour mid-span, so elapsed real time
    // (35h) floors to 1 day under a naive duration-based check — but the true Copenhagen
    // calendar-day span is 2 (Fri -> Sun), which is what must drive the range display.
    const event: NightlifeEvent = { startDatetime: "2026-10-23T20:00:00.000Z", endDatetime: "2026-10-25T07:00:00.000Z" };
    expect(calendarDaySpan(event)).toBe(2);
    expect(isMultiDayEvent(event)).toBe(true);
  });

  it("DST spring-forward: a normal overnight event loses an hour (7h elapsed instead of 8h) but still spans exactly 1 calendar day — not multi-day", () => {
    // Sat 28 Mar 22:00 CET -> Sun 29 Mar 06:00 CEST. Denmark's DST spring-forward happens at
    // 02:00 -> 03:00 local time overnight 28->29 Mar 2026.
    const event: NightlifeEvent = { startDatetime: "2026-03-28T21:00:00.000Z", endDatetime: "2026-03-29T04:00:00.000Z" };
    expect(calendarDaySpan(event)).toBe(1);
    expect(isMultiDayEvent(event)).toBe(false);
  });
});

describe("date key helpers", () => {
  it("addDaysToDateKey rolls month/year boundaries", () => {
    expect(addDaysToDateKey({ year: 2026, month: 8, day: 31 }, 1)).toEqual({ year: 2026, month: 9, day: 1 });
    expect(addDaysToDateKey({ year: 2026, month: 12, day: 31 }, 1)).toEqual({ year: 2027, month: 1, day: 1 });
  });

  it("compareDateKeys orders correctly", () => {
    expect(compareDateKeys({ year: 2026, month: 8, day: 1 }, { year: 2026, month: 8, day: 2 })).toBeLessThan(0);
  });

  it("weekdayOfDateKey matches known Saturday", () => {
    expect(weekdayOfDateKey({ year: 2026, month: 8, day: 15 })).toBe(6);
  });
});

describe("selectThisWeekendEvents (/this-weekend + homepage This weekend filter)", () => {
  // Sat 15 Aug 2026; weekend = Fri 14 – Sun 16 Aug.
  const events = [
    { id: "sun-late", startDatetime: "2026-08-16T23:00:00+02:00", endDatetime: "2026-08-17T05:00:00+02:00" },
    { id: "fri-over", startDatetime: "2026-08-14T22:00:00+02:00", endDatetime: "2026-08-15T04:00:00+02:00" },
    { id: "sat", startDatetime: "2026-08-15T23:00:00+02:00", endDatetime: null },
    { id: "next-fri", startDatetime: "2026-08-21T23:00:00+02:00", endDatetime: null },
  ];

  it("keeps only not-yet-over events starting this weekend, in start order", () => {
    const now = new Date("2026-08-15T14:00:00+02:00");
    expect(selectThisWeekendEvents(events, now).map((e) => e.id)).toEqual(["sat", "sun-late"]);
  });

  it("still lists Sunday's after-midnight event at Mon 04:00, and switches to next weekend at Mon 06:00", () => {
    expect(selectThisWeekendEvents(events, new Date("2026-08-17T04:00:00+02:00")).map((e) => e.id)).toEqual(["sun-late"]);
    expect(selectThisWeekendEvents(events, new Date("2026-08-17T06:00:00+02:00")).map((e) => e.id)).toEqual(["next-fri"]);
  });
});
