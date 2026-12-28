/**
 * B2B pairs in a Culture Box lineup (2026-12-23). events.artists holds one
 * entry per artist, because Artist Alerts, SoundCloud, YouTube, Discogs and
 * duplicate checks all look names up one by one. That two of them play
 * together is therefore kept in the stored text only: the room line in the
 * description ("Red Box\nRYAN DANK B2B MADURA, RÓS") and, for a night
 * without a showcase name, the title. Pages read it back from there.
 */

export const CULTURE_BOX_SOURCE_ID = "src-culture-box";

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const namePattern = (name: string) => name.trim().split(/\s+/).map(escapeRegExp).join("\\s+");

/**
 * Lineup entries for display: neighbouring names are joined ("A B2B B") only
 * where `text` itself writes exactly "A B2B B" (a bracketed label after A is
 * allowed). Other connectors (&, x, vs) never join anything. Never store the
 * result as artist names.
 */
export function joinB2bEntries(artists: readonly string[], text: string | null): string[] {
  const entries: string[] = [];
  artists.forEach((name, i) => {
    const isPair =
      i > 0 &&
      !!text &&
      new RegExp(`(?<![\\p{L}\\p{N}])${namePattern(artists[i - 1])}(?:\\s*\\([^)]*\\))?\\s+b2b\\s+${namePattern(name)}(?![\\p{L}\\p{N}])`, "iu").test(text);
    if (isPair) entries[entries.length - 1] += ` B2B ${name}`;
    else entries.push(name);
  });
  return entries;
}

/**
 * The display lineup of a stored event, or undefined when it is simply
 * `artists`. Must be given the description as stored: the public queries
 * blank out some descriptions (withheld About text), and the pair must
 * survive that. Culture Box events only.
 */
export function lineupEntriesFor(event: {
  canonicalSourceId: string | null;
  title: string;
  description: string | null;
  artists: string[];
}): string[] | undefined {
  if (event.canonicalSourceId !== CULTURE_BOX_SOURCE_ID) return undefined;
  const entries = joinB2bEntries(event.artists, `${event.title}\n${event.description ?? ""}`);
  return entries.length < event.artists.length ? entries : undefined;
}
