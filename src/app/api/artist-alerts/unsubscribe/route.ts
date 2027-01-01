import { NextRequest, NextResponse } from "next/server";
import { unsubscribeArtistAlerts } from "@/db/artistAlerts";
import { ARTIST_ALERTS_REPLY_TO, artistAlertsMode, emailAllowed } from "@/lib/artistAlerts/config";
import { buildUnsubscribedEmail } from "@/lib/artistAlerts/emailContent";
import { isWellFormedToken } from "@/lib/artistAlerts/tokens";
import { sendEmail } from "@/lib/email";
import { withSafeErrors } from "@/lib/safeErrors";

/**
 * One-click unsubscribe (List-Unsubscribe-Post, RFC 8058) and the manage
 * page's button. Deletes the subscriber and everything attached. Works in
 * every mode, so a link in an old email always unsubscribes. One email then
 * confirms it. The address is already deleted by then, so a failed send is
 * not retried and never affects the unsubscribe itself; a repeated click
 * finds nothing to delete and sends nothing.
 */
export async function POST(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("token");
  const deleted = isWellFormedToken(token) ? await withSafeErrors(() => unsubscribeArtistAlerts(token)) : null;
  if (deleted && emailAllowed(deleted.email, artistAlertsMode())) {
    const content = buildUnsubscribedEmail();
    try {
      await sendEmail({ to: deleted.email, subject: content.subject, text: content.text, html: content.html, replyTo: ARTIST_ALERTS_REPLY_TO });
    } catch {
      // Not the error itself: it could name the address that was just deleted.
      console.error("artist alerts unsubscribe: confirmation email not sent");
    }
  }
  // The manage page's own button gets a page back; one-click mail clients just get 200.
  const form = request.headers.get("content-type")?.includes("form") ? await request.formData().catch(() => null) : null;
  if (form?.get("from") === "manage") return NextResponse.redirect(new URL("/artists?unsubscribed=1", request.url), 303);
  return NextResponse.json({ ok: true });
}
