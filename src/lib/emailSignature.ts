import { SITE_URL } from "./siteUrl";

/**
 * The contact line and image signature at the bottom of every user-facing
 * email. Added by the email builders, not at send time: queued newsletters
 * and artist alerts are stored fully built and retried with the same
 * idempotency key, so their content must not change between attempts.
 *
 * Emails already delivered load their image from public/brand, so a new
 * design gets a new file name and the old files stay (email-signature.png is
 * the first version, 2026-12-27).
 */
export const EMAIL_SIGNATURE_IMAGE_URL = `${SITE_URL}/brand/email-signature-600.png`;

/** The site's ordinary inbox: shown in the contact line and used as Reply-To on every user-facing email. */
export const CONTACT_EMAIL = "hello@electroniccph.com";

const AUTOMATED_NOTE = "This is an automated email.";
const CONTACT_LEAD = `${AUTOMATED_NOTE} If you have any questions, please contact us at`;

/** Last line of the plain-text part. */
export const EMAIL_CONTACT_TEXT = `${CONTACT_LEAD} ${CONTACT_EMAIL}.`;
/** The same, for an email whose own text already gives the contact address. */
export const EMAIL_AUTOMATED_TEXT = AUTOMATED_NOTE;

function contactLine(color: string): string {
  return `${CONTACT_LEAD} <a href="mailto:${CONTACT_EMAIL}" style="color:${color};text-decoration:underline;">${CONTACT_EMAIL}</a>.`;
}

// width="600" is for Outlook desktop, which ignores max-width.
const SIGNATURE_LINK = `<a href="${SITE_URL}" style="display:block;max-width:600px;text-decoration:none;"><img src="${EMAIL_SIGNATURE_IMAGE_URL}" width="600" alt="Electronic CPH – Copenhagen Electronic Music – electroniccph.com" style="display:block;width:100%;max-width:600px;height:auto;border:0;"></a>`;

function plainSignature(line: string): string {
  return `<div style="margin-top:24px;"><p style="margin:0 0 12px;color:#666666;font-size:13px;line-height:1.5;">${line}</p>${SIGNATURE_LINK}</div>`;
}

/** For the plain white emails: the image's edge lines up with the text. */
export const EMAIL_SIGNATURE_HTML = plainSignature(contactLine("#666666"));
/** The same, for an email whose own text already gives the contact address. */
export const EMAIL_SIGNATURE_NO_CONTACT_HTML = plainSignature(AUTOMATED_NOTE);

/**
 * For the dark emails with a centred 560px column (newsletter, artist alert).
 * The image has its own dark margin, so it is set wider than the column: that
 * lines the logo up with the text.
 */
export const EMAIL_SIGNATURE_COLUMN_HTML = `<table role="presentation" width="100%" style="max-width:560px;margin:0 auto;padding:0 16px;"><tr><td style="color:#999999;font-size:13px;line-height:1.5;">${contactLine("#999999")}</td></tr></table><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;margin:0 auto;"><tr><td style="padding:12px 0 24px;">${SIGNATURE_LINK}</td></tr></table>`;
