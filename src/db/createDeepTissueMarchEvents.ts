import { and, eq, gte, ilike, inArray, lte, or } from "drizzle-orm";
import { findBestDuplicateMatch, type DuplicateCandidate } from "@/lib/dedup";
import { eventSlugWithId } from "@/lib/slug";

/**
 * One-time creation of two published events (2026-12-27): DEEP TISSUE at
 * Basement on 3 March and 31 March 2027. Billetto reports the series as ONE
 * listing (3 Feb – 31 Mar), so sync only ever holds the 3 February event
 * (e-0190f2bb), whose end time was corrected by hand.
 *
 * Verified 2026-12-27 on the venue's own page (OFFICIAL_URL): its schedule
 * lists 3 Feb, 3 Mar and 31 Mar 2027, each 17:45–22:00 Europe/Copenhagen, one
 * shared Billetto listing for all three, 100 DKK / 70 DKK low income, doors
 * 17:45 and music 18:00–22:00. No lineup is announced, so none is stored.
 *
 * Venue, genre, description, image and lowest price come from the reference
 * event, whose values are re-checked before any write. canonicalSourceId is
 * null and no source link is written, so the Billetto sync (which matches by
 * source link, or by same night) never touches the new rows.
 *
 * Event ids are fixed, so a second apply creates nothing.
 *
 * Usage (DATABASE_URL in .env.local):
 *   node --env-file=.env.local --import tsx src/db/createDeepTissueMarchEvents.ts --mode=plan
 *   node --env-file=.env.local --import tsx src/db/createDeepTissueMarchEvents.ts --mode=apply --confirm=CREATE-DEEP-TISSUE-MARCH-EVENTS
 */

export const CONFIRM = "CREATE-DEEP-TISSUE-MARCH-EVENTS";
export const REFERENCE_ID = "e-0190f2bb";
export const OFFICIAL_URL = "https://basement.kk.dk/program/deep-tissue-feel-the-sound-move-your-body-stay-connected";
export const TICKET_URL =
  "https://billetto.dk/e/deep-tissue-feel-the-sound-move-your-body-stay-connected-billetter-2118601";

/** 31 March is after the switch to summer time (28 March 2027), hence the different UTC hour. */
export const TARGETS = [
  { id: "e-d7030327", start: "2027-03-03T16:45:00.000Z", end: "2027-03-03T21:00:00.000Z" },
  { id: "e-d7310327", start: "2027-03-31T15:45:00.000Z", end: "2027-03-31T20:00:00.000Z" },
] as const;

export interface ReferenceEvent {
  title: string;
  venueId: string;
  published: boolean;
  primaryGenre: string;
  description: string | null;
  ticketUrl: string | null;
}

export function referenceProblems(ref: ReferenceEvent | null): string[] {
  if (!ref) return [`reference event ${REFERENCE_ID} not found`];
  const problems: string[] = [];
  if (ref.title !== "DEEP TISSUE") problems.push(`title is ${JSON.stringify(ref.title)}`);
  if (ref.venueId !== "v-basement") problems.push(`venue is ${ref.venueId}`);
  if (!ref.published) problems.push("reference is not published");
  if (ref.primaryGenre !== "techno") problems.push(`genre is ${ref.primaryGenre}`);
  if (!ref.description?.startsWith("DEEP TISSUE is an early, sober rave at Basement")) problems.push("description changed");
  if (!ref.ticketUrl?.startsWith(TICKET_URL)) problems.push("ticket link is not the verified Billetto listing");
  return problems;
}

export type TargetVerdict = { id: string; action: "create" | "skip" | "block"; reason: string };

export function evaluateTargets(existing: (DuplicateCandidate & { id: string })[]): TargetVerdict[] {
  return TARGETS.map((t) => {
    if (existing.some((e) => e.id === t.id)) return { id: t.id, action: "skip", reason: "already created" };
    const match = findBestDuplicateMatch(
      { title: "DEEP TISSUE", artists: [], venueId: "v-basement", startDatetime: t.start, officialEventUrl: OFFICIAL_URL, ticketUrl: TICKET_URL },
      existing,
    );
    return match
      ? { id: t.id, action: "block", reason: `possible duplicate of ${match.match.id}: ${match.assessment.reasons.join("; ")}` }
      : { id: t.id, action: "create", reason: "no matching event that night" };
  });
}

async function main() {
  const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, "").split("=")));
  const mode = args.mode;
  if (mode !== "plan" && mode !== "apply") throw new Error('--mode must be "plan" or "apply"');
  if (mode === "apply" && args.confirm !== CONFIRM) throw new Error(`--mode=apply requires --confirm=${CONFIRM}`);

  const { db } = await import("./client");
  const { discoveryQueue, events } = await import("./schema");
  const { createEvent } = await import("./writes");
  type CreateInput = Parameters<typeof createEvent>[0];

  const [ref] = await db.select().from(events).where(eq(events.id, REFERENCE_ID)).limit(1);
  const problems = referenceProblems(ref ?? null);
  console.log("Reference:", ref && { id: ref.id, start: ref.startDatetime, end: ref.endDatetime, priceFrom: ref.priceFrom, currency: ref.currency, genre: ref.subgenres, overriddenFields: ref.overriddenFields });

  // Every event in the period, published or not, plus any DEEP TISSUE event at all.
  const rows = await db
    .select()
    .from(events)
    .where(or(ilike(events.title, "%deep%tissue%"), and(gte(events.startDatetime, new Date("2027-03-02T00:00:00Z")), lte(events.startDatetime, new Date("2027-04-02T00:00:00Z")))));
  const verdicts = evaluateTargets(rows.map((r) => ({ ...r, startDatetime: r.startDatetime.toISOString() })));
  for (const v of verdicts) console.log(`${v.action.toUpperCase()} ${v.id}: ${v.reason}`);

  const pending = await db
    .select({ id: discoveryQueue.id, title: discoveryQueue.probableTitle, start: discoveryQueue.probableStart })
    .from(discoveryQueue)
    .where(and(eq(discoveryQueue.status, "pending"), ilike(discoveryQueue.probableTitle, "%deep%tissue%")));
  if (pending.length > 0) problems.push(`pending Discovery Queue item(s): ${JSON.stringify(pending)}`);

  problems.push(...verdicts.filter((v) => v.action === "block").map((v) => `${v.id}: ${v.reason}`));
  if (!ref || problems.length > 0) throw new Error(`Nothing written. ${problems.join(" | ")}`);
  if (mode === "plan") {
    console.log(`PLAN ONLY — nothing written. Apply with --mode=apply --confirm=${CONFIRM}`);
    return;
  }

  for (const target of TARGETS) {
    if (verdicts.find((v) => v.id === target.id)?.action !== "create") continue;
    await createEvent(
      {
        id: target.id,
        title: ref.title,
        slug: eventSlugWithId(ref.title, target.id),
        description: ref.description,
        artists: [],
        startDatetime: new Date(target.start),
        endDatetime: new Date(target.end),
        venueId: ref.venueId,
        subVenue: ref.subVenue,
        primaryGenre: ref.primaryGenre as CreateInput["primaryGenre"],
        subgenres: ref.subgenres as CreateInput["subgenres"],
        genreConfidence: ref.genreConfidence as CreateInput["genreConfidence"],
        officialEventUrl: OFFICIAL_URL,
        ticketUrl: TICKET_URL,
        facebookUrl: null,
        residentAdvisorUrl: null,
        imageUrl: ref.imageUrl,
        priceFrom: ref.priceFrom,
        currency: ref.currency as CreateInput["currency"],
        soldOut: false,
        cancelled: false,
        published: true,
        confidence: "high",
        canonicalSourceId: null,
      },
      "admin",
    );
  }

  const after = await db.select().from(events).where(inArray(events.id, TARGETS.map((t) => t.id)));
  for (const e of after) console.log(`APPLIED https://www.electroniccph.com/events/${e.slug} start=${e.startDatetime.toISOString()} end=${e.endDatetime?.toISOString()} published=${e.published}`);
  if (after.length !== TARGETS.length) throw new Error(`expected ${TARGETS.length} events after apply, found ${after.length}`);
}

if (process.argv[1]?.endsWith("createDeepTissueMarchEvents.ts")) {
  main()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
