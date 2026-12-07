/**
 * The Artists page's artist search (ArtistAlertsForm), shared with the page
 * itself so it can tell, before rendering, whether a search text from the
 * homepage (`/artists?q=`) finds any artist at all: case-, accent- and
 * whitespace-insensitive "contains".
 */
export function artistSearchKey(s: string): string {
  return s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

export function artistsMatching<T extends { displayName: string }>(artists: readonly T[], query: string): T[] {
  const q = artistSearchKey(query);
  if (!q) return [];
  return artists.filter((a) => artistSearchKey(a.displayName).includes(q));
}
