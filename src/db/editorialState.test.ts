import { describe, expect, it, vi } from "vitest";
import { EDITORIAL_STATE_QUERIES, readEditorialState } from "./editorialState";
import { SHARED_REPORT_RO_TABLES } from "./reportReadOnlyGuard";

const fake = (readOnly: string) => ({
  query: vi.fn(async (sql: string) => ({ rows: /^SHOW/.test(sql) ? [{ transaction_read_only: readOnly }] : /^SELECT/.test(sql) ? [{ key: "k", value: "v" }] : [] })),
});

describe("readEditorialState", () => {
  it("only selects, only from tables the read-only role is granted", () => {
    for (const sql of Object.values(EDITORIAL_STATE_QUERIES)) {
      expect(sql).toMatch(/^SELECT /);
      for (const [, table] of sql.matchAll(/FROM ([a-z_]+)/g)) expect(SHARED_REPORT_RO_TABLES).toContain(`public.${table}`);
    }
  });
  it("prints a count and each row, and always rolls back", async () => {
    const client = fake("on");
    expect(await readEditorialState(client)).toContain("STATE artist_block k = v");
    expect(client.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");
  });
  it("reads nothing unless the transaction is read-only", async () => {
    const client = fake("off");
    await expect(readEditorialState(client)).rejects.toThrow(/not read-only/);
    expect(client.query.mock.calls.some(([sql]) => sql.startsWith("SELECT"))).toBe(false);
  });
});
