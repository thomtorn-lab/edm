import { SITE_URL } from "./siteUrl";

/**
 * The image signature at the bottom of every user-facing email. Added by the
 * email builders, not at send time: queued newsletters and artist alerts are
 * stored fully built and retried with the same idempotency key, so their
 * content must not change between attempts. Plain-text parts carry no
 * signature.
 *
 * Emails already delivered load their image from public/brand, so a new
 * design gets a new file name and the old files stay (email-signature.png is
 * the first version, 2026-12-27).
 */
export const EMAIL_SIGNATURE_IMAGE_URL = `${SITE_URL}/brand/email-signature-600.png`;

/** The site's ordinary inbox: used as Reply-To on every user-facing email. */
export const CONTACT_EMAIL = "hello@electroniccph.com";

// width="600" is for Outlook desktop, which ignores max-width.
const SIGNATURE_LINK = `<a href="${SITE_URL}" style="display:block;max-width:600px;text-decoration:none;"><img src="${EMAIL_SIGNATURE_IMAGE_URL}" width="600" alt="Electronic CPH – Copenhagen Electronic Music – electroniccph.com" style="display:block;width:100%;max-width:600px;height:auto;border:0;"></a>`;

/** For the plain white emails: the image's edge lines up with the text. */
export const EMAIL_SIGNATURE_HTML = `<div style="margin-top:24px;">${SIGNATURE_LINK}</div>`;

/**
 * For the dark emails with a centred 560px column (newsletter, artist alert).
 * The image has its own dark margin, so it is set wider than the column: that
 * lines the logo up with the text.
 */
export const EMAIL_SIGNATURE_COLUMN_HTML = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;margin:0 auto;"><tr><td style="padding:12px 0 24px;">${SIGNATURE_LINK}</td></tr></table>`;
