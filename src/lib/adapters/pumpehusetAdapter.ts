import { copenhagenWallClockToUtc, type DateKey } from "../datetime";
import { genreConfidenceForEvidence } from "../classification";
import { classifyArtistName } from "../enrichment/artistNameClassification";
import { deterministicGenreFromText } from "./deterministicGenreMapping";
import { decodeHtmlEntities, htmlToText, isLikelyDanish } from "./htmlExtraction";
import type { RawCandidateEvent, SourceAdapter } from "./types";

// Re-exported for backward compatibility — this helper moved to the shared
// htmlExtraction.ts (pre-launch QA audit, 2026-08-29) since Poolen needed
// the same Danish-language guard; pumpehusetAdapter.test.ts still imports
// it from here.
export { isLikelyDanish };

/**
 * Real first-party adapter for Pumpehuset (src-pumpehuset in
 * src/lib/data/sources.ts).
 *
 * Pumpehuset's programme page (pumpehuset.dk/en/program/) renders its
 * listing client-side: a Vue app (`#app`) calls
 * POST /wp-admin/admin-ajax.php with `action=fetch_concerts`, genre-filters
 * server-side (`genres=Elektronisk`), sorts by `concert_date` and paginates
 * (`pageNumber`/`pageAmount`) — this IS the mechanism the site's own
 * frontend uses to render events, not a scraped/reverse-engineered private
 * API. robots.txt (`User-agent: * / Disallow:`) places no restriction on
 * either the programme page or /wp-admin/admin-ajax.php. This adapter calls
 * that endpoint directly rather than fetching+parsing the client-rendered
 * HTML shell.
 *
 * The listing response gives every field EXCEPT a start time — only a plain
 * date ("20. aug 2026"). Each event's own detail page (`link`,
 * pumpehuset.dk/koncerter/<slug>/) is real server-rendered HTML carrying
 * both the date and the actual door/show times ("dørene åbner" / "Showet
 * starter", e.g. "20.00" / "21.00") in one small info card — so the detail
 * page is fetched for every candidate to resolve a real startDatetime,
 * mirroring cultureBoxAdapter.ts's listing+detail-page pattern. A detail
 * page that fails to fetch or doesn't carry a parseable time leaves that
 * candidate's startDatetime null (never guessed) — see
 * pumpehusetAdapter.test.ts for the real, unmodified recorded responses
 * this was built against.
 */

export const PUMPEHUSET_SOURCE_ID = "src-pumpehuset";
export const PUMPEHUSET_BASE_URL = "https://pumpehuset.dk";
export const PUMPEHUSET_AJAX_URL = `${PUMPEHUSET_BASE_URL}/wp-admin/admin-ajax.php`;
const PUMPEHUSET_VENUE_NAME = "Pumpehuset";
const PUMPEHUSET_GENRE_FILTER = "Elektronisk";
const PAGE_AMOUNT = 50;
const MAX_PAGES = 20; // safety bound against a pagination bug looping forever — real catalog is a few dozen events

interface PumpehusetSupportBand {
  band_name: string;
  band_description: string;
  image: string | false;
  spotify: string;
}

interface PumpehusetConcert {
  title: string;
  image: string | false;
  support_bands: PumpehusetSupportBand[] | false;
  custom_support_title: string | null;
  hide_support_title: boolean | null;
  date: string;
  date_list: string;
  year_list: string;
  price: string;
  ticket_link: string;
  ticket_status: string;
  link: string;
  genre: string;
}

const DANISH_MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  maj: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  okt: 10,
  nov: 11,
  dec: 12,
};

const DANISH_WEEKDAYS = /\b(Mandag|Tirsdag|Onsdag|Torsdag|Fredag|L[øo]rdag|S[øo]ndag)\b/i;

/** "20. aug 2026" / "13. sep 2026" -> {year, month, day}. Null on anything unrecognized — never guessed. */
export function parseDanishDate(dateText: string): DateKey | null {
  const cleaned = dateText.trim().toLowerCase();
  const match = cleaned.match(/^(\d{1,2})\.\s*([a-zæøå]+)\.?\s*(\d{4})$/);
  if (!match) return null;
  const [, dayText, monthText, yearText] = match;
  const month = DANISH_MONTHS[monthText];
  if (!month) return null;
  const day = Number(dayText);
  if (day < 1 || day > 31) return null;
  return { year: Number(yearText), month, day };
}

/** "20.00" / "9.05" -> {hour, minute}. Null on anything unrecognized — never guessed. */
export function parseDotTime(text: string): { hour: number; minute: number } | null {
  const match = text.trim().match(/^(\d{1,2})\.(\d{2})$/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return { hour, minute };
}

/** The text inside the next `.text__headline` div following the first occurrence of `label` in `html`, if any. */
function valueAfterLabel(html: string, label: string | RegExp): string | null {
  const labelMatch = typeof label === "string" ? html.indexOf(label) : (html.match(label)?.index ?? -1);
  if (labelMatch === -1) return null;
  const labelLength = typeof label === "string" ? label.length : (html.match(label)?.[0].length ?? 0);
  const after = html.slice(labelMatch + labelLength);
  const valueMatch = after.match(/<div[^>]*class="[^"]*text__headline[^"]*"[^>]*>\s*([^<]+?)\s*<\/div>/);
  return valueMatch ? decodeHtmlEntities(valueMatch[1]).trim() : null;
}

/**
 * Extracts an event's real date + start time from its own detail page.
 * Prefers the "Showet starter" (show start) time over "dørene åbner"
 * (doors) — doors is entry-only, the show start is the actual event start.
 * Falls back to doors time if show-start isn't present, since a doors-only
 * event still genuinely starts around then. Returns null (never a guessed
 * default) when the date or neither time field can be found — a free/promo
 * page template that omits this card is a real, expected case, not an
 * error.
 */
export function extractEventDateAndTime(detailHtml: string): { dateKey: DateKey; hour: number; minute: number } | null {
  // Scoped to the info card, not the whole document: pages also render an
  // "other events" widget further down reusing near-identical date/price
  // markup for unrelated events, which could otherwise false-match a
  // Danish weekday name. A fixed window comfortably covers the real card
  // (verified against real fixtures, well under 2000 chars) without
  // depending on being able to find its precise closing tag.
  const cardIdx = detailHtml.indexOf("single-event-info");
  if (cardIdx === -1) return null;
  const card = detailHtml.slice(cardIdx, cardIdx + 4000);

  const weekdayMatch = card.match(DANISH_WEEKDAYS);
  if (!weekdayMatch) return null;
  const dateText = valueAfterLabel(card, weekdayMatch[0]);
  const dateKey = dateText ? parseDanishDate(dateText) : null;
  if (!dateKey) return null;

  const showText = valueAfterLabel(card, "Showet starter");
  const doorsText = valueAfterLabel(card, "dørene åbner");
  const time = (showText && parseDotTime(showText)) || (doorsText && parseDotTime(doorsText));
  if (!time) return null;

  return { dateKey, hour: time.hour, minute: time.minute };
}

/**
 * The complete, real set of genre tags an event's own detail page states —
 * every page renders each of its tags as a `/program?genre=<Tag>` button
 * (real evidence: Shrek Rave's own page links three — Pop, Indie,
 * Elektronisk), which is the true multi-tag taxonomy the fetch_concerts
 * listing's single `genre` field can't represent (see
 * parsePumpehusetConcertsJson's doc comment). Returns the tags exactly as
 * the site states them (e.g. "Elektronisk"), deduplicated; an empty array
 * when the page carries none (never guessed).
 *
 * Admin Discovery Queue cleanup quality audit, 2026-09-06 — real bug found
 * on live pages: every detail page ALSO renders a "... Må vi foreslå"
 * ("may we suggest") related-events carousel further down the same HTML
 * document, each suggested event carrying its OWN `/program?genre=<Tag>`
 * button — e.g. MNEK's and The EPIC Drag Show's own pages both suggest
 * "Icona Pop", tagged Elektronisk. The regex below used to scan the WHOLE
 * page, so an event whose own real tag is "Pop" (both MNEK's and The EPIC
 * Drag Show's own `dataLayer.push({'event': 'Genre', 'genreName': 'Pop'})`
 * confirms this) was wrongly credited with "Elektronisk" purely because a
 * DIFFERENT, unrelated suggested event elsewhere on the same page happened
 * to carry that tag. Every observed page wraps that carousel in
 * `<div class="related-events ...">` — truncating the scan there before
 * matching keeps the legitimate multi-tag case (Shrek Rave: Pop, Indie,
 * Elektronisk, all inside the event's own tag list, well before that marker)
 * while dropping tags that only ever belonged to a different, merely-
 * recommended event.
 */
export function extractGenreTags(detailHtml: string): string[] {
  const relatedEventsIndex = detailHtml.indexOf('class="related-events');
  const ownSectionHtml = relatedEventsIndex === -1 ? detailHtml : detailHtml.slice(0, relatedEventsIndex);
  const tags = new Set<string>();
  const re = /\/program\?genre=([^"'&\s]+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(ownSectionHtml))) {
    const tag = decodeURIComponent(match[1]).trim();
    if (tag) tags.add(tag);
  }
  return [...tags];
}

/** The venue's own presenter/promoter line ("PUMPEHUSET og Live nation Præsenterer"), if present — real evidence, not invented. */
function extractPresenterLine(detailHtml: string): string | null {
  const match = detailHtml.match(/<div class="u-text-white text__headline text__headline--size-5 grid">\s*([^<]+?)\s*<\/div>/);
  return match ? decodeHtmlEntities(match[1]).trim().replace(/\s+/g, " ") : null;
}

/** The intro paragraph's full opening tag, immediately preceding the fuller description div. */
const BODY_INTRO_MARKER = '<p class="text__content text__content--large">';

/**
 * Extracts the event's own written description from its detail page — a
 * real editorial write-up (Pumpehuset data-quality gap fix, 2026-08-21):
 * every event page carries an intro paragraph (`text__content--large`)
 * immediately followed by a fuller body block (`text__content`), BEFORE the
 * `single-event-info` date/price card this adapter already scopes off of.
 * This is genuine, event-specific first-party text — e.g. WITCHZ's own page
 * says "sin dragende, elektroniske lyd" (his captivating electronic sound)
 * and "alternativ pop, mørk electronica og industriel phonk" — but was
 * previously never read at all; only the small presenter line
 * ("PUMPEHUSET og X Præsenterer") was captured, which carries no genre
 * information. The body block's inner markup varies a lot per event
 * (observed live: some are pasted raw Facebook-post embed markup, deeply
 * nested divs with no clean structure) so this deliberately does NOT try to
 * parse that markup — it takes the whole raw slice between the intro
 * paragraph and `single-event-info` and lets htmlToText strip every tag
 * uniformly, regardless of nesting. A free/promo page whose intro paragraph
 * is empty (no bio at all) correctly yields an empty string, never invented
 * text.
 */
function extractBodyDescriptionLines(detailHtml: string): string[] {
  const cardIdx = detailHtml.indexOf("single-event-info");
  if (cardIdx === -1) return [];
  const introIdx = detailHtml.lastIndexOf(BODY_INTRO_MARKER, cardIdx);
  if (introIdx === -1 || introIdx > cardIdx) return [];
  // `single-event-info` is a class name inside that card's own opening
  // <div ...> tag, not the tag's start — slicing straight to cardIdx would
  // cut mid-tag, leaving a dangling, unclosed "<div class=..." fragment
  // that htmlToText can't recognize as a tag (no closing ">") and so
  // wouldn't strip. Cut at the start of that div's own opening tag instead.
  const cardTagStart = detailHtml.lastIndexOf("<div", cardIdx);
  const end = cardTagStart > introIdx ? cardTagStart : cardIdx;
  const block = detailHtml.slice(introIdx, end);
  return htmlToText(block).split("\n").filter(Boolean);
}

// Optional "DJ " prefix (real evidence: Byhaven's Afro Sundown Fest page
// uses "DJ lineup:" rather than a bare "Line-Up:") ahead of the same
// Line-Up marker every other Pumpehuset lineup list already uses.
const LINEUP_START = /^(?:DJ\s+)?Line[- ]?Up:?$/i;

/** Splits a single-line, comma-separated lineup into names, keeping a combined
 *  act like "Jayce + MC Mazi" as one entry since it contains no comma itself. */
function splitCommaSeparatedLineup(line: string): string[] {
  return line
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Best-effort lineup extraction from the body description text, when the
 * venue's own copy states one explicitly (e.g. "Line-Up: Leeni & Danilo
 * Kupfernagel / Lush / NILU" — real evidence found on a Byhaven pop-up page
 * whose fetch_concerts JSON carried no support_bands data at all, so the
 * only artists this adapter previously extracted were the promoter/event
 * name itself). Only ever ADDS real evidence — never invents names, and
 * returns an empty array (never guessed) when no such marker is present.
 *
 * Supports two real shapes the venue's own copy uses: one name per line
 * (the original Byhaven Love.Rave evidence above), and a single line
 * listing every name comma-separated (real evidence: Byhaven's Afro Sundown
 * Fest — "DJ lineup:\nBullet, Panda, Sule, Xzyl, Ynxg Irie, Jayce + MC
 * Mazi"). The line immediately after the marker decides which shape this
 * is: if it contains a comma, the whole lineup is that one line, split on
 * commas only (never on "+", so a combined act stays one entry); otherwise
 * it falls back to the original one-name-per-line collection.
 */
/**
 * `consumedRange` is the [start, end) line-index span the lineup list
 * itself occupies (the marker line through the last consumed name line) —
 * callers use this to exclude exactly the lines that became `artists` from
 * the stored description, so a lineup the venue's own copy states isn't
 * also duplicated as raw text underneath it. Never touches any prose that
 * follows the list (e.g. a presale-deadline sentence after "Lineup: A B").
 */
export function extractLineupFromBodyLines(lines: string[]): { artists: string[]; consumedRange: [number, number] | null } {
  const startIdx = lines.findIndex((l) => LINEUP_START.test(l));
  if (startIdx === -1) return { artists: [], consumedRange: null };

  const firstLine = lines[startIdx + 1];
  if (firstLine?.includes(",")) {
    return { artists: splitCommaSeparatedLineup(firstLine), consumedRange: [startIdx, startIdx + 2] };
  }

  const names: string[] = [];
  let endIdx = startIdx + 1;
  for (let i = startIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    // A lineup list is a short run of names — a long sentence (a new prose
    // paragraph resuming after the list) signals the list has ended.
    if (line.split(" ").length > 6) break;
    names.push(line);
    endIdx = i + 1;
  }
  return { artists: names, consumedRange: [startIdx, endIdx] };
}

/**
 * A support_bands entry the venue labels with the act's role, e.g.
 * `band_name: "Support: Parashoot + Lisa Fosmark"` (real, from the recorded
 * fetch_concerts fixture). Such an entry lists ONLY non-headlining acts — the
 * headliner is the event title — unlike unlabelled entries, which on
 * multi-act nights already list every act including the title's own.
 *
 * The role words are the ones Pumpehuset's own live fetch_concerts data uses
 * (2026-12-15): "Support:", "Special Guest:", "Efterfest:", "Afters:",
 * "Afterparty:", "Preparty:". Previously only "Support:" was recognised, so
 * an event whose only entries carried another role lost its headliner —
 * Omar S -> ["Efterfest: Klaus Boss"], Elsked -> ["Preparty: Talons",
 * "Afterparty: ELOQ"] — and a role word with no name became an "artist"
 * (Otto Knows -> ["Efterfest"]).
 */
const ROLE_LABEL = /^(?:support|special\s+guests?|efterfest|afters|after[- ]?party|pre[- ]?party)\s*:\s*(?=\S)/i;
/** A role word on its own, with no act named ("Efterfest", "Support:"). Never an artist. */
const STANDALONE_ROLE = /^(?:support|special\s+guests?|efterfest|afters|after[- ]?party|pre[- ]?party)\s*:?$/i;

/** Title-derived names that are placeholders, not acts ("MPH 360° XP + GUESTS"). */
const PLACEHOLDER_ACT = /^(?:special\s+)?guests?$|^tba$/i;

/** Support-band names + free-text bios, when present — real per-band evidence from the venue's own JSON, not a title guess. */
function artistsAndDescriptionFromBands(bands: PumpehusetSupportBand[]): {
  artists: string[];
  description: string | null;
  hasRoleLabel: boolean;
} {
  let hasRoleLabel = false;
  const artists = bands.flatMap((b) => {
    const name = (b.band_name ?? "").trim();
    if (STANDALONE_ROLE.test(name)) {
      hasRoleLabel = true;
      return [];
    }
    if (!ROLE_LABEL.test(name)) return name ? [name] : [];
    hasRoleLabel = true;
    // A labelled entry joins several distinct acts with "+" or ",".
    return name
      .replace(ROLE_LABEL, "")
      .split(/\s*\+\s*|\s*,\s*/)
      .map((n) => n.trim())
      .filter((n) => n && !STANDALONE_ROLE.test(n));
  });
  const bios = bands
    .map((b) => htmlToText(b.band_description ?? "").replace(/\n/g, " ").trim())
    .filter(Boolean);
  return { artists, description: bios.length > 0 ? bios.join("\n\n") : null, hasRoleLabel };
}

/**
 * Headliner(s) from the title first, then the role-labelled acts —
 * previously a "Support: X" entry became the event's ONLY artist and the
 * headliner was dropped (nimino -> ["Support: Montee"]). A title part is
 * only kept as a headliner when it reads as a real act: placeholders
 * ("GUESTS", "TBA") and what classifyArtistName calls "not_artist" (event
 * years, anniversaries, series numbers, venue markers…) are left out, so
 * an event or festival name does not become an artist identity.
 */
function headlinerPlusSupport(title: string, support: string[]): string[] {
  const seen = new Set<string>();
  const headliners = artistsFromTitle(title).filter((n) => !PLACEHOLDER_ACT.test(n) && classifyArtistName(n).verdict !== "not_artist");
  return [...headliners, ...support].filter((n) => {
    const key = n.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function sameArtists(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** Falls back to parsing the title itself when no support_bands list is given (common for a single-headliner show). */
function artistsFromTitle(title: string): string[] {
  const afterColon = title.includes(":") ? title.slice(title.indexOf(":") + 1) : title;
  return afterColon
    .split(/\s*\+\s*|\s*,\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function parsePriceFrom(priceText: string): number | null {
  const digits = priceText.replace(/[^\d]/g, "");
  return digits ? Number(digits) : null;
}

/**
 * Genre evidence: Pumpehuset's own `genre` field ("Elektronisk") is
 * official-source-metadata (classification.ts's evidence hierarchy's
 * highest tier) — this isn't inferred, the venue's own taxonomy says so
 * directly (unambiguous: "Elektronisk" is literally "Electronic" in
 * Danish, unlike e.g. Billetto's "hardcore" subcategory which turned out to
 * mean hardcore punk). When the venue's own text (title / support-band
 * bios / the event page's own written description) additionally names a
 * specific subgenre, that sharper slug is used instead at the same high
 * confidence — a keyword match against the venue's own text about THIS
 * show, matching hangarenAdapter/cultureBoxAdapter's "official-description"
 * precedent — but the generic "electronic-other" + official-source-metadata
 * credit is always the floor, never absent, since the source field itself
 * guarantees it. Takes arbitrary text pieces so it can be called twice: once
 * at listing-parse time (title + support-band bios only) and, when that
 * still lands on the generic floor, again at enrichment time once the
 * detail page's own richer body text is available (see enrichWithShowTimes)
 * — never overwrites an already-specific genre, only ever sharpens the
 * generic floor when stronger evidence becomes available.
 */
function resolveGenre(title: string, ...textPieces: (string | null)[]) {
  const textEvidence = [title, ...textPieces.filter((t): t is string => Boolean(t))].join(" ");
  const specific = deterministicGenreFromText(textEvidence);
  if (specific) {
    return { genreHint: specific, genreConfidenceHint: genreConfidenceForEvidence("official-description") };
  }
  return {
    genreHint: "electronic-other" as const,
    genreConfidenceHint: genreConfidenceForEvidence("official-source-metadata"),
  };
}

/**
 * `ticket_status` (event lifecycle/status handling, 2026-08-28) is a real,
 * structured, closed-vocabulary enum field on Pumpehuset's own concert JSON
 * — confirmed real observed values are "Fri entré", "Normal", "Flyttet"
 * (Danish for "Moved") and "Få tilbage" ("Few left"). Only "udsolgt" (sold
 * out) and "aflyst" (cancelled) — the standard, unambiguous Danish words for
 * those exact states — are trusted here, matching the same
 * only-trust-unambiguous-values discipline the genre categorization already
 * applies (see billettoAdapter.ts's excluded "hardcore"/"disco"
 * subcategories). Deliberately NOT mapped:
 *   - "Få tilbage" (few left) is availability-adjacent but is NOT sold out —
 *     tickets are still purchasable, so flagging it soldOut would be an
 *     actively wrong, sale-costing false positive.
 *   - "Flyttet" (moved) is genuinely ambiguous from this field alone (a
 *     confirmed new date already applied to this same record vs. a
 *     postponement with no new date yet) — the generic date-diff mechanism
 *     already used by every source (buildSyncPatch's dateChanged detection
 *     in lib/sync.ts) correctly surfaces a real reschedule for Pumpehuset
 *     the same as any other source once the concert's own date value
 *     actually changes, without needing to interpret this ambiguous value.
 */
// ticket_status is a small closed vocabulary, not free text (confirmed real
// values: "Fri entré", "Normal", "Flyttet", "Få tilbage") — matched exactly
// against the normalized value, not by substring, so this can never
// misfire against an unrelated status that merely happens to contain these
// words.
function normalizeTicketStatus(status: string | undefined): string | null {
  if (!status) return null;
  const trimmed = status.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}
function soldOutHintFromTicketStatus(status: string | undefined): boolean | null {
  return normalizeTicketStatus(status) === "udsolgt" ? true : null;
}
function cancelledHintFromTicketStatus(status: string | undefined): boolean | null {
  return normalizeTicketStatus(status) === "aflyst" ? true : null;
}

/**
 * Parses the fetch_concerts JSON response into candidates. Pumpehuset's own
 * listing record reduces every event to a SINGLE `genre` string (confirmed
 * live, 2026-08-30 completeness audit — "Shrek Rave" root cause), even
 * though a single event can carry several real tags on its own detail page
 * (e.g. Shrek Rave's own page links three: Pop, Indie, Elektronisk — Pop is
 * the one that lands in this listing field). Requesting
 * `genres=Elektronisk` server-side — the prior behavior — therefore silently
 * drops any event whose LISTING-level genre isn't Elektronisk even when
 * Elektronisk is genuinely one of its real tags, with no trace anywhere
 * (not even a Discovery Queue row): confirmed live for two real, currently
 * upcoming shows, "Shrek Rave" (28 Aug 2026) and "Twilight Rave" (23 Oct
 * 2026, listed genre "Indie").
 *
 * This function therefore no longer filters by genre at all — every
 * candidate with a title and link is kept, matching the now-unfiltered
 * `genres=""` request in fetchAllConcerts below. Genre is only trusted
 * immediately (official-source-metadata tier, same as before) when the
 * listing's own single genre field already says Elektronisk; every other
 * candidate is returned with `genreHint: null` and is NOT yet known to be
 * electronic-relevant — enrichWithShowTimes below resolves that from each
 * candidate's own detail page (which every candidate already gets fetched
 * for anyway, to resolve its start time), checking the real, complete
 * `/program?genre=...` tag list the listing can't represent, and discards
 * any candidate that page doesn't confirm as Elektronisk. This never floods
 * the pipeline with non-electronic candidates: a Metal/Pop/Rock/Hiphop show
 * whose own detail page also never mentions Elektronisk is dropped here,
 * before it ever reaches the shared relevance/genre gate — the gate's own
 * thresholds are untouched.
 *
 * startDatetime is always null at this stage — the listing response carries
 * no time, only a date — and is filled in later by enrichWithShowTimes from
 * each event's own detail page. A single malformed record is skipped, never
 * thrown, matching every other adapter's contract.
 */
export function parsePumpehusetConcertsJson(jsonText: string): RawCandidateEvent[] {
  let concerts: unknown;
  try {
    concerts = JSON.parse(jsonText);
  } catch {
    return [];
  }
  if (!Array.isArray(concerts)) return [];

  const results: RawCandidateEvent[] = [];
  for (const raw of concerts) {
    try {
      const concert = raw as PumpehusetConcert;
      const title = decodeHtmlEntities(concert.title ?? "").trim();
      if (!title || !concert.link) continue;
      const listingConfirmsElektronisk = !!concert.genre && concert.genre.toLowerCase().includes(PUMPEHUSET_GENRE_FILTER.toLowerCase());

      const bands = Array.isArray(concert.support_bands) ? concert.support_bands : [];
      const { artists: bandArtists, description, hasRoleLabel } = artistsAndDescriptionFromBands(bands);
      const artists = hasRoleLabel
        ? headlinerPlusSupport(title, bandArtists)
        : bandArtists.length > 0
          ? bandArtists
          : artistsFromTitle(title);

      // Only credited now when the listing's own field already says so —
      // otherwise left null (never guessed) for enrichWithShowTimes to
      // resolve from the real detail-page tag list.
      const { genreHint, genreConfidenceHint } = listingConfirmsElektronisk ? resolveGenre(title, description) : { genreHint: null, genreConfidenceHint: null };

      const isFree = /fri\s*entr/i.test(concert.ticket_status ?? "");
      const priceFrom = isFree ? 0 : parsePriceFrom(concert.price ?? "");
      const soldOutHint = soldOutHintFromTicketStatus(concert.ticket_status);
      const cancelledHint = cancelledHintFromTicketStatus(concert.ticket_status);

      results.push({
        sourceId: PUMPEHUSET_SOURCE_ID,
        sourceUrl: concert.link,
        title,
        description,
        artists,
        startDatetime: null, // resolved from the detail page by enrichWithShowTimes
        endDatetime: null,
        venueName: PUMPEHUSET_VENUE_NAME,
        officialEventUrl: concert.link,
        ticketUrl: concert.ticket_link || null,
        facebookUrl: null,
        residentAdvisorUrl: concert.ticket_link && /^https:\/\/ra\.co\//i.test(concert.ticket_link) ? concert.ticket_link : null,
        imageUrl: concert.image || null,
        priceFrom,
        genreHint,
        genreConfidenceHint,
        soldOutHint,
        cancelledHint,
        cancellationEvidence: cancelledHint ? `Pumpehuset ticket_status="${concert.ticket_status}"` : null,
      });
    } catch {
      // A single malformed record must never take down the whole sync.
      continue;
    }
  }
  return results;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithRetry(fetchImpl: typeof fetch, url: string, init: RequestInit, retryDelayMs: number, label: string): Promise<Response> {
  let lastError: string | null = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(15_000) });
      if (res.ok) return res;
      lastError = `${label} responded with HTTP ${res.status}`;
      if (res.status < 500) break; // a 4xx won't fix itself on retry
    } catch (err) {
      lastError = `${label} fetch failed: ${err instanceof Error ? err.message : String(err)}`;
    }
    if (attempt === 1) {
      console.error(`[pumpehuset-adapter] attempt 1 failed (${lastError}), retrying once in ${retryDelayMs}ms`);
      await delay(retryDelayMs);
    }
  }
  throw new Error(`${lastError} (after retry)`);
}

/**
 * Fetches every genre-filtered concert across all pages of the
 * fetch_concerts AJAX action. Paginates until a page returns fewer than
 * PAGE_AMOUNT items (standard end-of-results signal), capped at MAX_PAGES
 * as a safety bound. Throws after both attempts fail on any single page,
 * so the sync runner records a distinct source failure rather than a
 * silent partial/zero result.
 */
async function fetchAllConcerts(fetchImpl: typeof fetch, retryDelayMs: number): Promise<RawCandidateEvent[]> {
  const all: RawCandidateEvent[] = [];
  for (let pageNumber = 1; pageNumber <= MAX_PAGES; pageNumber++) {
    const body = new URLSearchParams({
      action: "fetch_concerts",
      searchString: "",
      searchMonth: "false",
      sort: "concert_date",
      pageNumber: String(pageNumber),
      pageAmount: String(PAGE_AMOUNT),
      locations: "",
      // Deliberately unfiltered (confirmed live, 2026-08-30): Pumpehuset's
      // own server-side genres=X filter matches only the single primary
      // genre this listing endpoint exposes, silently excluding events
      // where Elektronisk is a real secondary tag (see
      // parsePumpehusetConcertsJson's doc comment — the Shrek Rave / Twilight
      // Rave root cause). Fetching every genre here and filtering
      // client-side (using each candidate's own detail-page tag list) is
      // the only way to see those events at all.
      genres: "",
    }).toString();

    const res = await fetchWithRetry(
      fetchImpl,
      PUMPEHUSET_AJAX_URL,
      { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": "ElectronicCPHBot/1.0 (+https://electroniccph.com/about; first-party sync)" }, body },
      retryDelayMs,
      "Pumpehuset fetch_concerts",
    );
    const jsonText = await res.text();
    const pageCandidates = parsePumpehusetConcertsJson(jsonText);
    all.push(...pageCandidates);

    let pageItemCount: number;
    try {
      const parsed = JSON.parse(jsonText);
      pageItemCount = Array.isArray(parsed) ? parsed.length : 0;
    } catch {
      pageItemCount = 0;
    }
    if (pageItemCount < PAGE_AMOUNT) break;
  }
  return all;
}

/**
 * Resolves each candidate's real startDatetime from its own detail page
 * (see extractEventDateAndTime's header comment for why the listing alone
 * can't supply this). A single detail-page fetch failing or not carrying a
 * parseable date+time degrades only that candidate to startDatetime: null
 * — logged, never thrown — so one broken page can never take down an
 * otherwise-healthy Pumpehuset sync; a null startDatetime is then correctly
 * held by the shared quality gate rather than published with a guessed
 * time.
 */
async function enrichWithShowTimes(candidates: RawCandidateEvent[], fetchImpl: typeof fetch, retryDelayMs: number, politenessDelayMs: number): Promise<RawCandidateEvent[]> {
  const results: RawCandidateEvent[] = [];
  for (const candidate of candidates) {
    let next = candidate;
    // Listing didn't confirm Elektronisk (parsePumpehusetConcertsJson left
    // genreHint null) — real evidence one way or the other only exists on
    // this candidate's own detail page (fetched below regardless, to
    // resolve its start time), so default to dropping it unless that page's
    // own tag list confirms Elektronisk. Never reaches the shared
    // relevance/genre gate otherwise — this is a source-completeness fix,
    // not a threshold change.
    let dropUnconfirmed = candidate.genreHint === null;
    // The description to STORE, with the body text's own line breaks kept
    // (About-text formatting, 2026-10-24). Everything that reads the text as
    // evidence — genre resolution and relevanceText below — keeps using the
    // unchanged flat `next.description`, so classification can't shift.
    let structuredDescription: string | null = null;
    if (candidate.officialEventUrl) {
      try {
        const res = await fetchWithRetry(
          fetchImpl,
          candidate.officialEventUrl,
          { headers: { "user-agent": "ElectronicCPHBot/1.0 (+https://electroniccph.com/about; first-party sync)", accept: "text/html" } },
          retryDelayMs,
          `Pumpehuset event page (${candidate.officialEventUrl})`,
        );
        const detailHtml = await res.text();
        const resolved = extractEventDateAndTime(detailHtml);
        if (resolved) {
          next = { ...candidate, startDatetime: copenhagenWallClockToUtc(resolved.dateKey, resolved.hour, resolved.minute).toISOString() };
        }
        const presenter = extractPresenterLine(detailHtml);
        const bodyLines = extractBodyDescriptionLines(detailHtml);

        // The body text's own "Line-Up:" list (when present) is only trusted
        // when the listing JSON's support_bands data supplied nothing better
        // than the generic title-derived fallback — real support_bands
        // artists are never overridden. When adopted, the list's own lines
        // are excluded from the stored description below — the venue's copy
        // states a lineup once, and this adapter shouldn't repeat it a
        // second time as raw text underneath the artists the site already
        // shows separately (any prose that follows the list, e.g. a presale
        // note, is kept).
        let descriptionLines = bodyLines;
        if (bodyLines.length > 0 && sameArtists(next.artists, artistsFromTitle(next.title))) {
          const { artists: bodyLineup, consumedRange } = extractLineupFromBodyLines(bodyLines);
          if (bodyLineup.length > 0) {
            next = { ...next, artists: bodyLineup };
            if (consumedRange) {
              descriptionLines = [...bodyLines.slice(0, consumedRange[0]), ...bodyLines.slice(consumedRange[1])];
            }
          }
        }

        const bodyDescription = descriptionLines.length > 0 ? descriptionLines.join(" ").replace(/\s+/g, " ").trim() : null;

        // Combine the richer written description (see extractBodyDescriptionLines'
        // doc comment for why this previously-unread text matters) with any
        // support-band bios already present; fall back to the bare presenter
        // line only when neither exists at all — never replaces real prose
        // with the presenter line.
        const combinedDescription = [next.description, bodyDescription].filter(Boolean).join("\n\n") || presenter || next.description;
        if (bodyDescription) {
          structuredDescription = [next.description, descriptionLines.join("\n").trim()].filter(Boolean).join("\n\n");
        }
        if (combinedDescription !== next.description) next = { ...next, description: combinedDescription };

        // This candidate's listing genre didn't already confirm Elektronisk
        // — check the real, complete tag list this page states (see
        // extractGenreTags's doc comment). Confirmed: credit genre now from
        // the richest text evidence available (title + whatever description
        // was just resolved above), exactly like an already-confirmed
        // candidate. Not confirmed: stays flagged for drop below.
        if (dropUnconfirmed) {
          const tags = extractGenreTags(detailHtml);
          const confirmedElektronisk = tags.some((t) => t.toLowerCase() === PUMPEHUSET_GENRE_FILTER.toLowerCase());
          if (confirmedElektronisk) {
            const resolved = resolveGenre(next.title, next.description);
            next = { ...next, genreHint: resolved.genreHint, genreConfidenceHint: resolved.genreConfidenceHint };
            dropUnconfirmed = false;
          }
        }

        // Re-attempt genre resolution now that the fuller detail-page text is
        // available — the listing-time pass only ever saw the title and
        // support-band bios. Never downgrades an already-specific genre
        // (resolveGenre itself never does), only ever sharpens the generic
        // "electronic-other" floor when real evidence becomes available.
        if (next.genreHint === "electronic-other") {
          const refined = resolveGenre(next.title, next.description);
          if (refined.genreHint !== "electronic-other") {
            next = { ...next, genreHint: refined.genreHint, genreConfidenceHint: refined.genreConfidenceHint };
          }
        }
      } catch (err) {
        console.error(
          `[pumpehuset-adapter] detail page fetch failed for ${candidate.officialEventUrl}, keeping startDatetime unresolved for this candidate: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    // Captures the full text genre resolution above actually used as
    // evidence — BEFORE the English-language guard below can null it for
    // display — so the shared pipeline's relevance check sees the exact
    // same text a negative signal in it (a real incident: "hiphop, grime og
    // pop" in an artist's own bio) could otherwise be silently dropped
    // alongside a redacted description (relevance-architecture audit,
    // 2026-08-30). See RawCandidateEvent.relevanceText's doc comment.
    next = { ...next, relevanceText: next.description };
    // English-language guard applies uniformly, whatever produced this
    // candidate's description (detail-page prose, support-band bios alone,
    // or the bare presenter-line fallback) — genre resolution above already
    // used the real text as evidence; this only decides what's shown.
    if (next.description && isLikelyDanish(next.description)) {
      // Kept for admin/QA instead of dropped; still never shown publicly
      // (RawCandidateEvent.withheldDescription).
      next = { ...next, description: null, withheldDescription: structuredDescription ?? next.description };
    } else if (structuredDescription) {
      // Stored with the body text's own line breaks (About-text formatting).
      next = { ...next, description: structuredDescription };
    }
    // dropUnconfirmed only ever clears when this candidate's own detail page
    // confirmed a real Elektronisk tag; a still-null genreHint here means
    // neither the listing nor the detail page ever confirmed relevance
    // (including when the detail-page fetch itself failed above, or there
    // was no officialEventUrl to check at all) — drop rather than let a
    // null-genre candidate reach the shared gate.
    if (!dropUnconfirmed) {
      results.push(next);
    }
    if (politenessDelayMs > 0) await delay(politenessDelayMs);
  }
  return results;
}

/**
 * Real HTTP adapter: fetches every Elektronisk-filtered concert from the
 * site's own fetch_concerts AJAX action, then enriches each with a real
 * start time from its own detail page. See this file's header comment for
 * why both stages are necessary.
 */
export function createPumpehusetAdapter(fetchImpl: typeof fetch = fetch, retryDelayMs = 2_000, politenessDelayMs = 250): SourceAdapter {
  return {
    sourceId: PUMPEHUSET_SOURCE_ID,
    async fetchCandidates(): Promise<RawCandidateEvent[]> {
      const candidates = await fetchAllConcerts(fetchImpl, retryDelayMs);
      return enrichWithShowTimes(candidates, fetchImpl, retryDelayMs, politenessDelayMs);
    },
  };
}
