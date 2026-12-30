import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { and, eq } from "drizzle-orm";
import { isPastEvent } from "../lib/datetime";
import { normalizeEventTitle } from "../lib/eventTitle";
import { db } from "./client";
import { eventChangeLog, events } from "./schema";

/**
 * One-time Production correction (2026-12-29): published events that are not
 * over yet (upcoming or in progress, the site's own isPastEvent) and whose stored
 * title is written only in capitals get the capitalization every new title
 * gets (src/lib/eventTitle.ts). Source sync corrects most of them by itself,
 * but never an event with a locked title or one its source no longer lists.
 *
 * Writes the title only, and only when nothing but letter case differs. A
 * manual title lock stays in place (sync still cannot change that title), and
 * no new lock is added. Slug, id, lineup and every other field are untouched.
 *
 * Usage:
 *   node --env-file=.env.local --import tsx src/db/eventTitleCapitalization.ts --mode=plan
 *   node --env-file=.env.local --import tsx src/db/eventTitleCapitalization.ts --mode=apply --confirm=FIX-TITLE-CAPS
 */

const CONFIRM = "FIX-TITLE-CAPS";

export interface TitleCorrection {
  id: string;
  from: string;
  to: string;
  locked: boolean;
}

export function planTitleCorrections(rows: { id: string; title: string; overriddenFields: string[]; startDatetime: Date; endDatetime: Date | null }[], now: Date): TitleCorrection[] {
  return rows.flatMap(({ id, title, overriddenFields, startDatetime, endDatetime }) => {
    if (isPastEvent({ startDatetime: startDatetime.toISOString(), endDatetime: endDatetime?.toISOString() ?? null }, now)) return [];
    const to = normalizeEventTitle(title);
    if (to === title || to.toLowerCase() !== title.toLowerCase()) return [];
    return [{ id, from: title, to, locked: overriddenFields.includes("title") }];
  });
}

export async function applyTitleCorrections(corrections: TitleCorrection[]): Promise<number> {
  return db.transaction(async (tx) => {
    let written = 0;
    for (const c of corrections) {
      const now = new Date();
      // Only from the title that was planned: a title edited since then is left alone.
      const updated = await tx
        .update(events)
        .set({ title: c.to, updatedAt: now, lastChanged: now })
        .where(and(eq(events.id, c.id), eq(events.title, c.from)))
        .returning({ id: events.id });
      if (updated.length === 0) continue;
      await tx.insert(eventChangeLog).values({
        id: `log-${randomUUID()}`,
        eventId: c.id,
        changedBy: "admin",
        changeType: "update",
        fieldsChanged: ["title"],
        note: `Title capitalization rule: "${c.from}" -> "${c.to}"`,
      });
      written++;
    }
    return written;
  });
}

async function main() {
  const args = process.argv.slice(2);
  const mode = args.find((a) => a.startsWith("--mode="))?.slice("--mode=".length);
  if (mode !== "plan" && mode !== "apply") throw new Error('--mode must be "plan" or "apply"');
  if (mode === "apply" && !args.includes(`--confirm=${CONFIRM}`)) throw new Error(`--mode=apply requires --confirm=${CONFIRM}`);

  const rows = await db
    .select({ id: events.id, title: events.title, overriddenFields: events.overriddenFields, startDatetime: events.startDatetime, endDatetime: events.endDatetime })
    .from(events)
    .where(eq(events.published, true));
  const corrections = planTitleCorrections(rows, new Date());

  console.log(`=== SUMMARY ===\n${corrections.length} upcoming or in-progress published events to correct`);
  for (const c of corrections) console.log(`${c.id}${c.locked ? " [title locked, lock kept]" : ""}: ${c.from} -> ${c.to}`);
  if (mode === "apply") console.log(`APPLIED: ${await applyTitleCorrections(corrections)} titles corrected.`);
  else console.log(`PLAN ONLY — no write was made. Re-run with --mode=apply --confirm=${CONFIRM} to apply.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
