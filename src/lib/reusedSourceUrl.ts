import { dateKeyToOrdinal, isPastEvent, nightlifeDateKey } from "./datetime";
import { titleSimilarity } from "./dedup";
import { RESCHEDULE_TEXT, STRONG_TITLE_SIMILARITY } from "./movedEventDetection";
import type { PipelineResult } from "./adapters/pipeline";
import type { RawCandidateEvent } from "./adapters/types";

/**
 * Which edition does a reused source URL describe? (2026-12-29)
 *
 * HvadErPå keeps one page per recurring event and moves its date to the next
 * edition: /da/event/27047/ was MIAW on 17 October 2026 and later MIAW on
 * 8 January 2027. src/db/sync.ts used the URL alone as the event's identity,
 * so every later edition was treated as an edit of the first one: it never
 * reached the Discovery Queue, and an event whose start was not locked would
 * have been moved to the new date. An ignored or still-pending queue row held
 * later editions back the same way.
 *
 * For the sources listed here the URL is therefore only a pointer to possible
 * earlier editions. Whether the candidate IS one of them needs the date, or
 * independent evidence that the same edition moved. Every other source keeps
 * its URL as identity, and the shared dedup/moved-event rules are untouched.
 */
const REUSED_URL_SOURCES: ReadonlySet<string> = new Set(["src-hvaderpaa"]);

export function sourceReusesEventUrls(sourceId: string): boolean {
  return REUSED_URL_SOURCES.has(sourceId);
}

/** An event or Discovery Queue row already known under the candidate's URL. */
export interface KnownEdition {
  title: string;
  startDatetime: string | null;
  endDatetime: string | null;
  residentAdvisorUrl: string | null;
  postponed?: boolean;
}

/**
 * - "same": the same edition, possibly with a corrected or moved date.
 * - "new": another edition. Handled like any candidate seen for the first time.
 * - "uncertain": a different date and no evidence either way. Reviewed by an
 *   admin with the known edition as suspected duplicate; nothing is changed.
 */
export type EditionVerdict = "same" | "new" | "uncertain";

type EditionCandidate = Pick<RawCandidateEvent, "title" | "description" | "startDatetime" | "residentAdvisorUrl">;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Resident Advisor gives every edition its own event id, and a moved event keeps its id. */
function residentAdvisorEventId(url: string | null | undefined): string | null {
  return url?.match(/^https?:\/\/(?:[\w-]+\.)?ra\.co\/events\/(\d+)/i)?.[1] ?? null;
}

function nightsApart(a: string, b: string): number {
  const ordinal = (iso: string) => dateKeyToOrdinal(nightlifeDateKey(new Date(iso)));
  return Math.abs(ordinal(a) - ordinal(b)) / DAY_MS;
}

export function isSameNight(a: Date | string | null, b: Date | string | null): boolean {
  if (!a || !b) return false;
  return nightsApart(new Date(a).toISOString(), new Date(b).toISOString()) === 0;
}

export function classifyEdition(candidate: EditionCandidate, known: KnownEdition, now: Date): EditionVerdict {
  // Without two dates there is nothing but the URL to go by.
  if (!candidate.startDatetime || !known.startDatetime) return "same";
  const nights = nightsApart(candidate.startDatetime, known.startDatetime);
  if (nights === 0) return "same";

  const candidateRa = residentAdvisorEventId(candidate.residentAdvisorUrl);
  const knownRa = residentAdvisorEventId(known.residentAdvisorUrl);
  const sameRaEvent = candidateRa !== null && candidateRa === knownRa;
  if (candidateRa !== null && knownRa !== null && !sameRaEvent) return "new";

  const saysMoved = RESCHEDULE_TEXT.test(`${candidate.title} ${candidate.description ?? ""}`);

  // Already held: a later date is a new edition, and history is never
  // rewritten. Only a one-night correction of the same RA event still counts
  // as the same edition. A postponed event was not held.
  const held =
    !known.postponed && isPastEvent({ startDatetime: known.startDatetime, endDatetime: known.endDatetime }, now);
  if (held) {
    if (sameRaEvent) return nights === 1 ? "same" : "uncertain";
    return saysMoved ? "uncertain" : "new";
  }

  // Not held yet: a different date alone proves neither a move nor a new edition.
  if (sameRaEvent) return "same";
  const sameTitle = titleSimilarity(candidate.title, known.title) >= STRONG_TITLE_SIMILARITY;
  if (sameTitle && (known.postponed || saysMoved || nights === 1)) return "same";
  return "uncertain";
}

export interface EditionMatch<T> {
  /** The known edition this candidate is, if any. */
  same: T | null;
  /** Not matched, but an admin has to rule out that it is this one moved. */
  uncertain: T | null;
}

/** Compares the candidate with everything known under its URL. The same night always wins over a move. */
export function matchEdition<T>(
  candidate: EditionCandidate,
  known: T[],
  toEdition: (item: T) => KnownEdition,
  now: Date,
): EditionMatch<T> {
  let moved: T | null = null;
  let uncertain: T | null = null;
  for (const item of known) {
    const edition = toEdition(item);
    const verdict = classifyEdition(candidate, edition, now);
    if (verdict === "same") {
      if (isSameNight(candidate.startDatetime, edition.startDatetime)) return { same: item, uncertain: null };
      moved ??= item;
    } else if (verdict === "uncertain") {
      uncertain ??= item;
    }
  }
  return moved ? { same: moved, uncertain: null } : { same: null, uncertain };
}

/**
 * Marks a candidate as a possible moved version of `event`, so it is reviewed
 * instead of published automatically. A duplicate the pipeline itself found
 * (e.g. an event the admin created for that night) is kept.
 */
export function flagUncertainEdition(
  result: PipelineResult,
  event: { id: string; adminUnpublished: boolean },
): PipelineResult {
  if (result.duplicateOfEventId) return result;
  return {
    ...result,
    duplicateOfEventId: event.id,
    duplicateConfidence: "medium",
    duplicateIsAdminUnpublished: event.adminUnpublished,
    decision: result.decision === "auto_publish" ? "review_queue" : result.decision,
  };
}
