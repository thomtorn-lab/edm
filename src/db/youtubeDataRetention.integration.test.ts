import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { YoutubeVideoDetails } from "@/lib/enrichment/youtubeClient";

// Access control is covered in src/lib/adminAuth; here the caller is an admin.
vi.mock("@/lib/adminAuth/guard", () => ({ adminDenied: async () => null }));

/**
 * The 30-day rule and per-video rejection against a REAL, disposable
 * PostgreSQL built from this repository's migrations (same harness as
 * artistAlerts.integration.test.ts). Skipped locally without server binaries
 * or as root; required in CI.
 */
function findPgBin(): string | null {
  const candidates: string[] = [];
  if (process.env.PG_BIN) candidates.push(process.env.PG_BIN);
  if (existsSync("/usr/lib/postgresql")) {
    for (const v of readdirSync("/usr/lib/postgresql").sort((a, b) => Number(b) - Number(a))) candidates.push(path.join("/usr/lib/postgresql", v, "bin"));
  }
  candidates.push("/usr/local/bin", "/opt/homebrew/bin", "/usr/bin");
  return candidates.find((d) => existsSync(path.join(d, "initdb")) && existsSync(path.join(d, "pg_ctl"))) ?? null;
}

const PG_BIN = findPgBin();
const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
const CAN_RUN = PG_BIN !== null && !isRoot;
const PORT = 40000 + Math.floor(Math.random() * 20000);
const NOW = new Date("2026-12-27T03:10:00Z");
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000);

let dir = "";
let admin: Client;
let retention: typeof import("./youtubeDataRetention");
let rejection: typeof import("./youtubeVideoRejection");
let store: typeof import("./youtubePreview").drizzleCacheStore;
let queries: typeof import("@/lib/queries");
let recheck: typeof import("./youtubeRecheck");
let reviews: typeof import("./youtubeVideoReviews");

function run(cmd: string, args: string[]) {
  const r = spawnSync(path.join(PG_BIN!, cmd), args, { encoding: "utf-8" });
  if (r.status !== 0) throw new Error(`${cmd} failed: ${r.stderr || r.stdout}`);
}

describe("disposable PostgreSQL availability (YouTube data)", () => {
  it.runIf(process.env.CI === "true")("is available in CI", () => {
    expect(CAN_RUN).toBe(true);
  });
});

const searchRecord = { rawArtistName: "X", cleanedName: "X", primaryAttempt: { query: "x dj set", rejected: [{ title: "someone's title" }] }, fallbackAttempt: null };

async function artist(key: string, over: Record<string, unknown> = {}) {
  const r = { status: "accepted", match_rule: "A", video_id: `v-${key}`, video_title: `${key} live set`, channel_id: "c", channel_title: key, evidence: searchRecord, manual_block: false, rejected_videos: [], matched_at: ago(5), last_verified_at: ago(5), expires_at: ago(-60), ...over };
  await admin.query(
    `INSERT INTO artist_youtube_preview_cache (artist_name_normalized, query, status, match_rule, video_id, video_title, channel_id, channel_title, evidence, manual_block, rejected_videos, matched_at, last_verified_at, expires_at)
     VALUES ($1,'q',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [key, r.status, r.match_rule, r.video_id, r.video_title, r.channel_id, r.channel_title, JSON.stringify(r.evidence), r.manual_block, JSON.stringify(r.rejected_videos), r.matched_at, r.last_verified_at, r.expires_at],
  );
}
async function override(id: string, over: Record<string, unknown> = {}) {
  await admin.query(`INSERT INTO events (id, title, slug, artists, start_datetime, venue_id, primary_genre, canonical_source_id, published) VALUES ($1,$1,$1,'{}',now(),'v-a','techno','src-a',true)`, [id]);
  const r = { mode: "video", available: true, checked: ago(25), ...over };
  await admin.query(
    `INSERT INTO event_youtube_preview_overrides (event_id, mode, video_id, video_title, channel_id, channel_title, artist_name, available, last_verified_at, updated_at) VALUES ($1,$2,$3,'Old title','c','Old channel','Chosen For',$4,$5,$5)`,
    [id, r.mode, `v-${id}`, r.available, r.checked],
  );
}
const row = async (key: string) => (await admin.query("SELECT * FROM artist_youtube_preview_cache WHERE artist_name_normalized = $1", [key])).rows[0];
const over = async (id: string) => (await admin.query("SELECT * FROM event_youtube_preview_overrides WHERE event_id = $1", [id])).rows[0];

/** YouTube answering with fresh titles, except for the ids listed as gone. */
function youtube(gone: string[] = [], extra: Partial<YoutubeVideoDetails> = {}) {
  const getVideoDetails = vi.fn(async (ids: string[]) =>
    ids.filter((i) => !gone.includes(i)).map((videoId) => ({ videoId, durationSeconds: 3600, embeddable: true, privacyStatus: "public", categoryId: "10", title: `${videoId} live, new title`, channelId: "c2", channelTitle: "new channel", ...extra })),
  );
  return { getVideoDetails };
}
const down = { getVideoDetails: vi.fn(async () => Promise.reject(new Error("HTTP 503"))) };

describe.runIf(CAN_RUN)("stored YouTube data against a real PostgreSQL", () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "yt-data-"));
    run("initdb", ["-D", path.join(dir, "data"), "-U", "postgres", "-A", "trust", "--no-sync"]);
    run("pg_ctl", ["-D", path.join(dir, "data"), "-w", "-o", `-p ${PORT} -k ${dir} -c listen_addresses=''`, "-l", path.join(dir, "log"), "start"]);
    admin = new Client({ host: dir, port: PORT, user: "postgres", database: "postgres" });
    await admin.connect();
    const migrations = path.join(__dirname, "migrations");
    for (const f of readdirSync(migrations).filter((n) => n.endsWith(".sql")).sort()) {
      for (const s of readFileSync(path.join(migrations, f), "utf8").split("--> statement-breakpoint")) if (s.trim()) await admin.query(s);
    }
    process.env.DATABASE_URL = `postgres://postgres@localhost:${PORT}/postgres?host=${encodeURIComponent(dir)}`;
    vi.resetModules();
    retention = await import("./youtubeDataRetention");
    rejection = await import("./youtubeVideoRejection");
    store = (await import("./youtubePreview")).drizzleCacheStore;
    queries = await import("@/lib/queries");
    recheck = await import("./youtubeRecheck");
    reviews = await import("./youtubeVideoReviews");
    await admin.query("SET session_replication_role = replica"); // fixtures need no venue/source rows
  }, 60_000);

  afterAll(async () => {
    const shared = globalThis as unknown as { pgPool?: { end(): Promise<void> } };
    await shared.pgPool?.end();
    delete shared.pgPool;
    await admin?.end();
    spawnSync(path.join(PG_BIN!, "pg_ctl"), ["-D", path.join(dir, "data"), "-m", "immediate", "stop"]);
    rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await admin.query("DELETE FROM event_youtube_preview_overrides; DELETE FROM artist_youtube_preview_cache; DELETE FROM events");
  });

  it("refreshes data older than 20 days with one videos.list call and leaves newer data alone", async () => {
    await artist("old", { last_verified_at: ago(25), manual_block: true, rejected_videos: [{ videoId: "bad", rejectedAt: "x" }] });
    await artist("never-checked", { last_verified_at: null, matched_at: ago(85) });
    await artist("fresh");
    const yt = youtube();
    const report = await retention.refreshStoredYoutubeData(NOW, yt);
    expect(yt.getVideoDetails).toHaveBeenCalledTimes(1);
    expect(yt.getVideoDetails.mock.calls[0][0].sort()).toEqual(["v-never-checked", "v-old"]);
    expect(report).toMatchObject({ refreshed: 2, dropped: 0, errors: [] });
    // Our own decisions are untouched.
    expect(await row("old")).toMatchObject({ video_title: "v-old live, new title", channel_title: "new channel", last_verified_at: NOW, manual_block: true, rejected_videos: [{ videoId: "bad", rejectedAt: "x" }] });
    expect((await row("fresh")).video_title).toBe("fresh live set");
  });

  it("drops a match whose video is gone, keeping the artist block", async () => {
    await artist("gone", { last_verified_at: ago(25), manual_block: true });
    expect((await retention.refreshStoredYoutubeData(NOW, youtube(["v-gone"]))).dropped).toBe(1);
    expect(await row("gone")).toMatchObject({ status: "abstain", video_id: null, video_title: null, channel_id: null, channel_title: null, manual_block: true });
  });

  it("after 30 days no stored row holds YouTube data that was neither refreshed nor deleted", async () => {
    await artist("a", { last_verified_at: null, matched_at: ago(80) });
    await artist("b", { status: "abstain", match_rule: null, video_id: null, video_title: null, channel_id: null, channel_title: null, last_verified_at: null, matched_at: ago(29.5) });
    await artist("c", { status: "abstain", match_rule: null, video_id: null, matched_at: ago(28), last_verified_at: null, video_title: null });
    await artist("legacy", { status: "abstain", evidence: [], matched_at: ago(90) });
    const report = await retention.refreshStoredYoutubeData(NOW, youtube());
    expect(report.searchRecordsDeleted).toBe(2);
    expect((await row("a")).evidence).toEqual({ rawArtistName: "X", cleanedName: "X", verifiedCategoryId: "10", searchDataRemovedAt: NOW.toISOString() });
    expect((await row("b")).evidence).toEqual({ rawArtistName: "X", cleanedName: "X", searchDataRemovedAt: NOW.toISOString() });
    expect((await row("c")).evidence.primaryAttempt).toBeTruthy(); // not due yet
    expect((await row("legacy")).evidence).toEqual([]);
    expect((await retention.refreshStoredYoutubeData(NOW, youtube())).searchRecordsDeleted).toBe(0);
  });

  it("tries again from day 20 and keeps the match unchanged while it is under the limit", async () => {
    await artist("a", { last_verified_at: ago(20.5) });
    await artist("b", { last_verified_at: ago(28.9) });
    const before = [await row("a"), await row("b")];
    const report = await retention.refreshStoredYoutubeData(NOW, down);
    expect(report).toMatchObject({ refreshed: 0, dropped: 0 });
    expect(report.errors).toHaveLength(1);
    expect([await row("a"), await row("b")]).toEqual(before);
    expect((await retention.refreshStoredYoutubeData(NOW, youtube())).refreshed).toBe(2);
  });

  it.each([29, 29.5, 30, 45])("at %s days a failed refresh deletes the YouTube data in the same run, and only that", async (age) => {
    const rejected = [{ videoId: "bad", rejectedAt: "x" }];
    await artist("a", { last_verified_at: ago(age), matched_at: ago(age), manual_block: true, rejected_videos: rejected });
    expect((await retention.refreshStoredYoutubeData(NOW, down)).dropped).toBe(1);
    const r = await row("a");
    expect(r).toMatchObject({ status: "abstain", video_id: null, video_title: null, channel_id: null, channel_title: null, manual_block: true, rejected_videos: rejected, expires_at: NOW });
    expect(JSON.stringify(r.evidence)).not.toMatch(/primaryAttempt|title/);
  });

  it("daily runs that always fail never leave match data older than 30 days", async () => {
    for (let d = 0; d < 12; d++) await artist(`a${d}`, { last_verified_at: ago(19 + d * 0.9), matched_at: ago(19 + d * 0.9) });
    for (let day = 0; day < 14; day++) {
      const now = new Date(NOW.getTime() + day * 86_400_000);
      await retention.refreshStoredYoutubeData(now, down);
      const nextRun = new Date(now.getTime() + 86_400_000 - 1000);
      const { rows } = await admin.query("SELECT 1 FROM artist_youtube_preview_cache WHERE (video_title IS NOT NULL OR evidence ? 'primaryAttempt') AND coalesce(last_verified_at, matched_at) < $1::timestamptz - interval '30 days'", [nextRun]);
      expect(rows).toHaveLength(0);
    }
  });

  it("event choices: the title is refreshed, the choice never changes, hidden stays hidden", async () => {
    await override("e-1");
    await override("e-2", { mode: "hidden" });
    await override("e-3", { checked: ago(3) });
    await retention.refreshStoredYoutubeData(NOW, youtube());
    expect(await over("e-1")).toMatchObject({ mode: "video", video_id: "v-e-1", artist_name: "Chosen For", available: true, video_title: "v-e-1 live, new title" });
    expect(await over("e-2")).toMatchObject({ mode: "hidden", video_id: "v-e-2", video_title: "v-e-2 live, new title" });
    expect((await over("e-3")).video_title).toBe("Old title");
  });

  it("event choices: a video that is gone loses its data and is marked unavailable, but stays recorded", async () => {
    await override("e-1");
    await retention.refreshStoredYoutubeData(NOW, youtube(["v-e-1"]));
    expect(await over("e-1")).toMatchObject({ mode: "video", video_id: "v-e-1", video_title: null, channel_title: null, available: false, unavailable_since: NOW });
  });

  it("event choices: if YouTube cannot be asked, overdue titles are deleted and the video keeps showing", async () => {
    await override("e-1", { checked: ago(29) });
    await override("e-2");
    await retention.refreshStoredYoutubeData(NOW, down);
    expect(await over("e-1")).toMatchObject({ mode: "video", video_id: "v-e-1", available: true, video_title: null });
    expect((await over("e-2")).video_title).toBe("Old title");
    expect(await queries.getEventYoutubePreview({ id: "e-1", artists: [] })).toMatchObject({ videoId: "v-e-1", videoTitle: null });
  });

  it("rejecting a video hides it at once, for that artist only, and survives a re-match", async () => {
    await artist("x act");
    await artist("other", { video_id: "v-x act", video_title: "other live set" });
    await rejection.rejectArtistVideo("X Act", "v-x act", NOW);
    await rejection.rejectArtistVideo("X Act", "v-x act", NOW); // twice is once
    expect((await row("x act")).rejected_videos).toEqual([{ videoId: "v-x act", rejectedAt: NOW.toISOString() }]);
    expect((await row("x act")).manual_block).toBe(false);
    expect(await queries.getArtistYoutubePreviewForLineup(["X Act"])).toBeNull();
    expect(await queries.getArtistPreviewAvailabilityForLineups([["X Act"], ["Other"]])).toEqual([false, true]);
    // The matcher's own write never touches the column.
    const entry = (await store.get("x act"))!;
    await store.set({ ...entry, rejectedVideos: [], videoId: "next", videoTitle: "x act live 2" });
    expect((await row("x act")).rejected_videos).toHaveLength(1);
    expect((await queries.getArtistYoutubePreviewForLineup(["X Act"]))?.videoId).toBe("next");
    expect(await rejection.rejectedVideosForLineup(["Nobody", "X Act"])).toEqual([{ artistName: "X Act", videoId: "v-x act" }]);
    await rejection.rejectArtistVideo("X Act", "second", NOW);
    await rejection.allowArtistVideo("X Act", "v-x act", NOW);
    expect((await row("x act")).rejected_videos.map((r: { videoId: string }) => r.videoId)).toEqual(["second"]);
  });

  it("admin route: Reject video swaps to the artist's next suitable video, Undo brings the first one back", async () => {
    await admin.query(`INSERT INTO events (id, title, slug, artists, start_datetime, venue_id, primary_genre, canonical_source_id, published) VALUES ('e-aaaaaaaa','Night','night','{"X Act"}',now(),'v-a','techno','src-a',true)`);
    await artist("x act", { video_id: "first", video_title: "X Act | Boiler Room Berlin", channel_title: "Boiler Room" });
    vi.stubEnv("YOUTUBE_API_KEY", "test");
    const found = [["first", "X Act | Boiler Room Berlin", "2026-01-02"], ["second", "X Act | Boiler Room Leeds", "2025-01-02"]];
    const fetchMock = vi.fn(async (url: string) =>
      Response.json(
        url.includes("/search")
          ? { items: found.map(([id, title, d]) => ({ id: { kind: "youtube#video", videoId: id }, snippet: { title, channelId: "UCGBpxWJr9FNOcFYA5GkKrMg", channelTitle: "Boiler Room", publishedAt: `${d}T00:00:00Z` } })) }
          : { items: found.map(([id, title]) => ({ id, snippet: { title, categoryId: "10", channelId: "UCGBpxWJr9FNOcFYA5GkKrMg", channelTitle: "Boiler Room" }, contentDetails: { duration: "PT1H" }, status: { embeddable: true, privacyStatus: "public" } })) },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { PUT } = await import("@/app/api/admin/events/[id]/youtube/route");
      const put = async (mode: string, video: string) => {
        const res = await PUT(new NextRequest("http://localhost/x", { method: "PUT", body: JSON.stringify({ mode, video }) }), { params: Promise.resolve({ id: "e-aaaaaaaa" }) });
        return { status: res.status, body: await res.json() };
      };
      const rejected = await put("reject", "first");
      expect(rejected.body.state).toMatchObject({ status: "auto", shown: { videoId: "second" }, rejected: [{ artistName: "X Act", videoId: "first" }] });
      expect((await queries.getEventYoutubePreview({ id: "e-aaaaaaaa", artists: ["X Act"] }))?.videoId).toBe("second");
      expect((await put("reject", "first")).status).toBe(409); // an outdated page rejects nothing
      const undone = await put("allow", "first");
      expect(undone.body.state).toMatchObject({ status: "auto", shown: { videoId: "first" }, rejected: [] });
      expect(await row("x act")).toMatchObject({ manual_block: false, rejected_videos: [] });
      expect((await admin.query("SELECT 1 FROM event_youtube_preview_overrides")).rows).toHaveLength(0);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  describe("judging stored searches again after a rule change (PR 2A)", () => {
    const kiosk = (name: string) => ({ videoId: `k-${name}`, title: `${name} @ Kiosk Radio 19.12.2026`, channelTitle: "Kiosk Radio", reason: "channel" });
    const record = (name: string, over: object = {}) => ({ cleanedName: name, primaryAttempt: { query: "q", rejected: [kiosk(name)] }, fallbackAttempt: null, ...over });
    const abstain = (name: string, over: Record<string, unknown> = {}) =>
      artist(name, { status: "abstain", match_rule: null, video_id: null, video_title: null, channel_id: null, channel_title: null, last_verified_at: null, expires_at: ago(-25), evidence: record(name), ...over });
    const kioskYoutube = () => ({
      getVideoDetails: vi.fn(async (ids: string[]): Promise<YoutubeVideoDetails[]> =>
        ids.map((videoId) => ({ videoId, title: `${videoId.slice(2)} @ Kiosk Radio 19.12.2026`, channelId: "UCal_TyiLk79vN9-OzEzUM6A", channelTitle: "Kiosk Radio", publishedAt: "2026-12-19T00:00:00Z", durationSeconds: 3600, embeddable: true, privacyStatus: "public", categoryId: "10" })),
      ),
    });

    it("gives the artist a video at once, on the page too, and judges each lookup once", async () => {
      await abstain("om unit");
      await abstain("nobody", { evidence: { cleanedName: "nobody", primaryAttempt: { query: "q", rejected: [] } } });
      const yt = kioskYoutube();
      const changing = vi.fn(async () => {});
      expect(await recheck.recheckStoredYoutubeSearches(["om unit", "nobody"], NOW, changing, { client: yt })).toEqual({ artists: 2, found: 1, dropped: 0, errors: [] });
      expect(changing.mock.calls).toEqual([["om unit"]]);
      expect(await row("om unit")).toMatchObject({ status: "accepted", match_rule: "A", video_id: "k-om unit", last_verified_at: NOW, matched_at: ago(5) });
      expect(await queries.getEventYoutubePreview({ id: "e", artists: ["Om Unit"] })).toMatchObject({ videoId: "k-om unit" });
      expect((await row("nobody")).evidence.rulesVersion).toBe(3);
      expect(await recheck.recheckStoredYoutubeSearches(["om unit", "nobody"], NOW, changing, { client: yt })).toEqual({ artists: 0, found: 0, dropped: 0, errors: [] });
      expect(yt.getVideoDetails).toHaveBeenCalledTimes(1);
    });

    it("leaves blocks, hand-picked videos, rejected videos and good matches exactly as they are", async () => {
      await abstain("blocked", { manual_block: true });
      await artist("picked", { match_rule: "manual", video_title: "no cue", evidence: record("picked") });
      await abstain("refused", { rejected_videos: [{ videoId: "k-refused", rejectedAt: "x" }] });
      await artist("fine", { evidence: record("fine") });
      await abstain("purged", { evidence: { searchDataRemovedAt: "x" } });
      const before = await Promise.all(["blocked", "picked", "purged"].map(row));
      const yt = kioskYoutube();
      expect((await recheck.recheckStoredYoutubeSearches(["blocked", "picked", "refused", "fine", "purged"], NOW, undefined, { client: yt })).found).toBe(0);
      expect(yt.getVideoDetails.mock.calls).toEqual([[expect.arrayContaining(["k-fine", "v-fine"])]]);
      expect(await Promise.all(["blocked", "picked", "purged"].map(row))).toEqual(before);
      expect(await row("refused")).toMatchObject({ status: "abstain", video_id: null, rejected_videos: [{ videoId: "k-refused", rejectedAt: "x" }] });
      expect(await row("fine")).toMatchObject({ status: "accepted", video_id: "v-fine" });
    });

    it.each<[string, () => Promise<void>]>([
      ["blocks the artist", async () => void (await admin.query("UPDATE artist_youtube_preview_cache SET manual_block = true"))],
      ["rejects that very video", () => rejection.rejectArtistVideo("om unit", "k-om unit", NOW)],
    ])("an editor who %s while YouTube is being asked wins", async (_label, edit) => {
      await abstain("om unit");
      const report = await recheck.recheckStoredYoutubeSearches(["om unit"], NOW, edit, { client: kioskYoutube() });
      expect(report).toMatchObject({ found: 0, errors: [] });
      expect(await row("om unit")).toMatchObject({ status: "abstain", video_id: null });
    });

    it("writes nothing when YouTube fails, and tries again next time", async () => {
      await abstain("om unit");
      const before = await row("om unit");
      const failing = await recheck.recheckStoredYoutubeSearches(["om unit"], NOW, undefined, { client: down });
      expect(failing).toMatchObject({ artists: 0, found: 0, errors: [expect.stringMatching(/om unit.*503/)] });
      expect(await row("om unit")).toEqual(before);
      expect((await recheck.recheckStoredYoutubeSearches(["om unit"], NOW, undefined, { client: kioskYoutube() })).found).toBe(1);
    });

    it("replaces a stored match the new title rule rejects, and hides it meanwhile", async () => {
      await artist("om unit", { video_title: "om unit | Mixmag", channel_title: "Mixmag", evidence: record("om unit") });
      expect(await queries.getEventYoutubePreview({ id: "e", artists: ["Om Unit"] })).toBeNull();
      const both = kioskYoutube();
      const client = { getVideoDetails: async (ids: string[]) => (await both.getVideoDetails(ids)).map((d) => (d.videoId === "v-om unit" ? { ...d, title: "om unit | Mixmag", channelId: "UCQdCIrTpkhEH5Z8KPsn7NvQ", channelTitle: "Mixmag" } : d)) };
      expect((await recheck.recheckStoredYoutubeSearches(["om unit"], NOW, undefined, { client })).found).toBe(1);
      expect(await row("om unit")).toMatchObject({ status: "accepted", video_id: "k-om unit" });
    });

    it("drops a match on a same-name channel without a music signal and searches it again at once (PR 2B)", async () => {
      await artist("slumberland", { video_title: "SLUMBERLAND LIVE @ HAVENHAUS (FULL SET)", channel_title: "Slumberland", evidence: { searchDataRemovedAt: "x" } });
      const rock = { getVideoDetails: async (ids: string[]): Promise<YoutubeVideoDetails[]> => ids.map((videoId) => ({ videoId, title: "SLUMBERLAND LIVE @ HAVENHAUS (FULL SET)", channelId: "c", channelTitle: "Slumberland", publishedAt: "2026-12-19T00:00:00Z", durationSeconds: 1783, embeddable: true, privacyStatus: "public", categoryId: "22", topics: ["Music", "Rock_music"] })) };
      const changing = vi.fn(async () => {});
      expect(await recheck.recheckStoredYoutubeSearches(["slumberland"], NOW, changing, { client: rock })).toEqual({ artists: 1, found: 0, dropped: 1, errors: [] });
      expect(changing).toHaveBeenCalledTimes(1);
      expect(await row("slumberland")).toMatchObject({ status: "abstain", video_id: null, video_title: null, expires_at: NOW });
      expect(await queries.getEventYoutubePreview({ id: "e", artists: ["Slumberland"] })).toBeNull();
    });

    it("stops when its time is up and judges the rest next time", async () => {
      await abstain("om unit");
      expect(await recheck.recheckStoredYoutubeSearches(["om unit"], NOW, undefined, { client: kioskYoutube(), keepGoing: () => false })).toMatchObject({ artists: 0 });
      expect((await recheck.recheckStoredYoutubeSearches(["om unit"], NOW, undefined, { client: kioskYoutube() })).found).toBe(1);
    });

    it("the search record is still deleted on time after a new match", async () => {
      await abstain("om unit", { matched_at: ago(28) });
      await recheck.recheckStoredYoutubeSearches(["om unit"], NOW, undefined, { client: kioskYoutube() });
      await retention.refreshStoredYoutubeData(ago(-2), kioskYoutube());
      const { evidence, video_id } = await row("om unit");
      expect(video_id).toBe("k-om unit");
      expect(evidence.primaryAttempt).toBeUndefined();
      expect(evidence.rulesVersion).toBe(3);
    });
  });

  describe("the headliner's video on the event page (PR 2B)", () => {
    const night = async (description: string | null) => admin.query(`INSERT INTO events (id, title, slug, description, artists, start_datetime, venue_id, primary_genre, canonical_source_id, published) VALUES ('hl','Friday','hl',$1,'{Opener,Topname}',now(),'v-a','techno','src-a',true)`, [description]);
    const page = () => queries.getEventYoutubePreview({ id: "hl", artists: ["Opener", "Topname"] });
    beforeEach(async () => {
      await artist("opener");
      await artist("topname", { video_title: "Topname b2b Stranger live" });
    });
    it("is shown when ABOUT names the headliner, even with someone else; otherwise solo and lineup order decide", async () => {
      await night("Topname headlines the night.");
      expect(await page()).toMatchObject({ artistName: "Topname" });
      await admin.query("UPDATE events SET description = null WHERE id = 'hl'");
      expect(await page()).toMatchObject({ artistName: "Opener" });
    });
    it("a block on the headliner still counts", async () => {
      await night("Topname headlines the night.");
      await admin.query("UPDATE artist_youtube_preview_cache SET manual_block = true WHERE artist_name_normalized = 'topname'");
      expect(await page()).toMatchObject({ artistName: "Opener" });
    });
  });

  describe("B2B pairs on the event page", () => {
    it("shows the identical matchup before either artist, and each artist's own block still counts", async () => {
      await artist("a", { video_title: "a live set", channel_title: "a" });
      await artist("b", { video_title: "b live set", channel_title: "b" });
      const page = () => queries.getEventYoutubePreview({ id: "e", artists: ["A b2b B"] });
      expect(await page()).toMatchObject({ artistName: "A", videoId: "v-a" });
      await artist("a b2b b", { video_title: "B b2b A live", channel_title: "a" });
      expect(await page()).toMatchObject({ artistName: "A b2b B", videoId: "v-a b2b b" });
      await rejection.rejectArtistVideo("A b2b B", "v-a b2b b", NOW);
      await admin.query("UPDATE artist_youtube_preview_cache SET manual_block = true WHERE artist_name_normalized = 'a'");
      expect(await page()).toMatchObject({ artistName: "B", videoId: "v-b" });
      expect(await rejection.rejectedVideosForLineup(["A b2b B"])).toEqual([{ artistName: "A b2b B", videoId: "v-a b2b b" }]);
      // Culture Box stores the two names apart; the joined display entry leads to the same lookups.
      expect(await queries.getPreviewAvailabilityForEvents([{ id: "e", artists: ["A", "B"], lineupEntries: ["A B2B B"] }])).toEqual([true]);
    });
  });

  describe("manual video review", () => {
    const VID = "aaaaaaaaaaa";
    const NEXT = "bbbbbbbbbbb";
    const event = (id: string, artists: string[], days = 3) =>
      admin.query(`INSERT INTO events (id, title, slug, artists, start_datetime, end_datetime, venue_id, primary_genre, canonical_source_id, published) VALUES ($1,$1,$1,$2,$3,$4,'v-a','techno','src-a',true)`, [id, artists, ago(-days), ago(-days - 0.2)]);
    const shown = async (id: string, artists: string[]) => (await queries.getEventYoutubePreview({ id, artists }))?.videoId ?? null;
    const titled = (key: string, videoId: string, over: Record<string, unknown> = {}) => artist(key, { video_id: videoId, video_title: `${key} live set`, ...over });

    it("one approval counts on every event, and protects the video only where it is shown", async () => {
      await event("e-1", ["Support"]);
      await event("e-2", ["Head", "Support"], 4);
      await titled("support", VID);
      await titled("head", NEXT);
      let queue = await reviews.getReviewQueue(NOW);
      expect(queue.waiting.map((i) => [i.artistName, i.events.map((e) => e.id)])).toEqual([["Support", ["e-1"]], ["Head", ["e-2"]]]);

      await reviews.decideVideoReview("approve", "Support", VID, NOW, youtube());
      expect((await row("support")).video_reviews).toEqual([{ videoId: VID, verdict: "approved", reviewedAt: NOW.toISOString(), confirmedAt: NOW.toISOString(), durationSeconds: 3600, events: ["e-1"] }]);
      // e-2 keeps showing what it showed.
      expect(await shown("e-2", ["Head", "Support"])).toBe(NEXT);
      queue = await reviews.getReviewQueue(NOW);
      expect(queue.waiting.map((i) => i.artistName)).toEqual(["Head"]);
      expect(queue.counts).toEqual({ withVideo: 2, approved: 1, manual: 0 });

      // A new event gets the approval without another review.
      await event("e-3", ["Support"], 5);
      expect((await reviews.getReviewQueue(NOW)).approved[0].events.map((e) => e.id)).toEqual(["e-1", "e-3"]);
    });

    it("an unreviewed match for another artist does not take over; it is offered, and takes over once approved", async () => {
      await event("e-1", ["Head", "Support"]);
      await titled("support", VID);
      await reviews.decideVideoReview("approve", "Support", VID, NOW, youtube());
      await titled("head", NEXT);
      expect(await shown("e-1", ["Head", "Support"])).toBe(VID);
      expect((await reviews.getReviewQueue(NOW)).waiting).toMatchObject([{ artistName: "Head", videoId: NEXT, kind: "preferred" }]);
      await reviews.decideVideoReview("approve", "Head", NEXT, NOW, youtube());
      expect(await shown("e-1", ["Head", "Support"])).toBe(NEXT);
    });

    it("unresolved changes nothing on the page, and undoes an approval", async () => {
      await event("e-1", ["Head", "Support"]);
      await titled("support", VID);
      await reviews.decideVideoReview("approve", "Support", VID, NOW, youtube());
      await titled("head", NEXT);
      await reviews.decideVideoReview("unresolved", "Support", VID, NOW, youtube());
      expect(await shown("e-1", ["Head", "Support"])).toBe(NEXT);
      await reviews.decideVideoReview("unresolved", "Head", NEXT, NOW, youtube());
      expect(await shown("e-1", ["Head", "Support"])).toBe(NEXT);
      expect((await row("head")).rejected_videos).toEqual([]);
      expect(await reviews.countVideosToReview(NOW)).toEqual({ total: 0, replacements: 0 });
      expect((await reviews.getReviewQueue(NOW)).waiting).toMatchObject([{ artistName: "Head", unresolved: true }]);
    });

    it("reject uses the existing rejection and ends the approval; undo does not bring the approval back", async () => {
      await event("e-1", ["Support"]);
      await titled("support", VID);
      await reviews.decideVideoReview("approve", "Support", VID, NOW, youtube());
      await reviews.decideVideoReview("reject", "Support", VID, NOW); // no API key here: the new lookup fails, as on a quota day
      expect(await row("support")).toMatchObject({ manual_block: false, rejected_videos: [{ videoId: VID }], video_reviews: [{ videoId: VID, verdict: "unresolved" }] });
      expect(await shown("e-1", ["Support"])).toBeNull();
      expect((await reviews.getReviewQueue(NOW)).rejected).toEqual([{ artistName: "Support", videoId: VID }]);
      await reviews.decideVideoReview("undo-reject", "Support", VID, NOW);
      expect(await shown("e-1", ["Support"])).toBe(VID);
      expect((await reviews.getReviewQueue(NOW)).waiting).toMatchObject([{ videoId: VID, unresolved: true }]);
    });

    it("a newer video of an approved artist waits, and replaces the approved one only when approved", async () => {
      await event("e-1", ["Head", "Support"]);
      const candidate = { videoId: NEXT, title: "support live set 2", channelId: "c", channelTitle: "support" };
      await titled("support", VID, { evidence: { ...searchRecord, reviewCandidate: candidate, primaryAttempt: { verified: [{ videoId: VID, durationSeconds: 3600 }, { videoId: NEXT, durationSeconds: 5400 }] } } });
      await reviews.decideVideoReview("approve", "Support", VID, NOW, youtube());
      await titled("head", "ccccccccccc");
      const queue = await reviews.getReviewQueue(NOW);
      expect(queue.approved[0].durationSeconds).toBe(3600);
      // The email counts both: Head's video and the newer one would each replace the approved one.
      expect(await reviews.countVideosToReview(NOW)).toEqual({ total: 2, replacements: 2 });
      expect(queue.waiting.find((i) => i.kind === "newer")).toMatchObject({ videoId: NEXT, durationSeconds: 5400 });
      await reviews.decideVideoReview("approve", "Support", NEXT, NOW, youtube());
      expect(await row("support")).toMatchObject({ video_id: NEXT, video_title: `${NEXT} live, new title`, last_verified_at: NOW, status: "accepted" });
      // The event was protected by the old approval and stays with the artist.
      expect(await shown("e-1", ["Head", "Support"])).toBe(NEXT);
    });

    it("refuses a video that is not the artist's current one, a blocked artist and an unknown one", async () => {
      await titled("support", VID);
      await titled("blocked", VID, { manual_block: true });
      await expect(reviews.decideVideoReview("approve", "Support", NEXT, NOW, youtube())).rejects.toMatchObject({ status: 409 });
      await expect(reviews.decideVideoReview("approve", "Blocked", VID, NOW, youtube())).rejects.toMatchObject({ status: 409 });
      await expect(reviews.decideVideoReview("approve", "Nobody", VID, NOW, youtube())).rejects.toMatchObject({ status: 404 });
      expect((await row("support")).video_reviews).toEqual([]);
    });

    it("saves no verdict when YouTube cannot confirm the video", async () => {
      await titled("support", VID);
      for (const [client, status] of [[down, 502], [youtube([VID]), 409], [youtube([], { embeddable: false }), 409]] as const)
        await expect(reviews.decideVideoReview("approve", "Support", VID, NOW, client)).rejects.toMatchObject({ status });
      expect((await row("support")).video_reviews).toEqual([]);
    });

    it("sees a length change after the approval at the very first daily check", async () => {
      await event("e-1", ["Support"]);
      await titled("support", VID);
      await reviews.decideVideoReview("approve", "Support", VID, NOW, youtube([], { durationSeconds: 3000 }));
      expect((await row("support")).video_reviews[0].durationSeconds).toBe(3000);
      await reviews.maintainVideoReviews(NOW, youtube([], { durationSeconds: 2000 }));
      expect((await row("support")).video_reviews[0]).toMatchObject({ verdict: "unresolved", changed: true });
    });

    it("leaves events with a manual choice out of the queue", async () => {
      await event("e-1", ["Support"]);
      await titled("support", VID);
      await admin.query(`INSERT INTO event_youtube_preview_overrides (event_id, mode, video_id, available) VALUES ('e-1','video',$1,true)`, [NEXT]);
      expect(await reviews.getReviewQueue(NOW)).toMatchObject({ waiting: [], approved: [], counts: { withVideo: 1, approved: 0, manual: 1 } });
    });

    it("the matcher's own write and the data refresh never lose a review", async () => {
      await titled("support", VID, { last_verified_at: ago(25) });
      await reviews.decideVideoReview("approve", "Support", VID, NOW, youtube());
      const entry = (await store.get("support"))!;
      await store.set({ ...entry, videoReviews: [] });
      await retention.refreshStoredYoutubeData(NOW, youtube([], { categoryId: "20" }));
      expect(await row("support")).toMatchObject({ status: "accepted", video_id: VID, video_reviews: [{ videoId: VID, verdict: "approved" }] });
    });

    describe("daily upkeep", () => {
      const review = (over: object = {}) => ({ videoId: VID, verdict: "approved", reviewedAt: "x", confirmedAt: ago(1).toISOString(), durationSeconds: 3600, events: [], ...over });
      const withReview = async (key: string, r: object) => {
        await titled(key, VID);
        await admin.query("UPDATE artist_youtube_preview_cache SET video_reviews = $2 WHERE artist_name_normalized = $1", [key, JSON.stringify([r])]);
      };

      it("confirms a review; without YouTube it is kept for 29 days and then deleted", async () => {
        await withReview("a", review());
        await reviews.maintainVideoReviews(NOW, youtube());
        expect((await row("a")).video_reviews[0]).toMatchObject({ verdict: "approved", confirmedAt: NOW.toISOString() });
        for (const client of [youtube([VID]), down]) {
          await withReview(`young-${client === down}`, review({ confirmedAt: ago(28).toISOString() }));
          await withReview(`old-${client === down}`, review({ confirmedAt: ago(29).toISOString() }));
          const errors = await reviews.maintainVideoReviews(NOW, client);
          expect(errors).toHaveLength(client === down ? 1 : 0);
          expect((await row(`young-${client === down}`)).video_reviews).toHaveLength(1);
          expect((await row(`old-${client === down}`)).video_reviews).toEqual([]);
          await admin.query("DELETE FROM artist_youtube_preview_cache");
        }
      });

      it("asks for a new look when the length has changed", async () => {
        await event("e-1", ["A"]);
        await withReview("a", review({ durationSeconds: 3000 }));
        await reviews.maintainVideoReviews(NOW, youtube());
        expect((await row("a")).video_reviews[0]).toMatchObject({ verdict: "unresolved", changed: true });
        expect((await reviews.getReviewQueue(NOW)).waiting).toMatchObject([{ changed: true, unresolved: false }]);
        expect(await shown("e-1", ["A"])).toBe(VID);
      });

      it("registers the four videos approved before the queue once, never over a later decision", async () => {
        const known = [["mohajer", "hiuJmIksfYQ"], ["selderv", "Ixn_5HRewmI"], ["matriark", "6e_qFaEO_7w"], ["jake mckay", "x24OIBeQPLQ"]];
        for (const [key, id] of known) await titled(key, id);
        await event("e-1", ["Matriark"]);
        const yt = youtube();
        await reviews.maintainVideoReviews(NOW, yt);
        expect(yt.getVideoDetails).toHaveBeenCalledTimes(1);
        for (const [key, id] of known) expect((await row(key)).video_reviews).toMatchObject([{ videoId: id, verdict: "approved" }]);
        expect((await row("matriark")).video_reviews[0].events).toEqual(["e-1"]);
        await reviews.decideVideoReview("unresolved", "Matriark", "6e_qFaEO_7w", NOW, youtube());
        await reviews.decideVideoReview("reject", "Selderv", "Ixn_5HRewmI", NOW);
        await reviews.decideVideoReview("undo-reject", "Selderv", "Ixn_5HRewmI", NOW);
        await reviews.maintainVideoReviews(NOW, youtube());
        expect((await row("matriark")).video_reviews).toMatchObject([{ verdict: "unresolved" }]);
        expect((await row("selderv")).video_reviews).toMatchObject([{ verdict: "unresolved" }]);
      });

      it("an expired approval from before the queue never comes back, though the video does", async () => {
        const day = (n: number) => ago(-n);
        await titled("matriark", "6e_qFaEO_7w");
        await reviews.maintainVideoReviews(day(4), youtube());
        expect((await row("matriark")).video_reviews).toHaveLength(1);
        await reviews.maintainVideoReviews(day(33), youtube(["6e_qFaEO_7w"]));
        expect((await row("matriark")).video_reviews).toEqual([]);
        await reviews.maintainVideoReviews(day(34), youtube());
        expect((await row("matriark")).video_reviews).toEqual([]);
      });

      it("an earlier approval is compared with the length stored with the match", async () => {
        await titled("matriark", "6e_qFaEO_7w", { evidence: { primaryAttempt: { verified: [{ videoId: "6e_qFaEO_7w", durationSeconds: 3000 }] } } });
        await reviews.maintainVideoReviews(NOW, youtube());
        expect((await row("matriark")).video_reviews).toMatchObject([{ verdict: "unresolved", changed: true, durationSeconds: 3600 }]);
      });

      it("asks YouTube nothing when there is nothing to confirm", async () => {
        await titled("a", VID);
        const yt = youtube();
        expect(await reviews.maintainVideoReviews(NOW, yt)).toEqual([]);
        expect(yt.getVideoDetails).not.toHaveBeenCalled();
      });
    });
  });
});
