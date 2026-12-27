import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildAlertEmail, buildConfirmEmail, buildManageLinkEmail, buildRequestResultEmail } from "./artistAlerts/emailContent";
import { EMAIL_CONTACT_TEXT, EMAIL_SIGNATURE_IMAGE_URL } from "./emailSignature";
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
    expect(html).toMatch(/<a href="https:\/\/www\.electroniccph\.com" [^>]*><img [^>]*width="600"[^>]*max-width:600px[^>]*><\/a>(<\/div>|<\/td><\/tr><\/table>)\n<\/body>/);
    expect(text).not.toContain(EMAIL_SIGNATURE_IMAGE_URL);
  });

  it.each(Object.entries(emails))("%s: the contact address is given once, in both parts", (name, { html, text }) => {
    const visible = html.replace(/<[^>]*>/g, "");
    expect(visible.split("hello@electroniccph.com")).toHaveLength(2);
    expect(text.split("hello@electroniccph.com")).toHaveLength(2);
    if (name === "request rejected") {
      // Its own text already gives the address.
      expect(visible).toContain("This is an automated email.");
      expect(text.endsWith("\n\nThis is an automated email.")).toBe(true);
    } else {
      expect(visible).toContain("This is an automated email. If you have any questions, please contact us at hello@electroniccph.com.");
      expect(html).toContain('href="mailto:hello@electroniccph.com"');
      expect(text.endsWith(`\n\n${EMAIL_CONTACT_TEXT}`)).toBe(true);
    }
  });

  it("the first signature image stays, for emails already delivered", () => {
    expect(existsSync("public/brand/email-signature.png")).toBe(true);
  });

  it("the image file exists at the path the URL points to", () => {
    expect(existsSync(`public${new URL(EMAIL_SIGNATURE_IMAGE_URL).pathname}`)).toBe(true);
  });

  it("newsletter confirmation: agreed wording, HTML part has the same link", () => {
    const { subject, text, html } = emails["newsletter confirmation"];
    const url = `https://www.electroniccph.com/newsletter/confirm?token=${token}`;
    expect(subject).toBe("Confirm your Electronic CPH newsletter subscription");
    expect(text).toBe(
      `To send you the Electronic CPH weekly newsletter (upcoming electronic music events in Copenhagen, filtered by the genres you choose). You can unsubscribe at any time.\n\nConfirm your subscription:\n\n${url}\n\nIf you didn't request this, you can ignore this email — you won't be subscribed unless you click the link.\n\nThis is an automated email. If you have any questions, please contact us at hello@electroniccph.com.`,
    );
    expect(html).toContain(`href="${url}"`);
  });
});
