import { and, eq } from "drizzle-orm";
import { db } from "./client";
import { b2bLineupColumns } from "./b2bLineupColumns";
import { events } from "./schema";
import { lineupEntriesFor } from "@/lib/b2bLineup";
import type { DailyLinksEvent } from "@/lib/dailyLinks";
import { isPastEvent } from "@/lib/datetime";
import { upcomingCandidateCondition } from "@/lib/queries";

export type UpcomingEvent = DailyLinksEvent & { slug: string };

/** Published events that are not over, earliest first — for the daily links job and the video review queue. */
export async function upcomingEvents(now: Date): Promise<UpcomingEvent[]> {
  const rows = await db
    .select({
      id: events.id,
      title: events.title,
      slug: events.slug,
      startDatetime: events.startDatetime,
      endDatetime: events.endDatetime,
      artists: events.artists,
      ...b2bLineupColumns,
    })
    .from(events)
    .where(and(eq(events.published, true), upcomingCandidateCondition(now)));
  return rows
    .filter((r) => !isPastEvent({ startDatetime: r.startDatetime.toISOString(), endDatetime: r.endDatetime?.toISOString() ?? null }, now))
    .sort((a, b) => a.startDatetime.getTime() - b.startDatetime.getTime() || a.id.localeCompare(b.id))
    .map((r) => {
      const lineupEntries = lineupEntriesFor(r);
      return { id: r.id, title: r.title, slug: r.slug, startDatetime: r.startDatetime.toISOString(), artists: r.artists, ...(lineupEntries && { lineupEntries }) };
    });
}
