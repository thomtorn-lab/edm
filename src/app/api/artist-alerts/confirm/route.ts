import { NextRequest, NextResponse } from "next/server";
import { confirmArtistAlerts } from "@/db/artistAlerts";
import { artistAlertsMode, subscriptionsEnabled } from "@/lib/artistAlerts/config";
import { notifyAdminOfRequests } from "@/lib/artistAlerts/notify";
import { parseIdList } from "@/lib/artistAlerts/requestParsing";
import { isWellFormedToken } from "@/lib/artistAlerts/tokens";
import { withSafeErrors } from "@/lib/safeErrors";

/** Double opt-in: only an explicit button press (POST) confirms — never a GET a link scanner could trigger. */
export async function POST(request: NextRequest) {
  if (!subscriptionsEnabled(artistAlertsMode())) return NextResponse.json({ error: "Not available." }, { status: 404 });
  const form = await request.formData();
  const token = form.get("token");
  const shown = form.get("artists"); // the artists the page listed
  const result = isWellFormedToken(token) ? await withSafeErrors(() => confirmArtistAlerts(token, new Date(), typeof shown === "string" ? parseIdList(shown.split(",")) : undefined)) : null;
  if (!result) return NextResponse.redirect(new URL("/artists/confirm?invalid=1", request.url), 303);
  // Already confirmed: no manage access from here, only the manage page's "This link no longer works" and its form that emails a manage link.
  if (result === "used") return NextResponse.redirect(new URL("/artists/manage?token=used", request.url), 303);
  await notifyAdminOfRequests(result.newRequests);
  return NextResponse.redirect(new URL(`/artists/manage?token=${result.manageToken}&confirmed=1`, request.url), 303);
}
