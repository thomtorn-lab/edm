import { NextResponse } from "next/server";
import { ignoreDiscoveryItem } from "@/db/writes";
import { adminDenied } from "@/lib/adminAuth/guard";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const denied = await adminDenied(request);
  if (denied) return denied;
  const { id } = await context.params;
  try {
    await ignoreDiscoveryItem(id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Ignore failed" }, { status: 400 });
  }
}
