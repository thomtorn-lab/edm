import { getCopenhagenParts } from "./datetime";
import { isFreeAdmission } from "./links";
import type { EventRecord } from "./types";

/**
 * Admission status (FREE / FREE BEFORE) read from the event's own data.
 * Never stored, never rewrites the text. Only what the event itself states
 * counts: there are no venue-wide defaults, and an unknown price is never
 * read as free.
 *
 * FREE BEFORE needs one of these in the description (About text):
 * - "free [entry] before / until / till <time>", "entrance is free [from
 *   <time>] to <time>", or the Danish "gratis [entré] / fri entré før /
 *   indtil <time>" — whatever the event's listed start time (venues often
 *   open their doors before the programme starts).
 * - a time range, "FREE ENTRY 17.00-19.00", that is already running when the
 *   event starts. A range covering the whole event is FREE; one that opens
 *   later in the night is left out.
 *
 * FREE needs price 0 (with no other terms in the description), or a description that plainly states free entry for
 * the whole event ("Free entrance - ALL NIGHT", "Admission: Free entry") and
 * no admission price, ticket tier or condition — see statesFreeEvent.
 *
 * Anything that looks conditional or names several different times is left out.
 *
 * Real examples it accepts: "Free till 23:00 · 120 DKK after",
 * "Free until 23, 75kr (After 23)", "Free entrance if you arrive before 23:00",
 * "23.00–05.00 Free entry until 22.00", "Entrance is free from 22:00 to 23:00".
 * Real examples it rejects: "Free before 22:00 (Vernissage)" (a separate
 * activity), "2 for 1 before 00:30", "Early bird (entry before 1AM) - 70 kr".
 *
 * Jolene Bar's "free before 22:00" default was removed on 2026-12-25: it
 * holds for its regular Friday/Saturday club nights (which state it
 * themselves), but its Thursdays are free all night and its special events
 * are ticketed (New Year's Eve 2026: 150-275 kr), so it is no general policy.
 */

const TIME = String.raw`(\d{1,2})(?:[:.](\d{2}))?(?![\d/])(?!\s*(?:\.|-)?\s*(?:jan|feb|mar|apr|maj|may|jun|jul|aug|sep|okt|oct|nov|dec))`;

const PATTERNS = [
  // English: "Free before 23:00", "Free entry until 22.00", "Free till 23",
  // "Free entrance if you arrive before 23:00".
  new RegExp(String.raw`\bfree(?:\s+(?:entry|entrance|admission))?\s+(?:if\s+you\s+arrive\s+)?(?:before|until|till)\s+${TIME}`, "gi"),
  // "Entrance is free from 22:00 to 23:00", "Entry is free until 23".
  new RegExp(
    String.raw`\b(?:entry|entrance|admission)\s+is\s+free\s+(?:from\s+\d{1,2}(?:[:.]\d{2})?\s+)?(?:to|until|till|before)\s+${TIME}`,
    "gi",
  ),
  // Danish: "Gratis entré før kl. 23.00", "Fri entré indtil kl. 22", "Gratis før 23".
  new RegExp(
    String.raw`(?:\bgratis(?:\s+(?:entré|entre|adgang|indgang))?|\bfri\s+(?:entré|entre|adgang|indgang))\s+(?:før|indtil|til)\s+(?:kl\.?\s*)?${TIME}`,
    "gi",
  ),
];

/** Words that make free admission conditional or about something else — any of them near the phrase rules it out. */
const CONDITIONAL =
  /guest\s*-?\s*list|gæsteliste|invit|member|medlem|rsvp|sign[\s-]?up|tilmeld|registr|student|vernissage|fernis|exhibition|udstilling|auction|drink|beer|øl|wardrobe|garderobe|locker|shot/i;

/** The phrase's own clause: up to the nearest "·", "|", "•", "!", "?" or sentence-ending ". " on each side. */
function segmentAround(text: string, start: number, end: number): string {
  const before = text.slice(0, start);
  const after = text.slice(end);
  const from = Math.max(...[...before.matchAll(/[·|•!?]|\.\s/g)].map((d) => (d.index ?? 0) + d[0].length), 0);
  const stop = after.search(/[·|•!?]|\.\s/);
  return text.slice(from, stop === -1 ? text.length : end + stop);
}

function normalize(hour: number, minute: number): number | null {
  if (minute > 59 || hour > 24 || (hour === 24 && minute !== 0)) return null;
  return (hour % 24) * 60 + minute;
}

const FREE_ENTRY = String.raw`(?:free\s+(?:entry|entrance|admission)|(?:gratis|fri)\s+(?:entré|entre|adgang|indgang)|(?:entry|entrance|admission)\s+is\s+free|(?:entréen|entreen|adgangen|entré|adgang)\s+er\s+(?:gratis|fri))(?!\p{L})`;

/** "FREE ENTRY 17.00-19.00", "free entry from 17 to 19", "gratis entré mellem kl. 17 og 19". Not am/pm, ages or prices. */
const RANGE = new RegExp(
  String.raw`(?<!\p{L})${FREE_ENTRY}\s*:?\s*(?:(?:from|between|fra|mellem)\s+)?(?:kl\.?\s*)?${TIME}\s*(?:-|–|—|to|until|till|and|til|og)\s*(?:kl\.?\s*)?${TIME}(?!\s*(?:am\b|pm\b|a\.m|p\.m|år|years?\b|yo\b|kr\b|dkk|,-|%|\+))`,
  "giu",
);

const DAY = 24 * 60;

function copenhagenMinutes(iso: string): number {
  const { hour, minute } = getCopenhagenParts(new Date(iso));
  return hour * 60 + minute;
}

/** A free time range against the event's own hours: free throughout, free until its end, or neither. */
function fromRange(from: number, to: number, event: EventHours): AdmissionStatus | "ambiguous" {
  if (from === to) return "ambiguous";
  if (!event.startDatetime) return { kind: "free-before", time: clock(to) };
  // Minutes from the event's start to the range's opening, as the nearest one: -12 h to +12 h.
  const opens = ((from - copenhagenMinutes(event.startDatetime) + DAY * 1.5) % DAY) - DAY / 2;
  if (opens > 0) return "ambiguous"; // only free later on
  const closes = opens + ((to - from + DAY) % DAY);
  if (event.endDatetime) {
    const length = (Date.parse(event.endDatetime) - Date.parse(event.startDatetime)) / 60_000;
    if (length > 0 && closes >= length) return { kind: "free" };
  }
  return { kind: "free-before", time: clock(to) };
}

/** A non-zero amount of money. */
const PRICE = /(?<![\d.,])(?!0+(?:[.,]0+)?\s*(?:kr|dkk|,-|€|eur))\d[\d.,]*\s*(?:kr(?!\p{L})|dkk|,-|€|eur\b)|(?:\bkr\.?|dkk|€|\beur)\s*(?!0+(?![\d.,]))\d/iu;
/** Amounts for these are not admission … */
const NOT_ADMISSION = /wardrobe|garderobe|cloakroom|locker|coat|jacket|drink|beer|øl|food/i;
/** … unless the same line also talks about getting in. */
const GETTING_IN = /entr|admis|adgang|indgang|ticket|billet|door|dør|sale|salg|after|before|until|efter|før|indtil/i;
/** Ticket tiers stated without an amount. */
const TICKET_TIER = /early[\s-]?bird|pre[\s-]?sale|forsalg|door[\s-]?sale|dørsalg|paid\s+(?:entry|entrance|admission)|tickets?\s+(?:at|on)\s+the\s+door/i;

/** One statement at a time: a line, a sentence, or a part set off by "·", "|", "•" or a wide gap (flattened source text). */
const STATEMENT_BREAK = /\n|\s{2,}|[·|•!?]|\.(?=\s|$)/;
const FREE_ENTRY_ANY = new RegExp(String.raw`(?<!\p{L})${FREE_ENTRY}`, "giu");
/** "Admission: Free", "Entré: gratis" — the label form, only as a whole statement. */
const FREE_LABEL = /^[^\p{L}\d]*(?:entry|entrance|admission|entr[ée]e?|adgang)\s*[:–—-]\s*(?:free|gratis|fri)[^\p{L}\d]*$/iu;
/** What may stand before the phrase: nothing, or a neutral lead-in, optionally after a label ("Admission:"). */
const NEUTRAL_LEAD = /(?:^|[:,;–—-])[^\p{L}\d]*(?:(?:as\s+always|som\s+altid)[\s,]*)?(?:(?:we\s+have|there\s+is|it['’]?s|vi\s+har|(?:der\s+er|er\s+der))\s+)?$/iu;
/** What may follow it: nothing, punctuation/emoji, or "all night" / "for everyone". */
const NEUTRAL_TAIL = /^\s*(?:$|[,;:)–—-]|[^\p{L}\d\s(]|(?:all\s+(?:night|day|evening)|(?:the\s+)?(?:whole|entire)\s+(?:night|day|evening|event)|hele\s+(?:aftenen|natten|dagen)|for\s+(?:all|everyone|everybody|alle))(?!\p{L}))/iu;
/** Words that limit the statement to some people, a time or another activity. Any digit does too. */
const LIMITED = /\d|(?<!\p{L})(?:if|when|hvis|når|first|før|første|before|until|till|after|afterparty|after-party|from|between|efter|efterfest|fra|mellem|indtil|not|no|never|ikke|unless|except|undtagen|only|kun|or|eller|vip|early|late|tickets?|billet(?:ter)?|holders?|volunteers?|frivillige|kids|children|børn|under|win|vind|friends)(?!\p{L})/iu;
const COME_EARLY = /(?<!\p{L})(?:come|arrive|kom)\s+(?:early|tidligt)(?!\p{L})/giu;

function pricesAdmission(statements: string[]): boolean {
  return statements.some((s) => TICKET_TIER.test(s) || (PRICE.test(s) && !(NOT_ADMISSION.test(s) && !GETTING_IN.test(s))));
}

/** Free entry stated for some guests or part of the time only (narrower than LIMITED: this must be a documented condition, not just an unclear sentence). */
const CONDITION =
  /guest\s*-?\s*list|gæsteliste|invit|(?<!\p{L})(?:members?|medlem\p{L}*|rsvp|sign[\s-]?up|tilmeld\p{L}*|registr\p{L}*|students?|studerende|if|hvis|first(?!\s+(?:come|served))|første|only|kun|before|until|till|after|før|indtil|efter|under|(?:not|no|ikke)\s+(?:free|gratis|fri)|unless|except|undtagen)(?!\p{L})/iu;

/**
 * True when the description itself documents that admission is not simply
 * free: an admission price, a ticket tier, or free entry limited to some
 * guests or part of the time. It then outranks a stored price of 0, which
 * can come from an aggregator's bare "free" label.
 */
function documentsAdmissionTerms(description: string): boolean {
  const statements = description.split(STATEMENT_BREAK);
  if (pricesAdmission(statements)) return true;
  return statements.some((s) => {
    const rest = s.replace(COME_EARLY, " ");
    return s.search(FREE_ENTRY_ANY) !== -1 && CONDITION.test(rest);
  });
}

/**
 * True only when every mention of free entry is a plain, unlimited statement
 * and nothing in the text prices or tiers admission. One limited mention, or
 * one admission price anywhere, leaves the event unknown.
 */
function statesFreeEvent(description: string): boolean {
  const statements = description.split(STATEMENT_BREAK);
  if (pricesAdmission(statements)) return false;
  let stated = false;
  for (const statement of statements) {
    if (FREE_LABEL.test(statement)) {
      stated = true;
      continue;
    }
    for (const m of statement.matchAll(FREE_ENTRY_ANY)) {
      const before = statement.slice(0, m.index);
      const after = statement.slice(m.index + m[0].length);
      if (!NEUTRAL_LEAD.test(before) || !NEUTRAL_TAIL.test(after)) return false;
      const rest = `${before} ${after}`.replace(COME_EARLY, " ");
      if (LIMITED.test(rest) || CONDITIONAL.test(rest)) return false;
      stated = true;
    }
  }
  return stated;
}

function clock(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

export type AdmissionStatus = { kind: "free" } | { kind: "free-before"; time: string };
type EventHours = Partial<Pick<EventRecord, "startDatetime" | "endDatetime">>;
type AdmissionInput = Pick<EventRecord, "description"> & EventHours;

/** What the description says: a status, "ambiguous" (a phrase that can't be trusted), or nothing. */
function fromDescription(event: AdmissionInput): AdmissionStatus | "ambiguous" | null {
  const text = (event.description ?? "").replace(/\s+/g, " ");
  if (!text) return null;

  const found = new Map<string, AdmissionStatus>();
  const add = (status: AdmissionStatus) => found.set(status.kind === "free" ? "free" : status.time, status);
  for (const pattern of PATTERNS) {
    for (const m of text.matchAll(pattern)) {
      const minutes = normalize(Number(m[1]), m[2] ? Number(m[2]) : 0);
      if (minutes === null) return "ambiguous";
      const end = (m.index ?? 0) + m[0].length;
      // "(Vernissage)", "(members)" etc. straight after the time qualifies it.
      if (/^\s*\(/.test(text.slice(end))) return "ambiguous";
      if (CONDITIONAL.test(segmentAround(text, m.index ?? 0, end))) return "ambiguous";
      add({ kind: "free-before", time: clock(minutes) });
    }
  }
  for (const m of text.matchAll(RANGE)) {
    const from = normalize(Number(m[1]), Number(m[2] ?? 0));
    const to = normalize(Number(m[3]), Number(m[4] ?? 0));
    // Minutes off the 5-minute grid are a date ("17.01-19.01"), not a time.
    if (from === null || to === null || from % 5 !== 0 || to % 5 !== 0) return "ambiguous";
    const end = m.index + m[0].length;
    if (/^\s*\(/.test(text.slice(end))) return "ambiguous";
    if (CONDITIONAL.test(segmentAround(text, m.index, end))) return "ambiguous";
    const status = fromRange(from, to, event);
    if (status === "ambiguous") return "ambiguous";
    add(status);
  }
  if (found.size > 1) return "ambiguous";
  if (found.size === 1) return [...found.values()][0];
  return statesFreeEvent(event.description ?? "") ? { kind: "free" } : null;
}

/** The "HH:MM" free-admission cutoff the description states, or null when none is known. */
export function detectFreeBefore(event: AdmissionInput): string | null {
  const stated = fromDescription(event);
  return stated && stated !== "ambiguous" && stated.kind === "free-before" ? stated.time : null;
}

/**
 * The one admission status shown and filtered on, never both:
 * 1. what the description states (a Free Before time is more precise than a
 *    bare price of 0, so it wins over FREE);
 * 2. FREE when priceFrom = 0, unless the description documents other
 *    admission terms (documentsAdmissionTerms) or an untrustworthy
 *    free-before statement — the event's own text outranks the stored 0.
 * A stored price above 0 contradicts a bare "free entry" and rules it out.
 */
export function admissionStatus(event: AdmissionInput & Pick<EventRecord, "priceFrom">): AdmissionStatus | null {
  const stated = fromDescription(event);
  if (stated && stated !== "ambiguous") {
    if (stated.kind === "free" && event.priceFrom != null && event.priceFrom > 0) return null;
    return stated;
  }
  if (stated === "ambiguous" || !isFreeAdmission(event)) return null;
  return documentsAdmissionTerms(event.description ?? "") ? null : { kind: "free" };
}
