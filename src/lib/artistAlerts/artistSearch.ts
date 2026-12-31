/**
 * The Artists page's artist search (ArtistAlertsForm), shared with the page
 * itself so it can tell, before rendering, whether a search text from the
 * homepage (`/artists?q=`) finds any artist at all. Case-, accent- and
 * whitespace-insensitive.
 */
export function artistSearchKey(s: string): string {
  return s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

/** Artists whose name contains the text anywhere: decides whether an artist may already be on the site, not what is listed. */
export function artistsMatching<T extends { displayName: string }>(artists: readonly T[], query: string): T[] {
  const q = artistSearchKey(query);
  if (!q) return [];
  return artists.filter((a) => artistSearchKey(a.displayName).includes(q));
}

const byName = new Intl.Collator("en", { sensitivity: "base" });

/** The search results: artists whose name begins with the text, in alphabetical order. */
export function artistsStartingWith<T extends { displayName: string }>(artists: readonly T[], query: string): T[] {
  const q = artistSearchKey(query);
  if (!q) return [];
  return artists.filter((a) => artistSearchKey(a.displayName).startsWith(q)).sort((a, b) => byName.compare(a.displayName.trim(), b.displayName.trim()));
}
