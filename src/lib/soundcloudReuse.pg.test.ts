import path from "node:path";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { reconcileAppearances } from "./artistIdentity/reconcile";

/**
 * Which SoundCloud profile an event page shows, against real Postgres
 * (2026-12-30): title = artist events, reuse of manual links, and that
 * neither weakens an existing rule. Appearances come from the real Artist
 * Alerts reconciler. Runs when TEST_PG_URL points at a disposable server
 * whose user may CREATE DATABASE (same convention as deployMigrations.test).
 */
const ADMIN_URL = process.env.TEST_PG_URL;
const MANUAL = "src-admin-manual";
const VENUE = "src-culture-box";
const sc = (handle: string) => `https://soundcloud.com/${handle}`;

type Ev = { id: string; title: string; artists: string[] };

it("the reason the event page looks for is the one the reconciler gives a title-only appearance", () => {
  const { upserts } = reconcileAppearances({ events: [{ id: "a", title: "Bicep", artists: ["Bicep"] }], artists: [], appearances: [], soundcloudLinks: [], venueKeys: new Set(), now: new Date(), newArtistId: () => "x" });
  expect(upserts[0]).toMatchObject({ confidence: "review", reason: "title_copy: identity not documented" });
});

describe.skipIf(!ADMIN_URL)("SoundCloud profile shown per event, real Postgres", () => {
  const name = `screuse_${randomBytes(4).toString("hex")}`;
  let admin: Client;
  let pg: Client;
  let queries: typeof import("./queries");
  let appearances: typeof import("../db/artistAppearances");

  beforeAll(async () => {
    admin = new Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query(`CREATE DATABASE "${name}"`);
    const url = new URL(ADMIN_URL!);
    url.pathname = `/${name}`;
    pg = new Client({ connectionString: url.toString() });
    await pg.connect();
    await migrate(drizzle(pg), { migrationsFolder: path.join(import.meta.dirname, "../db/migrations") });
    await pg.query("SET session_replication_role = replica"); // seed rows without their venue
    vi.stubEnv("DATABASE_URL", url.toString());
    queries = await import("./queries");
    appearances = await import("../db/artistAppearances");
    for (const id of [MANUAL, VENUE])
      await pg.query(`INSERT INTO sources (id, source_name, source_type, base_url, trust_level, auto_publish, cancellation_policy, sync_frequency, active) VALUES ($1, $1, 'venue-calendar', 'https://x.test', 'high', false, 'none', 'manual', false)`, [id]);
  }, 60_000);
  afterAll(async () => {
    await pg?.end();
    const pool = (globalThis as unknown as { pgPool?: { end(): Promise<void> } }).pgPool;
    await pool?.end();
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.end();
    vi.unstubAllEnvs();
  });
  beforeEach(async () => {
    await pg.query("TRUNCATE events, artists, event_artists, event_soundcloud_links, soundcloud_link_blocks, artist_genre_cache CASCADE");
  });

  const evs: Ev[] = [];
  beforeEach(() => void (evs.length = 0));
  async function event(id: string, title: string, artists: string[]) {
    evs.push({ id, title, artists });
    await insertEvent(id, title, artists);
  }
  async function insertEvent(id: string, title: string, artists: string[]) {
    const { rows } = await pg.query(`SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'events' AND table_schema = 'public' AND is_nullable = 'NO' AND column_default IS NULL`);
    const values: Record<string, unknown> = { id, title, slug: id, artists, published: true };
    for (const c of rows) {
      if (c.column_name in values) continue;
      values[c.column_name] = /timestamp/.test(c.data_type) ? new Date(Date.now() + 30 * 86_400_000) : c.data_type === "ARRAY" ? [] : c.data_type === "boolean" ? false : c.data_type === "jsonb" ? "[]" : c.data_type === "text" ? "x" : 0;
    }
    const cols = Object.keys(values);
    await pg.query(`INSERT INTO events (${cols.map((c) => `"${c}"`).join(",")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(",")})`, Object.values(values));
  }
  const link = (eventId: string, artist: string, url: string, source = MANUAL) =>
    pg.query("INSERT INTO event_soundcloud_links (event_id, source_id, artist_name, url) VALUES ($1, $2, $3, $4)", [eventId, source, artist, url]);
  const discogs = (key: string, url: string, over: { status?: string; identity?: string; verdict?: string } = {}) =>
    pg.query(
      `INSERT INTO artist_genre_cache (artist_name_normalized, lookup_status, identity_confidence, discogs_artist_id, evidence, classification_method, looked_up_at, expires_at)
       VALUES ($1, $2, $3, 1, $4, 'test', now(), now() + interval '90 days')`,
      [key, over.status ?? "found", over.identity ?? "medium", JSON.stringify({ soundcloud: { verdict: over.verdict ?? "verifiable", reason: "", profileUrl: url, soundcloudName: "x", checkedAt: "" } })],
    );
  /** Reconciles, then reads the page; also checks that the list indicator and the daily job agree with it. */
  async function shown(id: string) {
    await appearances.reconcileArtistAppearances();
    const e = evs.find((x) => x.id === id)!;
    const page = await queries.getSoundcloudLinksForLineup(id, e.artists);
    expect((await queries.getSoundcloudLinksForEvents([e])).get(id)).toEqual(page);
    expect(await queries.getSoundcloudAvailabilityForEvents([e])).toEqual([page.length > 0]);
    return page.map((l) => l.url);
  }

  describe("title = artist", () => {
    it("the title alone shows nothing; a full Discogs verification does", async () => {
      await event("a", "Bicep", ["Bicep"]);
      expect(await shown("a")).toEqual([]);
      await discogs("bicep", sc("feelmybicep"));
      expect(await shown("a")).toEqual([sc("feelmybicep")]);
    });

    it.each([
      ["not verifiable", { verdict: "uncertain" }],
      ["ambiguous on Discogs", { status: "ambiguous" }],
      ["low identity", { identity: "low" }],
    ])("%s: nothing", async (_l, over) => {
      await event("a", "Bicep", ["Bicep"]);
      await discogs("bicep", sc("feelmybicep"), over);
      expect(await shown("a")).toEqual([]);
    });

    it("short names, event words, several artists of the name, and an admin's rejection: nothing", async () => {
      await event("short", "t0ni", ["t0ni"]);
      await discogs("t0ni", sc("t0nimusic"));
      await event("word", "Protoned Rave", ["Protoned Rave"]);
      await discogs("protoned rave", sc("protoned"));
      await event("a", "Bicep", ["Bicep"]);
      await discogs("bicep", sc("feelmybicep"));
      expect(await shown("short")).toEqual([]);
      expect(await shown("word")).toEqual([]);
      expect(await shown("a")).toEqual([sc("feelmybicep")]);
      await pg.query("UPDATE event_artists SET confidence = 'rejected' WHERE event_id = 'a'");
      expect(await shown("a")).toEqual([]);
      await pg.query("DELETE FROM event_artists WHERE event_id = 'a'");
      await pg.query("INSERT INTO artists (id, display_name, name_key, status) VALUES ('other', 'Bicep', 'bicep', 'auto')");
      expect(await shown("a")).toEqual([]);
    });
  });

  describe("reuse of manual links", () => {
    it("on a later event with the same artist, whatever the case or billing note", async () => {
      await event("a", "Victor Ruiz", ["VICTOR RUIZ (DJ SET) (Drumcode)"]);
      await link("a", "VICTOR RUIZ (DJ SET) (Drumcode)", sc("victorruiz"));
      await event("b", "Some Night", ["Victor Ruiz", "Other Act"]);
      await event("c", "Victor Ruiz", ["Victor Ruiz"]);
      await event("d", "Night D", ["Victor Ruiz Quartet"]);
      expect(await shown("d")).toEqual([]);
      expect(await shown("b")).toEqual([sc("victorruiz")]);
      expect(await shown("c")).toEqual([sc("victorruiz")]);
    });

    it("never overrides an event's own manual or venue link", async () => {
      await event("a", "Night A", ["Victor Ruiz"]);
      await link("a", "Victor Ruiz", sc("victorruiz"));
      await event("b", "Night B", ["Victor Ruiz"]);
      await link("b", "Victor Ruiz", sc("chosen-by-admin"));
      await event("c", "Night C", ["Victor Ruiz"]);
      await link("c", "Victor Ruiz", sc("from-venue"), VENUE);
      expect(await shown("a")).toEqual([sc("victorruiz")]);
      expect(await shown("b")).toEqual([sc("chosen-by-admin")]);
      expect(await shown("c")).toEqual([sc("from-venue")]);
    });

    it("conflicting profiles for the name: nothing is reused", async () => {
      await event("a", "Night A", ["Victor Ruiz"]);
      await link("a", "Victor Ruiz", sc("victorruiz"));
      await event("b", "Night B", ["Victor Ruiz"]);
      expect(await shown("b")).toEqual([sc("victorruiz")]);
      await discogs("victor ruiz", sc("another-victor"));
      expect(await shown("b")).toEqual([]);
    });

    it("B2B entries neither give nor receive one artist's profile; short names and blocked profiles are not reused", async () => {
      await event("a", "Night A", ["Victor Ruiz", "Mira Vox b2b Lena Kord", "HVOB"]);
      await link("a", "Victor Ruiz", sc("victorruiz"));
      await link("a", "Mira Vox b2b Lena Kord", sc("miravox"));
      await link("a", "HVOB", sc("hvob"));
      await event("b", "Night B", ["Victor Ruiz b2b Someone Else", "Mira Vox", "HVOB"]);
      expect(await shown("b")).toEqual([]);
      await event("c", "Night C", ["Victor Ruiz"]);
      expect(await shown("c")).toEqual([sc("victorruiz")]);
      await pg.query("INSERT INTO soundcloud_link_blocks (url) VALUES ($1)", [sc("victorruiz")]);
      expect(await shown("c")).toEqual([]);
    });

    it("not from an appearance the admin rejected", async () => {
      await event("a", "Night A", ["Victor Ruiz"]);
      await link("a", "Victor Ruiz", sc("victorruiz"));
      await event("b", "Night B", ["Victor Ruiz"]);
      expect(await shown("b")).toEqual([sc("victorruiz")]);
      await pg.query("UPDATE event_artists SET confidence = 'rejected' WHERE event_id = 'a'");
      expect(await shown("b")).toEqual([]);
    });

    it("the event's own manual link is not reported as reused in the admin panel", async () => {
      await event("a", "Night A", ["Victor Ruiz"]);
      await link("a", "Victor Ruiz", sc("victorruiz"));
      await shown("a");
      expect(await queries.getReusedSoundcloudLinksForEvent("a")).toEqual([]);
    });

    it("Artist Alerts sees exactly the same identities with and without manual links", async () => {
      await event("a", "Bicep", ["Bicep"]);
      await event("b", "Night B", ["Victor Ruiz"]);
      const state = async () => (await pg.query("SELECT event_id, name_key, confidence, reason FROM event_artists ORDER BY 1, 2")).rows;
      await shown("a");
      const before = await state();
      await link("a", "Bicep", sc("feelmybicep"));
      await link("b", "Victor Ruiz", sc("victorruiz"));
      await shown("a");
      expect(await state()).toEqual(before);
      expect(before.find((r) => r.event_id === "a")).toMatchObject({ confidence: "review" });
    });
  });
});
