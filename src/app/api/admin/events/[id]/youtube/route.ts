import { NextRequest, NextResponse } from "next/server";
import {
  allowEventYoutubeVideo,
  EventYoutubeAdminError,
  getEventYoutubeAdminState,
  hideEventYoutubeVideo,
  rejectEventYoutubeMatch,
  resetEventYoutubeToAuto,
  setEventYoutubeVideo,
  type EventYoutubeAdminState,
} from "@/db/eventYoutubeAdmin";
import { adminDenied } from "@/lib/adminAuth/guard";

/**
 * Per-event YouTube video from the admin UI (2026-10-24) — the in-admin
 * counterpart of the event-youtube-override workflow (see
 * src/db/eventYoutubeAdmin.ts). Gated by the same Basic Auth proxy as every
 * other /api/admin/* route (src/proxy.ts).
 *
 *   GET                                  current state (shown video, override, automated match)
 *   PUT  { mode: "video", video: "…" }   choose/replace this event's video (validated with YouTube first)
 *   PUT  { mode: "hidden" }              show no video on this event
 *   PUT  { mode: "reject", video: "<id>" } never use the current automatic match for that artist again (all events)
 *   PUT  { mode: "allow", video: "<id>" }  take back such a rejection
 *   DELETE                               remove the override — back to automated matching
 *
 * Every answer that succeeds carries the state after the change.
 */

type Context = { params: Promise<{ id: string }> };

async function respond(action: () => Promise<EventYoutubeAdminState>, failure: string) {
  try {
    return NextResponse.json({ ok: true, state: await action() });
  } catch (err) {
    if (err instanceof EventYoutubeAdminError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(`[youtube-override] ${failure}: ${err instanceof Error ? err.message : String(err)}`);
    return NextResponse.json({ error: failure }, { status: 500 });
  }
}

export async function GET(request: NextRequest, context: Context) {
  const denied = await adminDenied(request);
  if (denied) return denied;
  const { id } = await context.params;
  return respond(() => getEventYoutubeAdminState(id), "Couldn't load this event's YouTube video.");
}

export async function PUT(request: NextRequest, context: Context) {
  const denied = await adminDenied(request);
  if (denied) return denied;
  const { id } = await context.params;
  const body = await request.json().catch(() => null);
  if (body?.mode === "video") return respond(() => setEventYoutubeVideo(id, body.video), "Saving the video failed — reload to see the current state.");
  if (body?.mode === "hidden") return respond(() => hideEventYoutubeVideo(id), "Hiding the video failed — reload to see the current state.");
  if (body?.mode === "reject") return respond(() => rejectEventYoutubeMatch(id, body.video), "Rejecting the video failed — reload to see the current state.");
  if (body?.mode === "allow") return respond(() => allowEventYoutubeVideo(id, body.video), "Undoing the rejection failed — reload to see the current state.");
  return NextResponse.json({ error: 'Body must be { mode: "video", video: "<YouTube link or id>" } { mode: "hidden" }, { mode: "reject", video: "<id>" } or { mode: "allow", video: "<id>" }.' }, { status: 400 });
}

export async function DELETE(request: NextRequest, context: Context) {
  const denied = await adminDenied(request);
  if (denied) return denied;
  const { id } = await context.params;
  return respond(() => resetEventYoutubeToAuto(id), "Switching back to automatic failed — reload to see the current state.");
}
