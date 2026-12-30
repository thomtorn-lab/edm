import type { GenreSlug } from "../taxonomy";
import type { ConfidenceLevel } from "../types";
import { genreConfidenceForEvidence } from "../classification";
import { mapDiscogsEvidenceToGenre } from "./discogsGenreMapping";
import type { DiscogsArtistSearchResult, DiscogsReleaseGenreData } from "./discogsClient";
import { nameMatchTier, type NameMatchTier } from "./artistNameVariants";

/**
 * Pure(-ish) genre enrichment orchestration — the actual Discogs HTTP calls
 * and the Postgres cache are both passed in as small interfaces so this
 * whole module (cache-hit/miss, disambiguation, aggregation, TTL policy) is
 * unit-testable with in-memory fakes, no live DB or network required. The
 * real wiring (Discogs client + Drizzle-backed cache) lives in
 * src/db/enrichment.ts, mirroring how src/lib/adapters/pipeline.ts stays
 * pure while src/db/sync.ts does the I/O around it.
 */

export type LookupStatus = "found" | "not_found" | "ambiguous";
export type IdentityConfidence = "medium" | "low";

export interface ArtistCacheEntry {
  artistNameNormalized: string;
  lookupStatus: LookupStatus;
  proposedGenre: GenreSlug | null;
  genreConfidence: ConfidenceLevel | null; // never "high" for this source
  identityConfidence: IdentityConfidence | null;
  discogsArtistId: number | null;
  evidence: unknown;
  classificationMethod: string;
  lookedUpAt: Date;
  expiresAt: Date;
}

export interface ArtistGenreCacheStore {
  get(artistNameNormalized: string): Promise<ArtistCacheEntry | null>;
  set(entry: ArtistCacheEntry): Promise<void>;
}

export interface DiscogsLookupClient {
  searchArtist(name: string): Promise<DiscogsArtistSearchResult[]>;
  getArtistReleaseIds(artistId: number, limit: number): Promise<number[]>;
  getReleaseGenres(releaseId: number): Promise<DiscogsReleaseGenreData>;
}

export const CLASSIFICATION_METHOD = "discogs-artist-releases@v1";
const MAX_RELEASES_EXAMINED = 3;
const FOUND_TTL_DAYS = 90;
const UNRESOLVED_TTL_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export function normalizeArtistName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

function stripDiscogsDisambiguationSuffix(title: string): string {
  return title.replace(/\s*\(\d+\)\s*$/, "").trim();
}

function computeExpiry(status: LookupStatus, now: Date): Date {
  const days = status === "found" ? FOUND_TTL_DAYS : UNRESOLVED_TTL_DAYS;
  return new Date(now.getTime() + days * DAY_MS);
}

/**
 * Lineup listings routinely aren't a bare artist name — venues append
 * performance/label/collective annotations like "Âme (live) (Innervisions)"
 * or "Oliver Koletzki [Stil vor Talent]", which Discogs' own artist search
 * won't match. Conservative on purpose: strips only a WHOLE trailing
 * bracketed group with no nested brackets inside it, one at a time from the
 * end, and only when non-empty text remains in front of it — so it never
 * reduces a name to nothing, and a legitimate artist name that itself
 * contains parentheses is only touched if the parenthetical is clearly a
 * trailing annotation.
 */
export function cleanArtistDisplayName(name: string): string {
  let result = name.trim();
  let match: RegExpMatchArray | null;
  while ((match = result.match(/\s*[([][^()[\]]*[)\]]$/))) {
    const stripped = result.slice(0, match.index).trim();
    if (stripped.length === 0) break;
    result = stripped;
  }
  return result;
}

const PLACEHOLDER_ARTIST_NAMES = new Set(["tba", "tbd", "tbc"]);

/** "TBA"/"TBD"/"TBC" (and trivial punctuation variants) are never a real artist — never search Discogs or cache them. */
export function isPlaceholderArtistName(name: string): boolean {
  return PLACEHOLDER_ARTIST_NAMES.has(name.trim().toLowerCase().replace(/\./g, ""));
}

const SHORT_GENERIC_NAME_MAX_LETTERS = 4;

/**
 * A bare exact-name Discogs match on a short, generic-looking name (e.g. a
 * real production incident: "ENNA" matched a Discogs artist whose releases
 * were confidently electronic, but nothing corroborates that Discogs artist
 * is the same person as the Hangaren lineup entry — short names collide
 * across unrelated real people far more often than distinctive ones). This
 * is deliberately a blunt, MVP-appropriate signal (length only, no lookup of
 * additional corroborating evidence) rather than a real disambiguation
 * system — see identityConfidence handling in lookupArtistViaDiscogs.
 */
export function isShortGenericArtistName(cleanedName: string): boolean {
  const lettersOnly = cleanedName.replace(/[^\p{L}]/gu, "");
  return lettersOnly.length > 0 && lettersOnly.length <= SHORT_GENERIC_NAME_MAX_LETTERS;
}

export interface ArtistLookupOptions {
  /**
   * Also accept a Discogs name that differs only as nameMatchTier allows,
   * when no name matches exactly (2026-12-30). Set by the Discogs ->
   * SoundCloud lookup only. Such a match never proposes a genre.
   */
  allowNameVariants?: boolean;
}

/** How the Discogs name of a cached "found" row matched the lineup name; "exact" for every row without a note. */
export function cachedNameMatch(evidence: unknown): NameMatchTier {
  const tier = evidence && typeof evidence === "object" ? (evidence as Record<string, unknown>).nameMatch : null;
  return tier === "glyph" || tier === "variant" ? tier : "exact";
}

/** The Discogs results to consider the same name: exact ones if any, else (only when allowed) the strictest looser tier with a match. */
function sameNameMatches(matches: DiscogsArtistSearchResult[], target: string, allowNameVariants: boolean): { tier: NameMatchTier; hits: DiscogsArtistSearchResult[] } {
  const exact = matches.filter((m) => stripDiscogsDisambiguationSuffix(m.title).toLowerCase() === target);
  if (exact.length > 0 || !allowNameVariants) return { tier: "exact", hits: exact };
  const tiers = matches.map((m) => nameMatchTier(stripDiscogsDisambiguationSuffix(m.title), target));
  // "exact" here can only be a whitespace/Unicode-composition difference the comparison above did not fold.
  const glyph = matches.filter((_, i) => tiers[i] === "exact" || tiers[i] === "glyph");
  if (glyph.length > 0) return { tier: "glyph", hits: glyph };
  return { tier: "variant", hits: matches.filter((_, i) => tiers[i] === "variant") };
}

/**
 * Looks up one artist against Discogs (no cache involved — callers go
 * through getOrLookupArtistGenre for that). Disambiguation: only an EXACT
 * (case-insensitive, Discogs "(2)"-suffix-stripped) name match counts as a
 * candidate at all. Zero candidates -> not_found. More than one distinct
 * candidate -> ambiguous (Discogs itself has multiple different real people
 * under this exact name) and genre is never guessed between them. Exactly
 * one candidate is still only ever "medium" identity confidence at best — a
 * bare name match is never treated as high identity confidence, by design —
 * and drops to "low" (with proposedGenre withheld) when the match isn't
 * confirmed electronic or the name is short/generic (see
 * isShortGenericArtistName).
 */
async function lookupArtistViaDiscogs(
  artistNameRaw: string,
  client: DiscogsLookupClient,
  allowNameVariants: boolean,
): Promise<Omit<ArtistCacheEntry, "classificationMethod" | "lookedUpAt" | "expiresAt">> {
  const cleanedName = cleanArtistDisplayName(artistNameRaw);
  const normalized = normalizeArtistName(cleanedName);
  const target = normalized;
  const matches = await client.searchArtist(cleanedName);
  const { tier, hits: exact } = sameNameMatches(matches, target, allowNameVariants);

  if (exact.length === 0) {
    return {
      artistNameNormalized: normalized,
      lookupStatus: "not_found",
      proposedGenre: null,
      genreConfidence: null,
      identityConfidence: null,
      discogsArtistId: null,
      evidence: {
        rawArtistName: artistNameRaw,
        cleanedArtistName: cleanedName,
        searchResults: matches.map((m) => ({ id: m.id, title: m.title })),
      },
    };
  }
  if (exact.length > 1) {
    return {
      artistNameNormalized: normalized,
      lookupStatus: "ambiguous",
      proposedGenre: null,
      genreConfidence: null,
      identityConfidence: "low",
      discogsArtistId: null,
      evidence: {
        rawArtistName: artistNameRaw,
        cleanedArtistName: cleanedName,
        candidates: exact.map((m) => ({ id: m.id, title: m.title })),
      },
    };
  }

  const artist = exact[0];
  const releaseIds = await client.getArtistReleaseIds(artist.id, MAX_RELEASES_EXAMINED);
  const releases = await Promise.all(
    releaseIds.map((id) =>
      client.getReleaseGenres(id).catch((err) => {
        console.error(`[genre-enrichment] Discogs release lookup failed for release ${id}: ${err instanceof Error ? err.message : String(err)}`);
        return { genres: [], styles: [] } satisfies DiscogsReleaseGenreData;
      }),
    ),
  );
  const aggregation = mapDiscogsEvidenceToGenre(releases);
  const shortGenericName = isShortGenericArtistName(cleanedName);

  // A same-name match with no confirmed electronic release, OR on a
  // short/generic name where a bare exact match isn't enough corroborating
  // evidence of identity, is treated as likely the WRONG person — not just
  // "no genre found". Never emit a proposed genre/confidence unless identity
  // confidence actually cleared "medium".
  const identityConfidence: IdentityConfidence = !shortGenericName && aggregation.confirmedElectronic ? "medium" : "low";
  // A spelling-variant match exists for the SoundCloud lookup only: genre keeps requiring the exact name.
  const proposedGenre = identityConfidence === "medium" && tier === "exact" ? aggregation.genre : null;

  return {
    artistNameNormalized: normalized,
    lookupStatus: "found",
    proposedGenre,
    genreConfidence: proposedGenre ? genreConfidenceForEvidence("artist-lineup-metadata") : null,
    identityConfidence,
    discogsArtistId: artist.id,
    evidence: {
      rawArtistName: artistNameRaw,
      cleanedArtistName: cleanedName,
      discogsArtistId: artist.id,
      discogsArtistTitle: artist.title,
      ...(tier !== "exact" && { nameMatch: tier }),
      releasesExamined: releases,
      matchedStyles: aggregation.matchedStyles,
      confirmedElectronic: aggregation.confirmedElectronic,
      conflicting: aggregation.conflicting,
      shortGenericName,
    },
  };
}

/** Cache-first single-artist lookup. Never throws — a Discogs failure propagates to the caller to decide (enrichEventGenre catches it per-artist). */
export async function getOrLookupArtistGenre(
  artistNameRaw: string,
  cache: ArtistGenreCacheStore,
  client: DiscogsLookupClient,
  now: Date = new Date(),
  options: ArtistLookupOptions = {},
): Promise<ArtistCacheEntry> {
  const normalized = normalizeArtistName(cleanArtistDisplayName(artistNameRaw));
  const cached = await cache.get(normalized);
  if (cached && cached.expiresAt.getTime() > now.getTime()) {
    return cached;
  }

  // An expired variant match is looked up the same way again, whoever asks:
  // a genre refresh must not turn it into "not found" and drop its verified profile.
  const allowNameVariants = options.allowNameVariants === true || (cached !== null && cachedNameMatch(cached.evidence) !== "exact");
  const result = await lookupArtistViaDiscogs(artistNameRaw, client, allowNameVariants);
  const entry: ArtistCacheEntry = {
    ...result,
    classificationMethod: CLASSIFICATION_METHOD,
    lookedUpAt: now,
    expiresAt: computeExpiry(result.lookupStatus, now),
  };
  await cache.set(entry);
  return entry;
}

export interface EventGenreEnrichmentResult {
  genre: GenreSlug | null;
  genreConfidence: ConfidenceLevel | null;
  perArtist: ArtistCacheEntry[];
}

/**
 * Event-level aggregation across a lineup (task 9 MVP scope: simple
 * unanimous-agreement rule, not the full headliner-weighting design from
 * the approved architecture doc — deferred as a documented follow-up).
 * Every artist that DID resolve to a genre must agree; an artist with no
 * result (not_found/ambiguous/lookup error) is skipped, never treated as
 * contradicting evidence.
 */
export async function enrichEventGenre(
  artistNames: string[],
  cache: ArtistGenreCacheStore,
  client: DiscogsLookupClient,
  now: Date = new Date(),
): Promise<EventGenreEnrichmentResult> {
  const perArtist: ArtistCacheEntry[] = [];
  for (const name of artistNames) {
    if (isPlaceholderArtistName(name)) continue; // never looked up, never cached
    try {
      perArtist.push(await getOrLookupArtistGenre(name, cache, client, now));
    } catch (err) {
      console.error(`[genre-enrichment] Discogs lookup failed for "${name}": ${err instanceof Error ? err.message : String(err)}`);
      // A failed lookup contributes no evidence — never blocks the rest of the event.
    }
  }

  const resolved = perArtist.filter((e) => e.proposedGenre != null);
  if (resolved.length === 0) return { genre: null, genreConfidence: null, perArtist };

  const distinctGenres = new Set(resolved.map((e) => e.proposedGenre));
  if (distinctGenres.size > 1) return { genre: null, genreConfidence: null, perArtist }; // conflicting lineup — don't force it

  return { genre: resolved[0].proposedGenre, genreConfidence: genreConfidenceForEvidence("artist-lineup-metadata"), perArtist };
}
