import { genreConfidenceForEvidence } from "../classification";
import { deterministicGenreFromText, hasRichGenreEvidence, maskLineupNamesWithGenreKeywords } from "./deterministicGenreMapping";
import { decodeHtmlEntities, htmlToText, htmlToParagraphText } from "./htmlExtraction";
import type { GenreSlug } from "../taxonomy";
import type { RawCandidateEvent, SourceAdapter } from "./types";
import { resolveVenue } from "../normalize";
import { VENUES } from "../data/venues";
import { isHvaderpaaUrl } from "../officialUrlPolicy";

/**
 * HvadErPå — shared discovery-only gap-filler adapter, Phase 1.
 *
 * WHY THIS EXISTS AND WHY IT'S SCOPED THIS NARROWLY: a three-round read-only
 * viability probe (HVADERPAA — NARROW TECHNICAL VIABILITY PROBE, closed with
 * a "B. BUILD RECOMMENDED WITH CONDITIONS" decision) individually opened and
 * classified every current/upcoming event at 14 candidate venues. Of 30 raw
 * events inspected, 21 were genuinely incremental relevant EDM coverage, but
 * 100% of that value came from just 5 of the 14 venues — Den Anden Side (9),
 * MODULE (4), Jolene (4), Baggen (2), and Klub Werkstatt (2, which already
 * has its own dedicated adapter and is deliberately excluded here). The other
 * 9 venues (RUST, H15, Halvandet, Pylonen, Bolsjefabrikken, Mayhem, Hotel
 * Cecil, UnderWerket, Basement) contributed ZERO incremental events — several
 * are hardcore/metal/jazz/wellness venues entirely outside Electronic CPH's
 * remit. Phase 1 therefore targets ONLY Den Anden Side, MODULE, Jolene and
 * Baggen's own venue pages, via explicit per-venue URL targeting — never the
 * site-wide event feed, and never any venue outside this allowlist, even if
 * hvaderpaa.dk's own markup happened to reference one (defended in code, see
 * ALLOWED_VENUES below and its use in fetchCandidates/parseEventJsonLd).
 *
 * DISCOVERY-ONLY: this source is registered general-aggregator/autoPublish
 * false in src/lib/data/sources.ts (src-hvaderpaa) — src/db/sync.ts's own
 * sourceAutoPublishAllowed gate enforces this regardless of what the shared
 * pipeline would otherwise decide, exactly like src-kultunaut. A general-
 * aggregator source's officialEventUrl also structurally can never render
 * "Official event" on the public site (src/lib/links.ts's classifySourceRole)
 * — it always renders "Source", satisfying the probe's corrected link
 * semantics (a hvaderpaa event page is provenance, never a first-party
 * record) without any adapter-local special-casing.
 *
 * TECHNICAL: every hvaderpaa.dk page carries clean, consistent schema.org
 * JSON-LD — confirmed across ~50 live fetches during the probe. A venue page
 * (/da/spillested/<slug>-koebenhavn/) carries a Place block followed by an
 * ItemList block (numberOfItems, itemListElement[] with position/url/name) —
 * the complete, authoritative current upcoming-event list for that venue. An
 * event page (/da/event/<id>/) carries one Event block with name, startDate/
 * endDate (both fully-offset ISO 8601 — no Danish-text date parsing needed,
 * unlike kultunautAdapter.ts), description, performer[], image, offers (an
 * Offer or AggregateOffer with .url), and location{name,address}.
 *
 * STABLE IDENTITY: hvaderpaa's own numeric event id, embedded in its event
 * page URL (/da/event/<id>/), IS the stable source-event identity — this
 * adapter sets both sourceUrl and officialEventUrl to that exact URL (same
 * pattern as every other adapter), and the shared pipeline's own dedupKey
 * (`raw.officialEventUrl ?? raw.sourceUrl`, see src/db/sync.ts) is what
 * Ignore Persistence, pending-row matching and sourceEventLinks all key off —
 * no separate ID-tracking mechanism is needed. One exception (2026-12-29):
 * a recurring event keeps its id for every edition, so the sync also compares
 * the date — see src/lib/reusedSourceUrl.ts.
 *
 * LINK ROLES (probe's corrected semantics, Section 7 — reused exactly, never
 * a hvaderpaa-specific shortcut): an event's own offers.url is only ever a
 * CANDIDATE, never blindly trusted as "Tickets" merely because hvaderpaa put
 * it there.
 *   - ra.co (Resident Advisor)          -> residentAdvisorUrl, never ticketUrl.
 *     This is NOT the same rule the first-party adapters follow: Hangaren,
 *     Pylonen, Pumpehuset and Culture Box DO set ticketUrl to an RA link,
 *     because there the venue itself links RA as its ticket channel on its
 *     own page. Here the RA link is only HvadErPå's (a third-party
 *     aggregator's) claim about where tickets are sold, so it stays an RA
 *     reference and never becomes a public Tickets CTA on its own (see
 *     src/lib/links.ts). It is still a real relevance signal: pipeline.ts's
 *     hasTrustedElectronicTicketing is `raw.residentAdvisorUrl != null`.
 *   - billetto.dk                       -> ticketUrl (genuine purchase page).
 *   - songkick.com, bandsintown.com, or  -> neither field populated. Every
 *     any other unrecognized host           in-scope event sampled during the
 *                                          probe with one of these hosts was
 *                                          a listing/RSVP aggregator, not a
 *                                          direct purchase page or an
 *                                          event-specific official venue
 *                                          page — never guessed into a role
 *                                          it didn't earn.
 * Official Event (HvadErPå ban, product rule 2026-11-15 — see
 * src/lib/officialUrlPolicy.ts): a hvaderpaa.dk URL is NEVER officialEventUrl.
 * The field is only set when offers.url points at the event's own venue's
 * website (the venue registry's websiteUrl host — a first-party page);
 * otherwise it stays null (publishing and queue routing are unaffected).
 * The hvaderpaa event page is still this source's
 * stable identity (sourceUrl + stableSourceUrl) and its provenance link
 * (sourceLinkUrl) — never an official link.
 *
 * RELEVANCE: HvadErPå exposes no first-party genre taxonomy at all (unlike
 * Billetto's categorization.subcategory or KultuNaut's Genre= filter) — this
 * adapter's own genreHint comes primarily from the event's own description
 * text, same evidence-hierarchy order as every other Danish-text adapter
 * (poolen/alice/kultunaut): a specific-subgenre keyword is "official-
 * description" tier; failing that, an explicit-but-non-specific electronic
 * mention is the generic "electronic-other" at the same tier (Danish
 * "elektronisk" is checked here in addition to English "electronic" —
 * deterministicGenreMapping.ts itself has no Danish generic-electronic
 * keyword, and real evidence from the probe shows several genuinely-relevant
 * events state ONLY "elektronisk musikaften"/"elektronisk klubaften" with no
 * more specific keyword, e.g. "Order Of Magnitude: Quake" at Den Anden Side).
 *
 * VENUE-LEVEL SUPPORTING EVIDENCE (added post-Production-dry-run, 2026-09-11
 * — see this same module's git history for the finding): a live dry-run
 * against the real 4-venue Phase 1 set found 7 of 19 fetched candidates held
 * on "no_genre_evidence" despite being probe-verified-relevant — their own
 * Event JSON-LD (title+description) is lineup-only with zero genre words at
 * all (e.g. "Whipped #6 with Alarico": "Whipped #6 præsenterer Alarico,
 * Johannes Astrup, Holtz og Shaan på Den Anden Side" — no genre text
 * whatsoever). Investigating what evidence HvadErPå actually provides found
 * that the VENUE page's own Place.description block — fetched anyway for the
 * event list, previously discarded after reading only the ItemList block —
 * frequently carries genuinely explicit, stable electronic-programming text:
 * Den Anden Side's says "...spænder over techno, trance, house og bass...";
 * Jolene's says "...DJ'er spiller elektronisk musik fra house og dub til
 * techno torsdag, fredag og lørdag...". This is real, source-provided
 * evidence about the venue's programming — not an inference from the venue
 * merely being on the Phase 1 allowlist (MODULE and Baggen's own Place
 * blocks carry NO description field at all, so this fallback naturally
 * yields nothing for their events — proof the mechanism is evidence-gated,
 * not identity-gated; the allowlist controls which pages are ever fetched,
 * never grants automatic relevance).
 *
 * This fallback is consulted ONLY when the event's own text yields no genre
 * match whatsoever (never overrides or is even evaluated once the event's
 * own text already resolved something), and is scored at classification.ts's
 * own pre-existing "venue-promoter-metadata" evidence tier — a tier the
 * shared GENRE_EVIDENCE_ORDER hierarchy already defines for precisely this
 * situation (real venue/promoter-provided text), one rung below event-
 * specific "official-description" text. That tier resolves to "medium"
 * confidence (see genreConfidenceForEvidence), which routes the shared
 * pipeline's evaluateQualityGate to "review_queue" — never "auto_publish" —
 * so a venue-sourced match can only ever surface a candidate for admin
 * review, exactly the target behavior (autoPublish stays false regardless,
 * per this source's own registration in sources.ts).
 *
 * DELIBERATELY GENERIC, NEVER SPECIFIC (pre-merge correction, 2026-09-11):
 * the venue fallback ALWAYS resolves to the generic "electronic-other" —
 * never a specific GenreSlug like "techno"/"house"/"trance", even though
 * deterministicGenreFromText would happily return one of those for the
 * venue's own text. A venue description naming several genres together
 * ("techno, trance, house og bass") is evidence the VENUE programs
 * electronic dance music generally; it is NOT evidence that THIS event is
 * specifically techno rather than house or trance — assigning whichever
 * keyword happens to match first in KEYWORD_MAP's own ordering would be an
 * accident of iteration order standing in for a claim no source ever made
 * about this particular event. A specific subgenre is reserved for genuine
 * event-level text (eventLevelGenreHint above) — the venue fallback exists
 * only to clear the relevance gate for admin review, never to assert a
 * subgenre precision the source data doesn't support.
 *
 * Anything short of even this (an event from a venue with no description, or
 * whose description itself carries no genre/generic-electronic text at all)
 * is left correctly unresolved for the shared pipeline's own deterministic-
 * mapping fallback and Discogs lineup enrichment — never assumed from the
 * venue alone, matching every mixed-programme first-party adapter's own rule
 * and the probe's own explicit relevance rule ("do not infer relevance
 * merely because the venue is electronic-focused").
 *
 * CANCELLATION: no cancelledHint/soldOutHint is ever set — hvaderpaa's own
 * eventStatus was observed as EventScheduled on every event sampled, and per
 * the probe's own decision this source is discovery-only, not an authoritative
 * cancellation/status source. cancellationPolicy: "none" on the source
 * registration (src/lib/data/sources.ts) means an event this adapter no
 * longer sees on a later sync is never auto-unpublished on that basis alone —
 * same as every other "none"-policy source.
 */

export const HVADERPAA_SOURCE_ID = "src-hvaderpaa";
export const HVADERPAA_BASE_URL = "https://hvaderpaa.dk/";

/**
 * The Phase 1 venue allowlist — deliberately the ONLY four pages this
 * adapter ever fetches, and the only venue names a candidate is ever allowed
 * to resolve to. `canonicalName` matches this app's own venue registry
 * (src/lib/data/venues.ts) exactly, including the one deliberate exception:
 * hvaderpaa's own location.name for Jolene is "Jolene" (registered there as
 * an alias of the canonical "Jolene Bar") — never hardcoded to the registry
 * name, since venueName here should reflect what the SOURCE actually said,
 * with resolution against aliases left to the shared pipeline's own
 * resolveVenue (src/lib/normalize.ts), exactly like every other adapter.
 */
const ALLOWED_VENUES: { slug: string; canonicalName: string }[] = [
  { slug: "den-anden-side-koebenhavn", canonicalName: "Den Anden Side" },
  { slug: "module-koebenhavn", canonicalName: "MODULE" },
  { slug: "jolene-koebenhavn", canonicalName: "Jolene" },
  { slug: "baggen-koebenhavn", canonicalName: "Baggen" },
];

function venuePageUrl(slug: string): string {
  return `https://hvaderpaa.dk/da/spillested/${slug}/`;
}

/** True when `name` matches one of the allowlisted venues, case/whitespace-insensitive. */
function isAllowedVenueName(name: string): boolean {
  const normalized = name.trim().toLowerCase();
  return ALLOWED_VENUES.some((v) => v.canonicalName.toLowerCase() === normalized);
}

/**
 * Every `<script type="application/ld+json">...</script>` block on a page,
 * parsed. A single malformed block is skipped, never thrown — hvaderpaa's
 * pages carry several unrelated JSON-LD blocks per page (Place, ItemList,
 * BreadcrumbList, Event), and this adapter only ever reads the one(s) it
 * recognizes by shape below.
 */
function extractJsonLdBlocks(html: string): Record<string, unknown>[] {
  const blocks: Record<string, unknown>[] = [];
  for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    try {
      const parsed = JSON.parse(m[1]);
      if (parsed && typeof parsed === "object") blocks.push(parsed as Record<string, unknown>);
    } catch {
      // Skip a single malformed block — never fatal for the rest of the page.
    }
  }
  return blocks;
}

export interface HvaderpaaItemListEntry {
  url: string;
  name: string;
}

/**
 * The venue page's own ItemList JSON-LD block — the complete, authoritative
 * current upcoming-event list for that venue (confirmed live during the
 * probe: this superseded an earlier, wrong assumption that some venues'
 * event lists needed scrolling further down the HTML). Empty array (never
 * thrown) when the page states its own empty-state message or the block is
 * genuinely absent — both real, valid "0 upcoming events" outcomes.
 */
export function parseVenueItemList(html: string): HvaderpaaItemListEntry[] {
  const blocks = extractJsonLdBlocks(html);
  const itemList = blocks.find((b) => b["@type"] === "ItemList");
  if (!itemList) return [];
  const items = itemList.itemListElement;
  if (!Array.isArray(items)) return [];
  const out: HvaderpaaItemListEntry[] = [];
  for (const item of items) {
    if (item && typeof item === "object" && typeof (item as Record<string, unknown>).url === "string") {
      const url = (item as Record<string, unknown>).url as string;
      const name = typeof (item as Record<string, unknown>).name === "string" ? ((item as Record<string, unknown>).name as string) : "";
      out.push({ url, name });
    }
  }
  return out;
}

/**
 * The venue page's own `Place` JSON-LD block's `description` field — see
 * this module's own doc comment ("VENUE-LEVEL SUPPORTING EVIDENCE") for why
 * this is extracted and how it's used. Returns null (never throws) when the
 * block or its description is absent — a real, valid state (MODULE and
 * Baggen's Place blocks carry no description at all).
 */
export function parseVenuePlaceDescription(html: string): string | null {
  const blocks = extractJsonLdBlocks(html);
  const place = blocks.find((b) => b["@type"] === "Place");
  if (!place) return null;
  const description = typeof place.description === "string" ? decodeHtmlEntities(place.description).trim() : "";
  return description || null;
}

/**
 * Classifies an event's offers.url into the correct link-role field — see
 * this module's own doc comment for the full semantics. Never guessed:
 * anything that isn't recognizably ra.co or billetto.dk earns neither role.
 */
/**
 * The Official Event URL this adapter may set (HvadErPå ban, 2026-11-15):
 * offers.url only when it is on the event's own venue's website (the venue
 * registry's websiteUrl host, subdomains included) — a page published by the
 * venue itself. Never a hvaderpaa.dk URL, never a ticket platform, RA or a
 * listing aggregator. Null when no such link exists.
 */
export function officialEventUrlFromOffers(offersUrl: string | null, venueName: string): string | null {
  if (!offersUrl || isHvaderpaaUrl(offersUrl)) return null;
  const website = resolveVenue(venueName, VENUES)?.venue.websiteUrl ?? null;
  if (!website) return null;
  const host = (u: string): string | null => {
    try {
      return new URL(u).hostname.toLowerCase().replace(/^www\./, "");
    } catch {
      return null;
    }
  };
  const offersHost = host(offersUrl);
  const venueHost = host(website);
  if (!offersHost || !venueHost) return null;
  return offersHost === venueHost || offersHost.endsWith(`.${venueHost}`) ? offersUrl : null;
}

export function classifyOffersUrl(url: string | null): { ticketUrl: string | null; residentAdvisorUrl: string | null } {
  if (!url) return { ticketUrl: null, residentAdvisorUrl: null };
  let hostname: string;
  try {
    hostname = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return { ticketUrl: null, residentAdvisorUrl: null };
  }
  if (hostname === "ra.co") return { ticketUrl: null, residentAdvisorUrl: url };
  if (hostname === "billetto.dk") return { ticketUrl: url, residentAdvisorUrl: null };
  return { ticketUrl: null, residentAdvisorUrl: null };
}

// Danish generic-electronic mention (deterministicGenreMapping.ts has no
// Danish keyword at all — see this module's own doc comment for the real
// probe evidence this covers, e.g. "elektronisk musikaften" with no more
// specific keyword present).
const DANISH_GENERIC_ELECTRONIC_RE = /\belektronisk(e)?\b/i;
const ENGLISH_GENERIC_ELECTRONIC_RE = /\belectronic(s|a)?\b/i;

/**
 * Parses one event's own JSON-LD Event block into a full RawCandidateEvent.
 * Returns null (never throws) on a genuinely missing essential (name,
 * startDate, location.name) or a venue outside the Phase 1 allowlist —
 * callers skip a single failure/rejection and continue, matching every
 * other adapter's per-record contract.
 */
export function parseEventJsonLd(html: string, eventUrl: string, venueDescription: string | null = null): RawCandidateEvent | null {
  const blocks = extractJsonLdBlocks(html);
  const event = blocks.find((b) => b["@type"] === "Event" || b["@type"] === "MusicEvent");
  if (!event) return null;

  const title = typeof event.name === "string" ? decodeHtmlEntities(event.name).trim() : "";
  if (!title) return null;

  const startDateRaw = typeof event.startDate === "string" ? event.startDate : null;
  if (!startDateRaw) return null;
  const startDate = new Date(startDateRaw);
  if (Number.isNaN(startDate.getTime())) return null;
  const startDatetime = startDate.toISOString();

  const endDateRaw = typeof event.endDate === "string" ? event.endDate : null;
  const endDate = endDateRaw ? new Date(endDateRaw) : null;
  const endDatetime = endDate && !Number.isNaN(endDate.getTime()) ? endDate.toISOString() : null;

  const location = event.location as Record<string, unknown> | undefined;
  const venueNameRaw = location && typeof location.name === "string" ? location.name : null;
  if (!venueNameRaw) return null;
  const venueName = decodeHtmlEntities(venueNameRaw).trim();
  // Phase 1 allowlist enforcement (defense in depth — see this module's own
  // doc comment): even though this adapter only ever fetches the four
  // allowlisted venue pages, a candidate whose own JSON-LD names a different
  // venue is rejected outright rather than trusted, so a future hvaderpaa
  // markup change can never smuggle an out-of-scope venue's event in.
  if (!isAllowedVenueName(venueName)) return null;

  const description = typeof event.description === "string" ? decodeHtmlEntities(event.description).trim() : "";
  // Full, untruncated text is what genre classification runs against
  // (relevanceText) — the shorter, display-truncated `description` is
  // derived from it, same split as every other adapter.
  const fullDescriptionText = description ? htmlToText(description) : "";
  // Stored text is the full description with its paragraph breaks
  // (About-text formatting, 2026-10-15/24) — no display-length cut here.
  const storedDescription = description ? htmlToParagraphText(description) || null : null;

  const performers = Array.isArray(event.performer) ? event.performer : [];
  const artists: string[] = [];
  for (const p of performers) {
    if (p && typeof p === "object" && typeof (p as Record<string, unknown>).name === "string") {
      const name = decodeHtmlEntities(((p as Record<string, unknown>).name as string)).trim();
      if (name) artists.push(name);
    }
  }

  const imageUrl = typeof event.image === "string" ? event.image : null;

  const offers = event.offers as Record<string, unknown> | undefined;
  const offersUrl = offers && typeof offers.url === "string" ? offers.url : null;
  const { ticketUrl, residentAdvisorUrl } = classifyOffersUrl(offersUrl);
  const officialEventUrl = officialEventUrlFromOffers(offersUrl, venueName);
  let priceFrom: number | null = null;
  if (offers) {
    const rawPrice = offers.price ?? offers.lowPrice;
    // An empty price is unknown, never 0 (Number("") is 0, which would publish the event as FREE).
    if ((typeof rawPrice === "string" && rawPrice.trim() !== "") || typeof rawPrice === "number") {
      const parsed = Number(rawPrice);
      if (!Number.isNaN(parsed)) priceFrom = parsed;
    }
  }

  // GENRE EVIDENCE (see this module's own doc comment for the full
  // evidence-hierarchy rule): title + description together, same as every
  // other adapter's relevanceText composition (pipeline.ts prepends the
  // title again regardless, but genreHint resolution here follows the same
  // "look at everything the adapter itself saw" rule other adapters use).
  const evidenceText = `${title} ${fullDescriptionText}`.trim();
  // Performer names (JSON-LD performer[]) are not genre evidence: a name like
  // "PAB DISCO" must never become the disco genre (genre QA, 2026-10-17).
  // Only the specific-genre match reads the masked text; the generic
  // "elektronisk"/"electronic" checks below are unchanged.
  const genreEvidenceText = maskLineupNamesWithGenreKeywords(evidenceText, artists, title);
  const specificGenre = genreEvidenceText.trim() ? deterministicGenreFromText(genreEvidenceText) : null;
  const genericElectronic = !specificGenre && (DANISH_GENERIC_ELECTRONIC_RE.test(evidenceText) || ENGLISH_GENERIC_ELECTRONIC_RE.test(evidenceText));
  const eventLevelGenreHint: GenreSlug | null = specificGenre ?? (genericElectronic ? "electronic-other" : null);
  const hasRichEvidence = genreEvidenceText.trim() ? hasRichGenreEvidence(genreEvidenceText) : false;

  // Venue-level supporting evidence fallback — see this module's own doc
  // comment ("VENUE-LEVEL SUPPORTING EVIDENCE"). Consulted ONLY when the
  // event's own text found nothing at all; never overrides event-level
  // evidence when it exists.
  //
  // DELIBERATELY generic, never specific (pre-merge correction, 2026-09-11):
  // a deterministicGenreFromText match against the VENUE's own description
  // is evidence that the venue programs electronic dance music generally —
  // it says nothing about which subgenre THIS event is. Den Anden Side's
  // description mentions "techno, trance, house og bass" together; Jolene's
  // mentions "house og dub til techno" — using whichever keyword happens to
  // match first (an accident of KEYWORD_MAP's own ordering, unrelated to
  // this event) would assign a specific, unsupported genre no source ever
  // claimed for this particular event. So venue-level evidence, when it's
  // the only evidence available, can only ever resolve to the generic
  // "electronic-other" — enough to clear the relevance gate for admin
  // review, never enough to claim a specific subgenre. A specific genre is
  // reserved for genuine event-level text (see eventLevelGenreHint above).
  let genreHint = eventLevelGenreHint;
  let genreFromVenue = false;
  if (!genreHint && venueDescription) {
    const venueHasElectronicEvidence =
      deterministicGenreFromText(venueDescription) != null ||
      DANISH_GENERIC_ELECTRONIC_RE.test(venueDescription) ||
      ENGLISH_GENERIC_ELECTRONIC_RE.test(venueDescription);
    if (venueHasElectronicEvidence) {
      genreHint = "electronic-other";
      genreFromVenue = true;
    }
  }

  return {
    sourceId: HVADERPAA_SOURCE_ID,
    sourceUrl: eventUrl,
    // The hvaderpaa event page is this candidate's identity and provenance
    // only — never its Official Event URL (see officialUrlPolicy.ts).
    stableSourceUrl: true,
    sourceLinkUrl: eventUrl,
    title,
    description: storedDescription,
    relevanceText: fullDescriptionText || null,
    artists,
    lineupNamesAreStructured: true, // JSON-LD performer[] (genre QA, 2026-10-17)
    startDatetime,
    endDatetime,
    venueName,
    // Never a hvaderpaa.dk URL (HvadErPå ban, 2026-11-15): the venue's own
    // page when offers.url is one, otherwise null.
    officialEventUrl,
    ticketUrl,
    facebookUrl: null,
    residentAdvisorUrl,
    imageUrl,
    priceFrom,
    genreHint,
    genreConfidenceHint: genreFromVenue
      ? genreConfidenceForEvidence("venue-promoter-metadata")
      : genreHint
        ? genreConfidenceForEvidence(hasRichEvidence ? "official-description" : "deterministic-mapping")
        : null,
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** HTTP statuses worth retrying: request timeout, rate limiting and server errors. Any other 4xx won't fix itself. */
function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

/** Wait before the next attempt: the server's own Retry-After (seconds, capped at 15s) when given, else a growing backoff. */
function retryWaitMs(res: Response | null, attempt: number, retryDelayMs: number): number {
  const retryAfter = Number(res?.headers.get("retry-after"));
  if (Number.isFinite(retryAfter) && retryAfter > 0) return Math.min(retryAfter, 15) * 1000;
  return retryDelayMs * attempt;
}

const MAX_ATTEMPTS = 3;

async function fetchWithRetry(fetchImpl: typeof fetch, url: string, retryDelayMs: number, label: string): Promise<Response> {
  let lastError: string | null = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    let res: Response | null = null;
    try {
      res = await fetchImpl(url, {
        signal: AbortSignal.timeout(15_000),
        headers: {
          "user-agent": "NattefrekvensBot/1.0 (+https://nattefrekvens.dk/about; first-party sync)",
          accept: "text/html",
        },
      });
      if (res.ok) return res;
      lastError = `${label} responded with HTTP ${res.status}`;
      // Rate limiting (429) used to end the attempt immediately like any
      // other 4xx, silently dropping a whole venue's programme for that sync
      // (MODULE/Jolene/Baggen coverage gap, 2026-11-06).
      if (!isRetryableStatus(res.status)) break;
    } catch (err) {
      lastError = `${label} fetch failed: ${err instanceof Error ? err.message : String(err)}`;
    }
    if (attempt < MAX_ATTEMPTS) {
      const waitMs = retryWaitMs(res, attempt, retryDelayMs);
      console.error(`[hvaderpaa-adapter] attempt ${attempt} failed (${lastError}), retrying in ${waitMs}ms`);
      await delay(waitMs);
    }
  }
  throw new Error(`${lastError} (after retry)`);
}

/**
 * Fetches every allowlisted venue page's ItemList, then every distinct
 * event's own detail page (deduped by URL across venues, though no overlap
 * is expected in practice). A venue-page listing failure is a genuine source
 * failure for that venue and is thrown per-venue but caught at the top level
 * so one venue's outage never blocks the other three; a single event
 * detail-page failure is skipped (marks the whole sync INCOMPLETE, same
 * freshness-bookkeeping contract as kultunautAdapter.ts — see
 * SourceAdapter.lastFetchWasComplete's own doc comment).
 */
export function createHvaderpaaAdapter(fetchImpl: typeof fetch = fetch, retryDelayMs = 2_000, politenessDelayMs = 250): SourceAdapter {
  let lastFetchComplete = true;
  let lastFetchProblems: string[] = [];

  return {
    sourceId: HVADERPAA_SOURCE_ID,
    async fetchCandidates(): Promise<RawCandidateEvent[]> {
      lastFetchComplete = true;
      lastFetchProblems = [];
      const eventUrls = new Map<string, string>(); // url -> venue name it was discovered under, for logging only
      // Venue-level supporting evidence (see this module's own doc comment
      // "VENUE-LEVEL SUPPORTING EVIDENCE") — the venue page is already
      // fetched for its ItemList, so its Place.description costs nothing
      // extra to also capture here. null for a venue whose Place block
      // carries no description (MODULE, Baggen, as observed live).
      const venueDescriptions = new Map<string, string | null>(); // canonicalName -> Place.description

      for (const venue of ALLOWED_VENUES) {
        try {
          const res = await fetchWithRetry(fetchImpl, venuePageUrl(venue.slug), retryDelayMs, `HvadErPå venue page (${venue.canonicalName})`);
          const html = await res.text();
          const items = parseVenueItemList(html);
          for (const item of items) eventUrls.set(item.url, venue.canonicalName);
          venueDescriptions.set(venue.canonicalName, parseVenuePlaceDescription(html));
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error(`[hvaderpaa-adapter] venue page failed (${venue.canonicalName}): ${message}`);
          lastFetchComplete = false;
          lastFetchProblems.push(`${venue.canonicalName} programme not read: ${message}`);
        }
        if (politenessDelayMs > 0) await delay(politenessDelayMs);
      }

      const results: RawCandidateEvent[] = [];
      for (const [eventUrl, venueLabel] of eventUrls) {
        try {
          const res = await fetchWithRetry(fetchImpl, eventUrl, retryDelayMs, `HvadErPå event page (${eventUrl})`);
          const html = await res.text();
          const candidate = parseEventJsonLd(html, eventUrl, venueDescriptions.get(venueLabel) ?? null);
          if (!candidate) {
            console.error(`[hvaderpaa-adapter] skipping ${eventUrl}: no parseable Event JSON-LD or venue outside Phase 1 allowlist (discovered under ${venueLabel})`);
            continue;
          }
          results.push(candidate);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error(`[hvaderpaa-adapter] skipping ${eventUrl}: ${message}`);
          lastFetchComplete = false;
          lastFetchProblems.push(`event page not read (${venueLabel}): ${message}`);
        }
        if (politenessDelayMs > 0) await delay(politenessDelayMs);
      }
      return results;
    },
    lastFetchWasComplete(): boolean {
      return lastFetchComplete;
    },
    lastFetchProblems(): string[] {
      return lastFetchProblems;
    },
  };
}
