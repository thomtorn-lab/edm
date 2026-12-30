import type { SoundcloudLinkReport } from "./adapters/types";
import { dedupeArtistList } from "./normalize";
import { artistIdentityKey, splitLineupEntry } from "./artistIdentity/lineupIdentity";

/**
 * Pure logic for venue-provided artist SoundCloud links (2026-10-13): what a
 * sync writes, and what a page shows. The Postgres side lives in
 * src/db/soundcloudLinks.ts (writes) and src/lib/queries.ts (reads).
 */

export interface StoredSoundcloudLink {
  eventId: string;
  artistName: string;
  url: string;
}

export interface SoundcloudLinkPlan {
  /** New rows, and rows whose URL changed. */
  upserts: StoredSoundcloudLink[];
  /** Rows the source documented as gone: the night was parsed completely this run and no longer links that name. */
  deletes: { eventId: string; artistName: string }[];
  /** Missing links kept because their absence wasn't reliably documented (see planSoundcloudLinkChanges). */
  suppressedDeletes: number;
}

/**
 * The lineup name as the sync stores it in events.artists (the pipeline runs
 * every adapter name through dedupeArtistList), so a link row's artistName
 * compares exactly against the event's own lineup. Null when nothing is left.
 */
export function storedArtistName(name: string): string | null {
  return dedupeArtistList([name])[0] ?? null;
}

/**
 * Diffs one sync run's observations against the rows already stored for
 * this source. `observed` holds an entry only for events this run actually
 * matched/created from a parsed night; events the run didn't see (fetch or
 * parse failure for that night, past nights no longer listed) are never
 * touched.
 *
 * Accepted links are always added/updated — they are positive evidence even
 * from a partly parsed night. A stored link missing from a night is deleted
 * only when BOTH hold:
 *   - that event's own report has absenceDocumented (its lineup was parsed
 *     completely), so a partial parse of one night can never delete that
 *     night's links just because other nights parsed fine; and
 *   - the run saw at least one acceptable link somewhere (defense in depth:
 *     a run with none at all looks like a page-structure change, and the
 *     venue removing every link at once is far less likely).
 * Otherwise the stored link is kept and counted in suppressedDeletes.
 */
export function planSoundcloudLinkChanges(
  existing: StoredSoundcloudLink[],
  observed: Map<string, SoundcloudLinkReport>,
): SoundcloudLinkPlan {
  const runSawLinks = [...observed.values()].some((report) => report.links.length > 0);

  const existingByEvent = new Map<string, Map<string, string>>();
  for (const row of existing) {
    if (!existingByEvent.has(row.eventId)) existingByEvent.set(row.eventId, new Map());
    existingByEvent.get(row.eventId)!.set(row.artistName, row.url);
  }

  const plan: SoundcloudLinkPlan = { upserts: [], deletes: [], suppressedDeletes: 0 };
  for (const [eventId, report] of observed) {
    const allowDeletes = report.absenceDocumented && runSawLinks;
    const stored = existingByEvent.get(eventId) ?? new Map<string, string>();
    const seen = new Set<string>();
    for (const link of report.links) {
      const artistName = storedArtistName(link.name);
      if (!artistName || seen.has(artistName)) continue;
      seen.add(artistName);
      if (stored.get(artistName) !== link.url) plan.upserts.push({ eventId, artistName, url: link.url });
    }
    for (const artistName of stored.keys()) {
      if (seen.has(artistName)) continue;
      if (allowDeletes) plan.deletes.push({ eventId, artistName });
      else plan.suppressedDeletes++;
    }
  }
  return plan;
}

/**
 * The links a page shows for one event: only rows whose name is in the
 * event's own current lineup (exact match — an admin-edited or changed
 * lineup simply drops names it no longer has), in lineup order, once each.
 * Blocked URLs are already excluded by the query.
 */
export function selectLineupSoundcloudLinks(
  artists: string[],
  rows: { artistName: string; url: string }[],
): { name: string; url: string }[] {
  const urlByName = new Map(rows.map((r) => [r.artistName, r.url]));
  const out: { name: string; url: string }[] = [];
  for (const name of artists) {
    const url = urlByName.get(name);
    if (url && !out.some((l) => l.name === name)) out.push({ name, url });
  }
  return out;
}

/**
 * Profiles reused across events through Artist Alerts' identities
 * (2026-11-03). Input: for each of this event's appearances that resolved to
 * an artist (confidence high/confirmed), every unblocked stored link of that
 * same artist's other high/confirmed appearances. A profile is reused for
 * the lineup entry only when that artist has exactly one profile across all
 * of them; both entries must be one performer (a B2B entry is never shown a
 * single artist's profile). Returns rows in the shape
 * selectLineupSoundcloudLinks takes; the event's own link still wins there.
 */
export function selectReusedSoundcloudProfiles(
  rows: { lineupEntry: string; otherEntry: string; url: string }[],
): { artistName: string; url: string }[] {
  const urlsByEntry = new Map<string, Set<string>>();
  for (const r of rows) {
    if (splitLineupEntry(r.lineupEntry).length !== 1 || splitLineupEntry(r.otherEntry).length !== 1) continue;
    if (!urlsByEntry.has(r.lineupEntry)) urlsByEntry.set(r.lineupEntry, new Set());
    urlsByEntry.get(r.lineupEntry)!.add(r.url);
  }
  const out: { artistName: string; url: string }[] = [];
  for (const [artistName, urls] of urlsByEntry) if (urls.size === 1) out.push({ artistName, url: [...urls][0] });
  return out;
}

/**
 * Stored venue links whose name has exactly the appearance's identity key
 * (2026-11-06), as reuse rows for selectReusedSoundcloudProfiles. The caller
 * only passes appearances of an artist whose key no other active artist
 * shares, and narrows `stored` by case-insensitive name; the key match here
 * is the exact one.
 */
export function matchStoredLinksByIdentityKey(
  appearances: { eventId: string; lineupEntry: string; nameKey: string }[],
  stored: { artistName: string; url: string }[],
): { eventId: string; lineupEntry: string; otherEntry: string; url: string }[] {
  return appearances.flatMap((a) =>
    stored.filter((s) => artistIdentityKey(s.artistName) === a.nameKey).map((s) => ({ eventId: a.eventId, lineupEntry: a.lineupEntry, otherEntry: s.artistName, url: s.url })),
  );
}

/**
 * The source id of SoundCloud links an admin set by hand on one event
 * (2026-11-16). Stored in event_soundcloud_links like a venue's links, under
 * this one inactive source row that no adapter ever syncs, so no sync can
 * overwrite or delete them (every sync only touches its own source's rows).
 * A manual link always wins on its own event. Since 2026-12-30 the event
 * pages also reuse it for the same artist on other events, under the same
 * rules as a venue's link (src/lib/queries.ts reusedSoundcloudRows): unique
 * identity key, one performer, one profile. Artist Alerts' identity input
 * leaves manual links out.
 */
export const ADMIN_SOUNDCLOUD_SOURCE_ID = "src-admin-manual";

/** An event's own link rows ordered so a manual link wins: selectLineupSoundcloudLinks keeps the last URL per name. */
export function withManualLinksLast<T extends { sourceId: string }>(rows: T[]): T[] {
  return [...rows.filter((r) => r.sourceId !== ADMIN_SOUNDCLOUD_SOURCE_ID), ...rows.filter((r) => r.sourceId === ADMIN_SOUNDCLOUD_SOURCE_ID)];
}
