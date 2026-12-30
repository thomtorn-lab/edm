import { describe, expect, it, vi } from "vitest";

vi.mock("../db/client", () => ({ db: {} }));

import { EVENT, VENUE, possibleDuplicates } from "../db/addBoelgenWeekender";
import { hasTimesTba, isPastEvent, isThisWeekend } from "./datetime";
import { assessDuplicate } from "./dedup";
import { formatFullDateRangeLabel, formatRowDateRangeLabel, formatStartTimeLabel, formatTimeRangeLabel } from "./format";
import { buildIcsFile, googleCalendarUrl, outlookCalendarUrl } from "./ics";
import { buildEventJsonLd } from "./jsonld";
import type { EventWithVenue } from "./queries";
import { buildEventShareDescription } from "./shareMetadata";
import { validateGenreTags } from "./taxonomy";
import { matchesTimeOfDay } from "./timeOfDay";

const weekender = { startDatetime: EVENT.startDatetime.toISOString(), endDatetime: EVENT.endDatetime.toISOString() };
/** Karrusel 2027 as stored in Production: a multi-day festival with real times. */
const karrusel = { startDatetime: "2027-08-26T16:00:00.000Z", endDatetime: "2027-08-29T01:00:00.000Z" };
const calendar = { title: EVENT.title, description: null, venue: VENUE, eventUrl: "https://example.com/e", ...weekender };

describe("multi-day event with unannounced times", () => {
  it("shows the date range and Time TBA, never a clock time", () => {
    expect(hasTimesTba(weekender)).toBe(true);
    expect(formatRowDateRangeLabel(weekender)).toBe("FRI 18 JUN – SUN 20 JUN");
    expect(formatFullDateRangeLabel(weekender)).toBe("Friday 18 June 2027 – Sunday 20 June 2027");
    expect(formatTimeRangeLabel(weekender)).toBe("Time TBA");
    expect(formatStartTimeLabel(weekender)).toBe("Time TBA");
  });

  it("leaves events with real times unchanged", () => {
    expect(hasTimesTba(karrusel)).toBe(false);
    expect(formatTimeRangeLabel(karrusel)).toBe("18:00–03:00");
    expect(formatStartTimeLabel(karrusel)).toBe("18:00");
    // The same clock times on one day, or a start without an end, are real times.
    expect(hasTimesTba({ startDatetime: "2027-06-18T04:00:00Z", endDatetime: "2027-06-18T21:59:00Z" })).toBe(false);
    expect(hasTimesTba({ startDatetime: "2027-06-18T04:00:00Z", endDatetime: null })).toBe(false);
    const ics = buildIcsFile({ ...calendar, ...karrusel, venue: { name: "Refshaleøen", address: "Refshalevej 185" } });
    expect(ics).toContain("DTSTART:20270826T160000Z");
    expect(ics).toContain("LOCATION:Refshaleøen\\, Refshalevej 185");
  });

  it("stays listed through the last day, and counts as that weekend", () => {
    expect(isPastEvent(weekender, new Date("2027-06-20T21:00:00Z"))).toBe(false);
    expect(isPastEvent(weekender, new Date("2027-06-20T22:00:00Z"))).toBe(true);
    expect(isThisWeekend(weekender, new Date("2027-06-16T10:00:00Z"))).toBe(true);
  });

  it("matches no time-of-day filter, and everything without one", () => {
    expect(matchesTimeOfDay(weekender, ["afternoon"])).toBe(false);
    expect(matchesTimeOfDay(weekender, [])).toBe(true);
  });

  it("exports all-day calendar entries without an empty address", () => {
    const ics = buildIcsFile(calendar);
    expect(ics).toContain("DTSTART;VALUE=DATE:20270618");
    expect(ics).toContain("DTEND;VALUE=DATE:20270621");
    expect(ics).toContain("LOCATION:Secret Location\\, Copenhagen\r\n");
    expect(new URL(googleCalendarUrl(calendar)).searchParams.get("dates")).toBe("20270618/20270621");
    const outlook = new URL(outlookCalendarUrl(calendar)).searchParams;
    expect([outlook.get("startdt"), outlook.get("enddt"), outlook.get("allday")]).toEqual(["2027-06-18", "2027-06-21", "true"]);
  });

  it("publishes dates only in structured data, and no street address", () => {
    const ld = JSON.parse(JSON.stringify(buildEventJsonLd({ ...EVENT, ...weekender, venue: VENUE } as unknown as EventWithVenue, "https://example.com/e")));
    expect([ld.startDate, ld.endDate]).toEqual(["2027-06-18", "2027-06-20"]);
    expect(ld.location.address).not.toHaveProperty("streetAddress");
  });

  it("names the city once in link previews", () => {
    const text = buildEventShareDescription({ title: EVENT.title, artists: [], showArtists: false, genres: [], venueName: VENUE.name, city: VENUE.city, dateLabel: "Friday 18 June 2027" });
    expect(text).toContain("at Secret Location, Copenhagen, on Friday");
  });
});

describe("adding Bølgen's Weekender", () => {
  it("uses allowed genre tags", () => {
    expect(validateGenreTags([...EVENT.subgenres])).toEqual([]);
  });

  it("finds an existing listing by name or link on the festival days only", () => {
    const row = { id: "x", title: "Other", start: new Date("2027-06-19T12:00:00Z"), end: null, urls: [null] };
    expect(possibleDuplicates([row])).toEqual([]);
    expect(possibleDuplicates([{ ...row, title: "BØLGEN festival" }])).toHaveLength(1);
    expect(possibleDuplicates([{ ...row, urls: ["https://boelgen.com/tickets/"] }])).toHaveLength(1);
    expect(possibleDuplicates([{ ...row, title: "Bølgen", start: null }])).toHaveLength(1);
    expect(possibleDuplicates([{ ...row, title: "Bølgen club night", start: new Date("2027-03-01T20:00:00Z") }])).toEqual([]);
  });

  it("is recognised as a duplicate when a source later lists it with a real start time", () => {
    const later = { title: "Bølgen Presents: The Weekender", artists: [], venueId: null, startDatetime: "2027-06-18T12:00:00.000Z", ticketUrl: "https://boelgen.com/tickets/" };
    expect(assessDuplicate({ ...EVENT, venueId: "v-secret-location-copenhagen", startDatetime: weekender.startDatetime }, later).confidence).not.toBe("none");
  });
});
