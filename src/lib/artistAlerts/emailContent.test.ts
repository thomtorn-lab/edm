import { describe, expect, it } from "vitest";
import { buildAlertEmail, manageUrl, unsubscribeUrl } from "./emailContent";

const TOKEN = "a".repeat(43);

describe("buildAlertEmail", () => {
  const email = buildAlertEmail({
    manageToken: TOKEN,
    events: [{ artistName: "Daria Kolosova", title: "Night", slug: "night", startDatetime: new Date("2026-12-05T22:00:00Z"), venueName: "Culture Box" }],
  });

  it("links Unsubscribe in the body to the manage page (GET-safe), never to the POST-only API", () => {
    expect(email.text).toContain(`Unsubscribe and delete my data: ${manageUrl(TOKEN)}#unsubscribe`);
    expect(email.html).toContain(`href="${manageUrl(TOKEN)}#unsubscribe"`);
    expect(email.text).not.toContain(unsubscribeUrl(TOKEN));
    expect(email.html).not.toContain(unsubscribeUrl(TOKEN));
  });

  it("keeps the one-click target for the List-Unsubscribe header", () => {
    expect(unsubscribeUrl(TOKEN)).toBe(`https://www.electroniccph.com/api/artist-alerts/unsubscribe?token=${TOKEN}`);
  });
});

describe("artist request and manage emails (2026-11-06)", () => {
  const token = "m".repeat(43);

  it("approved request: the agreed subject and body, plus a personal manage link", async () => {
    const { buildRequestResultEmail } = await import("./emailContent");
    const e = buildRequestResultEmail({ artistName: "Kölsch", approved: true, manageToken: token });
    expect(e.subject).toBe("You're now following Kölsch");
    expect(e.text).toContain("Your artist request has been approved. You're now following Kölsch on ElectronicCPH.");
    expect(e.text).toContain("We'll email you when new events featuring Kölsch are added.");
    expect(e.text).toContain(`/artists/manage?token=${token}`);
  });

  it("rejected request: the agreed wording, manage link and contact address", async () => {
    const { buildRequestResultEmail } = await import("./emailContent");
    const e = buildRequestResultEmail({ artistName: "Teskey Brothers", approved: false, manageToken: token });
    expect(e.subject).toBe("We couldn't add the artist you suggested");
    expect(e.text.startsWith("Hi,\n\nThanks for suggesting an artist!")).toBe(true);
    expect(e.text).toContain("You won\u2019t receive event alerts for this artist, but you can still follow other artists on ElectronicCPH.");
    expect(e.text).toContain(`Manage your Artist Alerts: ${manageUrl(token)}`);
    expect(e.text).toContain("contact us at hello@electroniccph.com.");
    expect(e.text).toContain("Best regards,\nElectronicCPH\n\nUnsubscribe and delete my data: ");
    expect(e.html).toContain("contact us at hello@electroniccph.com.");
    expect(e.html).toContain("Thanks for suggesting an artist!");
    // The requested name is unchecked text from a visitor: nowhere in the email.
    expect(JSON.stringify(e)).not.toContain("Teskey");
  });

  it("manage link holds only the token; picks in links emailed earlier can still be read", async () => {
    const { buildManageLinkEmail, decodeRequestPicks } = await import("./emailContent");
    const e = buildManageLinkEmail({ manageToken: token, hasSuggestions: true });
    expect(e.text).toContain("add the artists you picked");
    expect(e.text).toContain(`/artists/manage?token=${token}\n`);
    expect(buildManageLinkEmail({ manageToken: token }).text).not.toContain("you picked");
    const old = Buffer.from(JSON.stringify([{ name: "Kölsch", profileUrl: null }]), "utf8").toString("base64url");
    expect(decodeRequestPicks(old)).toEqual([{ name: "Kölsch", profileUrl: null }]);
    expect(decodeRequestPicks("not base64 json")).toEqual([]);
  });

  it("the confirmation email names every pending artist", async () => {
    const { buildConfirmEmail } = await import("./emailContent");
    const names = Array.from({ length: 14 }, (_, i) => `Artist ${i + 1}`);
    const e = buildConfirmEmail({ confirmToken: "c".repeat(43), artistNames: names, hasRequests: false });
    const paragraphs = [
      "Once confirmed, you'll receive an email whenever a new event featuring an artist you follow is listed on ElectronicCPH.",
      "No newsletters. You can manage the artists you follow or unsubscribe at any time.",
      `Your selected artists: ${names.join(", ")}`,
      "You can add more artists now and confirm all your selections using the same link.",
    ];
    expect(e.text.startsWith(`${paragraphs.join("\n\n")}\n\n`)).toBe(true);
    expect(e.html).toContain(paragraphs.map((p) => `<p>${p}</p>`).join("\n"));
    expect(e.subject).toBe("Confirm your ElectronicCPH Artist Alerts");
    expect(e.text).toContain("Confirm your Artist Alerts:\nhttp");
    expect(e.html).toContain(">Confirm your Artist Alerts</a>");
    const ignore = "If you didn't request this, simply ignore this email. Your unconfirmed registration will be automatically deleted after 7 days.";
    expect(e.text.endsWith(`\n\n${ignore}`)).toBe(true);
    expect(e.html).toContain(`<p style="color:#666;font-size:12px;">${ignore}</p>`);
  });

  it("the confirmation email mentions suggested artists without naming them", async () => {
    const { buildConfirmEmail } = await import("./emailContent");
    const line = "Your artist suggestions are shown on the confirmation page.";
    const both = buildConfirmEmail({ confirmToken: "c".repeat(43), artistNames: ["Ayla"], hasRequests: true });
    expect(both.text).toContain(`Your selected artists: Ayla\n\n${line}\n\n`);
    expect(both.html).toContain(`<p>Your selected artists: Ayla</p>\n<p>${line}</p>\n`);
    const only = buildConfirmEmail({ confirmToken: "c".repeat(43), artistNames: [], hasRequests: true });
    expect(only.text).toContain(line);
    expect(only.text + only.html).not.toContain("Your selected artists");
  });

  it("the confirmation email has no manage link", async () => {
    const { buildConfirmEmail } = await import("./emailContent");
    expect(buildConfirmEmail({ confirmToken: "c".repeat(43), artistNames: ["Ayla"], hasRequests: false }).text).not.toContain("/artists/manage");
  });
});

describe("HTML link text (2026-11-11)", () => {
  const token = "m".repeat(43);
  const linkTexts = (html: string) => [...html.matchAll(/<a [^>]*>([^<]*)<\/a>/g)].map((m) => m[1]);

  it("alert: the event name is an underlined, coloured link to the event page", () => {
    const e = buildAlertEmail({
      manageToken: token,
      events: [{ artistName: "Daria Kolosova", title: "Night", slug: "night", startDatetime: new Date("2026-12-05T22:00:00Z"), venueName: "Culture Box" }],
    });
    expect(e.html).toMatch(/<a href="[^"]*\/events\/night\?utm_source=artist-alert&amp;utm_medium=email" style="color:#ab9be0;text-decoration:underline;">Night<\/a>/);
  });

  it("manage-link and request-result emails show a link text, never the bare URL", async () => {
    const { buildManageLinkEmail, buildRequestResultEmail } = await import("./emailContent");
    const emails = [
      buildManageLinkEmail({ manageToken: token }),
      buildManageLinkEmail({ manageToken: token, hasSuggestions: true }),
      buildRequestResultEmail({ artistName: "Kölsch", approved: true, manageToken: token }),
      buildRequestResultEmail({ artistName: "Kölsch", approved: false, manageToken: token }),
    ];
    expect(emails.map((e) => linkTexts(e.html).join())).toEqual(emails.map(() => "Manage your Artist Alerts,Unsubscribe and delete my data"));
    for (const e of emails) {
      expect(e.html).toContain(`/artists/manage?token=${token}`); // same destination, in the href
      expect(e.html.replace(/href="[^"]*"/g, "")).not.toContain("token="); // not visible
      expect(e.text).toContain(`/artists/manage?token=${token}`); // plain-text fallback keeps the URL
    }
  });

  it("every subscriber email writes ElectronicCPH and Artist Alerts throughout", async () => {
    const { buildAlertEmail, buildConfirmEmail, buildManageLinkEmail, buildRequestResultEmail } = await import("./emailContent");
    const event = { artistName: "Kölsch", title: "Night", slug: "night", startDatetime: new Date("2027-02-05T22:00:00Z"), venueName: "Culture Box" };
    const alert = buildAlertEmail({ events: [event], manageToken: token });
    for (const part of [alert.text, alert.html]) expect(part).toContain("New on ElectronicCPH for an artist you follow:");
    const emails = [alert, buildConfirmEmail({ confirmToken: token, artistNames: ["Kölsch"], hasRequests: false }), buildManageLinkEmail({ manageToken: token }), buildManageLinkEmail({ manageToken: token, hasSuggestions: true }), ...[true, false].map((approved) => buildRequestResultEmail({ artistName: "Kölsch", approved, manageToken: token }))];
    // The shared signature image's alt text is not part of this.
    for (const e of emails) expect(e.subject + e.text + e.html.replace(/<img [^>]*>/g, "")).not.toMatch(/Electronic CPH|artist alerts/);
  });

  it("every email to a confirmed subscriber ends with one unsubscribe link to the manage page; the others have none", async () => {
    const { buildAlertEmail, buildConfirmEmail, buildManageLinkEmail, buildRequestResultEmail, buildUnsubscribedEmail, buildAdminRequestEmail, buildAdminReviewEmail } = await import("./emailContent");
    const event = { artistName: "Kölsch", title: "Night", slug: "night", startDatetime: new Date("2027-02-05T22:00:00Z"), venueName: "Culture Box" };
    const url = `${manageUrl(token)}#unsubscribe`;
    const toConfirmed = [
      buildAlertEmail({ events: [event], manageToken: token }),
      buildManageLinkEmail({ manageToken: token }),
      buildManageLinkEmail({ manageToken: token, hasSuggestions: true }),
      buildRequestResultEmail({ artistName: "Kölsch", approved: true, manageToken: token }),
      buildRequestResultEmail({ artistName: "Kölsch", approved: false, manageToken: token }),
    ];
    for (const e of toConfirmed) {
      expect(e.text.endsWith(`\n\nUnsubscribe and delete my data: ${url}`)).toBe(true);
      expect(e.text.match(/unsubscribe and delete/gi)).toHaveLength(1);
      expect(e.html.match(/>[^<]*unsubscribe[^<]*</gi)).toEqual([">Unsubscribe and delete my data<"]);
      // Below the signature, with nothing after it.
      const belowSignature = e.html.slice(e.html.lastIndexOf("<img "));
      expect(belowSignature).toContain(`<a href="${url}"`);
      expect(belowSignature.replace(/<[^>]*>/g, "").trim()).toBe("Unsubscribe and delete my data");
      expect(e.html + e.text).not.toContain("/api/artist-alerts/unsubscribe");
    }
    const others = [
      buildConfirmEmail({ confirmToken: token, artistNames: ["Kölsch"], hasRequests: false }),
      buildUnsubscribedEmail(),
      buildAdminRequestEmail({ requests: [{ displayName: "Kölsch", profileUrl: null }] }),
      buildAdminReviewEmail({ items: [{ eventTitle: "Night", displayName: "Kölsch", reason: null }], approvalHours: 72 }),
    ];
    for (const e of others) expect(e.html + e.text).not.toContain("Unsubscribe and delete my data");
  });
});
