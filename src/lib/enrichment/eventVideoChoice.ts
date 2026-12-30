import { previewLookupNames, splitB2bPair } from "./b2bPair";
import { identifyHeadliners, mentionIndex, type EventHeadlinerInput } from "./eventHeadliners";
import { isSharedBilling, type PerformanceFormat } from "./youtubeVideoRanking";

/**
 * Whose video an event shows, and whom to search for first (PR 2B, owner
 * principles 2026-12-28). Pure; the reads are in src/lib/queries.ts.
 */

/** The event's headliners from ABOUT, title and lineup, or none when the evidence does not single anyone out. */
export function prioritizedHeadliners(input: EventHeadlinerInput): string[] {
  const result = identifyHeadliners(input);
  return result.confidence === "documented" || result.confidence === "supported_prioritized" ? result.headliners : [];
}

/** A headliner's own names: "A b2b B" as a headliner covers A and B, and two headliners playing together cover their pair. */
export function isHeadlinerName(name: string, headliners: readonly string[]): boolean {
  if (previewLookupNames(headliners).includes(name)) return true;
  return splitB2bPair(name)?.every((artist) => headliners.includes(artist)) ?? false;
}

/** Headliners first, otherwise the order given. */
export function headlinersFirst(names: readonly string[], headliners: readonly string[]): string[] {
  return [...names.filter((n) => isHeadlinerName(n, headliners)), ...names.filter((n) => !isHeadlinerName(n, headliners))];
}

/**
 * The name whose video to show, among names that have a usable one. A
 * headliner always comes before the rest, even when the headliner's only
 * recording is with someone else; within each group a solo recording (or a
 * pair's identical matchup) comes before a shared one; then lineup order.
 * A video an editor pinned to an artist stays wherever lineup order showed it.
 *
 * An approved video that this event already shows (`keep`) only gives way to
 * another approved one: then the same order applies among approved videos.
 */
export function chooseEventVideo<T extends { name: string; videoTitle: string | null; pinned?: boolean; approved?: boolean; keep?: boolean }>(usable: readonly T[], headliners: readonly string[]): T | null {
  if (usable[0]?.pinned) return usable[0];
  const score = (v: T) => (isHeadlinerName(v.name, headliners) ? 2 : 0) + (isSharedBilling(v.videoTitle ?? "", v.name) ? 0 : 1);
  let best: T | null = null;
  for (const v of usable.some((u) => u.keep) ? usable.filter((u) => u.approved) : usable) if (!best || score(v) > score(best)) best = v;
  return best;
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The format the event announces for one artist: "X (live)", "X live",
 * "X live set" or "X DJ set" in the lineup, title or ABOUT, or a concert with
 * one performer. null when nothing is said — then no format is preferred.
 */
export function announcedFormat(artist: string, event: Pick<EventHeadlinerInput, "title" | "description" | "artists">): PerformanceFormat | null {
  const name = artist.replace(/\s*[([]\s*(?:live|dj[\s-]?set)\s*[)\]]\s*$/i, "").trim();
  if (!name) return null;
  const pattern = new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegExp(name)}\\s*[-–—:([]*\\s*(live(?!\\s*stream|\\s+(?:at|from|in|on|p[åa]|fra|i)\\b)|dj[\\s-]?set)(?=[^\\p{L}\\p{N}]|$)`, "iu");
  for (const text of [artist, ...event.artists, event.title, event.description ?? ""]) {
    const said = pattern.exec(text)?.[1];
    if (said) return /^dj/i.test(said) ? "dj" : "live";
  }
  const text = `${event.title}\n${event.description ?? ""}`;
  if (event.artists.length === 1 && mentionIndex(text, artist) >= 0 && /\b(?:koncert(?:en)?|concert)\b/i.test(text) && !/\bdj\b/i.test(text)) return "live";
  return null;
}
