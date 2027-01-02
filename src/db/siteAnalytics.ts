import { and, eq, gte, or, sql } from "drizzle-orm";
import { db } from "./client";
import { alertFollows, alertSubscribers, events, venues } from "./schema";
import { eventGenreTags, type GenreSlug } from "@/lib/taxonomy";
import type { AnalyticsPeriod } from "@/lib/siteAnalytics/period";
import type { ContentEvent } from "@/lib/siteAnalytics/report";

/** Read-only database numbers for /admin/analytics. */

/** Published events that may have been listed since `since`; the exact days are worked out by daysListed. */
export async function getContentEvents(since: Date): Promise<ContentEvent[]> {
  const rows = await db
    .select({
      slug: events.slug,
      title: events.title,
      venueName: venues.name,
      primaryGenre: events.primaryGenre,
      subgenres: events.subgenres,
      startDatetime: events.startDatetime,
      endDatetime: events.endDatetime,
      createdAt: events.createdAt,
    })
    .from(events)
    .innerJoin(venues, eq(venues.id, events.venueId))
    // Without a usable end time an event is over by 06:00 the morning after it starts.
    .where(and(eq(events.published, true), or(gte(events.startDatetime, new Date(since.getTime() - 2 * 86_400_000)), gte(events.endDatetime, since))));
  return rows.map(({ primaryGenre, subgenres, ...e }) => ({
    ...e,
    genres: eventGenreTags({ primaryGenre: primaryGenre as GenreSlug, subgenres: subgenres as GenreSlug[] }),
    startDatetime: e.startDatetime.toISOString(),
    endDatetime: e.endDatetime?.toISOString() ?? null,
    createdAt: e.createdAt.toISOString(),
  }));
}

export interface ArtistAlertsTotals {
  subscribers: number;
  /** Confirmed in each period and still subscribed: an unsubscribe deletes the row. */
  confirmed: { current: number; previous: number };
  awaitingConfirmation: number;
  follows: number;
}

/** Totals only: no address, subscriber or artist name is ever read here. */
export async function getArtistAlertsTotals(period: Pick<AnalyticsPeriod, "current" | "previous">): Promise<ArtistAlertsTotals> {
  const confirmed = sql`${alertSubscribers.status} = 'confirmed'`;
  const between = (range: { start: Date; end: Date }) =>
    sql<number>`(count(*) filter (where ${confirmed} and ${alertSubscribers.confirmedAt} >= ${range.start.toISOString()}::timestamptz and ${alertSubscribers.confirmedAt} < ${range.end.toISOString()}::timestamptz))::int`;
  const [[subscribers], [follows]] = await Promise.all([
    db
      .select({
        subscribers: sql<number>`(count(*) filter (where ${confirmed}))::int`,
        awaitingConfirmation: sql<number>`(count(*) filter (where ${alertSubscribers.status} = 'pending'))::int`,
        current: between(period.current),
        previous: between(period.previous),
      })
      .from(alertSubscribers),
    db.select({ n: sql<number>`(count(*) filter (where ${alertFollows.activeSince} is not null))::int` }).from(alertFollows),
  ]);
  return {
    subscribers: subscribers.subscribers,
    confirmed: { current: subscribers.current, previous: subscribers.previous },
    awaitingConfirmation: subscribers.awaitingConfirmation,
    follows: follows.n,
  };
}
