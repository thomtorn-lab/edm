import { NextRequest, NextResponse } from "next/server";
import { requestArtistAlerts, requestEmailAgain, undoEmailCount } from "@/db/artistAlerts";
import { ARTIST_ALERTS_REPLY_TO, artistAlertsMode, emailAllowed, subscriptionsEnabled } from "@/lib/artistAlerts/config";
import { buildConfirmEmail, buildManageLinkEmail } from "@/lib/artistAlerts/emailContent";
import {
  BUSY_MESSAGE,
  CLOSED_TEST_MESSAGE,
  NOTHING_TO_RESEND_MESSAGE,
  RATE_LIMITED_MESSAGE,
  RESEND_BUSY_MESSAGE,
  RESEND_FAILED_MESSAGE,
  RESEND_LIMIT_MESSAGE,
  SEND_FAILED_MESSAGE,
} from "@/lib/artistAlerts/messages";
import { parseIdList, parseRequests } from "@/lib/artistAlerts/requestParsing";
import { sendEmail } from "@/lib/email";
import { getClientIp, isRateLimited } from "@/lib/rateLimit";
import { isValidEmail } from "@/lib/validation";
import { describeError } from "@/lib/safeErrors";


/**
 * Artist Alerts signup. The picks are stored for every address; `emailSent`
 * says whether this request sent an email or an earlier one covers it. New
 * and confirmed addresses get the same answer (no disclosure of who is signed
 * up); only the email differs: a new or unconfirmed address gets the double
 * opt-in confirmation, a confirmed one its manage link, where the picks wait
 * until the subscriber presses Add. `resend: true` sends that email again.
 */
export async function POST(request: NextRequest) {
  const mode = artistAlertsMode();
  if (!subscriptionsEnabled(mode)) return NextResponse.json({ error: "Not available." }, { status: 404 });

  let body: Record<string, unknown>;
  try {
    const parsed = await request.json();
    if (typeof parsed !== "object" || parsed === null) throw new Error();
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }
  if (typeof body.company === "string" && body.company.trim() !== "") {
    console.info("artist alerts subscribe: spam trap filled; nothing stored or sent"); // no address or IP logged
    return NextResponse.json({ ok: true, emailSent: true }); // honeypot
  }

  const email = typeof body.email === "string" ? body.email.trim() : "";
  if (!isValidEmail(email) || email.length > 254) return NextResponse.json({ error: "Please enter a valid email address." }, { status: 400 });
  const artistIds = parseIdList(body.artistIds);
  const requests = parseRequests(body.requests);
  const resend = body.resend === true;
  if (!resend && artistIds.length === 0 && requests.length === 0) return NextResponse.json({ error: "Choose at least one artist." }, { status: 400 });
  if (!emailAllowed(email, mode)) {
    console.info("artist alerts subscribe: address not on the test allowlist");
    return NextResponse.json({ error: CLOSED_TEST_MESSAGE }, { status: 403 });
  }
  if (isRateLimited(`artist-alerts-subscribe:${getClientIp(request)}`, Date.now(), 20)) return NextResponse.json({ error: RATE_LIMITED_MESSAGE }, { status: 429 });

  let result: Awaited<ReturnType<typeof requestArtistAlerts>> | Awaited<ReturnType<typeof requestEmailAgain>>;
  try {
    result = resend ? await requestEmailAgain(email) : await requestArtistAlerts({ email, artistIds, requests });
  } catch (err) {
    console.error("artist alerts subscribe failed:", describeError(err));
    return NextResponse.json({ error: resend ? RESEND_FAILED_MESSAGE : "Something went wrong, and your artists may not be saved. Please try again later." }, { status: 502 });
  }
  if (result.outcome === "covered") return NextResponse.json({ ok: true, emailSent: false });
  if (result.outcome === "nothing") return NextResponse.json({ error: NOTHING_TO_RESEND_MESSAGE }, { status: 409 });
  if (result.outcome === "limited") {
    console.info("artist alerts subscribe: per-address email limit reached");
    return NextResponse.json({ error: RESEND_LIMIT_MESSAGE }, { status: 429 });
  }
  if (result.outcome === "busy") {
    console.info("artist alerts subscribe: global hourly email cap reached");
    return NextResponse.json({ error: resend ? RESEND_BUSY_MESSAGE : BUSY_MESSAGE }, { status: 503 });
  }
  const content =
    result.outcome === "manage"
      ? buildManageLinkEmail({ manageToken: result.manageToken, hasSuggestions: result.hasSuggestions })
      : buildConfirmEmail({ confirmToken: result.confirmToken, artistNames: result.artistNames, hasRequests: result.hasRequests });
  try {
    await sendEmail({ to: email, subject: content.subject, text: content.text, html: content.html, replyTo: ARTIST_ALERTS_REPLY_TO });
  } catch (err) {
    console.error("artist alerts subscribe: sending failed:", describeError(err));
    await undoEmailCount(result.emailCount).catch(() => {});
    return NextResponse.json({ error: resend ? RESEND_FAILED_MESSAGE : SEND_FAILED_MESSAGE }, { status: 502 });
  }
  return NextResponse.json({ ok: true, emailSent: true });
}
