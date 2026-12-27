import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const send = vi.fn();
vi.mock("resend", () => ({
  Resend: class {
    emails = { send };
  },
}));

beforeEach(() => {
  send.mockReset().mockResolvedValue({ data: { id: "re_1" }, error: null });
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("ARTIST_ALERTS_TOKEN_SECRET", "x".repeat(32));
  vi.stubEnv("CONTACT_FROM_EMAIL", "Electronic CPH <hello@send.electroniccph.com>");
});

afterEach(() => vi.unstubAllEnvs());

// The confirmation and manage-link emails are covered by their routes' tests, the artist
// alert itself by artistAlerts.integration.test.ts.
describe("Reply-To on user-facing emails", () => {
  it("newsletter: the site's inbox, with sender and unsubscribe headers unchanged", async () => {
    const { sendNewsletterEmail } = await import("./email");
    await sendNewsletterEmail({ to: "a@example.test", subject: "s", html: "h", text: "t", idempotencyKey: "k", listUnsubscribeUrl: "https://u.test" });
    expect(send).toHaveBeenCalledWith(
      {
        from: "Electronic CPH <hello@send.electroniccph.com>",
        to: "a@example.test",
        subject: "s",
        html: "h",
        text: "t",
        replyTo: "hello@electroniccph.com",
        headers: { "List-Unsubscribe": "<https://u.test>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
      },
      { idempotencyKey: "k" },
    );
  });

  it.each(["approved", "rejected"] as const)("artist request %s", async (outcome) => {
    const { sendRequestResultEmails } = await import("./artistAlerts/notify");
    const result = { artistName: "Artist", outcome, recipients: [{ email: "a@example.test", subscriberId: "s1" }] };
    expect(await sendRequestResultEmails(result as Parameters<typeof sendRequestResultEmails>[0], "live")).toBe(1);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ to: "a@example.test", replyTo: "hello@electroniccph.com" }));
  });
});
