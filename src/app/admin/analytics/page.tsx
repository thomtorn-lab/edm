import type { Metadata } from "next";
import Link from "next/link";
import AnalyticsReport from "@/components/admin/AnalyticsReport";
import { getArtistAlertsTotals, getContentEvents } from "@/db/siteAnalytics";
import { requireAdminPage } from "@/lib/adminAuth/guard";
import { analyticsPeriod, parsePeriodDays } from "@/lib/siteAnalytics/period";
import { contentStats, loadTraffic } from "@/lib/siteAnalytics/report";
import { vercelAnalyticsConfig } from "@/lib/siteAnalytics/vercelClient";

export const metadata: Metadata = { title: "Analytics", robots: { index: false, follow: false } };
export const revalidate = 0;

/** Visitor statistics and Artist Alerts totals (admin only, read-only). */
export default async function AdminAnalyticsPage({ searchParams }: { searchParams: Promise<{ days?: string | string[] }> }) {
  await requireAdminPage();
  const period = analyticsPeriod(parsePeriodDays((await searchParams).days), new Date());
  const config = vercelAnalyticsConfig();
  const [artistAlerts, connected] = await Promise.all([
    getArtistAlertsTotals(period),
    config ? Promise.all([loadTraffic(config, period), getContentEvents(period.previous.start)]) : null,
  ]);
  const traffic = connected?.[0] ?? null;
  const content = connected && connected[0].eventPages.ok ? contentStats(connected[1], connected[0].eventPages.data, period) : null;
  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
      <Link href="/admin" className="text-xs text-text-secondary hover:text-text-primary">← Admin</Link>
      <h1 className="font-display mt-2 text-2xl font-extrabold uppercase tracking-tight text-text-primary">Analytics</h1>
      <AnalyticsReport period={period} traffic={traffic} content={content} artistAlerts={artistAlerts} />
    </div>
  );
}
