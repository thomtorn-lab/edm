import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Artist Alerts against a REAL, disposable PostgreSQL built from this
 * repository's migrations (same harness as readOnlyTransaction.test.ts:
 * initdb into a temp dir, Unix socket only, deleted afterwards). Skipped
 * locally without server binaries or as root; required in CI.
 */
function findPgBin(): string | null {
  const candidates: string[] = [];
  if (process.env.PG_BIN) candidates.push(process.env.PG_BIN);
  const pgConfig = spawnSync("pg_config", ["--bindir"], { encoding: "utf-8" });
  if (pgConfig.status === 0) candidates.push(pgConfig.stdout.trim());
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
const MIGRATIONS_DIR = path.join(__dirname, "migrations");

let dir = "";
let admin: Client;

function run(cmd: string, args: string[]) {
  const r = spawnSync(path.join(PG_BIN!, cmd), args, { encoding: "utf-8" });
  if (r.status !== 0) throw new Error(`${cmd} failed: ${r.stderr || r.stdout}`);
}

describe("disposable PostgreSQL availability (artist alerts)", () => {
  it.runIf(process.env.CI === "true")("is available in CI", () => {
    expect(PG_BIN).not.toBeNull();
    expect(isRoot).toBe(false);
  });
});

const days = (n: number) => new Date(Date.now() + n * 86_400_000);

async function addEvent(id: string, title: string, lineup: string[], opts: { published?: boolean; start?: Date } = {}) {
  await admin.query(
    `INSERT INTO events (id, title, slug, artists, start_datetime, venue_id, primary_genre, canonical_source_id, published) VALUES ($1,$2,$1,$3,$4,'v-a','techno','src-a',$5)`,
    [id, title, lineup, opts.start ?? days(10), opts.published ?? true],
  );
}

describe.runIf(CAN_RUN)("artist alerts against a real PostgreSQL", () => {
  let appearances: typeof import("./artistAppearances");
  let alerts: typeof import("./artistAlerts");

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "artist-alerts-pg-"));
    run("initdb", ["-D", path.join(dir, "data"), "-U", "postgres", "-A", "trust", "--no-sync"]);
    run("pg_ctl", ["-D", path.join(dir, "data"), "-o", `-p ${PORT} -k ${dir} -c listen_addresses=''`, "-l", path.join(dir, "log"), "-w", "start"]);
    admin = new Client({ host: dir, port: PORT, user: "postgres", database: "postgres" });
    await admin.connect();
    for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort()) {
      for (const statement of readFileSync(path.join(MIGRATIONS_DIR, file), "utf-8").split("--> statement-breakpoint")) {
        if (statement.trim()) await admin.query(statement);
      }
    }
    await admin.query(`INSERT INTO sources (id, source_name, source_type, base_url, trust_level, sync_frequency) VALUES ('src-a','Source A','venue','https://example.test','high','every 6h')`);
    await admin.query(`INSERT INTO venues (id, slug, name, address, city, postal_code, description) VALUES ('v-a','v-a','Club A','x','Copenhagen','1000','x')`);
    process.env.DATABASE_URL = `postgresql://postgres@localhost:${PORT}/postgres?host=${encodeURIComponent(dir)}`;
    process.env.ARTIST_ALERTS_TOKEN_SECRET = "test-secret-test-secret-test-secret-0123";
    appearances = await import("./artistAppearances");
    alerts = await import("./artistAlerts");
  }, 120_000);

  afterAll(async () => {
    await (await import("./client")).db.$client.end().catch(() => {});
    await admin?.end().catch(() => {});
    if (dir) {
      spawnSync(path.join(PG_BIN!, "pg_ctl"), ["-D", path.join(dir, "data"), "-m", "immediate", "stop"]);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reconciles public events only, idempotently, and keeps admin decisions", async () => {
    await addEvent("e1", "Night", ["Kasper Bjørke", "KRÆ B2B KIRAKINGKONG", "TBA"]);
    await addEvent("e-hidden", "Hidden", ["Hidden Act"], { published: false });
    await addEvent("e-past", "Past", ["Past Act"], { start: days(-5) });

    const first = await appearances.reconcileArtistAppearances();
    expect(first).toMatchObject({ events: 1, newArtists: 3 });
    const rows = (await admin.query("SELECT name_key, confidence, visible_since IS NOT NULL AS visible FROM event_artists ORDER BY name_key")).rows;
    expect(rows).toEqual([
      { name_key: "kasper bjørke", confidence: "high", visible: true },
      { name_key: "kirakingkong", confidence: "high", visible: true },
      { name_key: "kræ", confidence: "review", visible: true },
      { name_key: "tba", confidence: "excluded", visible: true },
    ]);

    const snapshot = async () => (await admin.query("SELECT event_id, name_key, artist_id, confidence, visible_since, confirmed_at, removed_at FROM event_artists ORDER BY 1, 2")).rows;
    const before = await snapshot();
    const second = await appearances.reconcileArtistAppearances();
    expect(second.newArtists).toBe(0);
    expect(await snapshot()).toEqual(before);

    expect(await appearances.decideAppearance("e1", "kræ", "confirmed")).toBe(true);
    await appearances.reconcileArtistAppearances();
    const kr = (await admin.query("SELECT confidence, confirmed_at IS NOT NULL AS c FROM event_artists WHERE name_key = 'kræ'")).rows[0];
    expect(kr).toEqual({ confidence: "confirmed", c: true });
  });

  it("marks a removed lineup entry and restores it without resetting visibility", async () => {
    await admin.query(`UPDATE events SET artists = '{"Kasper Bjørke","TBA"}' WHERE id = 'e1'`);
    await appearances.reconcileArtistAppearances();
    const removed = (await admin.query("SELECT removed_at IS NOT NULL AS r, visible_since FROM event_artists WHERE name_key = 'kirakingkong'")).rows[0];
    expect(removed.r).toBe(true);
    await admin.query(`UPDATE events SET artists = '{"Kasper Bjørke","KRÆ B2B KIRAKINGKONG","TBA"}' WHERE id = 'e1'`);
    await appearances.reconcileArtistAppearances();
    const back = (await admin.query("SELECT removed_at, visible_since FROM event_artists WHERE name_key = 'kirakingkong'")).rows[0];
    expect(back.removed_at).toBeNull();
    expect(back.visible_since).toEqual(removed.visible_since);
  });

  // ---- alert engine ------------------------------------------------------
  // A fixed clock at 12:00 Copenhagen time, moved forward explicitly.
  const BASE = new Date(Date.UTC(new Date().getUTCFullYear() + 1, 0, 15, 11, 0, 0));
  const at = (hours: number) => new Date(BASE.getTime() + hours * 3_600_000);
  const sent: { to: string; subject: string; text: string; idempotencyKey: string; replyTo?: string }[] = [];
  let failNext = 0;
  const sender = async (i: { to: string; subject: string; text: string; idempotencyKey: string }) => {
    if (failNext > 0) {
      failNext--;
      return { status: "ambiguous" as const };
    }
    sent.push(i);
    return { status: "sent" as const, resendEmailId: `re_${sent.length}` };
  };
  const runAt = (hours: number) => alerts.runArtistAlerts("live", sender as never, at(hours));
  const artistId = async (key: string) => (await admin.query("SELECT id FROM artists WHERE name_key = $1", [key])).rows[0].id as string;
  const evStart = (hours: number) => at(hours);

  async function subscribe(email: string, keys: string[], requests: { name: string; profileUrl?: string }[] = [], hours = 0) {
    const ids = await Promise.all(keys.map(artistId));
    const r = await alerts.requestArtistAlerts({ email, artistIds: ids, requests }, at(hours));
    const c = await alerts.confirmArtistAlerts(confirmTokenOf(r), at(hours));
    return confirmedBy(c).manageToken;
  }
  function confirmedBy(c: Awaited<ReturnType<typeof alerts.confirmArtistAlerts>>) {
    if (!c || c === "used") throw new Error(`expected a fresh confirmation, got ${c}`);
    return c;
  }
  function confirmTokenOf(r: Awaited<ReturnType<typeof alerts.requestArtistAlerts | typeof alerts.requestEmailAgain>>): string {
    if (r.outcome !== "confirm") throw new Error(`expected a confirmation, got ${r.outcome}`);
    return r.confirmToken;
  }

  it("end to end: new event, lineup addition, one alert per event, nothing for events listed before the follow", async () => {
    await admin.query("DELETE FROM event_artists; DELETE FROM events; DELETE FROM alert_subscribers; DELETE FROM artists");
    await addEvent("old", "Old Night", ["Daria Kolosova", "Gerd Janson"], { start: evStart(200) });
    await runAt(0);
    const token = await subscribe("fan@example.test", ["daria kolosova", "gerd janson"], [], 1);

    // Existing event: listed before the follow -> no alert, ever.
    await runAt(5);
    expect(sent).toHaveLength(0);

    // A new event with Daria: hold of 2h first, then exactly one email.
    await addEvent("new1", "New Night", ["Daria Kolosova", "Someone Else"], { start: evStart(300) });
    await runAt(6);
    await runAt(7);
    expect(sent).toHaveLength(0);
    await runAt(8.1);
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain("Daria Kolosova: New Night");

    // Gerd added later to the same event: one alert per event -> nothing new.
    await admin.query(`UPDATE events SET artists = '{"Daria Kolosova","Someone Else","Gerd Janson"}' WHERE id = 'new1'`);
    await runAt(9);
    await runAt(9.4);
    expect(sent).toHaveLength(1);

    // Gerd added later to another, already public event: a relevant alert, once.
    await addEvent("added", "Added Night", ["Opener Two"], { start: evStart(400) });
    await runAt(9.5);
    await admin.query(`UPDATE events SET artists = '{"Opener Two","Gerd Janson"}' WHERE id = 'added'`);
    await runAt(9.7);
    await runAt(22); // next day 10:00 Copenhagen: hold passed, inside sending hours
    expect(sent).toHaveLength(2);
    expect(sent[1].text).toContain("Gerd Janson: Added Night");
    await runAt(23);
    await runAt(30);
    expect(sent).toHaveLength(2);

    // Unsubscribe removes everything for that address.
    expect(await alerts.unsubscribeArtistAlerts(token)).not.toBeNull();
    const left = await admin.query("SELECT (SELECT count(*) FROM alert_subscribers)::int s, (SELECT count(*) FROM alert_follows)::int f, (SELECT count(*) FROM alert_deliveries)::int d, (SELECT count(*) FROM alert_emails)::int e");
    expect(left.rows[0]).toEqual({ s: 0, f: 0, d: 0, e: 0 });
  });

  it("no alert when an artist is added and removed within the hold, or removed and re-added", async () => {
    sent.length = 0;
    await admin.query("DELETE FROM event_artists; DELETE FROM events; DELETE FROM alert_subscribers");
    await addEvent("x1", "X Night", ["Host Act"], { start: evStart(300) });
    await runAt(0);
    await subscribe("fan2@example.test", ["daria kolosova"], [], 0.5);
    await admin.query(`UPDATE events SET artists = '{"Host Act","Daria Kolosova"}' WHERE id = 'x1'`);
    await runAt(1);
    await admin.query(`UPDATE events SET artists = '{"Host Act"}' WHERE id = 'x1'`);
    await runAt(2);
    await runAt(4);
    expect(sent).toHaveLength(0);
    await admin.query(`UPDATE events SET artists = '{"Host Act","Daria Kolosova"}' WHERE id = 'x1'`);
    await runAt(5);
    // Re-added: visibleSince is still the first sighting (hour 1), hold long passed -> it IS alertable now.
    // This is intended: the appearance stands and was never alerted; one alert, never two.
    await runAt(6);
    await runAt(9);
    expect(sent.filter((m) => m.text.includes("X Night"))).toHaveLength(1);
  });

  it("a late admin confirmation never sends a historical alert", async () => {
    sent.length = 0;
    await admin.query("DELETE FROM event_artists; DELETE FROM events; DELETE FROM alert_subscribers");
    await addEvent("s1", "Short Night", ["ENNA", "Host"], { start: evStart(300) });
    await runAt(0);
    const id = await artistId("enna");
    const r = await alerts.requestArtistAlerts({ email: "fan3@example.test", artistIds: [id], requests: [] }, at(-10));
    await alerts.confirmArtistAlerts(confirmTokenOf(r), at(-10));
    await runAt(1);
    expect((await admin.query("SELECT confidence FROM event_artists WHERE name_key='enna'")).rows[0].confidence).toBe("review");
    // Confirmed 73h after it became visible: outside the 72h approval window.
    await appearances.decideAppearance("s1", "enna", "confirmed");
    await admin.query("UPDATE event_artists SET confirmed_at = $1 WHERE name_key='enna'", [at(73)]);
    await runAt(73.5);
    await runAt(77);
    expect(sent).toHaveLength(0);
  });

  describe("72h approval window", () => {
    // ENNA (short name, in review) is followed from hour -1; "Window Night" is listed at hour 0.
    async function setup() {
      sent.length = 0;
      await admin.query("DELETE FROM event_artists; DELETE FROM events; DELETE FROM alert_subscribers; DELETE FROM artists");
      await addEvent("w0", "Earlier Night", ["ENNA", "Host"], { start: evStart(900) });
      await runAt(-2);
      await subscribe("window@example.test", ["enna"], [], -1);
      await addEvent("w1", "Window Night", ["ENNA", "Host"], { start: evStart(600) });
      await runAt(0);
    }
    async function confirmAt(eventId: string, hours: number) {
      await appearances.decideAppearance(eventId, "enna", "confirmed");
      await admin.query("UPDATE event_artists SET confirmed_at = $1 WHERE event_id = $2 AND name_key = 'enna'", [at(hours), eventId]);
    }
    const alertsFor = (title: string) => sent.filter((m) => m.text.includes(title)).length;

    it.each([[5], [47], [71]])("an approval %ih after listing alerts exactly once, however often the job runs", async (h) => {
      await setup();
      await confirmAt("w1", h);
      for (const d of [0.1, 0.1, 0.6, 12, 24, 48]) await runAt(h + d);
      expect(alertsFor("Window Night")).toBe(1);
      expect(alertsFor("Earlier Night")).toBe(0); // listed before the follow
    });

    it("an approval within the 2h hold still waits for the hold", async () => {
      await setup();
      await confirmAt("w1", 1);
      await runAt(1.5);
      expect(sent).toHaveLength(0);
      await runAt(2.5);
      expect(alertsFor("Window Night")).toBe(1);
    });

    it("an old late approval, made when it could not alert, is never sent afterwards", async () => {
      await setup();
      await confirmAt("w1", 5); // e.g. before this rule was deployed: no run acted on it
      await runAt(24);
      await runAt(200);
      expect(sent).toHaveLength(0);
    });

    it("an identity the rules accept late, without an admin decision, does not alert", async () => {
      await setup();
      await admin.query("INSERT INTO event_soundcloud_links (event_id, source_id, artist_name, url) VALUES ('w0', 'src-a', 'ENNA', 'https://soundcloud.com/enna')");
      await runAt(24);
      await runAt(25);
      expect((await admin.query("SELECT confidence FROM event_artists WHERE event_id = 'w1' AND name_key = 'enna'")).rows[0].confidence).toBe("high");
      expect(sent).toHaveLength(0);
    });

    it("confirming the artist on one event also alerts for another recent listing it releases from review", async () => {
      await setup();
      await addEvent("w2", "Second Night", ["ENNA", "Host"], { start: evStart(650) });
      await runAt(20);
      await confirmAt("w1", 25);
      for (const h of [25.2, 25.7, 48]) await runAt(h);
      expect(alertsFor("Window Night")).toBe(1);
      expect(alertsFor("Second Night")).toBe(1);
    });

    it.each([
      ["cancelled", "cancelled = true"],
      ["unpublished", "published = false"],
      ["unpublished by an admin", "admin_unpublish_reason = 'x'"],
      ["cancelled by the source", "source_cancelled_at = now()"],
      ["postponed", "postponed = true"],
      ["over", "start_datetime = '" + at(20).toISOString() + "'"],
      ["starting within 6h", "start_datetime = '" + at(45).toISOString() + "'"],
    ])("no alert when the event is %s by the time it is approved", async (_name, change) => {
      await setup();
      await admin.query(`UPDATE events SET ${change} WHERE id = 'w1'`);
      await confirmAt("w1", 40);
      for (const h of [40.1, 45, 60]) await runAt(h);
      expect(alertsFor("Window Night")).toBe(0);
    });

    it.each(["cancelled", "postponed"])("drops a planned alert when the event is %s before sending hours", async (column) => {
      await setup();
      await confirmAt("w1", 11);
      await runAt(12); // midnight in Copenhagen: planned, not sent
      expect((await admin.query("SELECT status FROM alert_deliveries")).rows).toEqual([{ status: "pending" }]);
      await admin.query(`UPDATE events SET ${column} = true WHERE id = 'w1'`);
      await runAt(22);
      expect(sent).toHaveLength(0);
      expect((await admin.query("SELECT status FROM alert_deliveries")).rows).toEqual([{ status: "dropped" }]);
    });

    it("the review queue lists every public appearance in review, with venue and confirmed followers", async () => {
      await setup();
      await addEvent("w3", "Cancelled Night", ["ENNA", "Host"], { start: evStart(700) });
      await runAt(1);
      await admin.query("UPDATE events SET cancelled = true WHERE id = 'w3'");
      const queue = await appearances.listReviewAppearances(at(2));
      expect(queue.map((q) => [q.eventId, q.nameKey, q.venueName, q.followers]).sort()).toEqual([
        ["w0", "enna", "Club A", 1],
        ["w0", "host", "Club A", 0],
        ["w1", "enna", "Club A", 1],
        ["w1", "host", "Club A", 0],
      ]);
    });
  });

  it("a requested artist verified later alerts only for appearances after verification", async () => {
    sent.length = 0;
    await admin.query("DELETE FROM event_artists; DELETE FROM events; DELETE FROM alert_subscribers");
    await addEvent("r1", "Request Night", ["Small Horse", "Host"], { start: evStart(300) });
    await runAt(0);
    const r = await alerts.requestArtistAlerts({ email: "fan4@example.test", artistIds: [], requests: [{ name: "Small Horse" }] }, at(0.5));
    const { manageToken: m2 } = confirmedBy(await alerts.confirmArtistAlerts(confirmTokenOf(r), at(0.5)));
    const view = await alerts.getManageView(m2);
    // "Small Horse" already exists from the lineup, so a request without a profile link follows it directly.
    expect(view!.follows.map((f) => [f.displayName, f.state])).toEqual([["Small Horse", "active"]]);

    // A name that does not exist yet becomes a requested artist and waits for verification.
    // Already confirmed: further artists are requested from the manage page.
    expect(await alerts.updateFollowsByManageToken(m2, { add: [], remove: [], requests: [{ name: "Brand New DJ", profileUrl: "https://example.com/x" }] }, at(1))).toMatchObject({ ok: true });
    const v2 = await alerts.getManageView(m2);
    expect(v2!.follows.find((f) => f.displayName === "Brand New DJ")!.state).toBe("awaiting_verification");
    const reqId = await artistId("brand new dj");
    expect((await admin.query("SELECT profile_url FROM artists WHERE id=$1", [reqId])).rows[0].profile_url).toBeNull(); // not a SoundCloud/Spotify link

    await addEvent("r2", "Before Verify", ["Brand New DJ", "Host"], { start: evStart(300) });
    await runAt(2);
    await runAt(5);
    expect(sent.some((m) => m.text.includes("Before Verify"))).toBe(false);
    expect(await alerts.resolveRequestedArtist_admin(reqId, { verify: true }, at(6))).toMatchObject({ outcome: "approved", artistName: "Brand New DJ" });
    await runAt(7);
    await runAt(10);
    expect(sent.some((m) => m.text.includes("Before Verify"))).toBe(false); // visible before verification
    await addEvent("r3", "After Verify", ["Brand New DJ", "Host"], { start: evStart(400) });
    await runAt(24);
    await runAt(26.5);
    expect(sent.filter((m) => m.text.includes("After Verify"))).toHaveLength(1);
  });

  it("caps alert emails per day and retries an ambiguous send with the same idempotency key", async () => {
    sent.length = 0;
    await admin.query("DELETE FROM event_artists; DELETE FROM events; DELETE FROM alert_subscribers");
    await addEvent("seed", "Seed", ["Daria Kolosova", "Gerd Janson", "Kasper Bjørke"], { start: evStart(500) });
    await runAt(0);
    await subscribe("fan5@example.test", ["daria kolosova", "gerd janson", "kasper bjørke"], [], 0.2);
    for (const [i, name] of ["Daria Kolosova", "Gerd Janson", "Kasper Bjørke"].entries()) {
      await addEvent(`cap${i}`, `Cap Night ${i}`, [name, "Host"], { start: evStart(300 + i) });
      await runAt(1 + i * 3);
      await runAt(3.5 + i * 3);
    }
    expect(sent).toHaveLength(2); // third waits for the 24h window
    await runAt(26);
    expect(sent).toHaveLength(2);
    await runAt(28);
    expect(sent).toHaveLength(3);

    await addEvent("amb", "Ambiguous Night", ["Daria Kolosova", "Host"], { start: evStart(600) });
    await runAt(30);
    failNext = 1;
    await runAt(33);
    expect(sent).toHaveLength(3);
    const pending = (await admin.query("SELECT idempotency_key FROM alert_emails WHERE status='pending'")).rows;
    expect(pending).toHaveLength(1);
    await runAt(34);
    expect(sent).toHaveLength(4);
    expect(sent[3].idempotencyKey).toBe(pending[0].idempotency_key);
    expect(sent[3].replyTo).toBe("hello@electroniccph.com");
  });

  it("never mails an address outside the test allowlist in test mode", async () => {
    sent.length = 0;
    await admin.query("DELETE FROM event_artists; DELETE FROM events; DELETE FROM alert_subscribers");
    await addEvent("t0", "T0", ["Daria Kolosova", "Host"], { start: evStart(500) });
    await alerts.runArtistAlerts("test", sender as never, at(0));
    await subscribe("outsider@example.test", ["daria kolosova"], [], 0.5);
    await addEvent("t1", "T1", ["Daria Kolosova", "Host"], { start: evStart(500) });
    process.env.ARTIST_ALERTS_TEST_ALLOWLIST = "insider@example.test";
    await alerts.runArtistAlerts("test", sender as never, at(1));
    await alerts.runArtistAlerts("test", sender as never, at(4));
    delete process.env.ARTIST_ALERTS_TEST_ALLOWLIST;
    expect(sent).toHaveLength(0);
  });

  it("observe writes only artists and event_artists: no lease row, no subscriber table, no event data", async () => {
    await admin.query("DELETE FROM event_artists; DELETE FROM events; DELETE FROM alert_subscribers; DELETE FROM sync_locks");
    await addEvent("o1", "Observe Night", ["Brand New Observed Act", "Another Observed Act"], { start: evStart(100) });
    const fingerprint = async () => {
      const tables = (await admin.query("SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename NOT IN ('artists','event_artists') ORDER BY 1")).rows.map((r) => r.tablename as string);
      const parts: string[] = [];
      for (const t of tables) {
        const r = await admin.query(`SELECT count(*)::text AS n, md5(COALESCE(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM public."${t}" x`);
        parts.push(`${t}:${r.rows[0].n}:${r.rows[0].h}`);
      }
      return parts.join("\n");
    };
    const before = await fingerprint();
    let sends = 0;
    const summary = await alerts.runArtistAlerts("observe", (async () => {
      sends++;
      return { status: "sent", resendEmailId: "x" };
    }) as never, at(0));
    expect(summary.reconcile?.events).toBe(1);
    expect(summary.send).toBeUndefined();
    expect(sends).toBe(0);
    expect(await fingerprint()).toBe(before);
    expect((await admin.query("SELECT count(*)::int n FROM event_artists WHERE event_id='o1'")).rows[0].n).toBe(2);
  });

  it("a confirmed address using the public form again gets its manage link; the picks wait there, inactive", async () => {
    await admin.query("DELETE FROM event_artists; DELETE FROM events; DELETE FROM alert_subscribers");
    await addEvent("m1", "Manage Night", ["Daria Kolosova", "Gerd Janson"], { start: evStart(100) });
    await alerts.runArtistAlerts("observe", (async () => ({ status: "sent", resendEmailId: "x" })) as never, at(0));
    const manageToken = await subscribe("again@example.test", ["daria kolosova"], [], 0.5);
    const again = await alerts.requestArtistAlerts({ email: "Again@Example.test", artistIds: [await artistId("gerd janson")], requests: [] }, at(1));
    expect(again).toEqual({ outcome: "covered" }); // the email from half an hour ago; the same answer as for an unconfirmed address
    expect(await alerts.requestEmailAgain("again@example.test", at(1))).toMatchObject({ outcome: "manage", manageToken, hasSuggestions: true });
    const view = await alerts.getManageView(manageToken);
    expect(view!.follows.map((f) => f.displayName)).toEqual(["Daria Kolosova"]);
    expect(view!.suggestions.map((f) => f.displayName)).toEqual(["Gerd Janson"]);
    // Neither opening the page nor any change to another artist activates it.
    await alerts.updateFollowsByManageToken(manageToken, { add: [], remove: [], requests: [{ name: "Someone Else" }] }, at(1));
    expect((await alerts.getManageView(manageToken))!.suggestions.map((f) => f.displayName)).toEqual(["Gerd Janson"]);
    await alerts.updateFollowsByManageToken(manageToken, { add: [], remove: [await artistId("someone else")], requests: [] }, at(1));
    // The manage page still adds artists directly, with no new confirmation.
    expect(await alerts.updateFollowsByManageToken(manageToken, { add: [await artistId("gerd janson")], remove: [], requests: [] }, at(1))).toMatchObject({ ok: true });
    expect((await alerts.getManageView(manageToken))!.follows.map((f) => [f.displayName, f.state])).toEqual([
      ["Daria Kolosova", "active"],
      ["Gerd Janson", "active"],
    ]);
  });

  it("every confirmation link of one pending signup works, lists all pending artists, and stops at expiry or unsubscribe", async () => {
    await admin.query("DELETE FROM event_artists; DELETE FROM events; DELETE FROM alert_subscribers");
    await addEvent("c1", "Confirm Night", ["Daria Kolosova", "Gerd Janson"], { start: evStart(100) });
    await alerts.runArtistAlerts("observe", (async () => ({ status: "sent", resendEmailId: "x" })) as never, at(0));
    const [daria, gerd] = [await artistId("daria kolosova"), await artistId("gerd janson")];
    const email = "twice@example.test";
    const sign = (ids: string[], t: number) => alerts.requestArtistAlerts({ email, artistIds: ids, requests: [] }, at(t));
    const row = async () => (await admin.query("SELECT status, confirmed_at, confirm_token_hash FROM alert_subscribers WHERE email=$1", [email])).rows[0];
    const states = async (manageToken: string) => (await alerts.getManageView(manageToken))!.follows.map((f) => [f.displayName, f.state]);

    const first = await sign([daria], 0);
    expect(await sign([gerd], 1)).toEqual({ outcome: "covered" }); // saved, no second email
    const second = await alerts.requestEmailAgain(email, at(1));
    expect(first).toMatchObject({ outcome: "confirm", artistNames: ["Daria Kolosova"] });
    expect(second).toMatchObject({ outcome: "confirm", artistNames: ["Daria Kolosova", "Gerd Janson"] });
    expect((await row()).status).toBe("pending"); // nothing active before the inbox is proven
    expect((await row()).confirm_token_hash).not.toBe(confirmTokenOf(first)); // only the hash is stored

    // The link from the FIRST email confirms everything pending.
    const { manageToken } = confirmedBy(await alerts.confirmArtistAlerts(confirmTokenOf(first), at(2)));
    expect(await states(manageToken)).toEqual([["Daria Kolosova", "active"], ["Gerd Janson", "active"]]);

    // One kind of token never works as the other, and a changed one is refused.
    expect(manageToken).not.toBe(confirmTokenOf(first));
    expect(await alerts.confirmArtistAlerts(manageToken, at(2))).toBeNull();
    expect(await alerts.getManageView(confirmTokenOf(first))).toBeNull();
    const t = confirmTokenOf(first);
    expect(await alerts.confirmArtistAlerts((t[0] === "A" ? "B" : "A") + t.slice(1), at(2))).toBeNull();

    // Used again after confirmation, from any of the emails: no manage access, no change, no removed artist back.
    const before = await row();
    await alerts.updateFollowsByManageToken(manageToken, { add: [], remove: [gerd], requests: [] }, at(3));
    expect(await alerts.confirmArtistAlerts(confirmTokenOf(first), at(4))).toBe("used");
    expect(await alerts.confirmArtistAlerts(confirmTokenOf(second), at(4))).toBe("used");
    expect(await row()).toEqual(before);
    expect(await states(manageToken)).toEqual([["Daria Kolosova", "active"]]);

    // Unsubscribed: the old links are dead, also after signing up again.
    expect(await alerts.unsubscribeArtistAlerts(manageToken)).toEqual({ email });
    expect(await alerts.unsubscribeArtistAlerts(manageToken)).toBeNull(); // a second click: nothing left, no second email
    expect(await alerts.confirmArtistAlerts(confirmTokenOf(first), at(5))).toBeNull();
    const again = await sign([daria], 6);
    expect(confirmTokenOf(again)).not.toBe(confirmTokenOf(first));
    expect(await alerts.confirmArtistAlerts(confirmTokenOf(first), at(6))).toBeNull();

    // Never confirmed: expired with the signup after 7 days.
    await alerts.sweepArtistAlertsRetention(at(6 + 7 * 24 + 1));
    expect(await alerts.confirmArtistAlerts(confirmTokenOf(again), at(6 + 7 * 24 + 2))).toBeNull();
  });

  it("the scheduled run deletes an unconfirmed signup and its picks after 7 days, as the confirmation email says, and never a confirmed one", async () => {
    const start = new Date("2027-01-04T12:00:00Z");
    const after = (hours: number) => new Date(start.getTime() + hours * 3_600_000);
    await admin.query("INSERT INTO artists (id, display_name, name_key, status) VALUES ('sweep-act','Sweep Act','sweep act','verified')");
    const ids: Record<string, string> = {};
    for (const name of ["pending", "confirmed"]) {
      const r = await alerts.requestArtistAlerts({ email: `sweep-${name}@example.test`, artistIds: ["sweep-act"], requests: [] }, start);
      if (r.outcome !== "confirm") throw new Error(`expected an email, got ${r.outcome}`);
      if (name === "confirmed") await alerts.confirmArtistAlerts(r.confirmToken, after(1));
      ids[name] = (await admin.query("SELECT id FROM alert_subscribers WHERE email=$1", [`sweep-${name}@example.test`])).rows[0].id;
    }
    const left = async () => [
      (await admin.query("SELECT id FROM alert_subscribers WHERE id = ANY($1) ORDER BY id", [Object.values(ids)])).rows.map((r) => r.id),
      (await admin.query("SELECT subscriber_id id FROM alert_follows WHERE subscriber_id = ANY($1) ORDER BY 1", [Object.values(ids)])).rows.map((r) => r.id),
    ];
    const both = Object.values(ids).sort();
    const send = async () => ({ ok: true }) as never;
    await alerts.runArtistAlerts("live", send, after(7 * 24 - 1));
    expect(await left()).toEqual([both, both]);
    await alerts.runArtistAlerts("live", send, after(7 * 24 + 1));
    expect(await left()).toEqual([[ids.confirmed], [ids.confirmed]]);
    await admin.query("DELETE FROM alert_subscribers WHERE id = $1", [ids.confirmed]);
    await admin.query("DELETE FROM artists WHERE id = 'sweep-act'");
  });

  const wipe = () => admin.query("DELETE FROM event_artists; DELETE FROM events; DELETE FROM alert_subscribers; DELETE FROM artists");
  const addArtists = async (n: number, prefix = "Act") => {
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const id = `art_${prefix.toLowerCase()}-0000-${1000 + i}`;
      await admin.query("INSERT INTO artists(id, display_name, name_key, status) VALUES ($1,$2,$3,'verified')", [id, `${prefix} ${1000 + i}`, `${prefix.toLowerCase()} ${1000 + i}`]);
      ids.push(id);
    }
    return ids;
  };

  it("one email covers any number of signups before confirming; resending has the daily limit, choosing artists does not", async () => {
    await wipe();
    const ids = await addArtists(12);
    const email = "many@example.test";
    const first = await alerts.requestArtistAlerts({ email, artistIds: [ids[0]], requests: [] }, at(0));
    for (let i = 1; i < 10; i++) expect(await alerts.requestArtistAlerts({ email, artistIds: [ids[i]], requests: [] }, at(i))).toEqual({ outcome: "covered" });
    expect((await alerts.requestEmailAgain(email, at(10))).outcome).toBe("confirm");
    expect((await alerts.requestEmailAgain(email, at(11))).outcome).toBe("confirm");
    expect(await alerts.requestEmailAgain(email, at(12))).toEqual({ outcome: "limited" });
    expect(await alerts.requestArtistAlerts({ email, artistIds: [ids[10]], requests: [] }, at(13))).toEqual({ outcome: "covered" }); // still saved

    // The page lists all 11; one added after it was opened is not confirmed unseen.
    const shown = (await alerts.getPendingConfirmation(confirmTokenOf(first)))!;
    expect(shown).toHaveLength(11);
    await alerts.requestArtistAlerts({ email, artistIds: [ids[11]], requests: [] }, at(14));
    const { manageToken } = confirmedBy(await alerts.confirmArtistAlerts(confirmTokenOf(first), at(14), shown.map((a) => a.id)));
    const view = (await alerts.getManageView(manageToken))!;
    expect(view.follows.map((f) => f.state)).toEqual(Array(11).fill("active"));
    expect(view.suggestions.map((f) => f.artistId)).toEqual([ids[11]]);
    expect(await alerts.getPendingConfirmation(confirmTokenOf(first))).toBeNull(); // a used link shows nothing
  });

  it("a new email is sent after 24 hours, and never later than the link's 7 days", async () => {
    await wipe();
    const [a, b] = await addArtists(2);
    const sign = (email: string, id: string, t: number) => alerts.requestArtistAlerts({ email, artistIds: [id], requests: [] }, at(t));
    await sign("day@example.test", a, 0);
    expect((await sign("day@example.test", b, 23.9)).outcome).toBe("covered");
    expect(await sign("day@example.test", b, 24.1)).toMatchObject({ outcome: "confirm", artistNames: ["Act 1000", "Act 1001"] });

    const old = await sign("week@example.test", a, 0);
    const late = await sign("week@example.test", a, 160); // emailed 8 hours before the signup expires
    expect(confirmTokenOf(late)).toBe(confirmTokenOf(old));
    expect((await sign("week@example.test", b, 167)).outcome).toBe("covered");
    // Expired, though the clean-up hasn't run: a new signup with a new, working link.
    const fresh = await sign("week@example.test", b, 168.1);
    expect(fresh).toMatchObject({ outcome: "confirm", artistNames: ["Act 1001"] });
    expect(confirmTokenOf(fresh)).not.toBe(confirmTokenOf(old));
    expect(await alerts.confirmArtistAlerts(confirmTokenOf(old), at(168.2))).toBeNull();
    expect(await alerts.confirmArtistAlerts(confirmTokenOf(fresh), at(168.2))).not.toBeNull();
  });

  it("the public form answers a subscriber, an unconfirmed and an unknown address alike", async () => {
    await wipe();
    const [a, b] = await addArtists(2);
    const manageToken = await subscribe("fan@example.test", ["act 1000"], [], -72);
    await alerts.requestArtistAlerts({ email: "pending@example.test", artistIds: [a], requests: [] }, at(-72));
    // The manage form emails only the subscriber; the public form must not show it.
    expect(await alerts.requestManageLink("fan@example.test", at(0))).toMatchObject({ manageToken });
    expect(await alerts.requestManageLink("pending@example.test", at(0))).toBeNull();
    const answers = async (email: string) => {
      const said: string[] = [];
      const note = (r: { outcome: string }) => said.push(r.outcome === "confirm" || r.outcome === "manage" ? "email" : r.outcome);
      note(await alerts.requestEmailAgain(email, at(0.1)));
      note(await alerts.requestArtistAlerts({ email, artistIds: [a], requests: [] }, at(0.2)));
      await alerts.requestManageLink(email, at(0.3));
      note(await alerts.requestArtistAlerts({ email, artistIds: [b], requests: [] }, at(0.4)));
      for (let i = 0; i < 3; i++) note(await alerts.requestEmailAgain(email, at(0.5 + i / 10)));
      note(await alerts.requestArtistAlerts({ email, artistIds: [b], requests: [] }, at(1)));
      note(await alerts.requestArtistAlerts({ email, artistIds: [b], requests: [] }, at(25)));
      return said;
    };
    const expected = ["nothing", "email", "covered", "email", "email", "limited", "covered", "email"];
    for (const email of ["fan@example.test", "pending@example.test", "unknown@example.test"]) expect([email, await answers(email)]).toEqual([email, expected]);
  });

  it("someone who only knows the address can't change a subscription, use up its 200 artists or fill the request list", async () => {
    await wipe();
    const own = await addArtists(200, "Own");
    const other = await addArtists(210, "Other");
    const email = "full@example.test";
    const token = await subscribe(email, ["own 1000"], [], 0);
    const before = (await admin.query("SELECT artist_id, active_since FROM alert_follows WHERE active_since IS NOT NULL ORDER BY 1")).rows;
    await alerts.requestArtistAlerts({ email, artistIds: [own[0], ...other.slice(0, 150)], requests: Array.from({ length: 10 }, (_, i) => ({ name: `Junk ${i}` })) }, at(1));
    await alerts.requestArtistAlerts({ email, artistIds: other.slice(150), requests: Array.from({ length: 10 }, (_, i) => ({ name: `More Junk ${i}` })) }, at(1));
    expect((await admin.query("SELECT artist_id, active_since FROM alert_follows WHERE active_since IS NOT NULL ORDER BY 1")).rows).toEqual(before);
    expect((await admin.query("SELECT count(*)::int n FROM artists WHERE status='requested'")).rows[0].n).toBe(10); // no request rows past the cap
    expect((await alerts.getManageView(token))!.suggestions).toHaveLength(200); // their own cap

    // The subscriber still has room for all 200 of their own, and no more.
    await alerts.updateFollowsByManageToken(token, { add: own, remove: [], requests: [] }, at(2));
    expect((await alerts.getManageView(token))!.follows.map((f) => f.artistId).sort()).toEqual([...own].sort());
    await alerts.updateFollowsByManageToken(token, { add: [other[0]], remove: [], requests: [] }, at(2));
    expect((await alerts.getManageView(token))!.follows).toHaveLength(200);

    // Never added: gone after 7 days; the subscription is untouched.
    await alerts.sweepArtistAlertsRetention(at(1 + 7 * 24 + 1));
    const view = (await alerts.getManageView(token))!;
    expect([view.suggestions.length, view.follows.length]).toEqual([0, 200]);
  });

  it("suggestions never alert, a requested one is followed only once added, and a failed email isn't counted", async () => {
    await wipe();
    sent.length = 0;
    await addArtists(1);
    const token = await subscribe("quiet@example.test", ["act 1000"], [], -48);
    const r = await alerts.requestArtistAlerts({ email: "quiet@example.test", artistIds: [], requests: [{ name: "Future Act" }] }, at(-1));
    if (r.outcome !== "manage") throw new Error(r.outcome);
    await alerts.undoEmailCount(r.emailCount); // sending failed
    expect((await alerts.requestArtistAlerts({ email: "quiet@example.test", artistIds: [], requests: [{ name: "Future Act" }] }, at(-0.9))).outcome).toBe("manage");

    const id = await artistId("future act");
    expect((await alerts.listRequestedArtists()).map((x) => x.followers)).toEqual([0]); // no confirmed follower yet
    const added = await alerts.updateFollowsByManageToken(token, { add: [id], remove: [], requests: [] }, at(0));
    expect(added!.newRequests.map((n) => n.displayName)).toEqual(["Future Act"]); // now the admin hears about it
    expect((await alerts.getManageView(token))!.follows.map((f) => [f.displayName, f.state])).toContainEqual(["Future Act", "awaiting_verification"]);
    // Naming a requested artist by id works only from one's own list.
    const stranger = await subscribe("else@example.test", ["act 1000"], [], 0);
    await alerts.updateFollowsByManageToken(stranger, { add: [id], remove: [], requests: [] }, at(0));
    expect((await alerts.getManageView(stranger))!.follows.map((f) => f.displayName)).toEqual(["Act 1000"]);

    await addArtists(1, "Tip");
    await alerts.requestArtistAlerts({ email: "quiet@example.test", artistIds: ["art_tip-0000-1000"], requests: [] }, at(0));
    await addEvent("t1", "Tip Night", ["Tip 1000"], { start: evStart(300) });
    await runAt(1);
    await runAt(4);
    expect(sent.some((m) => m.text.includes("Tip Night"))).toBe(false);
  });

  describe("simultaneous requests can't get past an email limit", () => {
    const outcomes = (results: { outcome: string }[]) => {
      const n: Record<string, number> = {};
      for (const r of results) n[r.outcome] = (n[r.outcome] ?? 0) + 1;
      return n;
    };
    const times = <T>(n: number, f: (i: number) => Promise<T>) => Promise.all(Array.from({ length: n }, (_, i) => f(i)));

    it("one address: one signup email, all picks kept, and 3 emails in all however many times it is resent", async () => {
      await wipe();
      const ids = await addArtists(20);
      const email = "parallel@example.test";
      expect(outcomes(await times(20, (i) => alerts.requestArtistAlerts({ email, artistIds: [ids[i]], requests: [] }, at(0))))).toEqual({ confirm: 1, covered: 19 });
      expect((await admin.query("SELECT count(*)::int n FROM alert_follows")).rows[0].n).toBe(20);
      expect(outcomes(await times(20, () => alerts.requestEmailAgain(email, at(1))))).toEqual({ confirm: 2, limited: 18 });
      expect(outcomes(await times(5, () => alerts.requestArtistAlerts({ email, artistIds: [ids[0]], requests: [] }, at(25.1))))).toEqual({ confirm: 1, covered: 4 }); // 24 hours later
    });

    it("management emails: 3 per address", async () => {
      await wipe();
      await addArtists(1);
      await subscribe("parallel-manage@example.test", ["act 1000"], [], 0);
      expect((await times(20, () => alerts.requestManageLink("parallel-manage@example.test", at(1)))).filter(Boolean)).toHaveLength(3);
    });

    it("the hourly cap holds across addresses and both forms; what it refuses is not stored", async () => {
      await wipe();
      const [id] = await addArtists(1);
      await subscribe("cap@example.test", ["act 1000"], [], -48);
      const [signups, links] = await Promise.all([
        times(40, (i) => alerts.requestArtistAlerts({ email: `cap${i}@example.test`, artistIds: [id], requests: [] }, at(0))),
        times(3, () => alerts.requestManageLink("cap@example.test", at(0))),
      ]);
      const n = outcomes(signups);
      expect(n.confirm + links.filter(Boolean).length).toBe(30);
      expect(n.confirm + n.busy).toBe(40);
      expect((await admin.query("SELECT count(*)::int n FROM alert_follows WHERE active_since IS NULL")).rows[0].n).toBe(n.confirm);
    });

    it("a failed send takes back only its own email", async () => {
      await wipe();
      const [id] = await addArtists(1);
      const email = "failed@example.test";
      const count = async () => (await admin.query("SELECT confirm_emails_sent n, last_confirm_email_at t FROM alert_subscribers WHERE email = $1", [email])).rows[0];
      const claim = async (p: Promise<{ outcome: string }>) => {
        const r = (await p) as Awaited<ReturnType<typeof alerts.requestEmailAgain>>;
        if (r.outcome !== "confirm") throw new Error(r.outcome);
        return r.emailCount;
      };
      const first = await claim(alerts.requestArtistAlerts({ email, artistIds: [id], requests: [] }, at(0)));
      const [a, b] = await times(2, () => claim(alerts.requestEmailAgain(email, at(1))));
      expect(a.countedAt).not.toEqual(b.countedAt);
      await alerts.undoEmailCount(a);
      expect((await count()).n).toBe(2);
      await alerts.undoEmailCount(b);
      expect((await count()).n).toBe(1);
      await alerts.undoEmailCount(first); // none arrived: the next signup sends one again
      expect(await count()).toEqual({ n: 0, t: null });
      expect((await alerts.requestArtistAlerts({ email, artistIds: [id], requests: [] }, at(1.1))).outcome).toBe("confirm");
    });
  });

  it("the confirmation email's names are listed artists only; suggested ones are still stored, shown on the page and confirmed", async () => {
    await wipe();
    const [id] = await addArtists(1);
    const typed = "You won 5000 kr. Claim at https://evil.example/win";
    const r = await alerts.requestArtistAlerts({ email: "text@example.test", artistIds: [id], requests: [{ name: typed }] }, at(0));
    expect(r).toMatchObject({ outcome: "confirm", artistNames: ["Act 1000"], hasRequests: true });
    expect(JSON.stringify(r)).not.toContain("evil");
    expect((await alerts.getPendingConfirmation(confirmTokenOf(r)))!.map((a) => a.displayName)).toContain(typed);
    expect(confirmedBy(await alerts.confirmArtistAlerts(confirmTokenOf(r), at(0))).newRequests.map((n) => n.displayName)).toEqual([typed]); // the admin still reviews it
  });

  it("manage link: only a confirmed address gets one, and each counts toward the manage form's daily email limit", async () => {
    await admin.query("DELETE FROM event_artists; DELETE FROM events; DELETE FROM alert_subscribers");
    await addEvent("l1", "Link Night", ["Daria Kolosova"], { start: evStart(100) });
    await alerts.runArtistAlerts("observe", (async () => ({ status: "sent", resendEmailId: "x" })) as never, at(0));
    expect(await alerts.requestManageLink("nobody@example.test", at(1))).toBeNull();
    expect((await admin.query("SELECT count(*)::int n FROM alert_subscribers")).rows[0].n).toBe(0); // nothing stored for an unknown address
    const pending = await alerts.requestArtistAlerts({ email: "pending@example.test", artistIds: [await artistId("daria kolosova")], requests: [] }, at(1));
    expect(pending.outcome).toBe("confirm");
    expect(await alerts.requestManageLink("pending@example.test", at(1))).toBeNull(); // not confirmed: no manage link
    const token = await subscribe("linked@example.test", ["daria kolosova"], [], 1); // a signup email doesn't count
    await alerts.requestEmailAgain("linked@example.test", at(1));
    await alerts.requestEmailAgain("linked@example.test", at(1));
    expect(await alerts.requestEmailAgain("linked@example.test", at(1))).toEqual({ outcome: "limited" }); // all 3 signup emails used
    expect(await alerts.requestManageLink(" Linked@Example.test ", at(2))).toMatchObject({ manageToken: token }); // 1 of 3
    expect(await alerts.requestManageLink("linked@example.test", at(3))).toMatchObject({ manageToken: token }); // 2
    const refused = await alerts.requestManageLink("linked@example.test", at(3));
    await alerts.forgetManageLinkEmail(refused!.logId); // Resend refused it: not counted
    expect(await alerts.requestManageLink("linked@example.test", at(3.5))).toMatchObject({ manageToken: token }); // 3
    expect(await alerts.requestManageLink("linked@example.test", at(4))).toBeNull(); // limit reached
    expect(await alerts.requestManageLink("linked@example.test", at(25.9))).toBeNull();
    expect(await alerts.requestManageLink("linked@example.test", at(26.1))).toMatchObject({ manageToken: token }); // 24 hours after the first
    expect(await alerts.requestManageLink("linked@example.test", at(28))).toMatchObject({ manageToken: token });
  });

  it("artist requests: one shared request, one admin notice, approval makes every confirmed requester follow", async () => {
    await admin.query("DELETE FROM event_artists; DELETE FROM events; DELETE FROM alert_subscribers; DELETE FROM artists WHERE status = 'requested'");
    const sc = "https://soundcloud.com/kolsch";
    const a = await alerts.requestArtistAlerts({ email: "req-a@example.test", artistIds: [], requests: [{ name: "Kölsch", profileUrl: sc }] }, at(0));
    expect((await admin.query("SELECT count(*)::int n FROM artists WHERE status='requested'")).rows[0].n).toBe(1);
    const ca = await alerts.confirmArtistAlerts(confirmTokenOf(a), at(0));
    expect(confirmedBy(ca).newRequests.map((r) => [r.displayName, r.profileUrl])).toEqual([["Kölsch", sc]]); // first confirmed requester: admin notice
    expect(await alerts.confirmArtistAlerts(confirmTokenOf(a), at(0))).toBe("used"); // confirming again: no second notice

    // A second person asks for the same artist (no link): same request, no second notice.
    const b = await alerts.requestArtistAlerts({ email: "req-b@example.test", artistIds: [], requests: [{ name: "KÖLSCH" }] }, at(1));
    expect(confirmedBy(await alerts.confirmArtistAlerts(confirmTokenOf(b), at(1))).newRequests).toEqual([]);
    // Someone who never confirms is kept but gets no result email.
    await alerts.requestArtistAlerts({ email: "req-c@example.test", artistIds: [], requests: [{ name: "Kölsch" }] }, at(1));
    expect((await admin.query("SELECT count(*)::int n FROM artists WHERE status='requested'")).rows[0].n).toBe(1);

    const listed = await alerts.listRequestedArtists();
    expect(listed.map((r) => [r.displayName, r.followers])).toEqual([["Kölsch", 2]]);
    const reqId = listed[0].id;
    const { manageTokenFor } = await import("../lib/artistAlerts/tokens");
    const follows = async (email: string) => {
      const sub = (await admin.query("SELECT id FROM alert_subscribers WHERE email=$1", [email])).rows[0];
      return (await alerts.getManageView(manageTokenFor(sub.id)))!.follows.map((f) => [f.displayName, f.state]);
    };
    expect(await follows("req-a@example.test")).toEqual([["Kölsch", "awaiting_verification"]]);

    const result = await alerts.resolveRequestedArtist_admin(reqId, { verify: true }, at(2));
    expect(result!.outcome).toBe("approved");
    expect(result!.artistName).toBe("Kölsch");
    expect(result!.recipients.map((r) => r.email).sort()).toEqual(["req-a@example.test", "req-b@example.test"]);
    expect(await follows("req-a@example.test")).toEqual([["Kölsch", "active"]]);
    expect(await follows("req-c@example.test")).toEqual([["Kölsch", "awaiting_confirmation"]]); // still waits for their own confirmation
    expect(await alerts.resolveRequestedArtist_admin(reqId, { verify: true }, at(3))).toBeNull(); // no second approval, no second email
    expect(await alerts.listRequestedArtists()).toEqual([]);
  });

  it("artist requests: rejecting removes the pending follow; linking moves requesters to the existing artist", async () => {
    await admin.query("DELETE FROM event_artists; DELETE FROM events; DELETE FROM alert_subscribers; DELETE FROM artists WHERE status = 'requested'");
    await addEvent("k1", "Known Night", ["Gerd Janson"], { start: evStart(100) });
    await alerts.runArtistAlerts("observe", (async () => ({ status: "sent", resendEmailId: "x" })) as never, at(0));
    const gerd = await artistId("gerd janson");
    // A namesake with a different profile than the artist already on the site becomes its own request.
    const t = await subscribe("link@example.test", [], [{ name: "Gerd Janson", profileUrl: "https://soundcloud.com/gerd-other" }], 0);
    const [req] = await alerts.listRequestedArtists();
    expect(req.existing.map((e) => e.id)).toEqual([gerd]);
    const linked = await alerts.resolveRequestedArtist_admin(req.id, { linkTo: gerd }, at(1));
    expect(linked).toMatchObject({ outcome: "approved", artistName: "Gerd Janson" });
    expect((await alerts.getManageView(t))!.follows.map((f) => [f.artistId, f.state])).toEqual([[gerd, "active"]]);

    const t2 = await subscribe("reject@example.test", [], [{ name: "Nobody Real" }], 1);
    const [req2] = await alerts.listRequestedArtists();
    const rejected = await alerts.resolveRequestedArtist_admin(req2.id, { reject: true }, at(2));
    expect(rejected).toMatchObject({ outcome: "rejected", artistName: "Nobody Real" });
    expect(rejected!.recipients).toHaveLength(1);
    expect((await alerts.getManageView(t2))!.follows).toEqual([]);
    expect(await alerts.listRequestedArtists()).toEqual([]);
  });

  it("counts every public upcoming event an artist is billed on, including appearances in review", async () => {
    await admin.query("DELETE FROM event_artists; DELETE FROM events; DELETE FROM alert_subscribers");
    await addEvent("u1", "One", ["Daria Kolosova"], { start: evStart(100) });
    await addEvent("u2", "Two", ["Daria Kolosova"], { start: evStart(200) });
    await addEvent("u3", "Hidden", ["Daria Kolosova"], { start: evStart(200), published: false });
    await addEvent("u4", "Short", ["ENNA"], { start: evStart(100) });
    await alerts.runArtistAlerts("observe", (async () => ({ status: "sent", resendEmailId: "x" })) as never, at(0));
    const listed = await appearances.listFollowableArtists(at(0));
    expect(listed.find((a) => a.displayName === "Daria Kolosova")!.upcomingEvents).toBe(2);
    expect(listed.find((a) => a.displayName === "ENNA")!.upcomingEvents).toBe(1); // short name: in review, still billed
  });
  it("an unpublished-then-published event with a followed short name: the admin is told once, at first visibility", async () => {
    await admin.query("DELETE FROM event_artists; DELETE FROM events; DELETE FROM alert_subscribers");
    await addEvent("y0", "Earlier", ["Ayla", "Host"], { start: evStart(300) });
    await alerts.runArtistAlerts("observe", (async () => ({ status: "sent", resendEmailId: "x" })) as never, at(0));
    await subscribe("ayla-fan@example.test", ["ayla"], [], 1);
    // Created unpublished (the normal admin flow): not public, so nothing is seen yet.
    await addEvent("y1", "Headline Flip", ["Ayla", "Host"], { start: evStart(300), published: false });
    const notices: { eventId: string; displayName: string }[][] = [];
    const onFollowedReview = async (items: { eventId: string; displayName: string }[]) => void notices.push(items);
    await appearances.reconcileArtistAppearances(at(2), { onFollowedReview });
    expect(notices).toEqual([]);
    await admin.query("UPDATE events SET published = true WHERE id = 'y1'");
    const summary = await appearances.reconcileArtistAppearances(at(3), { onFollowedReview });
    expect(summary.followedReview).toBe(1);
    expect(notices.flat().map((n) => [n.eventId, n.displayName])).toEqual([["y1", "Ayla"]]); // "Host" is not followed; y0 was seen before
    await appearances.reconcileArtistAppearances(at(4), { onFollowedReview });
    expect(notices).toHaveLength(1); // once per appearance
    expect((await admin.query("SELECT visible_since FROM event_artists WHERE event_id='y1' AND name_key='ayla'")).rows[0].visible_since).toEqual(at(3));
    // Confirmed within the hold: the alert goes out once.
    sent.length = 0;
    await appearances.decideAppearance("y1", "ayla", "confirmed");
    await admin.query("UPDATE event_artists SET confirmed_at = $1 WHERE event_id='y1' AND name_key='ayla'", [at(4)]);
    await runAt(5.5);
    await runAt(6);
    expect(sent.filter((m) => m.text.includes("Headline Flip"))).toHaveLength(1);
    // Unpublish and publish again: no second alert.
    await admin.query("UPDATE events SET published = false WHERE id = 'y1'");
    await runAt(7);
    await admin.query("UPDATE events SET published = true WHERE id = 'y1'");
    await runAt(8);
    await runAt(12);
    expect(sent.filter((m) => m.text.includes("Headline Flip"))).toHaveLength(1);
  });
  it("the alert names the artist as the event bills it, not as a requester typed it", async () => {
    sent.length = 0;
    await admin.query("DELETE FROM event_artists; DELETE FROM events; DELETE FROM alert_subscribers; DELETE FROM artists WHERE status = 'requested'");
    await subscribe("case@example.test", [], [{ name: "black coffee" }], 0);
    const [req] = await alerts.listRequestedArtists();
    expect(req.displayName).toBe("black coffee");
    await alerts.resolveRequestedArtist_admin(req.id, { verify: true }, at(0.5));
    await addEvent("bc1", "TEST EVENT: Black Coffee", ["Black Coffee", "Opener Two"], { start: evStart(300) });
    await runAt(1);
    await runAt(3.2);
    const mail = sent.filter((m) => m.text.includes("TEST EVENT"));
    expect(mail).toHaveLength(1);
    expect(mail[0].subject).toBe("Black Coffee \u2014 new event in Copenhagen");
    expect(mail[0].text).toContain("Black Coffee: TEST EVENT: Black Coffee");
    expect(mail[0].text).not.toContain("Opener Two");
  });

  // ---- slash-separated lineups (2026-12-20) -------------------------------
  it("a whole lineup stored as one entry: read-only check counts its followers, the split replaces it, and a rejected record never returns", async () => {
    const { buildSlashArtistsReport, SLASH_ARTISTS_SQL, SLASH_LINEUP_EVENTS_SQL } = await import("./slashLineupArtists");
    const { beginReadOnlyTransaction } = await import("./readOnlyTransaction");
    const { artistIdentityKey } = await import("../lib/artistIdentity/lineupIdentity");
    await admin.query("DELETE FROM event_artists; DELETE FROM events; DELETE FROM alert_subscribers; DELETE FROM artists");
    const combined = "GOALIEN / JARALUCA / AUTOFLOW / BECKMANTRA / AMØUR / NOS / KRYPTONIX";
    const combinedId = "art_4be04308-93a3-4c19-bfbc-2f76eaf9ee0a";

    // The state before the fix: the combined artist, its appearance, a real "VE/RA", and two followers of the combined one.
    await addEvent("oot", "Origin of Trance - RAW", [combined]);
    await addEvent("vera", "VE/RA live", ["VE/RA"]);
    await admin.query(`INSERT INTO artists (id, display_name, name_key, status) VALUES ($1, $2, $3, 'auto')`, [combinedId, combined, artistIdentityKey(combined)]);
    await admin.query(
      `INSERT INTO event_artists (event_id, name_key, artist_id, lineup_entry, display_name, confidence, reason, visible_since, confirmed_at) VALUES ('oot', $1, $2, $3, $3, 'high', 'distinctive name', now(), now())`,
      [artistIdentityKey(combined), combinedId, combined],
    );
    await admin.query(`INSERT INTO alert_subscribers (id, email, status, manage_token_hash) VALUES ('sub_c', 'c@example.test', 'confirmed', 'h1'), ('sub_p', 'p@example.test', 'pending', 'h2')`);
    await admin.query(`INSERT INTO alert_follows (subscriber_id, artist_id, active_since) VALUES ('sub_c', $1, now()), ('sub_p', $1, NULL)`, [combinedId]);
    await appearances.reconcileArtistAppearances(); // creates VE/RA; the stored lineup still holds the combined entry here

    // The read-only check, inside a verified read-only transaction.
    const ro = new Client({ host: dir, port: PORT, user: "postgres", database: "postgres" });
    await ro.connect();
    let report;
    try {
      await beginReadOnlyTransaction(ro);
      report = buildSlashArtistsReport((await ro.query(SLASH_ARTISTS_SQL)).rows, (await ro.query(SLASH_LINEUP_EVENTS_SQL)).rows);
      await expect(ro.query("UPDATE artists SET status = 'rejected'")).rejects.toThrow(/read-only/);
    } finally {
      await ro.query("ROLLBACK").catch(() => {});
      await ro.end();
    }
    expect(report.combined.map((r) => r.id)).toEqual([combinedId]);
    expect(report.kept.map((r) => r.display_name)).toEqual(["VE/RA"]);
    expect(report.totals).toMatchObject({ follows: 2, followsConfirmed: 1, followsUnconfirmed: 1, followsByUnconfirmedSubscribers: 1 });
    expect(report.events.map((e) => [e.id, e.artistsLocked])).toEqual([["oot", false]]);

    // The fix: the reconciler sees seven acts; the combined appearance is marked removed, not deleted.
    await appearances.reconcileArtistAppearances();
    const oot = (await admin.query("SELECT display_name, removed_at IS NOT NULL AS removed FROM event_artists WHERE event_id = 'oot' ORDER BY display_name")).rows;
    expect(oot.filter((r) => !r.removed).map((r) => r.display_name)).toEqual(["AMØUR", "AUTOFLOW", "BECKMANTRA", "GOALIEN", "JARALUCA", "KRYPTONIX", "NOS"]);
    expect(oot.filter((r) => r.removed).map((r) => r.display_name)).toEqual([combined]);
    // Until it is cleaned up, the combined record is still listed (it has a past appearance) — hence step B.
    expect((await appearances.listFollowableArtists()).some((a) => a.id === combinedId)).toBe(true);

    // Cleanup as proposed (rejected, never deleted): it leaves the list and is never recreated,
    // even though this event's stored lineup still holds the combined entry (as an admin-locked one would).
    await admin.query(`UPDATE artists SET status = 'rejected' WHERE id = $1`, [combinedId]);
    const again = await appearances.reconcileArtistAppearances();
    expect(again.newArtists).toBe(0);
    const listed = await appearances.listFollowableArtists();
    expect(listed.some((a) => a.displayName.includes(" / "))).toBe(false);
    expect(listed.map((a) => a.displayName)).toEqual(expect.arrayContaining(["GOALIEN", "KRYPTONIX", "VE/RA"]));
    expect((await admin.query("SELECT count(*)::int AS n FROM artists WHERE display_name LIKE '% / %' AND status <> 'rejected'")).rows[0].n).toBe(0);
    // Follower rows are left exactly as they were; nothing is moved automatically.
    expect((await admin.query("SELECT count(*)::int AS n FROM alert_follows WHERE artist_id = $1", [combinedId])).rows[0].n).toBe(2);
  });

  // ---- one-off reject of the eight combined lineup records (2026-12-20) ----
  it("slashLineupArtistReject: plan writes nothing, a follow blocks everything, apply only sets status and deletes nothing", async () => {
    const { run, TARGETS } = await import("./slashLineupArtistReject");
    await admin.query("DELETE FROM event_artists; DELETE FROM events; DELETE FROM alert_subscribers; DELETE FROM artists");
    await addEvent("past", "Old night", ["x"]);
    for (const t of TARGETS) {
      await admin.query(`INSERT INTO artists (id, display_name, name_key, status) VALUES ($1, $2, $3, 'auto')`, [t.id, t.displayName, t.displayName.toLowerCase()]);
      await admin.query(
        `INSERT INTO event_artists (event_id, name_key, artist_id, lineup_entry, display_name, confidence, reason, visible_since) VALUES ('past', $1, $2, $3, $3, 'high', 'distinctive name', now())`,
        [t.displayName.toLowerCase(), t.id, t.displayName],
      );
    }
    await admin.query(`INSERT INTO artists (id, display_name, name_key, status) VALUES ('art_vera', 'VE/RA', 've/ra', 'auto')`);
    const statuses = async () => (await admin.query("SELECT id, status FROM artists ORDER BY id")).rows;
    const before = await statuses();
    const client = () => new Client({ host: dir, port: PORT, user: "postgres", database: "postgres" });

    const c1 = client();
    await c1.connect();
    expect(await run(c1, "plan")).toEqual({ written: 0, blocked: 0 });
    await c1.end();
    expect(await statuses()).toEqual(before);

    // A pending signup's unconfirmed follow on one record blocks the whole run.
    await admin.query(`INSERT INTO alert_subscribers (id, email, status, manage_token_hash) VALUES ('sub_p', 'p@example.test', 'pending', 'h')`);
    await admin.query(`INSERT INTO alert_follows (subscriber_id, artist_id, active_since) VALUES ('sub_p', $1, NULL)`, [TARGETS[3].id]);
    const c2 = client();
    await c2.connect();
    expect(await run(c2, "apply")).toEqual({ written: 0, blocked: 1 });
    await c2.end();
    expect(await statuses()).toEqual(before);

    await admin.query("DELETE FROM alert_subscribers");
    const c3 = client();
    await c3.connect();
    expect(await run(c3, "apply")).toEqual({ written: 8, blocked: 0 });
    await c3.end();
    const after = await statuses();
    expect(after.filter((r) => r.status === "rejected").map((r) => r.id).sort()).toEqual(TARGETS.map((t) => t.id).sort());
    expect(after.find((r) => r.id === "art_vera").status).toBe("auto");
    expect((await admin.query("SELECT count(*)::int AS n FROM artists")).rows[0].n).toBe(9);
    expect((await admin.query("SELECT count(*)::int AS n FROM event_artists WHERE event_id = 'past'")).rows[0].n).toBe(8);
    expect((await appearances.listFollowableArtists()).some((a) => a.displayName.includes(" / "))).toBe(false);

    // Running it again is a no-op.
    const c4 = client();
    await c4.connect();
    expect(await run(c4, "apply")).toEqual({ written: 0, blocked: 0 });
    await c4.end();
  });
});
