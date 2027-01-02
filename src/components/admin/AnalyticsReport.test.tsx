// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { analyticsPeriod, daysOf } from "@/lib/siteAnalytics/period";
import type { TrafficReport } from "@/lib/siteAnalytics/report";
import AnalyticsReport from "./AnalyticsReport";

afterEach(cleanup);

const alerts = { subscribers: 12, confirmed: { current: 5, previous: 3 }, awaitingConfirmation: 1, follows: 30 };
const now = new Date("2027-02-10T09:00:00Z");

function traffic(period: ReturnType<typeof analyticsPeriod>): TrafficReport {
  const empty = { ok: true as const, data: { rows: [], currentOthers: 0 } };
  const days = (range: typeof period.current, pageViews: number) => daysOf(range).map((day) => ({ day, pageViews, visitors: 10 }));
  return {
    daily: { ok: true, data: { current: days(period.current, 20), previous: days(period.previous, 10) } },
    weekdayHours: { ok: false, reason: "Vercel could not be reached" },
    sources: empty, countries: empty, devices: empty, pages: empty,
    eventPages: { ok: false, reason: "Vercel could not be reached" },
  };
}

describe("AnalyticsReport", () => {
  it("always states the consent limitation and links to Vercel's dashboard", () => {
    render(<AnalyticsReport period={analyticsPeriod(28, now)} traffic={null} content={null} artistAlerts={alerts} />);
    expect(screen.getByText(/only visitors who allowed statistics/)).toBeTruthy();
    expect(screen.getByRole("link", { name: /bounce rate in Vercel/ }).getAttribute("href")).toMatch(/^https:\/\/vercel\.com\/d\?to=.*analytics/);
  });

  it("says it is not connected instead of showing zeros, and still shows Artist Alerts", () => {
    render(<AnalyticsReport period={analyticsPeriod(28, now)} traffic={null} content={null} artistAlerts={alerts} />);
    expect(screen.getByText(/Not connected to Vercel yet/)).toBeTruthy();
    expect(screen.queryByText("Page views")).toBeNull();
    expect(screen.getByText("Confirmed in this period").parentElement?.textContent).toContain("+2");
  });

  it("shows totals and change, and never calls visitors unique", () => {
    const period = analyticsPeriod(7, now);
    const { container } = render(<AnalyticsReport period={period} traffic={traffic(period)} content={null} artistAlerts={alerts} />);
    const card = screen.getByText("Page views", { selector: "dt" }).parentElement!;
    expect(card.textContent).toContain("140");
    expect(card.textContent).toContain("+70 (+100%)");
    expect(card.textContent).toContain("Previous period: 70");
    expect(screen.getByText("Daily visitors, added up")).toBeTruthy();
    expect(container.textContent).not.toMatch(/unique/i);
    expect(screen.getAllByText("Not available: Vercel could not be reached.")).toHaveLength(2);
  });

  it("shows no traffic change when the previous period is from before consent", () => {
    const period = analyticsPeriod(90, now);
    render(<AnalyticsReport period={period} traffic={traffic(period)} content={null} artistAlerts={alerts} />);
    const card = screen.getByText("Page views", { selector: "dt" }).parentElement!;
    expect(card.textContent).toContain("No comparison");
    expect(card.textContent).not.toContain("Previous period");
    expect(screen.getByText(/No change is shown for traffic/)).toBeTruthy();
  });
});
