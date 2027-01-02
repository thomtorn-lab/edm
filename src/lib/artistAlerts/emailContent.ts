import { formatRowDateLabel, formatStartTimeLabel } from "../format";
import { CONTACT_EMAIL, EMAIL_SIGNATURE_COLUMN_HTML, EMAIL_SIGNATURE_HTML } from "../emailSignature";
import { SITE_URL } from "../siteUrl";
import { ARTIST_ALERTS_CONSENT_TERMS } from "./config";

/**
 * Artist Alerts email bodies. Plain and short on purpose: the email names
 * the artist, the event, date and venue, and links to the event page — the
 * site, not the email, is where the event is shown. No images
 * except the shared signature, no tracking.
 */

export function manageUrl(token: string): string {
  return `${SITE_URL}/artists/manage?token=${token}`;
}

/** One-click unsubscribe target (List-Unsubscribe + RFC 8058 POST). */
export function unsubscribeUrl(token: string): string {
  return `${SITE_URL}/api/artist-alerts/unsubscribe?token=${token}`;
}

export function confirmUrl(token: string): string {
  return `${SITE_URL}/artists/confirm?token=${token}`;
}

export function eventUrl(slug: string): string {
  return `${SITE_URL}/events/${slug}?utm_source=artist-alert&utm_medium=email`;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * Last in every email to a confirmed subscriber, below the signature. It opens
 * the manage page at its unsubscribe button: a link in the body is followed
 * with GET, which never unsubscribes (link scanners).
 */
const UNSUBSCRIBE_LABEL = "Unsubscribe and delete my data";
const unsubscribePageUrl = (manageToken: string) => `${manageUrl(manageToken)}#unsubscribe`;
const unsubscribeText = (manageToken: string) => `${UNSUBSCRIBE_LABEL}: ${unsubscribePageUrl(manageToken)}`;
const unsubscribeAnchor = (manageToken: string, color: string) => `<a href="${escapeHtml(unsubscribePageUrl(manageToken))}" style="color:${color};font-size:12px;">${UNSUBSCRIBE_LABEL}</a>`;
/** For the plain white emails. */
const unsubscribeHtml = (manageToken: string) => `<p style="margin:16px 0 0;">${unsubscribeAnchor(manageToken, "#666666")}</p>`;
/** For the dark alert email: in line with its 560px column. */
const unsubscribeColumnHtml = (manageToken: string) =>
  `<table role="presentation" width="100%" style="max-width:560px;margin:0 auto;padding:0 16px 24px;"><tr><td>${unsubscribeAnchor(manageToken, "#999999")}</td></tr></table>`;

export interface AlertEmailEvent {
  artistName: string;
  title: string;
  slug: string;
  startDatetime: Date;
  endDatetime?: Date | null;
  venueName: string;
}

export interface EmailContent {
  subject: string;
  html: string;
  text: string;
}

export function buildAlertEmail(input: { events: AlertEmailEvent[]; manageToken: string }): EmailContent {
  const { events, manageToken } = input;
  const artistNames = [...new Set(events.map((e) => e.artistName))];
  const subject =
    events.length === 1
      ? `${events[0].artistName} — new event in Copenhagen`
      : `New events with ${artistNames.slice(0, 2).join(" and ")}${artistNames.length > 2 ? " and more" : ""}`;

  const lines = events.map((e) => ({
    e,
    url: eventUrl(e.slug),
    when: `${formatRowDateLabel(e.startDatetime.toISOString())} ${formatStartTimeLabel({ startDatetime: e.startDatetime.toISOString(), endDatetime: e.endDatetime?.toISOString() ?? null })}`,
  }));

  const text = [
    "New on ElectronicCPH for an artist you follow:",
    "",
    ...lines.flatMap(({ e, url, when }) => [`${e.artistName}: ${e.title}`, `${when} · ${e.venueName}`, url, ""]),
    `Change your artists: ${manageUrl(manageToken)}`,
    "",
    // One-click unsubscribe stays in the List-Unsubscribe header (POST).
    unsubscribeText(manageToken),
  ].join("\n");

  const rows = lines
    .map(
      ({ e, url, when }) => `
      <tr><td style="padding:10px 0;border-bottom:1px solid #2a2a2a;">
        <div style="color:#999999;font-size:13px;">${escapeHtml(e.artistName)}</div>
        <div style="font-weight:600;"><a href="${escapeHtml(url)}" style="color:#ab9be0;text-decoration:underline;">${escapeHtml(e.title)}</a></div>
        <div style="color:#999999;font-size:13px;margin-top:2px;">${escapeHtml(when)} &middot; ${escapeHtml(e.venueName)}</div>
      </td></tr>`,
    )
    .join("");

  const html = `<!doctype html>
<html>
<body style="margin:0;padding:0;background:#0a0a0a;color:#f5f5f5;font-family:-apple-system,Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" style="max-width:560px;margin:0 auto;padding:24px 16px;">
    <tr><td style="font-size:15px;padding-bottom:8px;">New on ElectronicCPH for an artist you follow:</td></tr>
    ${rows}
    <tr><td style="padding-top:20px;color:#999999;font-size:12px;">
      <a href="${escapeHtml(manageUrl(manageToken))}" style="color:#999999;">Change your artists</a>
    </td></tr>
  </table>
  ${EMAIL_SIGNATURE_COLUMN_HTML}
  ${unsubscribeColumnHtml(manageToken)}
</body>
</html>`;

  return { subject, html, text };
}

const CONFIRM_LEAD = "Once confirmed, you'll receive an email whenever a new event featuring an artist you follow is listed on ElectronicCPH.";
const CONFIRM_COVERS_LATER = "You can add more artists now and confirm all your selections using the same link.";

const CONFIRM_REQUESTS = "Your artist suggestions are shown on the confirmation page.";

/** `artistNames` holds listed artists only. A suggested name is whatever a visitor typed, so it never goes into an email to an address that may not be theirs. */
export function buildConfirmEmail(input: { confirmToken: string; artistNames: string[]; hasRequests: boolean }): EmailContent {
  const url = confirmUrl(input.confirmToken);
  const names = input.artistNames.join(", ");
  const text = [
    CONFIRM_LEAD,
    "",
    ARTIST_ALERTS_CONSENT_TERMS,
    "",
    ...(names ? [`Your selected artists: ${names}`, ""] : []),
    ...(input.hasRequests ? [CONFIRM_REQUESTS, ""] : []),
    CONFIRM_COVERS_LATER,
    "",
    "Confirm your Artist Alerts:",
    url,
    "",
    "If you didn't request this, simply ignore this email. Your unconfirmed registration will be automatically deleted after 7 days.",
  ].join("\n");
  const html = `<!doctype html><html><body style="font-family:-apple-system,Helvetica,Arial,sans-serif;">
<p>${escapeHtml(CONFIRM_LEAD)}</p>
<p>${escapeHtml(ARTIST_ALERTS_CONSENT_TERMS)}</p>
${names ? `<p>Your selected artists: ${escapeHtml(names)}</p>\n` : ""}${input.hasRequests ? `<p>${CONFIRM_REQUESTS}</p>\n` : ""}<p>${escapeHtml(CONFIRM_COVERS_LATER)}</p>
<p><a href="${escapeHtml(url)}">Confirm your Artist Alerts</a></p>
<p style="color:#666;font-size:12px;">If you didn't request this, simply ignore this email. Your unconfirmed registration will be automatically deleted after 7 days.</p>
${EMAIL_SIGNATURE_HTML}
</body></html>`;
  return { subject: "Confirm your ElectronicCPH Artist Alerts", html, text };
}

/** Manage links emailed before 2026-12-30 carry the picks themselves (`add`/`req`) and keep working. Anything malformed is ignored. */
export function decodeRequestPicks(raw: string | undefined): unknown {
  if (!raw || raw.length > 4000) return [];
  try {
    return JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    return [];
  }
}

/** Manage link for a confirmed subscriber (public form used again, or "Manage Artist Alerts"). */
export function buildManageLinkEmail(input: { manageToken: string; hasSuggestions?: boolean }): EmailContent {
  const url = manageUrl(input.manageToken);
  const lead = input.hasSuggestions ? "Open your Artist Alerts to add the artists you picked. If you pick more on the site, they'll be there too:" : "Manage the artists you follow on ElectronicCPH:";
  const text = [lead, url, "", "If you didn't ask for this, you can ignore this email.", "", unsubscribeText(input.manageToken)].join("\n");
  const html = `<!doctype html><html><body style="font-family:-apple-system,Helvetica,Arial,sans-serif;">
<p>${escapeHtml(lead)}</p>
<p><a href="${escapeHtml(url)}">Manage your Artist Alerts</a></p>
<p style="color:#666;font-size:12px;">If you didn't ask for this, you can ignore this email.</p>
${EMAIL_SIGNATURE_HTML}
${unsubscribeHtml(input.manageToken)}
</body></html>`;
  return { subject: "Your ElectronicCPH Artist Alerts", html, text };
}

/** One result email per requester when an admin approves or rejects a requested artist. Only an approved name is in it: a rejected one is unchecked text from a visitor. */
export function buildRequestResultEmail(input: { artistName: string; approved: boolean; manageToken: string }): EmailContent {
  const url = manageUrl(input.manageToken);
  const name = input.artistName;
  if (!input.approved) return buildRequestRejectedEmail(input.manageToken);
  const subject = `You're now following ${name}`;
  const body = [`Your artist request has been approved. You're now following ${name} on ElectronicCPH.`, "", `We'll email you when new events featuring ${name} are added.`];
  const text = [...body, "", `Manage your Artist Alerts: ${url}`, "", unsubscribeText(input.manageToken)].join("\n");
  const html = `<!doctype html><html><body style="font-family:-apple-system,Helvetica,Arial,sans-serif;">
${body.filter(Boolean).map((l) => `<p>${escapeHtml(l)}</p>`).join("\n")}
<p><a href="${escapeHtml(url)}">Manage your Artist Alerts</a></p>
${EMAIL_SIGNATURE_HTML}
${unsubscribeHtml(input.manageToken)}
</body></html>`;
  return { subject, html, text };
}

/** Rejected artist request: the agreed wording (2026-11-11) without the requested name, manage link mid-body. */
function buildRequestRejectedEmail(manageToken: string): EmailContent {
  const url = manageUrl(manageToken);
  const intro = [
    "Hi,",
    "Thanks for suggesting an artist!",
    "Unfortunately, we couldn\u2019t add this artist to ElectronicCPH at this time. This may be because we couldn\u2019t verify the artist\u2019s identity or confirm that the profile matches our focus on Copenhagen\u2019s electronic music scene.",
    "You won\u2019t receive event alerts for this artist, but you can still follow other artists on ElectronicCPH.",
  ];
  const contact = `If you think we\u2019ve missed something or have a question, feel free to contact us at ${CONTACT_EMAIL}.`;
  const text = [...intro, `Manage your Artist Alerts: ${url}`, contact, "Best regards,\nElectronicCPH", unsubscribeText(manageToken)].join("\n\n");
  const html = `<!doctype html><html><body style="font-family:-apple-system,Helvetica,Arial,sans-serif;">
${intro.map((l) => `<p>${escapeHtml(l)}</p>`).join("\n")}
<p><a href="${escapeHtml(url)}">Manage your Artist Alerts</a></p>
<p>${escapeHtml(contact)}</p>
<p>Best regards,<br>ElectronicCPH</p>
${EMAIL_SIGNATURE_HTML}
${unsubscribeHtml(manageToken)}
</body></html>`;
  return { subject: "We couldn't add the artist you suggested", html, text };
}

/** To the site's own inbox when a request first gets a confirmed requester. */
export function buildAdminRequestEmail(input: { requests: { displayName: string; profileUrl: string | null }[] }): EmailContent {
  const lines = input.requests.map((r) => `- ${r.displayName}${r.profileUrl ? ` (${r.profileUrl})` : ""}`);
  const text = ["New artist request on Electronic CPH:", "", ...lines, "", `Review it: ${SITE_URL}/admin/artists`].join("\n");
  return { subject: `Artist request: ${input.requests.map((r) => r.displayName).join(", ")}`, html: "", text };
}

/** To the site's own inbox when a followed artist's new appearance needs an admin (e.g. a short name). */
export function buildAdminReviewEmail(input: { items: { eventTitle: string; displayName: string; reason: string | null }[]; approvalHours: number }): EmailContent {
  const lines = input.items.map((i) => `- ${i.displayName} at ${i.eventTitle}${i.reason ? ` (${i.reason})` : ""}`);
  const text = [
    "A followed artist was just listed, but the match needs a check before anyone is alerted:",
    "",
    ...lines,
    "",
    `Confirm or reject within ${input.approvalHours} hours, or followers won't get an alert for it: ${SITE_URL}/admin/artists`,
  ].join("\n");
  return { subject: `Artist check needed: ${[...new Set(input.items.map((i) => i.displayName))].join(", ")}`, html: "", text };
}

/** A requester's identification link: a SoundCloud profile or a Spotify artist page, normalised; anything else is refused. Never fetched. */
export function normalizeProfileUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const v = raw.trim();
  const sc = /^https?:\/\/(?:www\.|m\.)?soundcloud\.com\/([A-Za-z0-9_-]{2,64})\/?(?:[?#].*)?$/i.exec(v);
  if (sc) return `https://soundcloud.com/${sc[1].toLowerCase()}`;
  const sp = /^https?:\/\/open\.spotify\.com\/(?:intl-[a-z]{2}\/)?artist\/([A-Za-z0-9]{22})(?:[/?#].*)?$/.exec(v);
  if (sp) return `https://open.spotify.com/artist/${sp[1]}`;
  return null;
}

/** The last email: sent once, after an unsubscribe has deleted everything. The link is the public signup, with no token. */
export function buildUnsubscribedEmail(): EmailContent {
  const lead = "You're unsubscribed from Artist Alerts, and your data has been deleted.";
  const url = `${SITE_URL}/artists`;
  const text = [lead, "", "You can sign up again at any time:", url].join("\n");
  const html = `<!doctype html><html><body style="font-family:-apple-system,Helvetica,Arial,sans-serif;">
<p>${escapeHtml(lead)}</p>
<p>You can <a href="${escapeHtml(url)}">sign up again</a> at any time.</p>
${EMAIL_SIGNATURE_HTML}
</body></html>`;
  return { subject: "You're unsubscribed from Artist Alerts", html, text };
}
