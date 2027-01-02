import { execFileSync, spawnSync } from "node:child_process";
import dns from "node:dns";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Encryption against a REAL, disposable PostgreSQL (same harness as
 * artistAlerts.integration.test.ts) with a certificate from a test CA.
 * *.supabase.com is resolved to this machine; nothing leaves it.
 */
const PG_BIN = existsSync("/usr/lib/postgresql")
  ? readdirSync("/usr/lib/postgresql").map((v) => path.join("/usr/lib/postgresql", v, "bin")).find((d) => existsSync(path.join(d, "initdb")))
  : undefined;
const CAN_RUN = PG_BIN !== undefined && process.getuid?.() !== 0 && spawnSync("openssl", ["version"]).status === 0;
const PORT = 40000 + Math.floor(Math.random() * 20000);
const GOOD = "test.pooler.supabase.com";

const ca = vi.hoisted(() => ({ pem: "" }));
vi.mock("./supabaseCa", () => ({
  get SUPABASE_ROOT_CA() {
    return ca.pem;
  },
}));

describe.runIf(CAN_RUN)("connections to a Supabase host", () => {
  let dir = "";
  const file = (name: string) => path.join(dir, name);
  const pem = (name: string) => readFileSync(file(name), "utf-8");
  const openssl = (...args: string[]) => execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
  const pgCtl = (...args: string[]) => execFileSync(path.join(PG_BIN!, "pg_ctl"), ["-D", file("data"), "-w", ...args], { stdio: "pipe" });
  const start = (ssl: "on" | "off") =>
    pgCtl("-l", file("log"), "-o", `-p ${PORT} -k ${dir} -c listen_addresses=127.0.0.1 -c ssl=${ssl} -c ssl_cert_file=${file("server.crt")} -c ssl_key_file=${file("server.key")}`, "start");

  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), "db-tls-"));
    for (const name of ["ca", "other-ca"]) openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", `/CN=${name}`, "-keyout", `${name}.key`, "-out", `${name}.crt`);
    openssl("req", "-newkey", "rsa:2048", "-nodes", "-subj", `/CN=${GOOD}`, "-keyout", "server.key", "-out", "server.csr");
    writeFileSync(file("ext"), `subjectAltName=DNS:${GOOD}`);
    openssl("x509", "-req", "-in", "server.csr", "-CA", "ca.crt", "-CAkey", "ca.key", "-CAcreateserial", "-days", "2", "-extfile", "ext", "-out", "server.crt");
    chmodSync(file("server.key"), 0o600);
    execFileSync(path.join(PG_BIN!, "initdb"), ["-D", file("data"), "-U", "postgres", "-A", "trust", "--no-sync"], { stdio: "pipe" });
    start("on");
    const real = dns.lookup;
    vi.spyOn(dns, "lookup").mockImplementation(((host: string, options: object, cb: (...a: unknown[]) => void) =>
      (real as (...a: unknown[]) => void)(host.endsWith(".supabase.com") ? "127.0.0.1" : host, options, cb)) as never);
  }, 60_000);

  afterAll(() => {
    vi.restoreAllMocks();
    spawnSync(path.join(PG_BIN!, "pg_ctl"), ["-D", file("data"), "-m", "immediate", "stop"]);
    rmSync(dir, { recursive: true, force: true });
  });

  async function connect(host: string, query = "") {
    const { databaseConfig, describeEncryption } = await import("./databaseConnection");
    const client = new Client({ ...databaseConfig(`postgresql://postgres@${host}:${PORT}/postgres${query}`), connectionTimeoutMillis: 5000 });
    client.on("error", () => {});
    await client.connect();
    try {
      const { rows } = await client.query("SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()");
      return [rows[0].ssl, describeEncryption(client).replace(/\(.*\)/, "(…)")];
    } finally {
      await client.end();
    }
  }

  it("are encrypted and verified with the right certificate, also when the connection string asks for less", async () => {
    ca.pem = pem("ca.crt");
    for (const query of ["", "?sslmode=disable", "?sslmode=no-verify"]) {
      expect(await connect(GOOD, query)).toEqual([true, "database connection: encrypted (…), server certificate verified"]);
    }
  });

  it("are refused when another CA signed the certificate, or it is for another host", async () => {
    ca.pem = pem("other-ca.crt");
    await expect(connect(GOOD)).rejects.toThrow(/certificate/);
    ca.pem = pem("ca.crt");
    await expect(connect("other.pooler.supabase.com")).rejects.toThrow(/altnames/);
  });

  it("local databases are left alone; a Supabase host without SSL is refused", async () => {
    pgCtl("-m", "fast", "stop");
    start("off");
    expect(await connect("127.0.0.1")).toEqual([false, "database connection: not encrypted"]);
    await expect(connect(GOOD)).rejects.toThrow("does not support SSL");
  });
});
