/**
 * Nightlife-aware date logic for Europe/Copenhagen.
 *
 * Electronic music events routinely run past midnight (23:59 -> 06:00 is one
 * continuous night). Treating that as two calendar days breaks "Tonight",
 * weekend filters and archival timing. Instead every instant is mapped to a
 * "nightlife day": the calendar date it conceptually belongs to, where
 * anything before NIGHT_CUTOFF_HOUR (06:00 local) still belongs to the
 * previous day's night.
 *
 * All wall-clock reads go through Intl with an explicit Europe/Copenhagen
 * timeZone so this is correct regardless of the server's own timezone.
 */

const CPH_TZ = "Europe/Copenhagen";

/** Anything before this local hour is still considered part of the previous night. */
export const NIGHT_CUTOFF_HOUR = 6;

export interface DateKey {
  year: number;
  month: number; // 1-12
  day: number;
}

export interface CphParts extends DateKey {
  hour: number; // 0-23
  minute: number;
  weekday: number; // 0 = Sunday .. 6 = Saturday
}

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const partsFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: CPH_TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
  weekday: "short",
});

export function getCopenhagenParts(date: Date): CphParts {
  const parts = partsFormatter.formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) map[p.type] = p.value;
  let hour = Number(map.hour);
  if (hour === 24) hour = 0;
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour,
    minute: Number(map.minute),
    weekday: WEEKDAY_INDEX[map.weekday],
  };
}

export function addDaysToDateKey(key: DateKey, days: number): DateKey {
  const d = new Date(Date.UTC(key.year, key.month - 1, key.day, 12, 0, 0));
  d.setUTCDate(d.getUTCDate() + days);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

export function dateKeyToOrdinal(key: DateKey): number {
  return Date.UTC(key.year, key.month - 1, key.day, 12, 0, 0);
}

export function compareDateKeys(a: DateKey, b: DateKey): number {
  return dateKeyToOrdinal(a) - dateKeyToOrdinal(b);
}

export function dateKeysEqual(a: DateKey, b: DateKey): boolean {
  return compareDateKeys(a, b) === 0;
}

export function dateKeyToString(key: DateKey): string {
  return `${key.year}-${String(key.month).padStart(2, "0")}-${String(key.day).padStart(2, "0")}`;
}

export function weekdayOfDateKey(key: DateKey): number {
  return new Date(Date.UTC(key.year, key.month - 1, key.day, 12, 0, 0)).getUTCDay();
}

/**
 * The nightlife day an instant belongs to: the calendar date, except that
 * anything between midnight and NIGHT_CUTOFF_HOUR rolls back to the previous
 * day (a 01:00 close-out is still "last night").
 */
export function nightlifeDateKey(date: Date): DateKey {
  const parts = getCopenhagenParts(date);
  const today: DateKey = { year: parts.year, month: parts.month, day: parts.day };
  return parts.hour < NIGHT_CUTOFF_HOUR ? addDaysToDateKey(today, -1) : today;
}

/** The Copenhagen calendar date an instant falls on — the date shown to visitors, with no 06:00 rollback. */
function calendarDateKey(date: Date): DateKey {
  const { year, month, day } = getCopenhagenParts(date);
  return { year, month, day };
}

/** Converts a Copenhagen local wall-clock time to the correct UTC instant, DST-safe. */
export function copenhagenWallClockToUtc(key: DateKey, hour: number, minute: number): Date {
  let guess = new Date(Date.UTC(key.year, key.month - 1, key.day, hour, minute, 0));
  for (let i = 0; i < 2; i++) {
    const parts = getCopenhagenParts(guess);
    const guessedMinutes = parts.hour * 60 + parts.minute;
    const wantedMinutes = hour * 60 + minute;
    const dayDiff =
      (dateKeyToOrdinal({ year: parts.year, month: parts.month, day: parts.day }) -
        dateKeyToOrdinal(key)) /
      86_400_000;
    const diffMinutes = wantedMinutes - guessedMinutes - dayDiff * 24 * 60;
    guess = new Date(guess.getTime() + diffMinutes * 60_000);
  }
  return guess;
}

export interface WeekendRange {
  friday: DateKey;
  sunday: DateKey;
}

function currentWeekendRange(todayKey: DateKey): WeekendRange {
  const weekday = weekdayOfDateKey(todayKey);
  let fridayOffset: number;
  if (weekday === 5) fridayOffset = 0; // Fri
  else if (weekday === 6) fridayOffset = -1; // Sat
  else if (weekday === 0) fridayOffset = -2; // Sun
  else fridayOffset = 5 - weekday; // Mon-Thu, days until Friday

  const friday = addDaysToDateKey(todayKey, fridayOffset);
  const sunday = addDaysToDateKey(friday, 2);
  return { friday, sunday };
}

export function thisWeekendRange(now: Date): WeekendRange {
  return currentWeekendRange(nightlifeDateKey(now));
}

export function nextWeekendRange(now: Date): WeekendRange {
  const { friday } = currentWeekendRange(nightlifeDateKey(now));
  const nextFriday = addDaysToDateKey(friday, 7);
  return { friday: nextFriday, sunday: addDaysToDateKey(nextFriday, 2) };
}

export interface NightlifeEvent {
  startDatetime: string;
  endDatetime: string | null;
}

export function isTonight(event: NightlifeEvent, now: Date): boolean {
  const eventKey = nightlifeDateKey(new Date(event.startDatetime));
  const todayKey = nightlifeDateKey(now);
  return dateKeysEqual(eventKey, todayKey);
}

/**
 * True when the event starts from Friday 00:00 up to, but not including,
 * Monday 06:00 (Europe/Copenhagen). Friday is matched on the calendar date,
 * so an event shown as Friday 00:01 counts; Sunday on the nightlife day, so
 * Sunday night runs until Monday's 06:00 cutoff.
 */
function startsInWeekend(event: NightlifeEvent, { friday, sunday }: WeekendRange): boolean {
  const start = new Date(event.startDatetime);
  return compareDateKeys(calendarDateKey(start), friday) >= 0 && compareDateKeys(nightlifeDateKey(start), sunday) <= 0;
}

export function isThisWeekend(event: NightlifeEvent, now: Date): boolean {
  return startsInWeekend(event, thisWeekendRange(now));
}

export function isNextWeekend(event: NightlifeEvent, now: Date): boolean {
  return startsInWeekend(event, nextWeekendRange(now));
}

/**
 * An explicit endDatetime is trusted unless it's logically impossible (at or
 * before its own startDatetime) — that's the one signal that's always wrong
 * regardless of event shape. A duration cap was considered and rejected: real
 * Production data has a genuine ~31h multi-day festival and a genuine (but
 * erroneous) ~33h single-night listing only 2h apart in duration, so no fixed
 * threshold can separate them without misclassifying one. See event-integrity
 * diagnostic mode and SOURCE_ONBOARDING.md-adjacent history for the audit.
 */
export function hasTrustworthyEndDatetime(event: NightlifeEvent): boolean {
  if (!event.endDatetime) return false;
  return new Date(event.endDatetime).getTime() > new Date(event.startDatetime).getTime();
}

/**
 * The one message shown to an admin/API caller when a submitted endDatetime
 * doesn't come after its startDatetime (ended-event write-path integrity,
 * 2026-09-20) — centralized so the write paths that can create this defect
 * (Discovery Queue edit, published-event edit, Discovery Queue publish) all
 * show the same actionable guidance instead of three slightly different
 * messages.
 */
export const END_BEFORE_START_ERROR =
  "End time must be later than start time. If the event ends after midnight, select the following calendar date.";

/**
 * True when there's nothing to check (no end given) or end is strictly
 * after start. False — the one case a write path must reject outright,
 * never silently "fix" by adding a day: real Production data includes both
 * a plain same-day date-entry slip (the end date left on the start's own
 * calendar day for a past-midnight event) and a genuinely mistyped date
 * days away from the intended one — see hasTrustworthyEndDatetime's own
 * doc comment on why no automatic correction can tell those apart.
 */
export function isEndAfterStart(startDatetime: Date | string, endDatetime: Date | string | null | undefined): boolean {
  if (endDatetime == null) return true;
  return new Date(endDatetime).getTime() > new Date(startDatetime).getTime();
}

/**
 * The instant an event is considered over for archival purposes. Falls back
 * to 06:00 on the day following its nightlife day when no trustworthy end
 * time is known, since Copenhagen club nights routinely run to that hour.
 */
export function effectiveEndInstant(event: NightlifeEvent): Date {
  if (hasTrustworthyEndDatetime(event)) return new Date(event.endDatetime as string);
  const start = new Date(event.startDatetime);
  const key = nightlifeDateKey(start);
  const nextDay = addDaysToDateKey(key, 1);
  return copenhagenWallClockToUtc(nextDay, NIGHT_CUTOFF_HOUR, 0);
}

export function isPastEvent(event: NightlifeEvent, now: Date): boolean {
  return effectiveEndInstant(event).getTime() <= now.getTime();
}

export function isEventInProgress(event: NightlifeEvent, now: Date): boolean {
  const start = new Date(event.startDatetime).getTime();
  const end = effectiveEndInstant(event).getTime();
  return start <= now.getTime() && now.getTime() < end;
}

/**
 * The events the "This weekend" view lists at `now` (/this-weekend landing
 * page, 2026-11-29): not yet over (isPastEvent) and starting this weekend
 * (isThisWeekend: Friday 00:00 to Monday 06:00), in start order. This is
 * exactly what the homepage's This weekend filter shows — EventExplorer drops past events
 * into `upcoming` and then applies isThisWeekend — so both read the same
 * Europe/Copenhagen bounds.
 */
export function selectThisWeekendEvents<T extends NightlifeEvent>(events: T[], now: Date): T[] {
  return sortByStart(events.filter((e) => !isPastEvent(e, now) && isThisWeekend(e, now)));
}

/** Sorts events chronologically by real start instant (never by nightlife day alone). */
export function sortByStart<T extends NightlifeEvent>(events: T[]): T[] {
  return [...events].sort(
    (a, b) => new Date(a.startDatetime).getTime() - new Date(b.startDatetime).getTime(),
  );
}

/** Groups events by the Copenhagen calendar month they start in (the month shown on the event), in chronological order. */
export function groupByMonth<T extends NightlifeEvent>(events: T[]): { monthKey: string; year: number; month: number; events: T[] }[] {
  const sorted = sortByStart(events);
  const groups = new Map<string, { year: number; month: number; events: T[] }>();
  for (const event of sorted) {
    const key = calendarDateKey(new Date(event.startDatetime));
    const monthKey = `${key.year}-${String(key.month).padStart(2, "0")}`;
    if (!groups.has(monthKey)) groups.set(monthKey, { year: key.year, month: key.month, events: [] });
    groups.get(monthKey)!.events.push(event);
  }
  return Array.from(groups.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([monthKey, v]) => ({ monthKey, ...v }));
}

/**
 * Number of Europe/Copenhagen calendar days between an event's start and end
 * instants: 0 for a same-day event, 1 for a normal overnight event that
 * simply spills into the next calendar date, 2+ only for an event that
 * genuinely spans multiple full calendar days (e.g. a festival). Computed
 * purely from wall-clock calendar dates via dateKeyToOrdinal (which anchors
 * each date at local noon in UTC) rather than from elapsed duration, so a
 * DST transition's extra or missing hour never perturbs the count — a
 * duration-based day count (e.g. flooring elapsed hours / 24) can silently
 * drift by a day across a DST boundary; this can't, because it never looks
 * at elapsed time at all. A missing endDatetime always returns 0.
 */
export function calendarDaySpan(event: NightlifeEvent): number {
  if (!event.endDatetime) return 0;
  const start = getCopenhagenParts(new Date(event.startDatetime));
  const end = getCopenhagenParts(new Date(event.endDatetime));
  const startKey: DateKey = { year: start.year, month: start.month, day: start.day };
  const endKey: DateKey = { year: end.year, month: end.month, day: end.day };
  return Math.round((dateKeyToOrdinal(endKey) - dateKeyToOrdinal(startKey)) / 86_400_000);
}

/**
 * True only when an event's end instant falls 2 or more Europe/Copenhagen
 * calendar days after its start — a true multi-day event, as opposed to a
 * normal overnight club night whose end merely spills into the next
 * calendar date (calendarDaySpan of 1, which reads as an overnight event,
 * not a multi-day one). See formatRowDateRangeLabel/formatFullDateRangeLabel
 * in format.ts, the only place this drives display.
 */
export function isMultiDayEvent(event: NightlifeEvent): boolean {
  return calendarDaySpan(event) >= 2;
}

/**
 * The stored start/end clock times of a multi-day event whose dates are
 * announced but whose opening hours are not (2026-12-29). start_datetime
 * always needs an instant, so such an event is stored as first day 06:00 to
 * last day 23:59 Copenhagen time, and every public surface shows "Time TBA"
 * instead of a clock time nobody has published. 06:00, not 00:00, because
 * anything earlier belongs to the previous nightlife day (nightlifeDateKey),
 * which would hide a same-date duplicate from src/lib/dedup.ts. Storing the
 * real times (admin edit or source sync) ends it by itself; there is no flag
 * to clear.
 */
const TIMES_TBA_START = { hour: NIGHT_CUTOFF_HOUR, minute: 0 };
const TIMES_TBA_END = { hour: 23, minute: 59 };

export function timesTbaRange(firstDay: DateKey, lastDay: DateKey): { start: Date; end: Date } {
  return {
    start: copenhagenWallClockToUtc(firstDay, TIMES_TBA_START.hour, TIMES_TBA_START.minute),
    end: copenhagenWallClockToUtc(lastDay, TIMES_TBA_END.hour, TIMES_TBA_END.minute),
  };
}

/** True when an event's dates are known but its times are not announced; see timesTbaRange. */
export function hasTimesTba(event: NightlifeEvent): boolean {
  if (!event.endDatetime || !isMultiDayEvent(event)) return false;
  const start = getCopenhagenParts(new Date(event.startDatetime));
  const end = getCopenhagenParts(new Date(event.endDatetime));
  return (
    start.hour === TIMES_TBA_START.hour && start.minute === TIMES_TBA_START.minute &&
    end.hour === TIMES_TBA_END.hour && end.minute === TIMES_TBA_END.minute
  );
}

/** First and last Copenhagen calendar date of an event with an end, e.g. for date-only calendar and structured data. */
export function calendarDateRange(event: { startDatetime: string; endDatetime: string }): { first: DateKey; last: DateKey } {
  return { first: calendarDateKey(new Date(event.startDatetime)), last: calendarDateKey(new Date(event.endDatetime)) };
}

/** "2027-06-18" */
export function dateKeyToIso(key: DateKey): string {
  return `${key.year}-${String(key.month).padStart(2, "0")}-${String(key.day).padStart(2, "0")}`;
}
