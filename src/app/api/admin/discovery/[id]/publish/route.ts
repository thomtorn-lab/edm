import { NextRequest, NextResponse } from "next/server";
import { publishDiscoveryItem } from "@/db/writes";
import { reconcileArtistsSoon } from "@/lib/artistAlerts/trigger";
import { adminDenied } from "@/lib/adminAuth/guard";

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = await adminDenied(request);
  if (denied) return denied;
  const { id } = await context.params;
  const body = await request.json().catch(() => ({}));
  const venueId = typeof body?.venueId === "string" ? body.venueId : null;
  if (!venueId) {
    return NextResponse.json({ error: "A resolved venueId is required to publish." }, { status: 400 });
  }
  try {
    const eventId = await publishDiscoveryItem(id, venueId);
    reconcileArtistsSoon();
    return NextResponse.json({ ok: true, eventId });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Publish failed" }, { status: 400 });
  }
}
