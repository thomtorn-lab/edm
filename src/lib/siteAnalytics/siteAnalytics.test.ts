import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { analyticsPeriod, change, daysOf, parsePeriodDays } from "./period";
import { breakdown, contentStats, daysListed, loadTraffic, totals, weekdayHourMatrix, type ContentEvent } from "./report";
import { eventPageVisits, MAX_GROUPS, vercelAnalyticsConfig, VercelAnalyticsError, visitsBy, visitsOverTime } from "./vercelClient";

const NOW = new Date("2027-02-10T09:30:00Z");
const CONFIG = { token: "secret-token", projectId: "prj_1", teamId: "team_1" };
const period = analyticsPeriod(7, NOW);

const json = (data: unknown, status = 200) => new Response(JSON.stringify({ data }), { status });
const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fetchMock.mockReset();
});

describe("periods", () => {
  it("are equal numbers of whole UTC days, without today", () => {
    expect(period.current).toEqual({ start: new Date("2027-02-03T00:00:00Z"), end: new Date("2027-02-10T00:00:00Z") });
    expect(period.previous).toEqual({ start: new Date("2027-01-27T00:00:00Z"), end: new Date("2027-02-03T00:00:00Z") });
    expect(daysOf(period.current)).toHaveLength(7);
  });

  it("never compares traffic with days from before consent was asked for", () => {
    expect(analyticsPeriod(28, new Date("2027-01-02T12:00:00Z"))).toMatchObject({ trafficComparable: true, currentMixesMethods: false });
    expect(analyticsPeriod(90, new Date("2027-02-10T12:00:00Z"))).toMatchObject({ trafficComparable: false, currentMixesMethods: false });
    expect(analyticsPeriod(90, new Date("2027-01-02T12:00:00Z"))).toMatchObject({ trafficComparable: false, currentMixesMethods: true });
  });

  it("falls back to 28 days for anything unknown", () => {
    expect([parsePeriodDays("7"), parsePeriodDays("90"), parsePeriodDays("365"), parsePeriodDays(["7", "90"]), parsePeriodDays(undefined)]).toEqual([7, 90, 28, 28, 28]);
  });

  it("gives no percentage on a small base", () => {
    expect(change(12, 4)).toEqual({ difference: 8, percent: null });
    expect(change(120, 100)).toEqual({ difference: 20, percent: 20 });
  });
});

describe("Vercel client", () => {
  it("is off without a token and project", () => {
    expect(vercelAnalyticsConfig({})).toBeNull();
    expect(vercelAnalyticsConfig({ VERCEL_ANALYTICS_TOKEN: "t" })).toBeNull();
    expect(vercelAnalyticsConfig({ VERCEL_ANALYTICS_TOKEN: " t ", VERCEL_ANALYTICS_PROJECT_ID: "p" })).toEqual({ token: "t", projectId: "p", teamId: undefined });
  });

  it("only reads, keeps the token in the header, caches, and leaves admin pages out", async () => {
    fetchMock.mockResolvedValue(json([{ timestamp: "2027-02-03T00:00:00Z", pageviews: 5, visitors: 3 }]));
    expect(await visitsOverTime(CONFIG, "day", period.current)).toEqual([{ time: new Date("2027-02-03T00:00:00Z"), pageViews: 5, visitors: 3 }]);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).not.toContain("secret-token");
    expect(init).toMatchObject({ headers: { Authorization: "Bearer secret-token" }, cache: "force-cache", next: { revalidate: 3600 } });
    expect(init.method).toBeUndefined();
    expect(Object.fromEntries(new URL(url).searchParams)).toEqual({
      projectId: "prj_1", teamId: "team_1", by: "day", limit: "100",
      since: "2027-02-03T00:00:00.000Z", until: "2027-02-09T23:59:59.999Z", filter: "not startswith(requestPath,'/admin')",
    });
  });

  it.each([
    [() => Promise.resolve(new Response("secret-token is bad", { status: 403 })), "Vercel refused the access token"],
    [() => Promise.resolve(new Response("", { status: 404 })), "Vercel found no Web Analytics for this project, team and token"],
    [() => Promise.reject(new Error("secret-token")), "Vercel could not be reached"],
    [() => Promise.resolve(new Response("{}")), "Vercel's answer had an unexpected format"],
    [() => Promise.resolve(json([{ pageviews: 5, visitors: 3 }])), "Vercel's answer had an unexpected format"],
  ])("turns a failure into a fixed text (%#)", async (answer, message) => {
    fetchMock.mockImplementation(answer);
    await expect(visitsOverTime(CONFIG, "day", period.current)).rejects.toThrow(new VercelAnalyticsError(message));
  });

  it("keeps the folded remainder apart from the named values", async () => {
    fetchMock.mockResolvedValue(json([{ country: "DK", pageviews: 9, visitors: 4 }, { country: "Others", pageviews: 2, visitors: 2 }]));
    expect(await visitsBy(CONFIG, "country", period.current)).toEqual({ rows: [{ value: "DK", pageViews: 9, visitors: 4 }], others: { pageViews: 2, visitors: 2 } });
  });

  it("reads every event page when one answer is cut off, so small events are not lost", async () => {
    const pages = Array.from({ length: 260 }, (_, i) => ({ requestPath: `/events/${"abcdefghijklmnopqrstuvwxyz-"[i % 27]}-event-${i}`, pageviews: 260 - i, visitors: 1 }));
    fetchMock.mockImplementation(async (url) => {
      const starts = [...new URL(url).searchParams.get("filter")!.matchAll(/startswith\(requestPath,'([^']+)'\)/g)].map((m) => m[1]);
      const hits = pages.filter((p) => starts.some((s) => p.requestPath.startsWith(s)));
      const rest = hits.slice(MAX_GROUPS);
      return json([...hits.slice(0, MAX_GROUPS), ...(rest.length ? [{ requestPath: "Others", pageviews: rest.reduce((n, p) => n + p.pageviews, 0), visitors: 1 }] : [])]);
    });
    const result = await eventPageVisits(CONFIG, period.current);
    expect(result.others).toBeNull();
    expect(new Set(result.rows.map((r) => r.value))).toEqual(new Set(pages.map((p) => p.requestPath)));
    expect(result.rows).toHaveLength(260);
  });
});

describe("traffic report", () => {
  it("adds visitors up per day and fills days without visits", async () => {
    fetchMock.mockImplementation(async (url) => {
      const q = new URL(url).searchParams;
      if (q.get("by") === "day" && q.get("since")!.startsWith("2027-02-03")) return json([{ timestamp: "2027-02-04T00:00:00Z", pageviews: 30, visitors: 10 }, { timestamp: "2027-02-05T00:00:00Z", pageviews: 10, visitors: 10 }]);
      if (q.get("by") === "hour" && q.get("since")!.startsWith("2027-02-03")) return json([{ timestamp: "2027-02-04T20:00:00Z", pageviews: 30, visitors: 10 }, { timestamp: "2027-02-05T23:00:00Z", pageviews: 10, visitors: 10 }]);
      if (q.get("by") === "country") return new Response("", { status: 429 });
      return json([]);
    });
    const report = await loadTraffic(CONFIG, period);
    if (!report.daily.ok || !report.weekdayHours.ok) throw new Error("expected data");
    expect(report.daily.data.current).toHaveLength(7);
    expect(totals(report.daily.data.current)).toEqual({ pageViews: 40, visitors: 20, pageViewsPerVisitor: 2 });
    expect(totals(report.daily.data.previous).pageViewsPerVisitor).toBeNull();
    // 20:00 UTC Thursday is 21:00 in Copenhagen; 23:00 UTC Friday is midnight, Saturday.
    expect(report.weekdayHours.data[3][21]).toBe(30);
    expect(report.weekdayHours.data[5][0]).toBe(10);
    // One failing number does not take the others down, and is never shown as 0.
    expect(report.countries).toEqual({ ok: false, reason: "Vercel's request limit was reached; try again later" });
    expect(report.devices.ok).toBe(true);
  });

  it("rejects hourly numbers that do not add up to the daily ones", async () => {
    fetchMock.mockImplementation(async (url) => (new URL(url).searchParams.get("by") === "day" ? json([{ timestamp: "2027-02-04T00:00:00Z", pageviews: 300, visitors: 10 }]) : json([])));
    expect((await loadTraffic(CONFIG, period)).weekdayHours).toEqual({ ok: false, reason: "The hourly numbers did not add up to the daily ones" });
  });

  it("uses Copenhagen summer time for the hours", () => {
    expect(weekdayHourMatrix([{ time: new Date("2027-07-05T20:00:00Z"), pageViews: 4, visitors: 1 }])[0][22]).toBe(4);
  });

  it("says unknown, not 0, when the previous list was cut off", () => {
    const row = (value: string, pageViews: number) => ({ value, pageViews, visitors: 1 });
    const current = { rows: [row("a", 5), row("b", 7)], others: null };
    expect(breakdown(current, { rows: [row("b", 2)], others: null }).rows).toEqual([{ value: "b", current: 7, previous: 2 }, { value: "a", current: 5, previous: 0 }]);
    expect(breakdown(current, { rows: [row("b", 2)], others: { pageViews: 1, visitors: 1 } }).rows[1].previous).toBeNull();
  });
});

describe("content numbers", () => {
  const event = (slug: string, over: Partial<ContentEvent> = {}): ContentEvent => ({
    slug, title: slug, venueName: "Venue A", genres: ["techno"], startDatetime: "2027-03-01T22:00:00Z", endDatetime: null, createdAt: "2026-12-01T00:00:00Z", ...over,
  });

  it("counts the days an event was listed inside the period", () => {
    expect(daysListed(event("a"), period.current)).toBe(7);
    expect(daysListed(event("a", { createdAt: "2027-02-08T12:00:00Z" }), period.current)).toBe(1.5);
    expect(daysListed(event("a", { startDatetime: "2027-02-04T20:00:00Z", endDatetime: "2027-02-05T00:00:00Z" }), period.current)).toBe(2);
    expect(daysListed(event("a", { createdAt: "2027-02-10T01:00:00Z" }), period.current)).toBe(0);
  });

  it("compares genres and venues per event and listed day, not by size", () => {
    const events = [
      event("big-1"), event("big-2"), event("big-3"), event("big-4"),
      event("small", { venueName: "Venue B", genres: ["house", "techno"], createdAt: "2027-02-08T00:00:00Z" }),
      event("over", { startDatetime: "2027-01-01T20:00:00Z", endDatetime: "2027-01-01T23:00:00Z" }),
    ];
    const visit = (slug: string, pageViews: number) => ({ value: `/events/${slug}`, pageViews, visitors: 1 });
    const stats = contentStats(events, {
      current: { rows: [visit("big-1", 20), visit("big-2", 8), visit("small", 14), visit("over", 6), visit("gone", 2)], others: null },
      previous: { rows: [visit("big-1", 56)], others: null },
    }, period);
    expect(stats.events.map((e) => [e.slug, e.views])).toEqual([["big-1", 20], ["small", 14], ["big-2", 8], ["big-3", 0], ["big-4", 0]]);
    expect(stats.venues).toEqual([
      { label: "Venue A", events: 4, eventDays: 28, views: 28, rate: 1, previousEvents: 4, previousViews: 56, previousRate: 2 },
      { label: "Venue B", events: 1, eventDays: 2, views: 14, rate: 7, previousEvents: 0, previousViews: 0, previousRate: null },
    ]);
    expect(stats.genres.map((g) => [g.label, g.events, g.views])).toEqual([["Techno", 5, 42], ["House", 1, 14]]);
    expect([stats.eventPageViews, stats.attributedViews]).toEqual([50, 42]);
  });
});
