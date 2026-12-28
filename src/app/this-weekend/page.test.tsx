// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import type { ListEvent } from "@/lib/queries";
import type { GenreSlug } from "@/lib/taxonomy";
import { toHomepageEvent, upcomingForHomepage } from "@/lib/homepageEvents";
import { FALLBACK_SHARE_IMAGE } from "@/lib/shareMetadata";

/**
 * /this-weekend (2026-11-29). The page must list exactly what the homepage's
 * This weekend filter lists at the same instant — so the parity tests below
 * render both (the real EventExplorer with ?when=weekend, fed the same way
 * the homepage feeds it) at the same fake clock and compare the event links,
 * including across the Monday-06:00 weekend switch and for events that run
 * past midnight.
 */

let mockSearchParams: URLSearchParams | null = null;
vi.mock("next/navigation", () => ({ useSearchParams: () => mockSearchParams }));
vi.mock("@/lib/queries", () => ({
  getUpcomingPublishedEventsForList: vi.fn(),
  getPreviewAvailabilityForEvents: vi.fn(async (list: unknown[]) => list.map(() => false)),
  getSoundcloudAvailabilityForEvents: vi.fn(async (list: unknown[]) => list.map(() => false)),
}));

const { getUpcomingPublishedEventsForList } = await import("@/lib/queries");
const pageModule = await import("./page");
const { default: ThisWeekendPage, metadata } = pageModule;
const { default: EventExplorer } = await import("@/components/EventExplorer");

class NoopIntersectionObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}

const VENUE = { id: "v-1", slug: "culture-box", name: "Culture Box", address: "Kronprinsessegade 54A", aliases: [] };

function makeEvent(slug: string, startDatetime: string, endDatetime: string | null = null): ListEvent {
  return {
    id: slug,
    slug,
    title: `Night ${slug}`,
    description: null,
    artists: ["DJ Test"],
    startDatetime,
    endDatetime,
    subVenue: null,
    primaryGenre: "techno" as GenreSlug,
    subgenres: ["techno"] as GenreSlug[],
    officialEventUrl: null,
    ticketUrl: "https://tickets.example/x",
    facebookUrl: null,
    residentAdvisorUrl: null,
    otherSourceUrls: [],
    canonicalSourceId: null,
    overriddenFields: [],
    priceFrom: null,
    soldOut: false,
    postponed: false,
    dateChanged: false,
    venue: VENUE,
  } as ListEvent;
}

// December 2026 is CET (UTC+1): local = Z + 1h.
const EVENTS = [
  makeEvent("thu-overnight", "2026-12-03T22:00:00.000Z", "2026-12-04T04:00:00.000Z"), // Thu 23:00–Fri 05:00: Thursday's night
  makeEvent("fri-night", "2026-12-04T22:00:00.000Z", "2026-12-05T05:00:00.000Z"), // Fri 23:00–Sat 06:00
  makeEvent("sat-0100", "2026-12-05T00:00:00.000Z"), // Sat 01:00, no end: Friday's night
  makeEvent("sat-night", "2026-12-05T21:00:00.000Z", "2026-12-06T04:00:00.000Z"), // Sat 22:00–Sun 05:00
  makeEvent("sun-overnight", "2026-12-06T22:00:00.000Z", "2026-12-07T05:00:00.000Z"), // Sun 23:00–Mon 06:00
  makeEvent("mon-0030", "2026-12-06T23:30:00.000Z"), // Mon 00:30, no end: Sunday's night (ends 06:00)
  makeEvent("mon-evening", "2026-12-07T19:00:00.000Z"), // Mon 20:00: not a weekend
  makeEvent("next-fri", "2026-12-11T21:00:00.000Z"), // next weekend
  makeEvent("next-sun", "2026-12-13T20:00:00.000Z"),
];

function eventLinks(root: ParentNode): string[] {
  const hrefs = Array.from(root.querySelectorAll<HTMLAnchorElement>('a[href^="/events/"]')).map((a) => a.getAttribute("href")!);
  return [...new Set(hrefs)];
}

async function pageHtml(events: ListEvent[]): Promise<string> {
  vi.mocked(getUpcomingPublishedEventsForList).mockResolvedValue(events);
  return renderToString(await ThisWeekendPage());
}

function homepageFilterLinks(events: ListEvent[], now: Date): string[] {
  // Exactly what src/app/page.tsx hands EventExplorer, then ?when=weekend.
  const homepageEvents = upcomingForHomepage(events, now).map((e) => toHomepageEvent(e, false, false));
  window.history.replaceState(null, "", "/?when=weekend");
  mockSearchParams = new URLSearchParams(window.location.search);
  const { container, unmount } = render(<EventExplorer events={homepageEvents} serverNow={now.toISOString()} />);
  const links = eventLinks(container);
  unmount();
  return links;
}

function parse(html: string): Document {
  return new DOMParser().parseFromString(html, "text/html");
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubGlobal("IntersectionObserver", NoopIntersectionObserver);
  Element.prototype.scrollIntoView = vi.fn();
  window.scrollTo = vi.fn();
  window.sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  mockSearchParams = null;
  window.history.replaceState(null, "", "/");
});

describe("/this-weekend — metadata", () => {
  it("has the agreed title (absolute), description and a self-canonical", () => {
    expect(metadata.title).toEqual({ absolute: "Electronic Music Events in Copenhagen This Weekend | Electronic CPH" });
    expect(metadata.description).toBe(
      "Find electronic music events in Copenhagen this weekend, with dates, venues, lineups and ticket links where available.",
    );
    // Resolved against metadataBase (https://www.electroniccph.com) by Next.js.
    expect(metadata.alternates?.canonical).toBe("/this-weekend");
    expect(metadata.openGraph?.url).toBe("/this-weekend");
    expect(JSON.stringify(metadata.openGraph?.images)).toContain(FALLBACK_SHARE_IMAGE.url);
  });

  it("is indexable (no robots override) and request-time rendered (revalidate = 0)", () => {
    expect(metadata.robots).toBeUndefined();
    expect(pageModule.revalidate).toBe(0);
  });
});

describe("/this-weekend — server-rendered page", () => {
  it("renders the H1, the weekend's dates and the event cards with links to event detail pages in the HTML", async () => {
    vi.setSystemTime(new Date("2026-12-02T11:00:00.000Z")); // Wed 2 Dec 12:00
    const doc = parse(await pageHtml(EVENTS));
    expect(doc.querySelector("h1")?.textContent).toBe("Electronic Music in Copenhagen This Weekend");
    expect(doc.querySelector('[data-testid="weekend-dates"]')?.textContent).toBe("Friday 4 – Sunday 6 December 2026");
    expect(eventLinks(doc)).toEqual(["/events/fri-night", "/events/sat-0100", "/events/sat-night", "/events/sun-overnight", "/events/mon-0030"]);
    expect(doc.body.textContent).toContain("Culture Box");
    expect(doc.body.textContent).toContain("Dj Test");
  });

  it("empty state: message + All events link, and never next weekend's events under this weekend's dates", async () => {
    vi.setSystemTime(new Date("2026-12-06T19:00:00.000Z")); // Sun 6 Dec 20:00
    const doc = parse(await pageHtml([makeEvent("next-fri", "2026-12-11T21:00:00.000Z"), makeEvent("sat-early", "2026-12-05T18:00:00.000Z", "2026-12-05T22:00:00.000Z")]));
    expect(doc.querySelector('[data-testid="weekend-dates"]')?.textContent).toBe("Friday 4 – Sunday 6 December 2026");
    expect(doc.body.textContent).toContain("No electronic music events listed for this weekend");
    const allEvents = Array.from(doc.querySelectorAll("a")).filter((a) => a.textContent === "All events");
    expect(allEvents.map((a) => a.getAttribute("href"))).toEqual(["/"]);
    expect(eventLinks(doc)).toEqual([]);
  });
});

describe("/this-weekend — same list as the homepage This weekend filter at the same instant", () => {
  const CASES: Array<[string, string, string, string[]]> = [
    ["Wed 12:00", "2026-12-02T11:00:00.000Z", "Friday 4 – Sunday 6 December 2026", ["fri-night", "sat-0100", "sat-night", "sun-overnight", "mon-0030"]],
    ["Thu 23:30 (Thursday night is not the weekend)", "2026-12-03T22:30:00.000Z", "Friday 4 – Sunday 6 December 2026", ["fri-night", "sat-0100", "sat-night", "sun-overnight", "mon-0030"]],
    ["Sat 02:00 (Friday night in progress)", "2026-12-05T01:00:00.000Z", "Friday 4 – Sunday 6 December 2026", ["fri-night", "sat-0100", "sat-night", "sun-overnight", "mon-0030"]],
    ["Sun 23:30", "2026-12-06T22:30:00.000Z", "Friday 4 – Sunday 6 December 2026", ["sun-overnight", "mon-0030"]],
    ["Mon 03:00 (after-midnight events still running)", "2026-12-07T02:00:00.000Z", "Friday 4 – Sunday 6 December 2026", ["sun-overnight", "mon-0030"]],
    ["Mon 05:59", "2026-12-07T04:59:00.000Z", "Friday 4 – Sunday 6 December 2026", ["sun-overnight", "mon-0030"]],
    ["Mon 06:00 (weekend switch)", "2026-12-07T05:00:00.000Z", "Friday 11 – Sunday 13 December 2026", ["next-fri", "next-sun"]],
  ];

  for (const [label, nowIso, dates, expected] of CASES) {
    it(label, async () => {
      const now = new Date(nowIso);
      vi.setSystemTime(now);
      const doc = parse(await pageHtml(EVENTS));
      const page = eventLinks(doc);
      expect(page).toEqual(expected.map((s) => `/events/${s}`));
      expect(doc.querySelector('[data-testid="weekend-dates"]')?.textContent).toBe(dates);
      expect(homepageFilterLinks(EVENTS, now)).toEqual(page);
    });
  }

  it("lists Friday starts between 00:00 and 06:00, across a year rollover, on both", async () => {
    const now = new Date("2026-12-29T11:00:00.000Z"); // Tue 29 Dec 12:00
    vi.setSystemTime(now);
    const events = [
      makeEvent("thu-2359", "2026-12-31T22:59:00.000Z"),
      makeEvent("fri-0000", "2026-12-31T23:00:00.000Z"),
      makeEvent("fri-0100", "2027-01-01T00:00:00.000Z", "2027-01-01T09:00:00.000Z"),
      makeEvent("mon-0559", "2027-01-04T04:59:00.000Z"),
      makeEvent("mon-0600", "2027-01-04T05:00:00.000Z"),
    ];
    const doc = parse(await pageHtml(events));
    const page = eventLinks(doc);
    expect(page).toEqual(["/events/fri-0000", "/events/fri-0100", "/events/mon-0559"]);
    expect(doc.querySelector('[data-testid="weekend-dates"]')?.textContent).toBe("Friday 1 – Sunday 3 January 2027");
    expect(homepageFilterLinks(events, now)).toEqual(page);
  });
});
