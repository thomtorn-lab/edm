import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createOTP } from "@better-auth/utils/otp";
import { base32 } from "@better-auth/utils/base32";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The admin login against a REAL, disposable PostgreSQL built from this
 * repository's migrations, through the actual route handlers (same harness as
 * youtubeDataRetention.integration.test.ts). Skipped locally without server
 * binaries or as root; required in CI.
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
const ORIGIN = "https://admin.test";
const EMAIL = "owner@example.com";
const PASSWORD = "correct horse battery";
const BASIC = `Basic ${Buffer.from("outer:gate").toString("base64")}`;

let dir = "";
let db: Client;
let auth: typeof import("@/app/api/admin/auth/[...all]/route");
let setup: typeof import("@/app/api/admin/setup/route");
let guard: typeof import("./guard");

function run(cmd: string, args: string[]) {
  const r = spawnSync(path.join(PG_BIN!, cmd), args, { encoding: "utf-8" });
  if (r.status !== 0) throw new Error(`${cmd} failed: ${r.stderr || r.stdout}`);
}

/** A browser: keeps cookies, sends Origin. */
class Browser {
  cookies = new Map<string, string>();
  constructor(private ip = "203.0.113.1") {}
  request(url: string, body: unknown, over: Record<string, string> = {}, method = "POST") {
    return new Request(ORIGIN + url, {
      method,
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        "x-forwarded-for": this.ip,
        cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "),
        ...over,
      },
      ...(method === "GET" ? {} : { body: JSON.stringify(body) }),
    });
  }
  async auth(p: string, body: unknown = {}, over: Record<string, string> = {}) {
    const res = await auth.POST(this.request(`/api/admin/auth${p}`, body, over));
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(";").map((s) => s.trim());
      const i = pair.indexOf("=");
      if (attrs.some((a) => /^max-age=0$/i.test(a))) this.cookies.delete(pair.slice(0, i));
      else this.cookies.set(pair.slice(0, i), pair.slice(i + 1));
    }
    return res;
  }
  state() {
    return guard.adminSessionState(this.request("/x", null, {}, "GET").headers);
  }
  denied(over: Record<string, string> = {}, method = "POST") {
    return guard.adminDenied(this.request("/api/admin/venues", {}, over, method));
  }
}

/** The code shown now, or `ahead` steps from now: the next one is accepted early, and a code works only once. */
const totp = (uri: string, ahead = 0) =>
  createOTP(new TextDecoder().decode(base32.decode(new URL(uri).searchParams.get("secret")!)), { digits: 6, period: 30 }).hotp(Math.floor(Date.now() / 30_000) + ahead);
const createAccount = (body: unknown = { email: EMAIL, password: PASSWORD }, over: Record<string, string> = {}) =>
  setup.POST(new Browser().request("/api/admin/setup", body, { authorization: BASIC, ...over }));

/** Account with two-factor on; returns the authenticator URI and backup codes. */
async function enrolled() {
  expect((await createAccount()).status).toBe(200);
  const b = new Browser("203.0.113.50");
  expect((await b.auth("/sign-in/email", { email: EMAIL, password: PASSWORD })).status).toBe(200);
  const { totpURI, backupCodes } = (await (await b.auth("/two-factor/enable", { password: PASSWORD })).json()) as { totpURI: string; backupCodes: string[] };
  expect((await b.auth("/two-factor/verify-totp", { code: await totp(totpURI) })).status).toBe(200);
  await db.query("DELETE FROM admin_auth.rate_limit");
  return { totpURI, backupCodes, browser: b };
}
async function atSecondStep(ip?: string) {
  const b = new Browser(ip);
  const res = await b.auth("/sign-in/email", { email: EMAIL, password: PASSWORD });
  expect(await res.json()).toMatchObject({ twoFactorRedirect: true });
  return b;
}

describe("disposable PostgreSQL availability (admin login)", () => {
  it.runIf(process.env.CI === "true")("is available in CI", () => {
    expect(CAN_RUN).toBe(true);
  });
});

describe.runIf(CAN_RUN)("admin login against a real PostgreSQL", () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "admin-auth-"));
    run("initdb", ["-D", path.join(dir, "data"), "-U", "postgres", "-A", "trust", "--no-sync"]);
    run("pg_ctl", ["-D", path.join(dir, "data"), "-w", "-o", `-p ${PORT} -k ${dir} -c listen_addresses=''`, "-l", path.join(dir, "log"), "start"]);
    db = new Client({ host: dir, port: PORT, user: "postgres", database: "postgres" });
    await db.connect();
    const migrations = path.join(__dirname, "../../db/migrations");
    for (const f of readdirSync(migrations).filter((n) => n.endsWith(".sql")).sort()) {
      for (const s of readFileSync(path.join(migrations, f), "utf8").split("--> statement-breakpoint")) if (s.trim()) await db.query(s);
    }
    process.env.DATABASE_URL = `postgres://postgres@localhost:${PORT}/postgres?host=${encodeURIComponent(dir)}`;
    vi.stubEnv("BETTER_AUTH_URL", ORIGIN);
    vi.stubEnv("BETTER_AUTH_SECRET", "test-only-secret-test-only-secret-123456");
    vi.stubEnv("ADMIN_USERNAME", "outer");
    vi.stubEnv("ADMIN_PASSWORD", "gate");
    vi.resetModules();
    auth = await import("@/app/api/admin/auth/[...all]/route");
    setup = await import("@/app/api/admin/setup/route");
    guard = await import("./guard");
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    const shared = globalThis as unknown as { pgPool?: { end(): Promise<void> } };
    await shared.pgPool?.end();
    delete shared.pgPool;
    await db?.end();
    spawnSync(path.join(PG_BIN!, "pg_ctl"), ["-D", path.join(dir, "data"), "-m", "immediate", "stop"]);
    rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await db.query('DELETE FROM admin_auth."user"; DELETE FROM admin_auth.verification; DELETE FROM admin_auth.rate_limit');
  });

  describe("setup", () => {
    it("needs the outer credentials, our own origin and a long password", async () => {
      expect((await createAccount(undefined, { authorization: "" })).status).toBe(401);
      expect((await createAccount(undefined, { origin: "https://evil.example" })).status).toBe(403);
      expect((await createAccount({ email: EMAIL, password: "short" })).status).toBe(400);
      expect((await db.query('SELECT 1 FROM admin_auth."user"')).rowCount).toBe(0);
    });

    it("creates exactly one account, also when called twice at once", async () => {
      const statuses = (await Promise.all([createAccount(), createAccount({ email: "other@example.com", password: PASSWORD })])).map((r) => r.status);
      expect(statuses.sort()).toEqual([200, 409]);
      expect((await createAccount()).status).toBe(409);
      expect((await db.query('SELECT 1 FROM admin_auth."user"')).rowCount).toBe(1);
      const { password } = (await db.query("SELECT password FROM admin_auth.account")).rows[0];
      expect(password).not.toContain(PASSWORD);
    });
  });

  describe("two-factor is enforced on the session", () => {
    it("gives a password-only session no access, before two-factor is set up", async () => {
      await createAccount();
      const b = new Browser();
      await b.auth("/sign-in/email", { email: EMAIL, password: PASSWORD });
      expect(await b.state()).toBe("password-only");
      expect((await b.denied())?.status).toBe(401);
    });

    it("gives access after enrolment, and after password + code", async () => {
      const { totpURI, browser } = await enrolled();
      expect(await browser.state()).toBe("verified");
      expect(await browser.denied()).toBeNull();
      const b = await atSecondStep();
      expect(await b.state()).toBe("none");
      expect((await b.auth("/two-factor/verify-totp", { code: await totp(totpURI, 1) })).status).toBe(200);
      expect(await b.state()).toBe("verified");
    });

    it("never upgrades a session that was opened with the password alone", async () => {
      await createAccount();
      const old = new Browser("203.0.113.9");
      await old.auth("/sign-in/email", { email: EMAIL, password: PASSWORD });
      const other = new Browser();
      await other.auth("/sign-in/email", { email: EMAIL, password: PASSWORD });
      const { totpURI } = (await (await other.auth("/two-factor/enable", { password: PASSWORD })).json()) as { totpURI: string };
      await other.auth("/two-factor/verify-totp", { code: await totp(totpURI) });
      expect(await other.state()).toBe("verified");
      expect(await old.state()).toBe("password-only");
      expect((await old.auth("/two-factor/generate-backup-codes", { password: PASSWORD })).status).toBe(401);
    });

    it("stops at once when the session is revoked, 2FA is off, or 12 hours have passed", async () => {
      const { browser } = await enrolled();
      await db.query("UPDATE admin_auth.session SET created_at = now() - interval '12 hours 1 minute', expires_at = now() + interval '1 day'");
      expect(await browser.state()).toBe("none");
      await db.query("UPDATE admin_auth.session SET created_at = now()");
      expect(await browser.state()).toBe("verified");
      await db.query('UPDATE admin_auth."user" SET two_factor_enabled = false');
      expect(await browser.state()).toBe("password-only");
      await db.query("DELETE FROM admin_auth.session");
      expect(await browser.state()).toBe("none");
    });

    it("signs out on the server", async () => {
      const { browser } = await enrolled();
      const stolen = new Map(browser.cookies);
      expect((await browser.auth("/sign-out")).status).toBe(200);
      browser.cookies = stolen;
      expect(await browser.state()).toBe("none");
    });

    it("rejects a forged or altered session cookie", async () => {
      const { browser } = await enrolled();
      for (const [k, v] of browser.cookies) browser.cookies.set(k, v.slice(0, -6) + "AAAAA%3D");
      expect(await browser.state()).toBe("none");
    });
  });

  describe("used codes", () => {
    const usedCodes = async () => (await db.query("SELECT 1 FROM admin_auth.verification WHERE id LIKE 'totp-used:%'")).rowCount;
    const sessions = async () => (await db.query("SELECT 1 FROM admin_auth.session")).rowCount;

    it("are refused at the next login, including the one from enrolment", async () => {
      const { totpURI, backupCodes } = await enrolled();
      const code = await totp(totpURI, 1);
      const first = await atSecondStep("203.0.113.31");
      expect((await first.auth("/two-factor/verify-totp", { code })).status).toBe(200);
      const before = await sessions();
      for (const used of [code, await totp(totpURI)]) {
        const b = await atSecondStep("203.0.113.32");
        const res = await b.auth("/two-factor/verify-totp", { code: used });
        expect(res.status).toBe(401);
        expect(await res.json()).toMatchObject({ code: "CODE_ALREADY_USED" });
        expect(await b.state()).toBe("none");
      }
      expect(await sessions()).toBe(before);
      const b = await atSecondStep("203.0.113.33");
      expect((await b.auth("/two-factor/verify-backup-code", { code: backupCodes[0] })).status).toBe(200);
    });

    it("let one of several simultaneous logins through", async () => {
      const { totpURI } = await enrolled();
      const browsers: Browser[] = [];
      for (let i = 0; i < 8; i++) {
        browsers.push(await atSecondStep(`203.0.113.${100 + i}`));
        await db.query("DELETE FROM admin_auth.rate_limit");
      }
      const code = await totp(totpURI, 1);
      await Promise.all(browsers.map((b) => b.auth("/two-factor/verify-totp", { code })));
      expect((await Promise.all(browsers.map((b) => b.state()))).filter((s) => s === "verified")).toHaveLength(1);
    });

    it("are recorded only once found correct, and without the code itself", async () => {
      const { totpURI } = await enrolled();
      await db.query("DELETE FROM admin_auth.verification WHERE id LIKE 'totp-used:%'");
      const code = await totp(totpURI, 1);
      const b = await atSecondStep();
      expect((await b.auth("/two-factor/verify-totp", { code: code === "000000" ? "111111" : "000000" })).status).toBe(401);
      expect(await usedCodes()).toBe(0);
      expect((await b.auth("/two-factor/verify-totp", { code })).status).toBe(200);
      expect(await usedCodes()).toBe(1);
      expect(JSON.stringify((await db.query("SELECT id, identifier, value FROM admin_auth.verification")).rows)).not.toContain(`"${code}"`);
    });

    it("do not block the same digits once the record has expired", async () => {
      const { totpURI } = await enrolled();
      const code = await totp(totpURI, 1);
      expect((await (await atSecondStep("203.0.113.41")).auth("/two-factor/verify-totp", { code })).status).toBe(200);
      await db.query("UPDATE admin_auth.verification SET expires_at = now() - interval '1 second' WHERE id LIKE 'totp-used:%'");
      expect((await (await atSecondStep("203.0.113.42")).auth("/two-factor/verify-totp", { code })).status).toBe(200);
    });
  });

  describe("trusted devices", () => {
    it("are refused by the server", async () => {
      const { totpURI, backupCodes } = await enrolled();
      const b = await atSecondStep();
      expect((await b.auth("/two-factor/verify-totp", { code: await totp(totpURI), trustDevice: true })).status).toBe(403);
      expect((await b.auth("/two-factor/verify-backup-code", { code: backupCodes[0], trustDevice: true })).status).toBe(403);
      expect(await b.state()).toBe("none");
      expect((await db.query("SELECT 1 FROM admin_auth.verification WHERE identifier LIKE 'trust-device%'")).rowCount).toBe(0);
    });
  });

  describe("backup codes", () => {
    it("are encrypted in the database and work exactly once", async () => {
      const { backupCodes } = await enrolled();
      expect(backupCodes).toHaveLength(10);
      const stored = (await db.query("SELECT backup_codes, secret FROM admin_auth.two_factor")).rows[0];
      for (const code of backupCodes) expect(stored.backup_codes).not.toContain(code);
      const first = await atSecondStep();
      expect((await first.auth("/two-factor/verify-backup-code", { code: backupCodes[0] })).status).toBe(200);
      expect(await first.state()).toBe("verified");
      const second = await atSecondStep();
      expect((await second.auth("/two-factor/verify-backup-code", { code: backupCodes[0] })).status).toBe(401);
      expect(await second.state()).toBe("none");
    });

    it("cannot be spent twice by two simultaneous logins", async () => {
      const { backupCodes } = await enrolled();
      const browsers = [await atSecondStep("203.0.113.21"), await atSecondStep("203.0.113.22")];
      await Promise.all(browsers.map((b) => b.auth("/two-factor/verify-backup-code", { code: backupCodes[1] })));
      expect((await Promise.all(browsers.map((b) => b.state()))).filter((s) => s === "verified")).toHaveLength(1);
    });

    it("are replaced, not added to, by new ones", async () => {
      const { backupCodes, browser } = await enrolled();
      expect((await browser.auth("/two-factor/generate-backup-codes", { password: "wrong password here" })).status).toBe(400);
      const fresh = (await (await browser.auth("/two-factor/generate-backup-codes", { password: PASSWORD })).json()) as { backupCodes: string[] };
      const b = await atSecondStep();
      expect((await b.auth("/two-factor/verify-backup-code", { code: backupCodes[2] })).status).toBe(401);
      expect((await b.auth("/two-factor/verify-backup-code", { code: fresh.backupCodes[0] })).status).toBe(200);
    });
  });

  describe("login attempts", () => {
    it("limits password attempts per address", async () => {
      await enrolled();
      const b = new Browser();
      const statuses: number[] = [];
      for (let i = 0; i < 7; i++) statuses.push((await b.auth("/sign-in/email", { email: EMAIL, password: "wrong password here" })).status);
      expect(statuses).toEqual([401, 401, 401, 401, 401, 429, 429]);
    });

    it("locks two-factor for the account after 10 wrong codes, whatever the address", async () => {
      const { totpURI } = await enrolled();
      for (let round = 0; round < 2; round++) {
        const b = await atSecondStep(`203.0.113.${30 + round}`);
        for (let i = 0; i < 5; i++) expect((await b.auth("/two-factor/verify-totp", { code: "abcdef" })).status).toBe(401);
      }
      const b = await atSecondStep("203.0.113.40");
      expect((await b.auth("/two-factor/verify-totp", { code: await totp(totpURI) })).status).toBe(429);
      expect(await b.state()).toBe("none");
    });
  });

  describe("CSRF and exposed endpoints", () => {
    it("refuses foreign or missing origins even with a verified session", async () => {
      const { browser } = await enrolled();
      expect((await browser.denied({ origin: "https://evil.example" }))?.status).toBe(403);
      expect((await browser.denied({ origin: "null" }))?.status).toBe(403);
      const request = browser.request("/api/admin/venues", {});
      request.headers.delete("origin");
      expect((await guard.adminDenied(request))?.status).toBe(403);
      expect((await browser.auth("/sign-out", {}, { origin: "https://evil.example" })).status).toBe(403);
      expect(await browser.state()).toBe("verified");
    });

    it("sets HttpOnly, Secure, SameSite=Lax cookies", async () => {
      await createAccount();
      const cookies = (await new Browser().auth("/sign-in/email", { email: EMAIL, password: PASSWORD })).headers.getSetCookie();
      const session = cookies.find((c) => c.includes("session_token"))!;
      expect(session).toMatch(/^__Secure-ecph-admin/);
      expect(session).toMatch(/HttpOnly/i);
      expect(session).toMatch(/Secure/);
      expect(session).toMatch(/SameSite=Lax/i);
    });

    it.each(["/sign-up/email", "/two-factor/disable", "/two-factor/get-totp-uri", "/change-email", "/change-password", "/delete-user", "/update-user", "/update-session", "/get-session", "/two-factor/send-otp", "//sign-up/email", "/sign-in/email/"])(
      "does not expose %s",
      async (p) => {
        const { browser } = await enrolled();
        expect((await browser.auth(p, { email: "x@example.com", password: PASSWORD, name: "x" })).status).toBe(404);
      },
    );
  });
});
