import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const requestArtistAlerts = vi.fn();
const requestEmailAgain = vi.fn();
const undoEmailCount = vi.fn();
const requestManageLink = vi.fn();
const forgetManageLinkEmail = vi.fn();
const confirmArtistAlerts = vi.fn();
const updateFollowsByManageToken = vi.fn();
const runArtistAlerts = vi.fn();
const unsubscribeArtistAlerts = vi.fn();
const sendEmail = vi.fn();
vi.mock("@/db/artistAlerts", () => ({ requestArtistAlerts, requestEmailAgain, undoEmailCount, requestManageLink, forgetManageLinkEmail, runArtistAlerts, unsubscribeArtistAlerts, confirmArtistAlerts, updateFollowsByManageToken }));
vi.mock("@/lib/email", () => ({ sendEmail, sendListEmail: vi.fn(), EmailNotSentError: class extends Error {} }));

const EMAIL_COUNT = { subscriberId: "sub_1", countedAt: new Date(0), previousAt: null };
const ARTIST = "art_0123456789abcdef";
const post = (url: string, body?: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(url, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body), headers: { "content-type": "application/json", ...headers } });

beforeEach(() => {
  vi.resetAllMocks();
  requestArtistAlerts.mockResolvedValue({ outcome: "confirm", confirmToken: "t".repeat(43), artistNames: ["Kasper Bjørke"], hasRequests: false, emailCount: EMAIL_COUNT });
  undoEmailCount.mockResolvedValue(undefined);
  sendEmail.mockResolvedValue(undefined);
});
afterEach(() => {
  delete process.env.ARTIST_ALERTS_MODE;
  delete process.env.ARTIST_ALERTS_TEST_ALLOWLIST;
  delete process.env.SYNC_TRIGGER_TOKEN;
  delete process.env.CRON_SECRET;
  delete process.env.CONTACT_RECIPIENT_EMAIL;
});

describe("POST /api/artist-alerts/subscribe", () => {
  const route = () => import("./subscribe/route");

  it("does not exist while the feature is off or observing", async () => {
    for (const mode of [undefined, "observe"]) {
      if (mode) process.env.ARTIST_ALERTS_MODE = mode;
      const res = await (await route()).POST(post("https://x.test/api/artist-alerts/subscribe", { email: "a@example.test", artistIds: [ARTIST] }));
      expect(res.status).toBe(404);
    }
    expect(requestArtistAlerts).not.toHaveBeenCalled();
  });

  it("live: stores the request and sends the confirmation, with a generic answer", async () => {
    process.env.ARTIST_ALERTS_MODE = "live";
    const res = await (await route()).POST(post("https://x.test/api/artist-alerts/subscribe", { email: "a@example.test", artistIds: [ARTIST, "not-an-id"] }));
    expect(await res.json()).toEqual({ ok: true, emailSent: true });
    expect(requestArtistAlerts).toHaveBeenCalledWith({ email: "a@example.test", artistIds: [ARTIST], requests: [] });
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: "a@example.test", subject: "Confirm your ElectronicCPH Artist Alerts", replyTo: "hello@electroniccph.com" }),
    );
    expect(sendEmail.mock.calls[0][0].text).not.toContain("/artists/manage"); // first signup: no manage link
  });

  it("an already confirmed address gets its manage link instead of a new confirmation, with the same answer", async () => {
    process.env.ARTIST_ALERTS_MODE = "live";
    requestArtistAlerts.mockResolvedValue({ outcome: "manage", manageToken: "m".repeat(43), hasSuggestions: true, emailCount: EMAIL_COUNT });
    const res = await (await route()).POST(post("https://x.test/api/artist-alerts/subscribe", { email: "a@example.test", artistIds: [ARTIST] }));
    expect(await res.json()).toEqual({ ok: true, emailSent: true });
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const sent = sendEmail.mock.calls[0][0];
    expect(sent.subject).toBe("Your ElectronicCPH Artist Alerts");
    expect(sent.html).toContain(">Manage your Artist Alerts</a>"); // HTML part is sent too
    expect(sent.text).toContain(`/artists/manage?token=${"m".repeat(43)}\n`);
    expect(sent.replyTo).toBe("hello@electroniccph.com");
  });

  it("says when the artists are saved without a new email, and when nothing was saved", async () => {
    process.env.ARTIST_ALERTS_MODE = "live";
    const { POST } = await route();
    const { BUSY_MESSAGE } = await import("@/lib/artistAlerts/messages");
    requestArtistAlerts.mockResolvedValue({ outcome: "covered" });
    let res = await POST(post("https://x.test/api/artist-alerts/subscribe", { email: "a@example.test", artistIds: [ARTIST] }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, emailSent: false });
    requestArtistAlerts.mockResolvedValue({ outcome: "busy" });
    res = await POST(post("https://x.test/api/artist-alerts/subscribe", { email: "a@example.test", artistIds: [ARTIST] }));
    expect(await res.json()).toEqual({ error: BUSY_MESSAGE });
    expect(BUSY_MESSAGE).toContain("weren't saved");
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("resend: sends the email again without picks, and says when it doesn't", async () => {
    process.env.ARTIST_ALERTS_MODE = "live";
    const { POST } = await route();
    const { NOTHING_TO_RESEND_MESSAGE, RESEND_LIMIT_MESSAGE, RESEND_BUSY_MESSAGE } = await import("@/lib/artistAlerts/messages");
    const resend = () => POST(post("https://x.test/s", { email: "a@example.test", resend: true }, { "x-forwarded-for": "192.0.2.60" }));
    requestEmailAgain.mockResolvedValue({ outcome: "confirm", confirmToken: "t".repeat(43), artistNames: ["Ayla"], hasRequests: false, emailCount: EMAIL_COUNT });
    expect(await (await resend()).json()).toEqual({ ok: true, emailSent: true });
    expect(sendEmail).toHaveBeenCalledTimes(1);
    for (const [outcome, status, error] of [["limited", 429, RESEND_LIMIT_MESSAGE], ["busy", 503, RESEND_BUSY_MESSAGE], ["nothing", 409, NOTHING_TO_RESEND_MESSAGE]] as const) {
      requestEmailAgain.mockResolvedValue({ outcome });
      const res = await resend();
      expect(res.status).toBe(status);
      expect(await res.json()).toEqual({ error });
    }
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(requestArtistAlerts).not.toHaveBeenCalled();
  });

  it("allows 20 submissions per 10 minutes from one address on the network", async () => {
    process.env.ARTIST_ALERTS_MODE = "live";
    requestArtistAlerts.mockResolvedValue({ outcome: "covered" });
    const { POST } = await route();
    const send = () => POST(post("https://x.test/s", { email: "a@example.test", artistIds: [ARTIST] }, { "x-forwarded-for": "192.0.2.61" }));
    for (let i = 0; i < 20; i++) expect((await send()).status).toBe(200);
    const res = await send();
    expect(res.status).toBe(429);
    expect((await res.json()).error).toContain("Nothing was saved");
  });

  it("test mode: an address outside the allowlist is told the test is closed; nothing is stored or sent", async () => {
    process.env.ARTIST_ALERTS_MODE = "test";
    process.env.ARTIST_ALERTS_TEST_ALLOWLIST = "me@example.test";
    const { POST } = await route();
    const { CLOSED_TEST_MESSAGE } = await import("@/lib/artistAlerts/messages");
    const res = await POST(post("https://x.test/api/artist-alerts/subscribe", { email: "other@example.test", artistIds: [ARTIST] }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: CLOSED_TEST_MESSAGE });
    expect(requestArtistAlerts).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
    // The allowlisted address works (case-insensitive).
    expect((await POST(post("https://x.test/api/artist-alerts/subscribe", { email: "Me@Example.test", artistIds: [ARTIST] }))).status).toBe(200);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("reports a failed send instead of claiming success", async () => {
    process.env.ARTIST_ALERTS_MODE = "live";
    sendEmail.mockRejectedValue(new Error("Resend error"));
    const res = await (await route()).POST(post("https://x.test/api/artist-alerts/subscribe", { email: "a@example.test", artistIds: [ARTIST] }, { "x-forwarded-for": "192.0.2.50" }));
    expect(res.status).toBe(502);
    expect((await res.json()).error).toBe("Artists saved, but the email couldn't be sent. Please try again in a moment.");
    expect(undoEmailCount).toHaveBeenCalledWith(EMAIL_COUNT); // the next try sends one
  });

  it("a database or send error is logged without the address, and with what is needed to find the fault", async () => {
    process.env.ARTIST_ALERTS_MODE = "live";
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { DrizzleQueryError } = await import("drizzle-orm/errors");
    const { POST } = await route();
    const ask = () => POST(post("https://x.test/s", { email: "secret.person@example.test", artistIds: [ARTIST] }, { "x-forwarded-for": "192.0.2.51" }));
    const cause = Object.assign(new Error('relation "alert_subscribers" does not exist'), { code: "42P01" });
    requestArtistAlerts.mockRejectedValueOnce(new DrizzleQueryError('select "id" from "alert_subscribers" where "email" = $1', ["secret.person@example.test"], cause));
    expect((await ask()).status).toBe(502);
    sendEmail.mockRejectedValueOnce(new Error("Resend rejected the message: secret.person@example.test is blocked"));
    expect((await ask()).status).toBe(502);
    expect(error.mock.calls).toEqual([
      ["artist alerts subscribe failed:", 'Failed query: select "id" from "alert_subscribers" where "email" = $1 | cause: relation "alert_subscribers" does not exist code=42P01'],
      ["artist alerts subscribe: sending failed:", "Resend rejected the message: [address] is blocked"],
    ]);
    error.mockRestore();
  });

  it("honeypot and invalid input", async () => {
    process.env.ARTIST_ALERTS_MODE = "live";
    const { POST } = await route();
    expect(await (await POST(post("https://x.test/s", { email: "a@example.test", artistIds: [ARTIST], company: "spam" }))).json()).toEqual({ ok: true, emailSent: true });
    expect((await POST(post("https://x.test/s", { email: "nope", artistIds: [ARTIST] }))).status).toBe(400);
    expect((await POST(post("https://x.test/s", { email: "a@example.test", artistIds: [] }))).status).toBe(400);
    expect(requestArtistAlerts).not.toHaveBeenCalled();
  });

  it("a filled spam trap stores and sends nothing, and is logged without the address", async () => {
    process.env.ARTIST_ALERTS_MODE = "test";
    process.env.ARTIST_ALERTS_TEST_ALLOWLIST = "me@example.test";
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const { POST } = await route();
    expect(await (await POST(post("https://x.test/s", { email: "me@example.test", requests: [{ name: "Kefir" }], company: "Acme" }))).json()).toEqual({ ok: true, emailSent: true });
    expect(requestArtistAlerts).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith("artist alerts subscribe: spam trap filled; nothing stored or sent");
    expect(JSON.stringify(info.mock.calls)).not.toContain("example.test");
    info.mockRestore();
  });
});

describe("POST /api/artist-alerts/manage-link", () => {
  const route = () => import("./manage-link/route");

  it("emails a confirmed subscriber their manage link; every address gets the same answer", async () => {
    process.env.ARTIST_ALERTS_MODE = "live";
    const { POST } = await route();
    const { MANAGE_LINK_SENT_MESSAGE } = await import("@/lib/artistAlerts/messages");
    requestManageLink.mockResolvedValue({ manageToken: "m".repeat(43) });
    const known = await POST(post("https://x.test/m", { email: "a@example.test" }));
    expect(await known.json()).toEqual({ ok: true, message: MANAGE_LINK_SENT_MESSAGE });
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: "a@example.test", subject: "Your ElectronicCPH Artist Alerts", replyTo: "hello@electroniccph.com" }));
    expect(sendEmail.mock.calls[0][0].text).toContain(`/artists/manage?token=${"m".repeat(43)}`);

    requestManageLink.mockResolvedValue(null);
    const unknown = await POST(post("https://x.test/m", { email: "b@example.test" }));
    expect(await unknown.json()).toEqual({ ok: true, message: MANAGE_LINK_SENT_MESSAGE });
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("a failed email gets the usual answer and is logged without the address; only a refused one is taken out of the count", async () => {
    process.env.ARTIST_ALERTS_MODE = "live";
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { EmailNotSentError } = await import("@/lib/email");
    const { MANAGE_LINK_SENT_MESSAGE } = await import("@/lib/artistAlerts/messages");
    const usual = { ok: true, message: MANAGE_LINK_SENT_MESSAGE };
    const { POST } = await route();
    const ask = () => POST(post("https://x.test/m", { email: "a@example.test" }, { "x-forwarded-for": "192.0.2.70" }));
    requestManageLink.mockResolvedValue({ manageToken: "m".repeat(43), logId: "aem_1" });
    forgetManageLinkEmail.mockResolvedValue(undefined);
    sendEmail.mockRejectedValueOnce(new Error("timeout"));
    const failed = await ask();
    expect([failed.status, await failed.json()]).toEqual([200, usual]);
    expect(forgetManageLinkEmail).not.toHaveBeenCalled();
    sendEmail.mockRejectedValueOnce(new EmailNotSentError("refused"));
    expect((await ask()).status).toBe(200);
    expect(forgetManageLinkEmail).toHaveBeenCalledExactlyOnceWith("aem_1");
    requestManageLink.mockRejectedValueOnce(new Error("database"));
    expect(await (await ask()).json()).toEqual(usual);
    expect(error.mock.calls).toEqual(["timeout", "refused", "database"].map((m) => ["artist alerts manage-link failed:", m]));
    error.mockRestore();
  });

  it("is off outside test/live, validates the address, and keeps the test allowlist", async () => {
    const { POST } = await route();
    expect((await POST(post("https://x.test/m", { email: "a@example.test" }))).status).toBe(404);
    process.env.ARTIST_ALERTS_MODE = "test";
    process.env.ARTIST_ALERTS_TEST_ALLOWLIST = "me@example.test";
    expect((await POST(post("https://x.test/m", { email: "nope" }))).status).toBe(400);
    expect((await POST(post("https://x.test/m", { email: "other@example.test" }))).status).toBe(403);
    expect(requestManageLink).not.toHaveBeenCalled();
  });

  it("a filled spam trap sends nothing, gives the usual answer, and is logged without the address", async () => {
    process.env.ARTIST_ALERTS_MODE = "live";
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const { POST } = await route();
    const { MANAGE_LINK_SENT_MESSAGE } = await import("@/lib/artistAlerts/messages");
    expect(await (await POST(post("https://x.test/m", { email: "a@example.test", company: "Acme" }))).json()).toEqual({ ok: true, message: MANAGE_LINK_SENT_MESSAGE });
    expect(requestManageLink).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith("artist alerts manage-link: spam trap filled; nothing sent");
    expect(JSON.stringify(info.mock.calls)).not.toContain("example.test");
    info.mockRestore();
  });
});

describe("POST /api/artist-alerts/confirm", () => {
  it("a used link gives no manage token and notifies nobody; it leads to the form that emails a manage link", async () => {
    process.env.ARTIST_ALERTS_MODE = "live";
    confirmArtistAlerts.mockResolvedValue("used");
    const form = new FormData();
    form.set("token", "t".repeat(43));
    const res = await (await import("./confirm/route")).POST(new NextRequest("https://x.test/c", { method: "POST", body: form }));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://x.test/artists/manage?token=used");
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

describe("POST /api/artist-alerts/confirm, with the artists the page listed", () => {
  it("passes them on, so nothing unseen is confirmed", async () => {
    process.env.ARTIST_ALERTS_MODE = "live";
    confirmArtistAlerts.mockResolvedValue({ manageToken: "m".repeat(43), newRequests: [] });
    const form = new FormData();
    form.set("token", "t".repeat(43));
    form.set("artists", `${ARTIST},junk`);
    await (await import("./confirm/route")).POST(new NextRequest("https://x.test/c", { method: "POST", body: form }));
    expect(confirmArtistAlerts).toHaveBeenCalledWith("t".repeat(43), expect.any(Date), [ARTIST]);
  });
});

describe("artist request admin notice", () => {
  it("confirming a signup with a new request emails the site inbox once; manage changes email no subscriber", async () => {
    process.env.ARTIST_ALERTS_MODE = "live";
    confirmArtistAlerts.mockResolvedValue({ manageToken: "m".repeat(43), newRequests: [{ artistId: "art_x", displayName: "Kölsch", profileUrl: "https://soundcloud.com/kolsch" }] });
    const form = new FormData();
    form.set("token", "t".repeat(43));
    const confirm = await (await import("./confirm/route")).POST(new NextRequest("https://x.test/c", { method: "POST", body: form }));
    expect(confirm.status).toBe(303);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0][0].to).toBeUndefined(); // the site's own inbox (CONTACT_RECIPIENT_EMAIL)
    expect(sendEmail.mock.calls[0][0].text).toContain("Kölsch (https://soundcloud.com/kolsch)");

    updateFollowsByManageToken.mockResolvedValue({ ok: true, newRequests: [] });
    const manage = await (await import("./manage/route")).POST(post("https://x.test/m", { token: "m".repeat(43), add: [ARTIST] }));
    expect(await manage.json()).toEqual({ ok: true });
    expect(sendEmail).toHaveBeenCalledTimes(1); // adding an artist sends nothing
  });
});

describe("POST /api/artist-alerts/run", () => {
  it("requires the sync token and returns counts only", async () => {
    process.env.SYNC_TRIGGER_TOKEN = "secret";
    process.env.ARTIST_ALERTS_MODE = "observe";
    runArtistAlerts.mockResolvedValue({ mode: "observe", reconcile: { events: 3 } });
    const { POST } = await import("./run/route");
    expect((await POST(post("https://x.test/run", undefined, { "x-sync-token": "wrong" }))).status).toBe(401);
    const res = await POST(post("https://x.test/run", undefined, { "x-sync-token": "secret" }));
    expect(await res.json()).toEqual({ mode: "observe", reconcile: { events: 3 } });
    expect(runArtistAlerts).toHaveBeenCalledWith("observe", expect.any(Function));
  });

  it("GET is Vercel Cron's call: accepts only Authorization: Bearer CRON_SECRET", async () => {
    process.env.CRON_SECRET = "cron-secret";
    process.env.ARTIST_ALERTS_MODE = "observe";
    runArtistAlerts.mockResolvedValue({ mode: "observe" });
    const { GET } = await import("./run/route");
    const get = (headers: Record<string, string>) => new NextRequest("https://x.test/run", { method: "GET", headers });
    expect((await GET(get({}))).status).toBe(401);
    expect((await GET(get({ authorization: "Bearer wrong" }))).status).toBe(401);
    expect(runArtistAlerts).not.toHaveBeenCalled();
    const res = await GET(get({ authorization: "Bearer cron-secret" }));
    expect(res.status).toBe(200);
    expect(runArtistAlerts).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/artist-alerts/unsubscribe", () => {
  it("unsubscribes a well-formed token in any mode and ignores anything else", async () => {
    const { POST } = await import("./unsubscribe/route");
    await POST(post(`https://x.test/u?token=${"a".repeat(43)}`));
    await POST(post("https://x.test/u?token=short"));
    expect(unsubscribeArtistAlerts).toHaveBeenCalledTimes(1);
  });

  it("confirms by email once, after the deletion, with a link to sign up again and no token", async () => {
    process.env.ARTIST_ALERTS_MODE = "live";
    const { POST } = await import("./unsubscribe/route");
    const url = `https://x.test/u?token=${"a".repeat(43)}`;
    unsubscribeArtistAlerts.mockResolvedValueOnce({ email: "a@example.test" }).mockResolvedValue(null);
    const form = new FormData();
    form.set("from", "manage");
    const res = await POST(new NextRequest(url, { method: "POST", body: form }));
    expect(res.headers.get("location")).toBe("https://x.test/artists?unsubscribed=1");
    await POST(post(url)); // clicked again: nothing left to delete
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const sent = sendEmail.mock.calls[0][0];
    expect(sent).toMatchObject({ to: "a@example.test", subject: "You're unsubscribed from Artist Alerts", replyTo: "hello@electroniccph.com" });
    expect(sent.text).toMatch(/\/artists$/);
    expect(sent.text + sent.html).not.toContain("token=");
    expect(sendEmail.mock.invocationCallOrder[0]).toBeGreaterThan(unsubscribeArtistAlerts.mock.invocationCallOrder[0]);
  });

  it("a failed confirmation email doesn't affect the unsubscribe, and the address isn't logged", async () => {
    process.env.ARTIST_ALERTS_MODE = "live";
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    unsubscribeArtistAlerts.mockResolvedValue({ email: "a@example.test" });
    sendEmail.mockRejectedValue(new Error("rejected a@example.test"));
    const { POST } = await import("./unsubscribe/route");
    expect((await POST(post(`https://x.test/u?token=${"a".repeat(43)}`))).status).toBe(200);
    expect(JSON.stringify(error.mock.calls)).not.toContain("example.test");
    error.mockRestore();
  });

  it("while Artist Alerts is off, unsubscribing works but sends nothing", async () => {
    unsubscribeArtistAlerts.mockResolvedValue({ email: "a@example.test" });
    const { POST } = await import("./unsubscribe/route");
    expect((await POST(post(`https://x.test/u?token=${"a".repeat(43)}`))).status).toBe(200);
    expect(sendEmail).not.toHaveBeenCalled();
  });
});
