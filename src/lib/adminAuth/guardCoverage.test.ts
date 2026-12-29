import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/** Every admin page and route must check the admin session itself; a new one that forgets fails here. */
const APP = path.join(__dirname, "../../app");
const files = (dir: string, name: string) =>
  readdirSync(path.join(APP, dir), { recursive: true, encoding: "utf8" })
    .filter((f) => path.basename(f) === name)
    .map((f) => path.join(dir, f))
    .sort();

/** Checked separately in adminAuth.integration.test.ts: the login API itself and one-time setup. */
const LOGIN_ROUTES = ["api/admin/auth/[...all]/route.ts", "api/admin/setup/route.ts"];

describe("admin access control is in every page and route", () => {
  const routes = files("api/admin", "route.ts").filter((f) => !LOGIN_ROUTES.includes(f));

  it("finds the admin routes", () => {
    expect(routes.length).toBeGreaterThanOrEqual(14);
  });

  it.each(routes)("%s starts every handler with adminDenied", (file) => {
    const source = readFileSync(path.join(APP, file), "utf8");
    const exported = source.match(/^export (?:async function|const|function) (?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)\b/gm) ?? [];
    const guarded =
      source.match(/^export async function (?:GET|POST|PUT|PATCH|DELETE)\(request[^\n]*\{\n {2}const denied = await adminDenied\(request\);\n {2}if \(denied\) return denied;$/gm) ?? [];
    expect(exported.length).toBeGreaterThan(0);
    expect(guarded.length).toBe(exported.length);
    expect(source).not.toMatch(/^export (?:\{|\*)/m);
  });

  it.each(files("admin", "page.tsx").filter((f) => f !== "admin/login/page.tsx"))("%s starts with requireAdminPage", (file) => {
    expect(readFileSync(path.join(APP, file), "utf8")).toMatch(/^export default async function \w+\([^\n]*\{\n {2}await requireAdminPage\(\);$/m);
  });
});
