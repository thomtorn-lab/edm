import { inArray } from "drizzle-orm";
import { eventGenreTags, type GenreSlug } from "../lib/taxonomy";
import { db } from "./client";
import { events } from "./schema";
import { applyAdminEventEdit } from "./writes";

/**
 * One-time Production correction (2026-12-29): the festivals listed under both
 * Events and Festivals get the same genre tags in the same order, as decided by
 * the owner. The festival guide side is src/lib/data/festivals.ts. Written
 * through the normal admin edit, so the genres are locked against source sync;
 * no other field changes. An event that is already right is left alone.
 *
 * Usage:
 *   node --env-file=.env.local --import tsx src/db/festivalGenreAlignment.ts --mode=plan
 *   node --env-file=.env.local --import tsx src/db/festivalGenreAlignment.ts --mode=apply --confirm=ALIGN-FESTIVAL-GENRES
 */

const CONFIRM = "ALIGN-FESTIVAL-GENRES";

const TARGETS: { id: string; title: string; genres: GenreSlug[] }[] = [
  { id: "e-67b94eac", title: "O days 2027", genres: ["house", "garage"] },
  { id: "e-99d7ca2c", title: "Karrusel 2027", genres: ["techno", "house"] },
  { id: "e-925ad53c", title: "Bølgen Presents: The Weekender", genres: ["deep-house", "melodic-techno"] },
  { id: "e-8c0b79d0", title: "Copenhagen Distortion", genres: ["techno", "house"] },
];

async function main() {
  const args = process.argv.slice(2);
  const mode = args.find((a) => a.startsWith("--mode="))?.slice("--mode=".length);
  if (mode !== "plan" && mode !== "apply") throw new Error('--mode must be "plan" or "apply"');
  if (mode === "apply" && !args.includes(`--confirm=${CONFIRM}`)) throw new Error(`--mode=apply requires --confirm=${CONFIRM}`);

  const read = async () => new Map((await db.select().from(events).where(inArray(events.id, TARGETS.map((t) => t.id)))).map((r) => [r.id, r]));
  const tags = (r: { primaryGenre: string; subgenres: string[] }) => eventGenreTags(r as { primaryGenre: GenreSlug; subgenres: GenreSlug[] }).join(", ");
  const rows = await read();
  // Every event must be the reviewed one before anything is written.
  for (const t of TARGETS) {
    if (rows.get(t.id)?.title !== t.title) throw new Error(`${t.id}: expected "${t.title}", found "${rows.get(t.id)?.title ?? "nothing"}"`);
  }

  console.log("=== SUMMARY ===");
  for (const t of TARGETS) {
    const current = tags(rows.get(t.id)!);
    const wanted = t.genres.join(", ");
    if (current === wanted) {
      console.log(`${t.id} ${t.title}: ${current} (already right)`);
      continue;
    }
    console.log(`${t.id} ${t.title}: ${current} -> ${wanted}`);
    if (mode === "apply") await applyAdminEventEdit(t.id, { primaryGenre: t.genres[0], subgenres: t.genres });
  }
  if (mode === "plan") {
    console.log(`PLAN ONLY — no write was made. Re-run with --mode=apply --confirm=${CONFIRM} to apply.`);
    return;
  }
  const after = await read();
  for (const t of TARGETS) console.log(`STORED ${t.id} ${t.title}: ${tags(after.get(t.id)!)}`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
