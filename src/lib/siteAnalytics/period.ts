/**
 * Periods for /admin/analytics. Whole UTC days, because Vercel resets its
 * visitor identifier once a day and returns day buckets in UTC; the running
 * day is left out, so both periods always hold the same number of full days.
 */

export const PERIOD_DAYS = [7, 28, 90] as const;
export type PeriodDays = (typeof PERIOD_DAYS)[number];
export const DEFAULT_PERIOD_DAYS: PeriodDays = 28;

/**
 * First full day on which Vercel Analytics only counted visitors who pressed
 * "Allow" (src/lib/analyticsConsent.ts, shipped 2026-10-30). Earlier numbers
 * count everyone, so they are never compared with later ones.
 */
export const CONSENT_ONLY_SINCE = new Date("2026-10-31T00:00:00Z");

export const DAY_MS = 86_400_000;

/** `end` is exclusive. */
export interface DateRange {
  start: Date;
  end: Date;
}

export interface AnalyticsPeriod {
  days: PeriodDays;
  current: DateRange;
  previous: DateRange;
  /** False when the previous period includes days from before consent was asked for. */
  trafficComparable: boolean;
  /** True when the current period itself includes such days. */
  currentMixesMethods: boolean;
}

export function parsePeriodDays(raw: string | string[] | undefined): PeriodDays {
  return PERIOD_DAYS.find((d) => String(d) === raw) ?? DEFAULT_PERIOD_DAYS;
}

export function analyticsPeriod(days: PeriodDays, now: Date): AnalyticsPeriod {
  const end = Math.floor(now.getTime() / DAY_MS) * DAY_MS;
  const start = end - days * DAY_MS;
  const previousStart = start - days * DAY_MS;
  return {
    days,
    current: { start: new Date(start), end: new Date(end) },
    previous: { start: new Date(previousStart), end: new Date(start) },
    trafficComparable: previousStart >= CONSENT_ONLY_SINCE.getTime(),
    currentMixesMethods: start < CONSENT_ONLY_SINCE.getTime(),
  };
}

/** The UTC days of a range as "YYYY-MM-DD". */
export function daysOf(range: DateRange): string[] {
  const out: string[] = [];
  for (let t = range.start.getTime(); t < range.end.getTime(); t += DAY_MS) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/** Below this, a percentage mostly shows chance, so only the difference is shown. */
export const MIN_BASE_FOR_PERCENT = 30;

export interface Change {
  difference: number;
  /** Null when the previous value is too small for a meaningful percentage. */
  percent: number | null;
}

export function change(current: number, previous: number): Change {
  return { difference: current - previous, percent: previous >= MIN_BASE_FOR_PERCENT ? ((current - previous) / previous) * 100 : null };
}
