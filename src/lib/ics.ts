import type { Venue } from "./types";
import { addDaysToDateKey, calendarDateRange, dateKeyToIso, effectiveEndInstant, hasTimesTba } from "./datetime";

/**
 * Calendar export (spec section 13). ICS covers Apple Calendar and Outlook
 * desktop import; Google/Outlook web also get direct deep-link URLs. All
 * three carry the same fields: title, start, end, venue, address, internal
 * event URL and a short description.
 */

function icsEscape(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
}

function toIcsUtc(date: Date): string {
  return date.toISOString().replace(/[-:]/g, "").split(".")[0] + "Z";
}

export interface CalendarEventInput {
  title: string;
  description: string | null;
  startDatetime: string;
  endDatetime: string | null;
  venue: Pick<Venue, "name" | "address">;
  eventUrl: string;
}

function calendarBounds(input: CalendarEventInput): { start: Date; end: Date } {
  const start = new Date(input.startDatetime);
  const end = input.endDatetime ? new Date(input.endDatetime) : effectiveEndInstant({ startDatetime: input.startDatetime, endDatetime: null });
  return { start, end };
}

/**
 * An event whose times are not announced (hasTimesTba) is exported as an
 * all-day entry: first day, and the day after the last one, since all three
 * calendars read an all-day end as exclusive. Null for every other event.
 */
function allDayBounds(input: CalendarEventInput): { first: string; afterLast: string } | null {
  if (!input.endDatetime || !hasTimesTba(input)) return null;
  const { first, last } = calendarDateRange({ startDatetime: input.startDatetime, endDatetime: input.endDatetime });
  return { first: dateKeyToIso(first), afterLast: dateKeyToIso(addDaysToDateKey(last, 1)) };
}

const compactDate = (iso: string) => iso.replace(/-/g, "");

/** Venue and address; the name alone while the address is not announced. */
function locationText(venue: CalendarEventInput["venue"]): string {
  return [venue.name, venue.address].filter(Boolean).join(", ");
}

export function buildIcsFile(input: CalendarEventInput): string {
  const { start, end } = calendarBounds(input);
  const allDay = allDayBounds(input);
  const uid = `${toIcsUtc(start)}-${encodeURIComponent(input.title).slice(0, 24)}@electroniccph.com`;
  const descriptionLines = [input.description, input.eventUrl].filter(Boolean).join("\\n\\n");

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Copenhagen Electronic Music Events//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${toIcsUtc(new Date())}`,
    allDay ? `DTSTART;VALUE=DATE:${compactDate(allDay.first)}` : `DTSTART:${toIcsUtc(start)}`,
    allDay ? `DTEND;VALUE=DATE:${compactDate(allDay.afterLast)}` : `DTEND:${toIcsUtc(end)}`,
    `SUMMARY:${icsEscape(input.title)}`,
    `LOCATION:${icsEscape(locationText(input.venue))}`,
    `DESCRIPTION:${icsEscape(descriptionLines)}`,
    `URL:${input.eventUrl}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return lines.join("\r\n");
}

function googleDateParam(date: Date): string {
  return toIcsUtc(date);
}

export function googleCalendarUrl(input: CalendarEventInput): string {
  const { start, end } = calendarBounds(input);
  const allDay = allDayBounds(input);
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: input.title,
    dates: allDay ? `${compactDate(allDay.first)}/${compactDate(allDay.afterLast)}` : `${googleDateParam(start)}/${googleDateParam(end)}`,
    details: [input.description, input.eventUrl].filter(Boolean).join("\n\n"),
    location: locationText(input.venue),
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

export function outlookCalendarUrl(input: CalendarEventInput): string {
  const { start, end } = calendarBounds(input);
  const allDay = allDayBounds(input);
  const params = new URLSearchParams({
    path: "/calendar/action/compose",
    rru: "addevent",
    subject: input.title,
    startdt: allDay ? allDay.first : start.toISOString(),
    enddt: allDay ? allDay.afterLast : end.toISOString(),
    ...(allDay ? { allday: "true" } : {}),
    body: [input.description, input.eventUrl].filter(Boolean).join("\n\n"),
    location: locationText(input.venue),
  });
  return `https://outlook.live.com/calendar/0/deeplink/compose?${params.toString()}`;
}
