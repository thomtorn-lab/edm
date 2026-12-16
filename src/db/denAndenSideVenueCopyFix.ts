import { eq } from "drizzle-orm";
import { db } from "./client";
import { venues } from "./schema";
import { updateVenueProfile } from "./writes";
import { getVenueById } from "../lib/data/venues";

/**
 * One-time, narrow Production correction (2026-12-16): Den Anden Side's
 * editorial copy (description / shortDescription / venueProfile) still said
 * the venue is on Amager, contradicting its correct address. The venue is
 * in the basement beneath the Palads cinema, Axeltorv 5, 1609 København V
 * (inner Copenhagen), opened November 2022.
 *
 * Venues are seeded once from src/lib/data/venues.ts and never re-synced,
 * so the corrected copy there does not reach the stored row by itself.
 * This script writes the corrected copy from venues.ts to exactly one row
 * (v-den-anden-side) and only the three copy fields — never address, name,
 * aliases, rooms or events. A field is only overwritten when its stored
 * value is still the reviewed Amager text; anything else (e.g. a later
 * manual edit) is reported and left untouched.
 *
 * Usage:
 *   node --env-file=.env.local --import tsx src/db/denAndenSideVenueCopyFix.ts --mode=plan
 *   node --env-file=.env.local --import tsx src/db/denAndenSideVenueCopyFix.ts --mode=apply --confirm=FIX-DAS-VENUE-COPY
 */

const VENUE_ID = "v-den-anden-side";
const CONFIRM = "FIX-DAS-VENUE-COPY";

type CopyField = "description" | "shortDescription" | "venueProfile";

const EXPECTED_OLD: Record<CopyField, string> = {
  description: "Amager club and event space spanning house, techno and everything adjacent, from intimate club nights to larger showcases.",
  shortDescription: "Amager club and event space built around house and techno, running everything from intimate club nights to larger promoter showcases and touring DJ bookings.",
  venueProfile:
    "Den Anden Side is a club and event space on Amager, running a programme centred on house and techno alongside adjacent electronic styles. Its booking spans two ends of the same scene: intimate, resident-led club nights on one hand, and larger showcases and promoter takeovers with touring international DJs on the other, giving the venue a broader range than a single-genre room. The space is used flexibly across different room configurations depending on the size of the event, from smaller club nights to bigger one-off parties. Den Anden Side has become one of the newer fixtures in Copenhagen's electronic scene outside the traditional Vesterbro and Refshaleøen clusters, extending the city's club map onto Amager.",
};

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of argv) {
    if (!raw.startsWith("--")) continue;
    const body = raw.slice(2);
    const eqIdx = body.indexOf("=");
    if (eqIdx === -1) out[body] = "true";
    else out[body.slice(0, eqIdx)] = body.slice(eqIdx + 1);
  }
  return out;
}

async function loadVenue() {
  const [row] = await db.select().from(venues).where(eq(venues.id, VENUE_ID)).limit(1);
  return row ?? null;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const mode = args.mode;
  if (mode !== "plan" && mode !== "apply") throw new Error('--mode must be "plan" or "apply"');
  if (mode === "apply" && args.confirm !== CONFIRM) throw new Error(`--mode=apply requires --confirm=${CONFIRM}`);

  const fixture = getVenueById(VENUE_ID);
  if (!fixture) throw new Error(`${VENUE_ID} missing from src/lib/data/venues.ts`);
  const target: Record<CopyField, string | null> = {
    description: fixture.description,
    shortDescription: fixture.shortDescription ?? null,
    venueProfile: fixture.venueProfile ?? null,
  };
  for (const [field, value] of Object.entries(target)) {
    if (!value || /amager/i.test(value)) throw new Error(`venues.ts ${field} for ${VENUE_ID} is empty or still mentions Amager`);
  }

  const before = await loadVenue();
  if (!before) throw new Error(`Venue ${VENUE_ID} not found`);
  console.log(`Venue: ${before.name} (${before.id})`);
  console.log(`Address (not touched): "${before.address}"`);

  const patch: Partial<Record<CopyField, string>> = {};
  for (const field of Object.keys(EXPECTED_OLD) as CopyField[]) {
    const current = before[field];
    console.log(`\n--- ${field} ---\nCurrent:  ${JSON.stringify(current)}`);
    if (current === target[field]) {
      console.log("Already correct — nothing to do.");
    } else if (current === EXPECTED_OLD[field]) {
      console.log(`Proposed: ${JSON.stringify(target[field])}`);
      patch[field] = target[field]!;
    } else {
      console.log("SKIP — stored value differs from the reviewed Amager text (possibly edited since); left untouched for manual review.");
    }
  }

  const fields = Object.keys(patch);
  console.log(`\n=== SUMMARY ===\nFields to update: ${fields.length ? fields.join(", ") : "none"}`);
  if (mode === "apply" && fields.length > 0) {
    await updateVenueProfile(VENUE_ID, patch);
    const after = await loadVenue();
    console.log("APPLIED. Read-back:", after ? { description: after.description, shortDescription: after.shortDescription, venueProfile: after.venueProfile } : null);
  } else if (mode === "plan") {
    console.log(`PLAN ONLY — no write was made. Re-run with --mode=apply --confirm=${CONFIRM} to apply.`);
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
