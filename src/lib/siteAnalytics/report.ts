import { effectiveEndInstant, getCopenhagenParts } from "@/lib/datetime";
import { getGenre, type GenreSlug } from "@/lib/taxonomy";
import { daysOf, DAY_MS, type AnalyticsPeriod, type DateRange } from "./period";
import {
  eventPageVisits,
  VercelAnalyticsError,
  visitsBy,
  visitsOverTime,
  type Counts,
  type GroupDimension,
  type GroupResult,
  type TimeRow,
  type VercelAnalyticsConfig,
} from "./vercelClient";

/** A dataset that could not be read is shown as unavailable; the rest of the page still works. */
export type Loaded<T> = { ok: true; data: T } | { ok: false; reason: string };

export interface DailyPoint extends Counts {
  day: string;
}

export interface TrafficTotals extends Counts {
  pageViewsPerVisitor: number | null;
}

export interface Comparison<T> {
  current: T;
  previous: T;
}

export interface BreakdownRow {
  value: string;
  current: number;
  /** Null when the value is not in the previous period's list but that list was cut off, so it is unknown rather than 0. */
  previous: number | null;
}

export interface Breakdown {
  rows: BreakdownRow[];
  currentOthers: number;
}

export interface TrafficReport {
  daily: Loaded<Comparison<DailyPoint[]>>;
  /** Page views by [weekday, Monday first][Copenhagen hour], current period. */
  weekdayHours: Loaded<number[][]>;
  sources: Loaded<Breakdown>;
  countries: Loaded<Breakdown>;
  devices: Loaded<Breakdown>;
  pages: Loaded<Breakdown>;
  eventPages: Loaded<Comparison<GroupResult>>;
}

async function load<T>(name: string, read: () => Promise<T>): Promise<Loaded<T>> {
  try {
    return { ok: true, data: await read() };
  } catch (err) {
    const reason = err instanceof VercelAnalyticsError ? err.message : "Unexpected error";
    console.error(`[admin-analytics] ${name}: ${reason}`);
    return { ok: false, reason };
  }
}

/** Every day of the range once; a day Vercel returns no row for had no visits. */
export function fillDays(rows: readonly TimeRow[], range: DateRange): DailyPoint[] {
  const byDay = new Map(rows.map((r) => [r.time.toISOString().slice(0, 10), r]));
  return daysOf(range).map((day) => ({ day, pageViews: byDay.get(day)?.pageViews ?? 0, visitors: byDay.get(day)?.visitors ?? 0 }));
}

/** Visitors are added up day by day, which is what Vercel's daily identifier can support. */
export function totals(days: readonly DailyPoint[]): TrafficTotals {
  const pageViews = days.reduce((sum, d) => sum + d.pageViews, 0);
  const visitors = days.reduce((sum, d) => sum + d.visitors, 0);
  return { pageViews, visitors, pageViewsPerVisitor: visitors > 0 ? pageViews / visitors : null };
}

export function weekdayHourMatrix(rows: readonly TimeRow[]): number[][] {
  const matrix = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  for (const row of rows) {
    const { weekday, hour } = getCopenhagenParts(row.time);
    matrix[(weekday + 6) % 7][hour] += row.pageViews;
  }
  return matrix;
}

export function breakdown(current: GroupResult, previous: GroupResult): Breakdown {
  const before = new Map(previous.rows.map((r) => [r.value, r.pageViews]));
  return {
    rows: current.rows
      .map((r) => ({ value: r.value, current: r.pageViews, previous: before.get(r.value) ?? (previous.others ? null : 0) }))
      .sort((a, b) => b.current - a.current || a.value.localeCompare(b.value)),
    currentOthers: current.others?.pageViews ?? 0,
  };
}

/**
 * Hourly rows four days (96 rows) at a time, within the 100-row limit, so none is
 * cut off. If one is cut off anyway, the total won't match the daily
 * series and the whole chart is reported as unavailable.
 */
async function loadWeekdayHours(config: VercelAnalyticsConfig, range: DateRange, expected: Promise<Loaded<Comparison<DailyPoint[]>>>): Promise<number[][]> {
  const pieces: DateRange[] = [];
  for (let t = range.start.getTime(); t < range.end.getTime(); t += 4 * DAY_MS) {
    pieces.push({ start: new Date(t), end: new Date(Math.min(t + 4 * DAY_MS, range.end.getTime())) });
  }
  const rows: TimeRow[] = [];
  for (let i = 0; i < pieces.length; i += 6) {
    rows.push(...(await Promise.all(pieces.slice(i, i + 6).map((piece) => visitsOverTime(config, "hour", piece)))).flat());
  }
  const daily = await expected;
  const hourly = rows.reduce((sum, r) => sum + r.pageViews, 0);
  const total = daily.ok ? totals(daily.data.current).pageViews : hourly;
  // 2%: the two answers can be cached up to an hour apart.
  if (Math.abs(hourly - total) > total * 0.02) throw new VercelAnalyticsError("The hourly numbers did not add up to the daily ones");
  return weekdayHourMatrix(rows);
}

export async function loadTraffic(config: VercelAnalyticsConfig, period: AnalyticsPeriod): Promise<TrafficReport> {
  const both = async <T>(read: (range: DateRange) => Promise<T>): Promise<Comparison<T>> => {
    const [current, previous] = await Promise.all([read(period.current), read(period.previous)]);
    return { current, previous };
  };
  const grouped = (by: GroupDimension) =>
    load(by, async () => {
      const { current, previous } = await both((range) => visitsBy(config, by, range));
      return breakdown(current, previous);
    });
  const dailyPromise = load("daily", () => both(async (range) => fillDays(await visitsOverTime(config, "day", range), range)));
  const [daily, weekdayHours, sources, countries, devices, pages, eventPages] = await Promise.all([
    dailyPromise,
    load("hours", () => loadWeekdayHours(config, period.current, dailyPromise)),
    grouped("referrerHostname"),
    grouped("country"),
    grouped("deviceType"),
    grouped("requestPath"),
    load("event pages", () => both((range) => eventPageVisits(config, range))),
  ]);
  return { daily, weekdayHours, sources, countries, devices, pages, eventPages };
}

/** One published event, as far as the content numbers need it. */
export interface ContentEvent {
  slug: string;
  title: string;
  venueName: string;
  genres: GenreSlug[];
  startDatetime: string;
  endDatetime: string | null;
  /** When the event was added to the site. */
  createdAt: string;
}

export interface EventStat {
  slug: string;
  title: string;
  venueName: string;
  views: number;
  previousViews: number;
  daysListed: number;
  previousDaysListed: number;
}

export interface GroupStat {
  label: string;
  events: number;
  eventDays: number;
  views: number;
  /** Views per event per listed day: comparable between many and few events. Null without listed days. */
  rate: number | null;
  previousEvents: number;
  previousViews: number;
  previousRate: number | null;
}

export interface ContentStats {
  events: EventStat[];
  genres: GroupStat[];
  venues: GroupStat[];
  /** Event-page views in the current period, and how many of them belong to a listed event above. */
  eventPageViews: number;
  attributedViews: number;
}

/** Days (fractions included) the event was in the public lists during the range: from when it was added until it was over. */
export function daysListed(event: Pick<ContentEvent, "createdAt" | "startDatetime" | "endDatetime">, range: DateRange): number {
  const from = Math.max(new Date(event.createdAt).getTime(), range.start.getTime());
  const to = Math.min(effectiveEndInstant(event).getTime(), range.end.getTime());
  return Math.max(0, to - from) / DAY_MS;
}

function groupStats(stats: readonly (EventStat & { groups: string[] })[]): GroupStat[] {
  const byLabel = new Map<string, { events: number; eventDays: number; views: number; previousEvents: number; previousDays: number; previousViews: number }>();
  for (const s of stats) {
    for (const label of s.groups) {
      const g = byLabel.get(label) ?? { events: 0, eventDays: 0, views: 0, previousEvents: 0, previousDays: 0, previousViews: 0 };
      // Only views from a period the event was listed in, so views and days cover the same events.
      if (s.daysListed > 0) {
        g.events++;
        g.eventDays += s.daysListed;
        g.views += s.views;
      }
      if (s.previousDaysListed > 0) {
        g.previousEvents++;
        g.previousDays += s.previousDaysListed;
        g.previousViews += s.previousViews;
      }
      byLabel.set(label, g);
    }
  }
  return [...byLabel]
    .filter(([, g]) => g.events > 0)
    .map(([label, g]) => ({
      label,
      events: g.events,
      eventDays: g.eventDays,
      views: g.views,
      rate: g.eventDays > 0 ? g.views / g.eventDays : null,
      previousEvents: g.previousEvents,
      previousViews: g.previousViews,
      previousRate: g.previousDays > 0 ? g.previousViews / g.previousDays : null,
    }))
    .sort((a, b) => b.views - a.views || a.label.localeCompare(b.label));
}

/** An event with two genres counts under both; its venue counts once. */
export function contentStats(events: readonly ContentEvent[], visits: Comparison<GroupResult>, period: Pick<AnalyticsPeriod, "current" | "previous">): ContentStats {
  const viewsBySlug = (result: GroupResult) => {
    const map = new Map<string, number>();
    for (const row of result.rows) {
      const slug = /^\/events\/([^/]+)\/?$/.exec(row.value)?.[1];
      if (slug) map.set(slug, (map.get(slug) ?? 0) + row.pageViews);
    }
    return map;
  };
  const current = viewsBySlug(visits.current);
  const previous = viewsBySlug(visits.previous);
  const all = events.map((e) => ({
    event: e,
    slug: e.slug,
    title: e.title,
    venueName: e.venueName,
    views: current.get(e.slug) ?? 0,
    previousViews: previous.get(e.slug) ?? 0,
    daysListed: daysListed(e, period.current),
    previousDaysListed: daysListed(e, period.previous),
  }));
  const listed = all.filter((s) => s.daysListed > 0);
  return {
    events: listed
      .map(({ slug, title, venueName, views, previousViews, daysListed, previousDaysListed }) => ({ slug, title, venueName, views, previousViews, daysListed, previousDaysListed }))
      .sort((a, b) => b.views - a.views || a.title.localeCompare(b.title)),
    genres: groupStats(all.map((s) => ({ ...s, groups: [...new Set(s.event.genres)].map((g) => getGenre(g).label) }))),
    venues: groupStats(all.map((s) => ({ ...s, groups: [s.venueName] }))),
    eventPageViews: [...visits.current.rows, ...(visits.current.others ? [visits.current.others] : [])].reduce((sum, r) => sum + r.pageViews, 0),
    attributedViews: listed.reduce((sum, s) => sum + s.views, 0),
  };
}
