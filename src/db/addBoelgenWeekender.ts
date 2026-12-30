import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { eq, or, sql } from "drizzle-orm";
import { calendarDateRange, compareDateKeys, timesTbaRange, type DateKey } from "../lib/datetime";
import { eventSlugWithId } from "../lib/slug";
import { db } from "./client";
import { discoveryQueue, events } from "./schema";
import { createEvent, createVenue, findDuplicateEventId } from "./writes";

/**
 * One-time Production addition (2026-12-29): "Bølgen Presents: The Weekender",
 * 18-20 June 2027. No registered source lists it, so it is created here through
 * the same createVenue/createEvent paths the admin uses. The festival guide
 * entry is in src/lib/data/festivals.ts.
 *
 * Nothing unpublished is filled in: lineup "TBA" (the site's own placeholder),
 * a venue without an address, and times stored as not announced (timesTbaRange;
 * the site shows "Time TBA"). Later corrections are made in the admin.
 *
 * Refuses to write when a possible duplicate exists (published, unpublished or
 * waiting in the Discovery Queue), which also makes a second run a no-op.
 *
 * Usage:
 *   node --env-file=.env.local --import tsx src/db/addBoelgenWeekender.ts --mode=plan
 *   node --env-file=.env.local --import tsx src/db/addBoelgenWeekender.ts --mode=apply --confirm=ADD-BOELGEN-WEEKENDER
 */

const CONFIRM = "ADD-BOELGEN-WEEKENDER";

const FIRST_DAY: DateKey = { year: 2027, month: 6, day: 18 };
const LAST_DAY: DateKey = { year: 2027, month: 6, day: 20 };
const times = timesTbaRange(FIRST_DAY, LAST_DAY);

export const VENUE = {
  // The city is part of the name, so another source's bare "Secret Location" never resolves to this venue.
  name: "Secret Location, Copenhagen",
  address: "",
  city: "Copenhagen" as const,
  postalCode: "",
  websiteUrl: null,
};

export const EVENT = {
  title: "Bølgen Presents: The Weekender",
  description:
    "Bølgen presents a three-day open-air electronic music festival at a secret location in Copenhagen, featuring three stages and more than 40 Danish and international artists. The programme spans the roots of electronic music and forward-thinking sounds, with custom-tuned sound systems in a natural setting.",
  artists: ["TBA"],
  startDatetime: times.start,
  endDatetime: times.end,
  subVenue: null,
  primaryGenre: "electronic-other" as const,
  subgenres: ["electronic-other" as const],
  genreConfidence: "medium" as const,
  officialEventUrl: "https://boelgen.com/the-festival",
  ticketUrl: "https://boelgen.com/tickets/",
  facebookUrl: null,
  residentAdvisorUrl: null,
  imageUrl: null,
  priceFrom: null,
  currency: null,
  soldOut: false,
  cancelled: false,
  published: true,
  confidence: "high" as const,
  canonicalSourceId: null,
};

const NAME = /b(?:ø|oe|o)lgen/i;
const WEEKENDER = /\bweekender\b/i;

export interface ExistingRow {
  id: string;
  title: string;
  start: Date | null;
  end: Date | null;
  urls: (string | null)[];
}

/** An existing listing that may be this festival: it links to boelgen.com, or names Bølgen/Weekender and overlaps the festival days (or has no date yet). */
export function possibleDuplicates(rows: ExistingRow[]): ExistingRow[] {
  return rows.filter((r) => {
    const overlaps = !r.start || (() => {
      const { first, last } = calendarDateRange({ startDatetime: r.start.toISOString(), endDatetime: (r.end ?? r.start).toISOString() });
      return compareDateKeys(first, LAST_DAY) <= 0 && compareDateKeys(last, FIRST_DAY) >= 0;
    })();
    return overlaps && (r.urls.some((u) => u && /\bboelgen\.com\b/i.test(u)) || NAME.test(r.title) || WEEKENDER.test(r.title));
  });
}

async function findExisting(): Promise<string[]> {
  const eventRows = await db
    .select({ id: events.id, title: events.title, start: events.startDatetime, end: events.endDatetime, official: events.officialEventUrl, ticket: events.ticketUrl })
    .from(events)
    .where(or(sql`${events.endDatetime} >= '2027-06-01'`, sql`${events.startDatetime} >= '2027-06-01'`));
  const queueRows = await db
    .select({ id: discoveryQueue.id, title: discoveryQueue.probableTitle, start: discoveryQueue.probableStart, end: discoveryQueue.probableEnd, official: discoveryQueue.probableOfficialEventUrl, ticket: discoveryQueue.probableTicketUrl, source: discoveryQueue.sourceUrl })
    .from(discoveryQueue)
    .where(eq(discoveryQueue.status, "pending"));
  const found = [
    ...possibleDuplicates(eventRows.map((r) => ({ ...r, urls: [r.official, r.ticket] }))).map((r) => `event ${r.id}: ${r.title}`),
    ...possibleDuplicates(queueRows.map((r) => ({ ...r, urls: [r.official, r.ticket, r.source] }))).map((r) => `discovery queue ${r.id}: ${r.title}`),
  ];
  // The site's own duplicate rule, against every published event.
  const siteRule = await findDuplicateEventId({ ...EVENT, venueId: null, startDatetime: EVENT.startDatetime.toISOString() });
  if (siteRule && !found.some((f) => f.includes(siteRule))) found.push(`event ${siteRule} (site duplicate rule)`);
  return found;
}

async function main() {
  const args = process.argv.slice(2);
  const mode = args.find((a) => a.startsWith("--mode="))?.slice("--mode=".length);
  if (mode !== "plan" && mode !== "apply") throw new Error('--mode must be "plan" or "apply"');
  if (mode === "apply" && !args.includes(`--confirm=${CONFIRM}`)) throw new Error(`--mode=apply requires --confirm=${CONFIRM}`);

  const existing = await findExisting();
  console.log("=== SUMMARY ===");
  console.log(`${EVENT.title}: 18-20 June 2027, ${VENUE.name}, times and lineup TBA`);
  if (existing.length > 0) {
    console.log(`NOT ADDED — ${existing.length} possible duplicate(s):`);
    for (const e of existing) console.log(`  ${e}`);
    return;
  }
  console.log("No duplicates found.");
  if (mode === "plan") {
    console.log(`PLAN ONLY — no write was made. Re-run with --mode=apply --confirm=${CONFIRM} to apply.`);
    return;
  }

  const { venue, created } = await createVenue(VENUE);
  console.log(`Venue ${created ? "created" : "already existed"}: ${venue.id}`);
  const id = `e-${randomUUID().slice(0, 8)}`;
  // "ø" would leave a gap in the slug ("b-lgen"), so it is spelled out as on boelgen.com.
  const slug = eventSlugWithId(EVENT.title.replace("ø", "oe"), id);
  await createEvent({ ...EVENT, id, slug, venueId: venue.id }, "admin");
  console.log(`ADDED ${id}: https://www.electroniccph.com/events/${slug}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
