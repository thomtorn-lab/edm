import { NextResponse } from "next/server";
import { createRecurringEventCopies } from "@/db/writes";
import { isRecurrenceFrequency, RECURRENCE_FREQUENCIES } from "@/lib/recurrence";

/**
 * Repeats an event every week, month or year up to an end date (recurring
 * events, 2026-12-10) by creating independent copies — see
 * createRecurringEventCopies. Body: { frequency, until: "YYYY-MM-DD", copyLinks? }.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const body = (await request.json().catch(() => null)) as { frequency?: unknown; until?: unknown; copyLinks?: unknown } | null;
  if (!body || !isRecurrenceFrequency(body.frequency)) {
    return NextResponse.json({ error: `frequency must be one of: ${RECURRENCE_FREQUENCIES.join(", ")}` }, { status: 400 });
  }
  if (typeof body.until !== "string") {
    return NextResponse.json({ error: "until is required (YYYY-MM-DD)" }, { status: 400 });
  }
  try {
    const result = await createRecurringEventCopies(id, {
      frequency: body.frequency,
      until: body.until,
      copyLinks: body.copyLinks === true,
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Repeat failed" }, { status: 400 });
  }
}
