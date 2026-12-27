import { SITE_URL } from "./siteUrl";

/**
 * The image signature at the bottom of every user-facing email. Added by the
 * email builders, not at send time: queued newsletters and artist alerts are
 * stored fully built and retried with the same idempotency key, so their
 * content must not change between attempts. Plain-text parts carry no
 * signature. The image is served from public/brand; keep its URL working,
 * because emails already delivered load it from there.
 */
export const EMAIL_SIGNATURE_IMAGE_URL = `${SITE_URL}/brand/email-signature.png`;

// width="400" is for Outlook desktop, which ignores max-width.
const SIGNATURE_LINK = `<a href="${SITE_URL}" style="display:block;max-width:400px;text-decoration:none;"><img src="${EMAIL_SIGNATURE_IMAGE_URL}" width="400" alt="Electronic CPH – Copenhagen Electronic Music – electroniccph.com" style="display:block;width:100%;max-width:400px;height:auto;border:0;"></a>`;

/** For the plain white emails: the image's edge lines up with the text. */
export const EMAIL_SIGNATURE_HTML = `<div style="margin-top:24px;">${SIGNATURE_LINK}</div>`;

/**
 * For the dark emails with a centred 560px column (newsletter, artist alert).
 * The image has its own dark margin, so the side padding is smaller than the
 * column's: that lines the logo up with the text.
 */
export const EMAIL_SIGNATURE_COLUMN_HTML = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;margin:0 auto;"><tr><td style="padding:0 7px 24px 7px;">${SIGNATURE_LINK}</td></tr></table>`;
