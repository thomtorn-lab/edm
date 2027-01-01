import { NextRequest, NextResponse } from "next/server";
import { listFollowableArtists } from "@/db/artistAppearances";
import { artistAlertsMode, subscriptionsEnabled } from "@/lib/artistAlerts/config";
import type { ArtistLookupMatch } from "@/lib/artistAlerts/lookup";
import { artistIdentityKey } from "@/lib/artistIdentity/lineupIdentity";
import { getClientIp, isRateLimited } from "@/lib/rateLimit";
import { describeError } from "@/lib/safeErrors";

/** Searches that end empty, per visitor per 10 minutes; only empty homepage searches call this. */
const LOOKUP_LIMIT = 60;
const MAX_QUERY_LENGTH = 200;

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * Homepage search with no results (2026-12-07): is the search text exactly
 * one followable artist? Read-only. Uses the artists' identity key, the same
 * rule the signup uses to resolve a request to an artist (src/db/
 * artistAlerts.ts): exactly one followable artist with that key is a match;
 * none, or several (same-named artists), is no match. Only what the public
 * /artists list already shows is returned.
 */
export async function GET(request: NextRequest) {
  if (!subscriptionsEnabled(artistAlertsMode())) return NextResponse.json({ error: "Not available." }, { status: 404 });
  const q = (request.nextUrl.searchParams.get("q") ?? "").trim().slice(0, MAX_QUERY_LENGTH);
  const key = artistIdentityKey(q);
  if (key.length < 2) return NextResponse.json({ match: null }, { headers: NO_STORE });
  if (isRateLimited(`artist-alerts-lookup:${getClientIp(request)}`, Date.now(), LOOKUP_LIMIT)) {
    return NextResponse.json({ error: "Too many requests." }, { status: 429, headers: NO_STORE });
  }
  try {
    const rows = await listFollowableArtists(new Date(), { nameKey: key });
    const match: ArtistLookupMatch | null =
      rows.length === 1 ? { id: rows[0].id, displayName: rows[0].displayName, upcomingEvents: rows[0].upcomingEvents } : null;
    return NextResponse.json({ match }, { headers: NO_STORE });
  } catch (err) {
    console.error("artist alerts lookup failed:", describeError(err));
    return NextResponse.json({ error: "Lookup failed." }, { status: 502, headers: NO_STORE });
  }
}
