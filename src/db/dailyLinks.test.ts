import { beforeEach, describe, expect, it, vi } from "vitest";
import { artistGenreCache, artistYoutubePreviewCache, events, sourceEventLinks } from "./schema";

/** db, the matchers and the page read paths are faked: this tests the job's selection, limits, stopping and measuring. */
const tables = new Map<unknown, unknown[]>();
vi.mock("./client", () => ({
  db: { select: () => ({ from: (t: unknown) => ({ where: async () => tables.get(t) ?? [] }) }) },
}));
const resolveDiscogsSoundcloud = vi.fn();
vi.mock("./discogsSoundcloud", () => ({ resolveDiscogsSoundcloud: (...a: unknown[]) => resolveDiscogsSoundcloud(...a) }));
const countVideos = vi.fn();
const maintain = vi.fn();
vi.mock("./youtubeVideoReviews", () => ({ countVideosToReview: (...a: unknown[]) => countVideos(...a), maintainVideoReviews: (...a: unknown[]) => maintain(...a) }));
vi.mock("./youtubePreview", () => ({ drizzleCacheStore: {} }));
const refreshData = vi.fn();
vi.mock("./youtubeDataRetention", () => ({ refreshStoredYoutubeData: (...a: unknown[]) => refreshData(...a) }));
const recheck = vi.fn(async (): Promise<{ artists: number; found: number; errors: string[] }> => ({ artists: 0, found: 0, errors: [] }));
vi.mock("./youtubeRecheck", () => ({ recheckStoredYoutubeSearches: (...a: unknown[]) => (recheck as (...b: unknown[]) => unknown)(...a) }));
const getOrMatch = vi.fn();
vi.mock("@/lib/enrichment/youtubePreviewMatching", async (orig) => ({ ...(await orig<object>()), getOrMatchArtistYoutubePreview: (...a: unknown[]) => getOrMatch(...a) }));
const q = {
  getSoundcloudLinksForEvents: vi.fn(),
  readEventOverrides: vi.fn(),
  getPreviewAvailabilityForEvents: vi.fn(),
  getEventYoutubePreview: vi.fn(),
  readHeadlinerInputs: vi.fn(),
};
vi.mock("@/lib/queries", async (orig) => ({
  upcomingCandidateCondition: (await orig<typeof import("@/lib/queries")>()).upcomingCandidateCondition,
  getSoundcloudLinksForEvents: (...a: unknown[]) => q.getSoundcloudLinksForEvents(...a),
  readEventOverrides: (...a: unknown[]) => q.readEventOverrides(...a),
  getPreviewAvailabilityForEvents: (...a: unknown[]) => q.getPreviewAvailabilityForEvents(...a),
  getEventYoutubePreview: (...a: unknown[]) => q.getEventYoutubePreview(...a),
  readHeadlinerInputs: (...a: unknown[]) => q.readHeadlinerInputs(...a),
}));

const { runDailyLinks } = await import("./dailyLinks");
const { YoutubeDailyQuotaExhaustedError } = await import("@/lib/enrichment/youtubeClient");

const NOW = new Date("2026-11-20T03:10:00.000Z");
const start = (d: string) => new Date(`2026-11-${d}T22:00:00.000Z`);
const config = (over: object = {}) => ({ youtubeEnabled: false, youtubeMaxArtists: 10, soundcloudMaxLookups: 10, reportEmail: undefined, ...over });
const okSummary = (over: object = {}) => ({ considered: 1, lookedUp: 1, verifiable: 0, uncertain: 0, missing: 1, failed: 0, failure: null, ...over });
const failed = (reason: string, stopsRun: boolean) => okSummary({ failed: 1, missing: 0, failure: { reason, stopsRun } });
const send = vi.fn();
const sleep = vi.fn(async () => {});
const run = (over: object = {}, now: () => Date = () => NOW) => runDailyLinks({ config: config(over), now, sleep, send });

beforeEach(() => {
  tables.clear();
  tables.set(events, [
    { id: "late", title: "Late", startDatetime: start("29"), endDatetime: null, artists: ["Moor Mother"] },
    { id: "early", title: "Early", startDatetime: start("21"), endDatetime: null, artists: ["Amelie Duchow", "Byetone"] },
  ]);
  for (const f of [countVideos, maintain, refreshData, resolveDiscogsSoundcloud, getOrMatch, send, sleep, ...Object.values(q)]) f.mockReset();
  q.getSoundcloudLinksForEvents.mockResolvedValue(new Map([["early", []], ["late", []]]));
  q.readEventOverrides.mockResolvedValue(new Map());
  q.getPreviewAvailabilityForEvents.mockResolvedValue([false, false]);
  q.getEventYoutubePreview.mockResolvedValue(null);
  // The same event rows the job reads, as the headliner rules get them.
  q.readHeadlinerInputs.mockImplementation(async (ids: string[]) =>
    new Map((tables.get(events) as { id: string; title: string; description?: string | null; artists: string[] }[]).filter((e) => ids.includes(e.id)).map((e) => [e.id, { title: e.title, description: e.description ?? null, artists: e.artists, imageUrl: null, canonicalSourceId: null, sourceIds: [] }])),
  );
  resolveDiscogsSoundcloud.mockResolvedValue(okSummary());
  getOrMatch.mockResolvedValue({ status: "abstain" });
  countVideos.mockResolvedValue({ total: 0, replacements: 0 });
  maintain.mockResolvedValue([]);
  refreshData.mockResolvedValue({ refreshed: 0, dropped: 0, searchRecordsDeleted: 0, errors: [] });
});

describe("runDailyLinks — SoundCloud", () => {
  it("looks up missing artists earliest event first and reports only links the page now shows", async () => {
    q.getSoundcloudLinksForEvents
      .mockResolvedValueOnce(new Map([["early", [{ name: "Byetone", url: "https://soundcloud.com/b" }]], ["late", []]]))
      .mockResolvedValueOnce(new Map([["early", [{ name: "Byetone", url: "https://soundcloud.com/b" }, { name: "Amelie Duchow", url: "https://soundcloud.com/a" }]], ["late", []]]));
    const r = await run();
    expect(resolveDiscogsSoundcloud.mock.calls.map((c) => c[0])).toEqual([["Amelie Duchow"], ["Moor Mother"]]);
    expect(r.eventsChecked).toBe(2);
    expect(r.soundcloud).toMatchObject({ lookedUp: 2, remaining: 0, added: [{ eventId: "early", artistName: "Amelie Duchow", url: "https://soundcloud.com/a" }] });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ subject: "Electronic CPH links: +1 SoundCloud, +0 YouTube" }));
    expect(r.emailSent).toBe(true);
  });

  it("skips artists the Discogs cache already answers", async () => {
    tables.set(artistGenreCache, [{ key: "amelie duchow", lookupStatus: "not_found", evidence: {}, expiresAt: new Date("2027-01-01") }]);
    await run();
    expect(resolveDiscogsSoundcloud.mock.calls.map((c) => c[0])).toEqual([["Byetone"], ["Moor Mother"]]);
  });

  it("honours the daily cap; the rest waits for tomorrow", async () => {
    const r = await run({ soundcloudMaxLookups: 1 });
    expect(resolveDiscogsSoundcloud).toHaveBeenCalledTimes(1);
    expect(r.soundcloud.remaining).toBe(2);
  });

  it("stops at the time budget, leaving the rest", async () => {
    let t = NOW.getTime();
    sleep.mockImplementation(async () => void (t += 160_000)); // the pause after the first lookup crosses the budget
    const r = await run({}, () => new Date(t));
    expect(resolveDiscogsSoundcloud).toHaveBeenCalledTimes(1);
    expect(r.soundcloud.remaining).toBe(2);
  });

  it("stops on a run-level Discogs failure (rate limit) and reports its cause", async () => {
    resolveDiscogsSoundcloud.mockResolvedValueOnce(failed("Discogs' rate limit (HTTP 429)", true));
    const r = await run();
    expect(resolveDiscogsSoundcloud).toHaveBeenCalledTimes(1);
    expect(r.errors).toEqual(['Discogs-opslag fejlede for "Amelie Duchow": Discogs\' rate limit (HTTP 429) — Discogs-delen er stoppet, resten tages i næste kørsel']);
    expect(r.soundcloud.remaining).toBe(2);
  });

  it("an artist-level failure skips that artist only; the rest of the queue is still looked up", async () => {
    resolveDiscogsSoundcloud.mockResolvedValueOnce(failed("Discogs svarede HTTP 404", false));
    const r = await run();
    expect(resolveDiscogsSoundcloud.mock.calls.map((c) => c[0])).toEqual([["Amelie Duchow"], ["Byetone"], ["Moor Mother"]]);
    expect(r.errors).toEqual(['Discogs-opslag fejlede for "Amelie Duchow": Discogs svarede HTTP 404 — artisten springes over og forsøges igen i næste kørsel']);
    expect(r.soundcloud).toMatchObject({ lookedUp: 3, remaining: 0 });
    expect(sleep).toHaveBeenCalledTimes(2); // pacing unchanged, also after the failed lookup
  });

  it("a skipped artist still counts against the daily cap", async () => {
    resolveDiscogsSoundcloud.mockResolvedValueOnce(failed("Discogs svarede HTTP 404", false));
    const r = await run({ soundcloudMaxLookups: 2 });
    expect(resolveDiscogsSoundcloud).toHaveBeenCalledTimes(2);
    expect(r.soundcloud).toMatchObject({ lookedUp: 2, remaining: 1 });
  });

  it("stops after three artist-level failures in a row", async () => {
    tables.set(events, [{ id: "e", title: "E", startDatetime: start("21"), endDatetime: null, artists: ["Aaaa Bbbb", "Cccc Dddd", "Eeee Ffff", "Gggg Hhhh"] }]);
    q.getSoundcloudLinksForEvents.mockResolvedValue(new Map([["e", []]]));
    resolveDiscogsSoundcloud.mockResolvedValue(failed("Discogs svarede ikke inden for tidsgrænsen", false));
    const r = await run();
    expect(resolveDiscogsSoundcloud).toHaveBeenCalledTimes(3);
    expect(r.errors).toHaveLength(3);
    expect(r.errors[2]).toMatch(/\(3 fejl i træk\) — Discogs-delen er stoppet/);
    expect(r.soundcloud.remaining).toBe(1);
  });

  it("a success resets the run of failures", async () => {
    tables.set(events, [{ id: "e", title: "E", startDatetime: start("21"), endDatetime: null, artists: ["Aaaa Bbbb", "Cccc Dddd", "Eeee Ffff", "Gggg Hhhh"] }]);
    q.getSoundcloudLinksForEvents.mockResolvedValue(new Map([["e", []]]));
    const f = failed("Discogs svarede HTTP 404", false);
    resolveDiscogsSoundcloud.mockResolvedValueOnce(f).mockResolvedValueOnce(f).mockResolvedValueOnce(okSummary()).mockResolvedValueOnce(f);
    const r = await run();
    expect(resolveDiscogsSoundcloud).toHaveBeenCalledTimes(4);
    expect(r.errors.every((e) => /springes over/.test(e))).toBe(true);
  });
});

describe("runDailyLinks — YouTube", () => {
  it("is off by default: no YouTube work at all", async () => {
    const r = await run();
    expect(getOrMatch).not.toHaveBeenCalled();
    expect(q.readEventOverrides).not.toHaveBeenCalled();
    expect(r.youtube.enabled).toBe(false);
  });

  it("skips overridden events and blocked artists, stops an event at its first accepted match", async () => {
    q.readEventOverrides.mockResolvedValue(new Map([["late", { mode: "hidden" }]]));
    tables.set(artistYoutubePreviewCache, [{ key: "byetone", status: "abstain", manualBlock: true, expiresAt: new Date("2026-11-01"), videoTitle: null, channelTitle: null }]);
    getOrMatch.mockResolvedValue({ status: "accepted" });
    q.getEventYoutubePreview.mockResolvedValue({ artistName: "Amelie Duchow", videoId: "vid1" });
    const r = await run({ youtubeEnabled: true });
    expect(getOrMatch.mock.calls.map((c) => c[0])).toEqual(["Amelie Duchow"]);
    expect(r.youtube).toMatchObject({ artistsLookedUp: 1, added: [{ eventId: "early", artistName: "Amelie Duchow", videoId: "vid1" }] });
  });

  it("never runs when the override read fails (fail closed)", async () => {
    q.readEventOverrides.mockResolvedValue(null);
    const r = await run({ youtubeEnabled: true });
    expect(getOrMatch).not.toHaveBeenCalled();
    expect(r.errors[0]).toMatch(/overrides/);
  });

  it("stops at confirmed search quota exhaustion", async () => {
    getOrMatch.mockRejectedValueOnce(new YoutubeDailyQuotaExhaustedError("quota"));
    const r = await run({ youtubeEnabled: true });
    expect(getOrMatch).toHaveBeenCalledTimes(1);
    expect(r.youtube.remaining).toBe(2);
    expect(r.errors.some((e) => /kvote/.test(e))).toBe(true);
  });

  describe("an event already showing a support act's video", () => {
    const night = (over: object = {}) => ({ id: "early", title: "Ben Klock", description: null, imageUrl: null, canonicalSourceId: null, startDatetime: start("21"), endDatetime: null, artists: ["FJAAK", "Ben Klock", "Someone"], ...over });
    beforeEach(() => {
      tables.set(events, [night()]);
      tables.set(sourceEventLinks, []);
      tables.set(artistYoutubePreviewCache, [{ key: "fjaak", status: "accepted", videoId: "f1", manualBlock: false, expiresAt: new Date("2027-01-01"), videoTitle: "FJAAK DJ set", channelTitle: "Boiler Room" }]);
      q.getPreviewAvailabilityForEvents.mockResolvedValue([true]);
      q.getEventYoutubePreview.mockResolvedValue({ artistName: "FJAAK", videoId: "f1" });
    });

    it("is searched for its headliner only — not the rest of the lineup", async () => {
      const r = await run({ youtubeEnabled: true });
      expect(getOrMatch.mock.calls.map((c) => c[0])).toEqual(["Ben Klock"]);
      expect(r.youtube.added).toEqual([]); // the page still shows the same video
    });

    it("reports a video only when the page's own choice changed", async () => {
      q.getEventYoutubePreview.mockResolvedValueOnce({ artistName: "FJAAK", videoId: "f1" }).mockResolvedValue({ artistName: "Ben Klock", videoId: "k1" });
      getOrMatch.mockResolvedValue({ status: "accepted" });
      expect((await run({ youtubeEnabled: true })).youtube.added).toEqual([{ eventId: "early", artistName: "Ben Klock", videoId: "k1" }]);
    });

    it.each<[string, () => void]>([
      ["a fresh cache row", () => tables.set(artistYoutubePreviewCache, [{ key: "ben klock", status: "abstain", manualBlock: false, expiresAt: new Date("2027-01-01"), videoTitle: null, channelTitle: null }])],
      ["a manual artist block", () => tables.set(artistYoutubePreviewCache, [{ key: "ben klock", status: "abstain", manualBlock: true, expiresAt: new Date("2026-11-01"), videoTitle: null, channelTitle: null }])],
      ["a manual event choice", () => q.readEventOverrides.mockResolvedValue(new Map([["early", { mode: "video" }]]))],
      ["no clear headliner", () => tables.set(events, [night({ title: "Friday" })])],
    ])("is not searched again with %s", async (_label, arrange) => {
      arrange();
      await run({ youtubeEnabled: true });
      expect(getOrMatch).not.toHaveBeenCalled();
    });

    it("still counts against the daily cap", async () => {
      await run({ youtubeEnabled: true, youtubeMaxArtists: 0 });
      expect(getOrMatch).not.toHaveBeenCalled();
    });
  });

  it("judges stored searches again first, never for an event with a manual choice, and reports what the page now shows", async () => {
    q.readEventOverrides.mockResolvedValue(new Map([["late", { mode: "video" }]]));
    (recheck as ReturnType<typeof vi.fn>).mockImplementationOnce(async (keys: unknown, _now: unknown, beforeChange: unknown) => {
      expect(keys).toEqual(["amelie duchow", "byetone"]);
      expect(q.getPreviewAvailabilityForEvents).not.toHaveBeenCalled();
      await (beforeChange as (k: string) => Promise<void>)("byetone");
      return { artists: 2, found: 1, errors: ["et opslag fejlede"] };
    });
    q.getPreviewAvailabilityForEvents.mockResolvedValue([true, false]);
    tables.set(sourceEventLinks, []);
    q.getEventYoutubePreview.mockResolvedValueOnce(null).mockResolvedValue({ artistName: "Byetone", videoId: "b1" });
    const r = await run({ youtubeEnabled: true });
    expect(getOrMatch).not.toHaveBeenCalled(); // the event has its video: no search spent
    expect(r.youtube).toMatchObject({ rechecked: { artists: 2, found: 1 }, added: [{ eventId: "early", artistName: "Byetone", videoId: "b1" }] });
    expect(r.errors).toContain("et opslag fejlede");
  });

  it("a failed re-check never stops the ordinary lookups", async () => {
    recheck.mockRejectedValueOnce(new Error("db"));
    const r = await run({ youtubeEnabled: true });
    expect(getOrMatch).toHaveBeenCalled();
    expect(r.errors[0]).toMatch(/Genvurdering/);
  });

  it("looks a B2B pair up as the matchup first and its artists only if that finds nothing", async () => {
    const pairNight = (over: object = {}) => ({ id: "early", title: "Red Box", startDatetime: start("21"), endDatetime: null, canonicalSourceId: null, description: null, artists: ["A b2b B"], ...over });
    q.getPreviewAvailabilityForEvents.mockResolvedValue([false]);
    tables.set(events, [pairNight()]);
    await run({ youtubeEnabled: true });
    expect(getOrMatch.mock.calls.map((c) => c[0])).toEqual(["A b2b B", "A", "B"]);
    getOrMatch.mockClear();
    getOrMatch.mockResolvedValue({ status: "accepted" });
    await run({ youtubeEnabled: true });
    expect(getOrMatch.mock.calls.map((c) => c[0])).toEqual(["A b2b B"]);
    // Culture Box: two stored names, the pair only in the text.
    getOrMatch.mockClear();
    getOrMatch.mockResolvedValue({ status: "abstain" });
    tables.set(events, [pairNight({ canonicalSourceId: "src-culture-box", description: "Red Box\nA B2B B, C", artists: ["A", "B", "C"] })]);
    await run({ youtubeEnabled: true });
    expect(getOrMatch.mock.calls.map((c) => c[0])).toEqual(["A B2B B", "A", "B", "C"]);
  });

  it("searches the headliner before the acts listed first, with the format the event announces", async () => {
    tables.set(events, [{ id: "early", title: "Friday", description: "Big Name (live) headlines the night, with Opener Act warming up.", startDatetime: start("21"), endDatetime: null, canonicalSourceId: null, artists: ["Opener Act", "Big Name"] }]);
    q.getPreviewAvailabilityForEvents.mockResolvedValue([false]);
    await run({ youtubeEnabled: true });
    expect(getOrMatch.mock.calls.map((c) => [c[0], c[4]])).toEqual([["Big Name", "live"], ["Opener Act", null]]);
  });

  it("falls back to lineup order when the event texts cannot be read", async () => {
    q.readHeadlinerInputs.mockResolvedValue(new Map());
    await run({ youtubeEnabled: true });
    expect(getOrMatch.mock.calls.map((c) => c[0])).toEqual(["Amelie Duchow", "Byetone", "Moor Mother"]);
  });

  it("honours the per-run artist cap", async () => {
    const r = await run({ youtubeEnabled: true, youtubeMaxArtists: 2 });
    expect(getOrMatch).toHaveBeenCalledTimes(2);
    expect(r.youtube.remaining).toBe(1);
  });
});

describe("stored YouTube data (30-day rule)", () => {
  it("is kept within the limit on every run, even with YouTube matching off", async () => {
    refreshData.mockResolvedValue({ refreshed: 3, dropped: 1, searchRecordsDeleted: 7, errors: [] });
    const r = await run();
    expect(refreshData).toHaveBeenCalledTimes(1);
    expect(r.youtubeData).toEqual({ refreshed: 3, dropped: 1, searchRecordsDeleted: 7 });
  });

  it("a failure is reported by email and never stops the SoundCloud part", async () => {
    refreshData.mockRejectedValue(new Error("down"));
    const r = await run();
    expect(r.errors).toEqual(["Opdatering af gemte YouTube-data fejlede: down"]);
    expect(resolveDiscogsSoundcloud).toHaveBeenCalled();
    expect(r.emailSent).toBe(true);
  });
});

describe("report email", () => {
  it("is not sent on a quiet day (no new links, no errors) — log only", async () => {
    const r = await run();
    expect(send).not.toHaveBeenCalled();
    expect(r.emailSent).toBe(false);
  });

  it("is sent when there are errors", async () => {
    resolveDiscogsSoundcloud.mockResolvedValueOnce(failed("Discogs' rate limit (HTTP 429)", true));
    const r = await run();
    expect(send).toHaveBeenCalledTimes(1);
    expect(r.emailSent).toBe(true);
  });

  it("a failed send never fails the run", async () => {
    resolveDiscogsSoundcloud.mockResolvedValueOnce(failed("Discogs' rate limit (HTTP 429)", true));
    send.mockRejectedValue(new Error("Email is not configured"));
    const r = await run();
    expect(r.emailSent).toBe(false);
  });
});

describe("runDailyLinks — videos to review", () => {
  it("counts after all matching, and that alone sends the usual email with the link", async () => {
    q.getEventYoutubePreview.mockResolvedValue(null);
    countVideos.mockImplementation(async () => {
      expect(getOrMatch).toHaveBeenCalled();
      return { total: 3, replacements: 1 };
    });
    const r = await run({ youtubeEnabled: true });
    expect(r.errors).toEqual([]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].subject).toBe("Electronic CPH links: +0 SoundCloud, +0 YouTube, 3 videoer til gennemgang");
    expect(send.mock.calls[0][0].text).toContain("https://www.electroniccph.com/admin/videos");
  });
  it("sends nothing when no video waits and nothing else happened", async () => {
    await run();
    expect(send).not.toHaveBeenCalled();
  });
  it("a failed count is reported as an error; the rest of the report still goes out", async () => {
    countVideos.mockRejectedValue(new Error("db down"));
    expect((await run()).errors).toEqual(["Optælling af videoer til gennemgang fejlede: db down"]);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
