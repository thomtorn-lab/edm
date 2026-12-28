import { cleanArtistDisplayName, isPlaceholderArtistName, normalizeArtistName } from "./genreEnrichment";

/**
 * "A b2b B" stored as one lineup name. Exactly two real names; anything
 * longer, or with a TBA in it, is not a pair and is looked up as it stands.
 */
export function splitB2bPair(name: string): [string, string] | null {
  const parts = name.split(/\s+b2b\s+/i).map((p) => cleanArtistDisplayName(p));
  if (parts.length !== 2 || parts.some((p) => !p || isPlaceholderArtistName(p))) return null;
  return [parts[0], parts[1]];
}

/**
 * The names to look a lineup's video up under, in order (PR 2A): a pair is
 * tried as the identical matchup first, then as each artist alone. Each name
 * keeps its own cache row, block and rejected videos. `entries` is the
 * display lineup (src/lib/b2bLineup.ts), where a Culture Box pair that is
 * stored as two names is joined; without it the stored names are used.
 * Running it on its own result changes nothing.
 */
export function previewLookupNames(artists: readonly string[], entries: readonly string[] = artists): string[] {
  const names = entries.flatMap((entry) => {
    const pair = splitB2bPair(entry);
    if (pair) return [entry, ...pair];
    return artists.includes(entry) ? [entry] : entry.split(/\s+b2b\s+/i);
  });
  const seen = new Set<string>();
  return names.filter((name) => {
    const key = normalizeArtistName(cleanArtistDisplayName(name));
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
