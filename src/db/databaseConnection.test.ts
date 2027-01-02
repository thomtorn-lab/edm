import { X509Certificate } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";

const POOLER = "postgresql://postgres.ref:p%40ss@aws-1-eu-west-3.pooler.supabase.com:6543/postgres";

describe("databaseConfig", () => {
  afterEach(() => {
    vi.doUnmock("./supabaseCa");
    vi.resetModules();
  });
  async function load(ca = "TEST CA") {
    vi.resetModules();
    vi.doMock("./supabaseCa", () => ({ SUPABASE_ROOT_CA: ca }));
    return (await import("./databaseConnection")).databaseConfig;
  }

  it("a Supabase host is always verified, whatever the connection string says about SSL", async () => {
    const databaseConfig = await load();
    const ssl = { ca: "TEST CA", rejectUnauthorized: true };
    for (const query of ["", "?sslmode=disable", "?sslmode=no-verify", "?uselibpqcompat=true&sslmode=require", "?ssl=false", "?sslrootcert=/nowhere&sslmode=verify-full"]) {
      const config = databaseConfig(POOLER + query);
      expect(config).toEqual({ connectionString: POOLER, ssl });
      const client = new Client(config) as Client & { connectionParameters: { ssl: unknown } };
      expect(client.connectionParameters.ssl).toMatchObject(ssl); // what pg really uses
      expect([client.host, client.port, client.user, client.password]).toEqual(["aws-1-eu-west-3.pooler.supabase.com", 6543, "postgres.ref", "p@ss"]);
    }
    expect(databaseConfig(`${POOLER}?sslmode=require&application_name=x`).connectionString).toBe(`${POOLER}?application_name=x`);
    for (const url of ["postgres://postgres:x@db.abc.supabase.co:5432/postgres", "postgres://u:x@h/db?host=db.abc.supabase.co"]) expect(databaseConfig(url).ssl).toEqual(ssl);
  });

  it("any other database connects exactly as its connection string says", async () => {
    const databaseConfig = await load();
    for (const url of ["postgres://u:p@localhost:5432/db", "postgres://u@localhost/db?host=%2Ftmp%2Fpg", "postgres://u:p@h.example/db?sslmode=require", "postgres://u:x.supabase.com@localhost/db", "postgres://u:p@localhost/x.supabase.com", undefined]) {
      expect(databaseConfig(url)).toEqual({ connectionString: url });
    }
  });

  it("without a certificate it refuses Supabase instead of connecting unchecked", async () => {
    const databaseConfig = await load("");
    expect(() => databaseConfig(POOLER)).toThrow("holds no certificate");
  });
});

describe("Supabase's root certificate", () => {
  it("is one self-signed CA certificate with more than 90 days left", async () => {
    const { SUPABASE_ROOT_CA } = await import("./supabaseCa");
    expect(SUPABASE_ROOT_CA.match(/BEGIN CERTIFICATE/g)).toHaveLength(1);
    const cert = new X509Certificate(SUPABASE_ROOT_CA);
    expect(cert.ca).toBe(true);
    expect(cert.verify(cert.publicKey)).toBe(true);
    expect(cert.fingerprint256.replaceAll(":", "")).toBe("807025AD50D4ED219D2C9C7D299C004F824EB00CF7F65AFEF607D07B72E6CAFA");
    expect(new Date(cert.validTo).getTime()).toBeGreaterThan(Date.now() + 90 * 86_400_000);
  });
});

describe("every connection goes through databaseConfig", () => {
  const root = path.join(__dirname, "../..");
  const files = [
    ...readdirSync(path.join(root, "src"), { recursive: true, encoding: "utf-8" }).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f)).map((f) => path.join("src", f)),
    ...readdirSync(path.join(root, ".github/workflows")).map((f) => path.join(".github/workflows", f)),
  ];
  it("in the app, the scripts and the workflows", () => {
    const made = files.flatMap((f) => [...readFileSync(path.join(root, f), "utf-8").matchAll(/new (?:pg\.)?(?:Client|Pool)\([^;]*/g)].map((m) => ({ f, call: m[0] })));
    expect(made.length).toBeGreaterThanOrEqual(13);
    expect(made.filter(({ call }) => !call.includes("databaseConfig("))).toEqual([]);
  });
});
