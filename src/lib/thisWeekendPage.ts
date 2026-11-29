/**
 * /this-weekend landing page (2026-11-29): one fixed, shareable URL that
 * always lists the current weekend — the same events as the homepage's
 * This weekend filter (selectThisWeekendEvents in ./datetime). Never
 * per-date or per-week URLs.
 */
export const THIS_WEEKEND_PATH = "/this-weekend";

export const THIS_WEEKEND_CONTENT = {
  seoTitle: "Electronic Music Events in Copenhagen This Weekend | Electronic CPH",
  h1: "Electronic Music in Copenhagen This Weekend",
  description: "Find electronic music events in Copenhagen this weekend, with dates, venues, lineups and ticket links where available.",
  emptyTitle: "No electronic music events listed for this weekend",
  homepageLinkLabel: "View this weekend’s events",
} as const;
