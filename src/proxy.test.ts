import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { proxy, config } from "./proxy";

/** The rest of the admin is covered by guardCoverage.test.ts and adminAuth.integration.test.ts. */
const setup = (authorization?: string) =>
  proxy(new NextRequest("http://localhost/api/admin/setup", { method: "POST", headers: authorization ? { authorization } : {} }));
const basic = (user: string, pass: string) => `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;

describe("proxy: Basic Auth in front of creating the admin account", () => {
  beforeEach(() => {
    vi.stubEnv("ADMIN_USERNAME", "test-admin");
    vi.stubEnv("ADMIN_PASSWORD", "test-secret");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("covers that route and nothing else", () => {
    expect(config.matcher).toEqual(["/api/admin/setup"]);
  });

  it("makes the browser ask for the credentials", () => {
    const res = setup();
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toContain("Basic");
  });

  it("refuses wrong or malformed credentials", () => {
    expect(setup(basic("test-admin", "wrong")).status).toBe(401);
    expect(setup("Bearer some-token").status).toBe(401);
  });

  it("lets the right credentials through to the route", () => {
    expect(setup(basic("test-admin", "test-secret")).status).toBe(200);
  });

  it("fails closed when no credentials are configured", () => {
    vi.stubEnv("ADMIN_USERNAME", "");
    vi.stubEnv("ADMIN_PASSWORD", "");
    expect(setup(basic("test-admin", "test-secret")).status).toBe(401);
    expect(setup(basic("", "")).status).toBe(401);
  });
});
