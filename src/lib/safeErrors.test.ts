import { DrizzleQueryError } from "drizzle-orm/errors";
import { describe, expect, it } from "vitest";
import { describeError, withSafeErrors } from "./safeErrors";

const SQL = 'insert into "alert_subscribers" ("email") values ($1)';
const pgError = (message: string, fields: object) => Object.assign(new Error(message), fields);

describe("describeError", () => {
  it("keeps the query and Postgres' own facts, never a parameter or the detail line", () => {
    const cause = pgError('duplicate key value violates unique constraint "alert_subscribers_email_unique"', {
      code: "23505",
      table: "alert_subscribers",
      constraint: "alert_subscribers_email_unique",
      detail: "Key (email)=(who@example.test) already exists.",
    });
    const text = describeError(new DrizzleQueryError(SQL, ["who@example.test", "secret-token"], cause));
    expect(text).toBe(
      `Failed query: ${SQL} | cause: duplicate key value violates unique constraint "alert_subscribers_email_unique" code=23505 table=alert_subscribers constraint=alert_subscribers_email_unique`,
    );
  });

  it("drops a value Postgres quotes back, and masks addresses in any message", () => {
    expect(describeError(pgError('invalid input syntax for type integer: "Jane Doe"', { code: "22P02" }))).toBe("invalid data value code=22P02");
    expect(describeError(new Error("You can only send to jane.doe+x@example.test."))).not.toContain("jane");
    expect(describeError("to=jane%40example.test")).toBe("to=[address]");
    expect(describeError(pgError("connect ECONNREFUSED 127.0.0.1:5432", { code: "ECONNREFUSED" }))).toBe("connect ECONNREFUSED 127.0.0.1:5432 code=ECONNREFUSED");
  });
});

describe("withSafeErrors", () => {
  it("passes the result through, and throws an error on with its stack but without the values", async () => {
    expect(await withSafeErrors(async () => 1)).toBe(1);
    const err = await withSafeErrors(async () => {
      throw new DrizzleQueryError(SQL, ["who@example.test", "line\n    at secret-token"], new Error("timeout"));
    }).catch((e: Error) => e);
    const all = `${(err as Error).stack}${JSON.stringify(err, Object.getOwnPropertyNames(err))}`;
    expect(all).toContain(`Failed query: ${SQL} | cause: timeout`);
    expect(all).toContain("safeErrors.test.ts");
    expect(all).not.toMatch(/who|secret-token/);
  });
});
