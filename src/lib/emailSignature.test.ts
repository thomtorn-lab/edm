import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildAlertEmail, buildConfirmEmail, buildManageLinkEmail, buildRequestResultEmail } from "./artistAlerts/emailContent";
import { EMAIL_SIGNATURE_IMAGE_URL } from "./emailSignature";
import { buildNewsletterConfirmEmail, buildNewsletterEmail } from "./newsletter/emailContent";

const token = "t".repeat(43);
const emails = {
  newsletter: buildNewsletterEmail({ genres: [], events: [], manageToken: token }),
  "newsletter confirmation": buildNewsletterConfirmEmail(token),
  "artist alert": buildAlertEmail({
    manageToken: token,
    events: [{ artistName: "Artist", title: "Night", slug: "night", startDatetime: new Date("2026-12-05T22:00:00Z"), venueName: "Culture Box" }],
  }),
  "artist alerts confirmation": buildConfirmEmail({ confirmToken: token, artistNames: ["Artist"] }),
  "manage link": buildManageLinkEmail({ manageToken: token }),
  "request approved": buildRequestResultEmail({ artistName: "Artist", approved: true, manageToken: token }),
  "request rejected": buildRequestResultEmail({ artistName: "Artist", approved: false, manageToken: token }),
};

describe("email signature", () => {
  it.each(Object.entries(emails))("%s: once, last in the body, linked to the site, not in the text part", (_name, { html, text }) => {
    expect(html.split(EMAIL_SIGNATURE_IMAGE_URL)).toHaveLength(2);
    expect(html).toMatch(/<a href="https:\/\/www\.electroniccph\.com" [^>]*><img [^>]*width="400"[^>]*max-width:400px[^>]*><\/a>(<\/div>|<\/td><\/tr><\/table>)\n<\/body>/);
    expect(text).not.toContain(EMAIL_SIGNATURE_IMAGE_URL);
  });

  it("the image file exists at the path the URL points to", () => {
    expect(existsSync(`public${new URL(EMAIL_SIGNATURE_IMAGE_URL).pathname}`)).toBe(true);
  });

  it("newsletter confirmation: text part unchanged, HTML part has the same link", () => {
    const { subject, text, html } = emails["newsletter confirmation"];
    const url = `https://www.electroniccph.com/newsletter/confirm?token=${token}`;
    expect(subject).toBe("Confirm your Electronic CPH newsletter subscription");
    expect(text).toBe(
      `To send you the Electronic CPH weekly newsletter (upcoming electronic music events in Copenhagen, filtered by the genres you choose). You can unsubscribe at any time.\n\nConfirm your subscription:\n\n${url}\n\nIf you didn't request this, you can ignore this email — you won't be subscribed unless you click the link.`,
    );
    expect(html).toContain(`href="${url}"`);
  });
});
