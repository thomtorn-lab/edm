import { copenhagenWallClockToUtc, dateKeyToOrdinal, dateKeyToString, getCopenhagenParts, type DateKey } from "./datetime";

/**
 * Recurring events (2026-12-10). An admin can repeat an existing event every
 * week, month or year up to an end date. Each repeat is created as its own
 * ordinary event row (own id, slug, QA checks, change log), so every list,
 * feed, sitemap and QA export keeps working on single events exactly as
 * before. Nothing here writes: this module only works out the dates.
 *
 * Times are repeated as Copenhagen wall-clock time, so a 23:00 event stays
 * at 23:00 across the summer/winter time change. The end time keeps the same
 * local distance from the start (an event ending 06:00 the next morning ends
 * 06:00 the morning after each repeat too).
 */

export const RECURRENCE_FREQUENCIES = ["weekly", "monthly", "yearly"] as const;
export type RecurrenceFrequency = (typeof RECURRENCE_FREQUENCIES)[number];

/** Upper limit on repeats created in one go (a year of weekly events). */
export const MAX_RECURRENCE_OCCURRENCES = 52;

export function isRecurrenceFrequency(value: unknown): value is RecurrenceFrequency {
  return typeof value === "string" && (RECURRENCE_FREQUENCIES as readonly string[]).includes(value);
}

export interface RecurrenceOccurrence {
  startDatetime: Date;
  endDatetime: Date | null;
}

export class RecurrenceError extends Error {}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * The calendar date of the n-th repeat (n >= 1) after `origin`. A monthly or
 * yearly repeat whose day does not exist in the target month (the 31st, or
 * 29 February) falls on that month's last day instead, so no month is
 * skipped.
 */
export function nthOccurrenceDate(origin: DateKey, frequency: RecurrenceFrequency, n: number): DateKey {
  if (frequency === "weekly") {
    const d = new Date(Date.UTC(origin.year, origin.month - 1, origin.day + 7 * n, 12));
    return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
  }
  const monthsAhead = frequency === "monthly" ? n : 12 * n;
  const zeroBased = origin.month - 1 + monthsAhead;
  const year = origin.year + Math.floor(zeroBased / 12);
  const month = (zeroBased % 12) + 1;
  return { year, month, day: Math.min(origin.day, daysInMonth(year, month)) };
}

function parseDateKey(value: string): DateKey | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return null;
  const key = { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
  if (key.month < 1 || key.month > 12 || key.day < 1 || key.day > daysInMonth(key.year, key.month)) return null;
  return key;
}

const DAY_MS = 86_400_000;

/**
 * Every repeat of an event from the first one after the original up to and
 * including `until` (a "YYYY-MM-DD" Copenhagen date, compared with each
 * repeat's start date). The original itself is not included. Throws a
 * RecurrenceError with an admin-readable message for an invalid end date,
 * an end date that gives no repeats, or more than MAX_RECURRENCE_OCCURRENCES.
 */
export function planRecurrence(input: {
  startDatetime: Date;
  endDatetime: Date | null;
  frequency: RecurrenceFrequency;
  until: string;
}): RecurrenceOccurrence[] {
  const untilKey = parseDateKey(input.until);
  if (!untilKey) throw new RecurrenceError("Repeat until must be a date (YYYY-MM-DD).");

  const start = getCopenhagenParts(input.startDatetime);
  const originDate: DateKey = { year: start.year, month: start.month, day: start.day };

  let endOffsetDays = 0;
  let end: ReturnType<typeof getCopenhagenParts> | null = null;
  if (input.endDatetime) {
    end = getCopenhagenParts(input.endDatetime);
    endOffsetDays = Math.round((dateKeyToOrdinal(end) - dateKeyToOrdinal(originDate)) / DAY_MS);
  }

  const occurrences: RecurrenceOccurrence[] = [];
  for (let n = 1; ; n++) {
    const date = nthOccurrenceDate(originDate, input.frequency, n);
    if (dateKeyToOrdinal(date) > dateKeyToOrdinal(untilKey)) break;
    if (occurrences.length === MAX_RECURRENCE_OCCURRENCES) {
      throw new RecurrenceError(
        `That would create more than ${MAX_RECURRENCE_OCCURRENCES} repeats — choose an earlier end date.`,
      );
    }
    const startDatetime = copenhagenWallClockToUtc(date, start.hour, start.minute);
    let endDatetime: Date | null = null;
    if (end) {
      const endDateUtcNoon = new Date(dateKeyToOrdinal(date) + endOffsetDays * DAY_MS);
      const endDate: DateKey = {
        year: endDateUtcNoon.getUTCFullYear(),
        month: endDateUtcNoon.getUTCMonth() + 1,
        day: endDateUtcNoon.getUTCDate(),
      };
      endDatetime = copenhagenWallClockToUtc(endDate, end.hour, end.minute);
    }
    occurrences.push({ startDatetime, endDatetime });
  }

  if (occurrences.length === 0) {
    throw new RecurrenceError(
      `No repeats before ${dateKeyToString(untilKey)} — the first ${input.frequency} repeat is ${dateKeyToString(nthOccurrenceDate(originDate, input.frequency, 1))}.`,
    );
  }
  return occurrences;
}
