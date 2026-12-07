// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import EventExplorer from "./EventExplorer";
import { ARTIST_LOOKUP_DEBOUNCE_MS } from "./ArtistAlertsPrompt";
import type { EventWithVenue } from "@/lib/queries";
import type { GenreSlug } from "@/lib/taxonomy";

/**
 * The homepage's empty search result (2026-12-07): events hidden by
 * filters, a personal Artist Alerts prompt for exactly one followable artist
 * with no upcoming events, the general prompt otherwise — and never an
 * artist from an earlier search.
 */

class NoopIntersectionObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}

const VENUE = {
  id: "v-test",
  slug: "test-venue",
  name: "Test Venue",
  aliases: [],
  address: "Test St 1",
  city: "Copenhagen" as const,
  postalCode: "1000",
  websiteUrl: null,
  description: "",
  shortDescription: null,
  venueProfile: null,
};

function makeEvent(id: string, startIso: string, artists: string[]): EventWithVenue {
  return {
    id,
    title: `Night ${id}`,
    slug: `night-${id}`,
    description: null,
    artists,
    startDatetime: startIso,
    endDatetime: null,
    timezone: "Europe/Copenhagen",
    venueId: VENUE.id,
    subVenue: null,
    primaryGenre: "techno" as GenreSlug,
    subgenres: ["techno"] as GenreSlug[],
    genreConfidence: "high",
    officialEventUrl: null,
    ticketUrl: null,
    facebookUrl: null,
    residentAdvisorUrl: null,
    otherSourceUrls: [],
    imageUrl: null,
    priceFrom: null,
    currency: null,
    soldOut: false,
    cancelled: false,
    postponed: false,
    dateChanged: false,
    timeChanged: false,
    published: true,
    adminUnpublishReason: null,
    adminUnpublishNote: null,
    adminUnpublishedAt: null,
    sourceCancelledAt: null,
    sourceCancelledBySourceId: null,
    sourceCancellationEvidence: null,
    manualOverride: false,
    overriddenFields: [],
    confidence: "high",
    canonicalSourceId: null,
    createdAt: startIso,
    updatedAt: startIso,
    lastSourceCheck: null,
    lastChanged: null,
    venue: VENUE,
  };
}

// Saturday 1 August 2026; the events are on later weekdays, so "This weekend" hides them.
const NOW = "2026-08-01T12:00:00.000Z";
const EVENTS = [makeEvent("a", "2026-08-11T20:00:00.000Z", ["Mira Sol"]), makeEvent("b", "2026-08-12T20:00:00.000Z", ["Mira Sol", "Teo"])];

type Deferred = { url: string; resolve: (body: unknown, status?: number) => void };
let calls: Deferred[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(NOW));
  vi.stubGlobal("IntersectionObserver", NoopIntersectionObserver);
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
  Element.prototype.scrollIntoView = vi.fn();
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (url: string) =>
        new Promise((done) => {
          calls.push({ url, resolve: (body, status = 200) => done(new Response(JSON.stringify(body), { status })) });
        }),
    ),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function search(text: string) {
  fireEvent.change(screen.getAllByRole("searchbox", { name: "Search events, artists or venues" })[0], { target: { value: text } });
}
async function waitDebounce() {
  await act(async () => {
    vi.advanceTimersByTime(ARTIST_LOOKUP_DEBOUNCE_MS);
  });
}
async function answer(call: Deferred, body: unknown, status?: number) {
  await act(async () => {
    call.resolve(body, status);
    await vi.advanceTimersByTimeAsync(0);
  });
}

describe("EventExplorer empty search: events hidden by filters", () => {
  it("says how many events the search finds and shows them, keeping the search, without asking for an artist", async () => {
    render(<EventExplorer events={EVENTS} serverNow={NOW} artistAlerts />);
    fireEvent.click(screen.getAllByRole("button", { name: "This weekend" })[0]);
    search("mira sol");
    expect(screen.getByText("2 upcoming events match your search but are hidden by your filters.")).toBeTruthy();
    await waitDebounce();
    expect(calls).toHaveLength(0);
    expect(screen.queryByText("Artist Alerts")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show 2 events" }));
    expect(screen.getAllByRole("link", { name: /Night a/ }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("link", { name: /Night b/ }).length).toBeGreaterThan(0);
    expect((screen.getAllByRole("searchbox", { name: "Search events, artists or venues" })[0] as HTMLInputElement).value).toBe("mira sol");
  });

  it("uses the singular for one event, also with Artist Alerts off", () => {
    render(<EventExplorer events={EVENTS} serverNow={NOW} />);
    fireEvent.click(screen.getAllByRole("button", { name: "This weekend" })[0]);
    search("teo");
    expect(screen.getByText("1 upcoming event matches your search but is hidden by your filters.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show 1 event" })).toBeTruthy();
  });
});

describe("EventExplorer empty search: Artist Alerts", () => {
  it("one followable artist with no upcoming events: the personal prompt, leading to the signup with the artist chosen", async () => {
    render(<EventExplorer events={EVENTS} serverNow={NOW} artistAlerts />);
    search("  Ben Klock ");
    await waitDebounce();
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("/api/artist-alerts/lookup?q=Ben%20Klock");
    expect(screen.queryByText("Artist Alerts")).toBeNull(); // nothing until the lookup answers
    await answer(calls[0], { match: { id: "art_00000000-0042", displayName: "Ben Klock", upcomingEvents: 0 } });

    expect(screen.getByText("No upcoming events with Ben Klock")).toBeTruthy();
    expect(screen.getByText("Artist Alerts")).toBeTruthy();
    expect(screen.getByText("Get notified when a new Copenhagen event featuring Ben Klock is added.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Follow Ben Klock" }).getAttribute("href")).toBe("/artists?follow=art_00000000-0042");
  });

  it("no single artist: the general prompt, carrying the search text to the artist search", async () => {
    render(<EventExplorer events={EVENTS} serverNow={NOW} artistAlerts />);
    search("klo & ck");
    await waitDebounce();
    await answer(calls[0], { match: null });
    expect(screen.getByText("No events match “klo & ck”")).toBeTruthy();
    expect(screen.getByText("Follow your favourite artists and get notified when new Copenhagen events featuring them are added.")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Find artists/ }).getAttribute("href")).toBe("/artists?q=klo%20%26%20ck");
  });

  it("an artist who does have upcoming events, or a failed lookup, gets the general prompt", async () => {
    render(<EventExplorer events={EVENTS} serverNow={NOW} artistAlerts />);
    search("someone");
    await waitDebounce();
    await answer(calls[0], { match: { id: "art_00000000-0043", displayName: "Someone", upcomingEvents: 1 } });
    expect(screen.queryByText(/Follow Someone/)).toBeNull();
    expect(screen.getByRole("link", { name: /Find artists/ })).toBeTruthy();

    search("other");
    await waitDebounce();
    await answer(calls[1], { error: "Lookup failed." }, 502);
    expect(screen.getByRole("link", { name: /Find artists/ }).getAttribute("href")).toBe("/artists?q=other");
  });

  it("a late answer for an earlier search never shows that artist", async () => {
    render(<EventExplorer events={EVENTS} serverNow={NOW} artistAlerts />);
    search("ben klock");
    await waitDebounce();
    expect(calls).toHaveLength(1);
    search("nobody here");
    await waitDebounce();
    expect(calls).toHaveLength(2);
    await answer(calls[1], { match: null });
    await answer(calls[0], { match: { id: "art_00000000-0042", displayName: "Ben Klock", upcomingEvents: 0 } });

    expect(screen.queryByText(/Ben Klock/)).toBeNull();
    expect(screen.getByText("No events match “nobody here”")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Find artists/ }).getAttribute("href")).toBe("/artists?q=nobody%20here");
  });

  it("an answer for the previous search is not shown while the current one is still being looked up", async () => {
    render(<EventExplorer events={EVENTS} serverNow={NOW} artistAlerts />);
    search("ben klock");
    await waitDebounce();
    await answer(calls[0], { match: { id: "art_00000000-0042", displayName: "Ben Klock", upcomingEvents: 0 } });
    expect(screen.getByRole("link", { name: "Follow Ben Klock" })).toBeTruthy();

    search("ben klockx");
    expect(screen.queryByText(/Ben Klock/)).toBeNull();
    expect(screen.queryByText("Artist Alerts")).toBeNull();
  });

  it("searches with results, one-letter searches and Artist Alerts off never look anything up", async () => {
    render(<EventExplorer events={EVENTS} serverNow={NOW} artistAlerts />);
    search("mira");
    expect(screen.getAllByRole("link", { name: /Night a/ }).length).toBeGreaterThan(0);
    await waitDebounce();
    search("z");
    await waitDebounce();
    expect(calls).toHaveLength(0);
    expect(screen.getByText("No events match")).toBeTruthy();
    cleanup();

    render(<EventExplorer events={EVENTS} serverNow={NOW} />);
    search("ben klock");
    await waitDebounce();
    expect(calls).toHaveLength(0);
    expect(screen.getByText("No events match")).toBeTruthy();
    expect(screen.getByText("Try a different date range or clear your filters.")).toBeTruthy();
    expect(screen.queryByText("Artist Alerts")).toBeNull();
  });
});
