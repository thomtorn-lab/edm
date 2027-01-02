import type { DateRange } from "./period";

/**
 * Read-only client for Vercel's Web Analytics API (GET
 * /v1/query/web-analytics/visits/aggregate), used only by the server-rendered
 * /admin/analytics page. The token never leaves the server and is never
 * logged or shown; errors carry a fixed text, never a response body.
 *
 * Numbers that cannot be read are reported as unavailable, never as 0.
 */

const ENDPOINT = "https://api.vercel.com/v1/query/web-analytics/visits/aggregate";
/** One hour: Vercel is asked at most once an hour per number. */
export const CACHE_SECONDS = 3600;
const TIMEOUT_MS = 10_000;
/** The most distinct values one query returns; the rest arrive as one "Others" row. */
export const MAX_GROUPS = 100;

/** The admin's own visits to the admin are not site traffic. */
export const PUBLIC_PAGES_FILTER = "not startswith(requestPath,'/admin')";

export interface VercelAnalyticsConfig {
  token: string;
  projectId: string;
  teamId: string | undefined;
}

/** Null when the connection has not been set up. */
export function vercelAnalyticsConfig(env: Record<string, string | undefined> = process.env): VercelAnalyticsConfig | null {
  const token = env.VERCEL_ANALYTICS_TOKEN?.trim();
  const projectId = env.VERCEL_ANALYTICS_PROJECT_ID?.trim();
  if (!token || !projectId) return null;
  return { token, projectId, teamId: env.VERCEL_ANALYTICS_TEAM_ID?.trim() || undefined };
}

export type TimeDimension = "hour" | "day";
export type GroupDimension = "requestPath" | "referrerHostname" | "country" | "deviceType";

export interface Counts {
  pageViews: number;
  /** Distinct daily identifiers, never distinct people over several days. */
  visitors: number;
}
export interface TimeRow extends Counts {
  time: Date;
}
export interface GroupRow extends Counts {
  value: string;
}
export interface GroupResult {
  rows: GroupRow[];
  /** Everything Vercel folded into "Others"; null when nothing was. */
  others: Counts | null;
}

/** Message is safe to show to the admin. */
export class VercelAnalyticsError extends Error {}

function statusMessage(status: number): string {
  if (status === 401 || status === 403) return "Vercel refused the access token";
  if (status === 404) return "Vercel found no Web Analytics for this project, team and token";
  if (status === 429) return "Vercel's request limit was reached; try again later";
  return `Vercel answered with an error (${status})`;
}

async function query(config: VercelAnalyticsConfig, by: TimeDimension | GroupDimension, range: DateRange, filter: string): Promise<Record<string, unknown>[]> {
  const params = new URLSearchParams({
    projectId: config.projectId,
    by,
    since: range.start.toISOString(),
    // `until` is inclusive.
    until: new Date(range.end.getTime() - 1).toISOString(),
    limit: String(MAX_GROUPS),
    filter,
  });
  if (config.teamId) params.set("teamId", config.teamId);

  let response: Response;
  let body: unknown;
  try {
    response = await fetch(`${ENDPOINT}?${params}`, {
      headers: { Authorization: `Bearer ${config.token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "force-cache",
      next: { revalidate: CACHE_SECONDS },
    });
    body = response.ok ? await response.json() : null;
  } catch {
    throw new VercelAnalyticsError("Vercel could not be reached");
  }
  if (!response.ok) throw new VercelAnalyticsError(statusMessage(response.status));
  const data = (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) throw new VercelAnalyticsError("Vercel's answer had an unexpected format");
  return data as Record<string, unknown>[];
}

function counts(row: Record<string, unknown>): Counts {
  const { pageviews, visitors } = row;
  if (typeof pageviews !== "number" || typeof visitors !== "number") throw new VercelAnalyticsError("Vercel's answer had an unexpected format");
  return { pageViews: pageviews, visitors };
}

export async function visitsOverTime(config: VercelAnalyticsConfig, by: TimeDimension, range: DateRange, filter = PUBLIC_PAGES_FILTER): Promise<TimeRow[]> {
  return (await query(config, by, range, filter)).map((row) => {
    const raw = row.timestamp;
    const time = typeof raw === "string" || typeof raw === "number" ? new Date(raw) : null;
    // A row without a time is a folded remainder: the series would be incomplete.
    if (!time || Number.isNaN(time.getTime())) throw new VercelAnalyticsError("Vercel's answer had an unexpected format");
    return { time, ...counts(row) };
  });
}

export async function visitsBy(config: VercelAnalyticsConfig, by: GroupDimension, range: DateRange, filter = PUBLIC_PAGES_FILTER): Promise<GroupResult> {
  const rows: GroupRow[] = [];
  let others: Counts | null = null;
  for (const row of await query(config, by, range, filter)) {
    const value = typeof row[by] === "string" ? (row[by] as string) : "";
    if (value === "Others") others = counts(row);
    else rows.push({ value, ...counts(row) });
  }
  return { rows, others };
}

// A title with no usable letters first gives a slug like "-e-f8d6e73e".
const SLUG_START = "abcdefghijklmnopqrstuvwxyz0123456789-".split("");

/**
 * Views per event page, complete rather than only the most viewed ones: when
 * a query is cut off, its slugs are split by first character and asked again.
 * Without this, events with few views would be missing from the genre and
 * venue numbers. What still cannot be split ends up in `others`.
 */
export async function eventPageVisits(config: VercelAnalyticsConfig, range: DateRange): Promise<GroupResult> {
  const first = await visitsBy(config, "requestPath", range, "startswith(requestPath,'/events/')");
  if (!first.others) return first;

  const rows: GroupRow[] = [];
  const split = async (chars: string[]): Promise<void> => {
    const filter = chars.map((c) => `startswith(requestPath,'/events/${c}')`).join(" or ");
    const part = await visitsBy(config, "requestPath", range, filter);
    if (part.others && chars.length > 1) {
      const middle = Math.ceil(chars.length / 2);
      await split(chars.slice(0, middle));
      await split(chars.slice(middle));
    } else {
      rows.push(...part.rows);
    }
  };
  const middle = Math.ceil(SLUG_START.length / 2);
  await split(SLUG_START.slice(0, middle));
  await split(SLUG_START.slice(middle));

  const total = [...first.rows, first.others].reduce((sum, r) => sum + r.pageViews, 0);
  const found = rows.reduce((sum, r) => sum + r.pageViews, 0);
  return { rows, others: total > found ? { pageViews: total - found, visitors: 0 } : null };
}
