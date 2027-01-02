import { Client } from "pg";
import { beginReadOnlyTransaction } from "./readOnlyTransaction";
import { databaseConfig } from "./databaseConnection";

/**
 * One-time, narrow Production correction (2026-12-20): eight artist records
 * were created from a whole lineup stored as ONE lineup entry ("A / B / C").
 * PR #274 makes new lineups split on " / ", but the eight existing records
 * stay listed on /artists (they keep a past appearance). This sets exactly
 * those eight, by id, to status "rejected" — the status the reconciler and
 * /artists already treat as "not an artist" — and nothing else:
 *
 *   - never deletes a row; event_artists rows are left as they are (history);
 *   - writes only artists.status and artists.updated_at;
 *   - all or nothing: any failed check aborts the whole run before any write.
 *
 * Checked for every record immediately before the write, inside the same
 * transaction, with the eight artist rows locked (FOR UPDATE also blocks a new
 * follow, whose foreign key needs a share lock on the artist row):
 *   - still exists, with exactly the reviewed display name and status "auto",
 *     not merged into another artist;
 *   - no follows at all (confirmed or not yet confirmed, any subscriber,
 *     including pending signups);
 *   - no alert deliveries (pending, emailed or dropped);
 *   - no other artist merged into it.
 * Records already "rejected" are reported and skipped.
 *
 * Output is counts and ids only (no subscriber data).
 *
 * Usage (DATABASE_URL in .env.local):
 *   node --env-file=.env.local --import tsx src/db/slashLineupArtistReject.ts --mode=plan
 *   node --env-file=.env.local --import tsx src/db/slashLineupArtistReject.ts --mode=apply --confirm=REJECT-SLASH-LINEUP-ARTISTS
 */

export const CONFIRM = "REJECT-SLASH-LINEUP-ARTISTS";

/** The eight records found by the read-only check (inspect-source "slash-lineup-artists", 2026-12-20). */
export const TARGETS: ReadonlyArray<{ id: string; displayName: string }> = [
  { id: "art_1d4aa766-f212-41db-8cdf-8fed688ea04a", displayName: "Britta Arnold / MiniMalene / OnsBerg" },
  { id: "art_78d1c492-71f2-46fa-9f04-75123efc7747", displayName: "Chlär / Fadi Mohem / Kallax / Kameliia / Vera Grace" },
  { id: "art_6acf9a53-c09e-48c5-bf7d-6125f034c4f8", displayName: "Chris Stassy / Skin On Skin / DJ Gigola / Matisa / Cloudy / VTSS / Silva Bumpa" },
  { id: "art_355d5905-c7dc-48a2-873d-78d43e48fac6", displayName: "Chris Stassy / Skin On Skin / DJ Gigola / Matisa / Cloudy / VTSS / Silva Bumpa." },
  { id: "art_4be04308-93a3-4c19-bfbc-2f76eaf9ee0a", displayName: "GOALIEN / JARALUCA / AUTOFLOW / BECKMANTRA / AMØUR / NOS / KRYPTONIX" },
  { id: "art_3bab945d-ed2d-4cd9-af00-8dd40303b22f", displayName: "hoelub / Zayac / jamadam" },
  { id: "art_82ebc87f-698d-490d-a39d-438fa2240dc5", displayName: "Schacke / Tettix Hexer / Heva Vaupel / Ballista / Lille Spir" },
  { id: "art_2ecd4bed-c139-456f-9890-b0952abb15b3", displayName: "Xenia Xamanek / Kelman Duran / Ans M / IMSOBABY" },
];

export interface TargetState {
  id: string;
  display_name: string;
  status: string;
  merged_into_id: string | null;
  follows: number;
  deliveries: number;
  merged_from: number;
}

export type Verdict = { id: string; action: "reject" | "skip" | "block"; reasons: string[] };

/** Decides, per target, whether it may be rejected now. Any "block" aborts the whole run. */
export function evaluateTargets(rows: TargetState[]): Verdict[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  return TARGETS.map(({ id, displayName }) => {
    const r = byId.get(id);
    if (!r) return { id, action: "block", reasons: ["not found"] };
    const reasons: string[] = [];
    if (r.display_name !== displayName) reasons.push(`display name changed (now ${JSON.stringify(r.display_name)})`);
    if (r.merged_into_id !== null) reasons.push(`merged into ${r.merged_into_id}`);
    if (Number(r.follows) > 0) reasons.push(`${r.follows} follow(s)`);
    if (Number(r.deliveries) > 0) reasons.push(`${r.deliveries} alert delivery row(s)`);
    if (Number(r.merged_from) > 0) reasons.push(`${r.merged_from} artist(s) merged into it`);
    if (reasons.length > 0) return { id, action: "block", reasons };
    if (r.status === "rejected") return { id, action: "skip", reasons: ["already rejected"] };
    if (r.status !== "auto") return { id, action: "block", reasons: [`status is ${r.status}, expected auto`] };
    return { id, action: "reject", reasons: [] };
  });
}

const STATE_SQL = (lock: boolean) => `
  SELECT a.id, a.display_name, a.status, a.merged_into_id,
    (SELECT count(*) FROM alert_follows f WHERE f.artist_id = a.id)::int AS follows,
    (SELECT count(*) FROM alert_deliveries d WHERE d.artist_id = a.id)::int AS deliveries,
    (SELECT count(*) FROM artists m WHERE m.merged_into_id = a.id)::int AS merged_from
  FROM artists a
  WHERE a.id = ANY($1::text[])
  ORDER BY a.id
  ${lock ? "FOR UPDATE OF a" : ""}
`;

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

function report(verdicts: Verdict[], rows: TargetState[]) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const v of verdicts) {
    const r = byId.get(v.id);
    console.log(
      `${v.action.toUpperCase().padEnd(6)} ${v.id} | ${r ? r.display_name : "(missing)"} | status=${r?.status ?? "-"} follows=${r?.follows ?? "-"} deliveries=${r?.deliveries ?? "-"} merged_from=${r?.merged_from ?? "-"}${v.reasons.length ? ` | ${v.reasons.join("; ")}` : ""}`,
    );
  }
}

export async function run(client: Client, mode: "plan" | "apply", now: Date = new Date()) {
  const ids = TARGETS.map((t) => t.id);
  if (mode === "plan") await beginReadOnlyTransaction(client);
  else await client.query("BEGIN");
  try {
    const rows = (await client.query(STATE_SQL(mode === "apply"), [ids])).rows as TargetState[];
    const verdicts = evaluateTargets(rows);
    report(verdicts, rows);
    const blocked = verdicts.filter((v) => v.action === "block");
    const toReject = verdicts.filter((v) => v.action === "reject").map((v) => v.id);
    console.log(`\n=== SUMMARY === reject: ${toReject.length}, already rejected: ${verdicts.filter((v) => v.action === "skip").length}, blocked: ${blocked.length}`);
    if (blocked.length > 0) {
      await client.query("ROLLBACK");
      console.log("ABORTED — at least one record failed a check; nothing was written.");
      return { written: 0, blocked: blocked.length };
    }
    if (mode === "plan") {
      await client.query("ROLLBACK");
      console.log(`PLAN ONLY — no write was made. Re-run with --mode=apply --confirm=${CONFIRM} to apply.`);
      return { written: 0, blocked: 0 };
    }
    const res = toReject.length
      ? await client.query(`UPDATE artists SET status = 'rejected', updated_at = $2 WHERE id = ANY($1::text[]) AND status = 'auto'`, [toReject, now])
      : { rowCount: 0 };
    if (res.rowCount !== toReject.length) throw new Error(`expected ${toReject.length} updated rows, got ${res.rowCount}`);
    await client.query("COMMIT");
    const after = (await client.query(STATE_SQL(false), [ids])).rows as TargetState[];
    console.log(`APPLIED — ${toReject.length} record(s) set to rejected. Read-back:`);
    for (const r of after) console.log(`  ${r.id} status=${r.status} follows=${r.follows}`);
    return { written: toReject.length, blocked: 0 };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const mode = args.mode;
  if (mode !== "plan" && mode !== "apply") throw new Error('--mode must be "plan" or "apply"');
  if (mode === "apply" && args.confirm !== CONFIRM) throw new Error(`--mode=apply requires --confirm=${CONFIRM}`);
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const client = new Client({ ...databaseConfig(process.env.DATABASE_URL), connectionTimeoutMillis: 20_000 });
  await client.connect();
  try {
    await run(client, mode);
  } finally {
    await client.end();
  }
}

if (process.argv[1] && /slashLineupArtistReject\.ts$/.test(process.argv[1])) {
  main()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
