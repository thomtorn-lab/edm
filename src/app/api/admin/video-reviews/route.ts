import { NextRequest, NextResponse } from "next/server";
import { decideVideoReview, VideoReviewError, type ReviewAction } from "@/db/youtubeVideoReviews";
import { adminDenied } from "@/lib/adminAuth/guard";

const ACTIONS: readonly ReviewAction[] = ["approve", "unresolved", "reject", "undo-reject"];

/** One review decision: { action, artistName, videoId }. Behind the admin login, like every /api/admin route. */
export async function POST(request: NextRequest) {
  const denied = await adminDenied(request);
  if (denied) return denied;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const action = ACTIONS.find((a) => a === body?.action);
  const { artistName, videoId } = body ?? {};
  if (!action || typeof artistName !== "string" || !artistName.trim() || artistName.length > 300 || typeof videoId !== "string" || !/^[\w-]{11}$/.test(videoId)) {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  try {
    await decideVideoReview(action, artistName, videoId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof VideoReviewError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(`[video-review] ${action} failed: ${err instanceof Error ? err.message : String(err)}`);
    return NextResponse.json({ error: "Saving failed — reload to see the current state." }, { status: 500 });
  }
}
