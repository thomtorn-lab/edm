import { NextResponse } from "next/server";
import { adminRepublishEvent } from "@/db/writes";
import { reconcileArtistsSoon } from "@/lib/artistAlerts/trigger";
import { adminDenied } from "@/lib/adminAuth/guard";

/**
 * "Publish Again" (admin unpublish/cancellation safety, 2026-09-06) —
 * supersedes the old bare unhide/route.ts (setEventPublished(id, true)):
 * clears the adminUnpublishReason/adminUnpublishedAt override via
 * adminRepublishEvent so the event becomes eligible for normal future
 * sync behavior again, not just published=true on its own.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const denied = await adminDenied(request);
  if (denied) return denied;
  const { id } = await context.params;
  try {
    await adminRepublishEvent(id);
    reconcileArtistsSoon();
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Publish failed" }, { status: 400 });
  }
}
