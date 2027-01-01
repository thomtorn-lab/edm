import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const requestSubscriptionMock = vi.fn();
const sendEmailMock = vi.fn();
const triggerRetentionSweepMock = vi.fn();

vi.mock("@/db/newsletter", () => ({
  requestSubscription: (...args: unknown[]) => requestSubscriptionMock(...args),
}));
vi.mock("@/lib/email", () => ({
  sendEmail: (...args: unknown[]) => sendEmailMock(...args),
}));
vi.mock("@/lib/newsletter/retentionSweep", () => ({
  triggerRetentionSweep: (...args: unknown[]) => triggerRetentionSweepMock(...args),
}));

import { POST } from "./route";

function makeRequest(body: unknown, ip = "10.0.1.1"): NextRequest {
  return new NextRequest("http://localhost/api/newsletter/subscribe", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  requestSubscriptionMock.mockReset();
  sendEmailMock.mockReset();
  sendEmailMock.mockResolvedValue(undefined);
  triggerRetentionSweepMock.mockReset().mockResolvedValue(undefined);
  vi.stubEnv("NEWSLETTER_SIGNUP_ENABLED", "true");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("POST /api/newsletter/subscribe", () => {
  it("returns 503 when the feature flag is off", async () => {
    vi.stubEnv("NEWSLETTER_SIGNUP_ENABLED", "false");
    const res = await POST(makeRequest({ email: "a@example.com" }));
    expect(res.status).toBe(503);
    expect(requestSubscriptionMock).not.toHaveBeenCalled();
  });

  it(
    "activation safety round (2026-10-06): an exact address on NEWSLETTER_TEST_ALLOWLIST may subscribe " +
      "while the feature flag is off",
    async () => {
      vi.stubEnv("NEWSLETTER_SIGNUP_ENABLED", "false");
      vi.stubEnv("NEWSLETTER_TEST_ALLOWLIST", "tester@example.com");
      requestSubscriptionMock.mockResolvedValue({ confirmToken: "tok-123" });
      const res = await POST(makeRequest({ email: "tester@example.com" }));
      expect(res.status).toBe(200);
      expect(requestSubscriptionMock).toHaveBeenCalledWith("tester@example.com");
    },
  );

  it("matches the allowlist case/whitespace-insensitively", async () => {
    vi.stubEnv("NEWSLETTER_SIGNUP_ENABLED", "false");
    vi.stubEnv("NEWSLETTER_TEST_ALLOWLIST", "tester@example.com");
    requestSubscriptionMock.mockResolvedValue({ confirmToken: "tok-123" });
    const res = await POST(makeRequest({ email: "  Tester@Example.COM  " }));
    expect(res.status).toBe(200);
    expect(requestSubscriptionMock).toHaveBeenCalled();
  });

  it("still 503s a non-allowlisted address while the feature flag is off, even with an allowlist configured — only exact approved addresses get through", async () => {
    vi.stubEnv("NEWSLETTER_SIGNUP_ENABLED", "false");
    vi.stubEnv("NEWSLETTER_TEST_ALLOWLIST", "tester@example.com");
    const res = await POST(makeRequest({ email: "someone-else@example.com" }));
    expect(res.status).toBe(503);
    expect(requestSubscriptionMock).not.toHaveBeenCalled();
  });

  it("empty allowlist = no test access, same as no allowlist at all", async () => {
    vi.stubEnv("NEWSLETTER_SIGNUP_ENABLED", "false");
    vi.stubEnv("NEWSLETTER_TEST_ALLOWLIST", "");
    const res = await POST(makeRequest({ email: "tester@example.com" }));
    expect(res.status).toBe(503);
    expect(requestSubscriptionMock).not.toHaveBeenCalled();
  });

  it("ignores a configured allowlist entirely once the feature flag is genuinely enabled — every valid address works, not just allowlisted ones", async () => {
    vi.stubEnv("NEWSLETTER_SIGNUP_ENABLED", "true");
    vi.stubEnv("NEWSLETTER_TEST_ALLOWLIST", "tester@example.com");
    requestSubscriptionMock.mockResolvedValue({ confirmToken: "tok-123" });
    const res = await POST(makeRequest({ email: "any-real-subscriber@example.com" }));
    expect(res.status).toBe(200);
    expect(requestSubscriptionMock).toHaveBeenCalledWith("any-real-subscriber@example.com");
  });

  it(
    "GDPR final hardening (2026-10-06): triggers the retention sweep even when the feature flag is off — " +
      "retention must not depend on signup being currently enabled",
    async () => {
      vi.stubEnv("NEWSLETTER_SIGNUP_ENABLED", "false");
      await POST(makeRequest({ email: "a@example.com" }));
      expect(triggerRetentionSweepMock).toHaveBeenCalledTimes(1);
    },
  );

  it("sends a confirmation email and returns ok for a new subscription", async () => {
    requestSubscriptionMock.mockResolvedValue({ confirmToken: "tok-123" });
    const res = await POST(makeRequest({ email: "a@example.com" }));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ok: true });
    expect(sendEmailMock).toHaveBeenCalledWith(
      expect.objectContaining({ to: "a@example.com", subject: expect.stringContaining("Confirm"), replyTo: "hello@electroniccph.com" }),
    );
    const text = sendEmailMock.mock.calls[0][0].text as string;
    expect(text).toContain("tok-123");
  });

  it("returns ok without sending an email when the address is already confirmed (never leaks subscription status)", async () => {
    requestSubscriptionMock.mockResolvedValue(null);
    const res = await POST(makeRequest({ email: "already@example.com" }));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ok: true });
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("rejects an invalid email with 400 and never calls requestSubscription", async () => {
    const res = await POST(makeRequest({ email: "not-an-email" }));
    expect(res.status).toBe(400);
    expect(requestSubscriptionMock).not.toHaveBeenCalled();
  });

  it("honeypot: a filled 'company' field returns a fake success without subscribing", async () => {
    const res = await POST(makeRequest({ email: "bot@example.com", company: "Acme Bots Inc" }));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ok: true });
    expect(requestSubscriptionMock).not.toHaveBeenCalled();
  });

  it("rate-limits repeated requests from the same IP", async () => {
    requestSubscriptionMock.mockResolvedValue({ confirmToken: "tok" });
    const ip = "10.0.2.2";
    for (let i = 0; i < 5; i++) {
      await POST(makeRequest({ email: `user${i}@example.com` }, ip));
    }
    const res = await POST(makeRequest({ email: "one-more@example.com" }, ip));
    expect(res.status).toBe(429);
  });

  it("logs a database error without the address", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { DrizzleQueryError } = await import("drizzle-orm/errors");
    requestSubscriptionMock.mockRejectedValue(new DrizzleQueryError("select 1", ["secret.person@example.com"], new Error("timeout")));
    expect((await POST(makeRequest({ email: "secret.person@example.com" }, "10.0.1.77"))).status).toBe(502);
    expect(error.mock.calls).toEqual([["newsletter subscribe: failed", "Failed query: select 1 | cause: timeout"]]);
    error.mockRestore();
  });

  it("returns 502 if sending the confirmation email fails", async () => {
    requestSubscriptionMock.mockResolvedValue({ confirmToken: "tok" });
    sendEmailMock.mockRejectedValue(new Error("Resend down"));
    const res = await POST(makeRequest({ email: "a@example.com" }, "10.0.3.3"));
    expect(res.status).toBe(502);
  });
});
