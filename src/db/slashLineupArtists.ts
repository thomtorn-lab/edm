import { isSlashSeparatedLineup } from "../lib/enrichment/artistNameClassification";

/**
 * Read-only check behind inspect-source.yml's "slash-lineup-artists" mode
 * (2026-12-20). A source stored a whole lineup ("A / B / C") as one lineup
 * entry, and Artist Alerts created one followable artist from it. This lists
 * every artist whose name contains a slash, tells the combined lineups (" / "
 * with spaces) apart from real names such as "VE/RA", and counts, per artist,
 * what depends on it: appearances, follows (confirmed and not yet confirmed),
 * followers whose signup is still pending, and alert deliveries.
 *
 * Counts only: the repository is public, so nothing that identifies a
 * subscriber (email, subscriber id) is ever selected. Artist names and ids
 * are already public on /artists. Runs inside inspectSource.ts's verified
 * read-only transaction; SELECT only.
 */

export const SLASH_ARTISTS_SQL = `
  SELECT a.id, a.display_name, a.status, a.merged_into_id,
    (SELECT count(*) FROM event_artists ea WHERE ea.artist_id = a.id)::int AS appearances,
    (SELECT count(*) FROM event_artists ea WHERE ea.artist_id = a.id AND ea.removed_at IS NULL)::int AS current_appearances,
    (SELECT count(DISTINCT ea.event_id) FROM event_artists ea JOIN events e ON e.id = ea.event_id
      WHERE ea.artist_id = a.id AND ea.removed_at IS NULL
        AND e.published = true AND e.cancelled = false AND e.admin_unpublish_reason IS NULL AND e.source_cancelled_at IS NULL
        AND COALESCE(e.end_datetime, e.start_datetime + interval '1 day') > now())::int AS upcoming_events,
    (SELECT count(*) FROM alert_follows f WHERE f.artist_id = a.id)::int AS follows,
    (SELECT count(*) FROM alert_follows f WHERE f.artist_id = a.id AND f.active_since IS NOT NULL)::int AS follows_confirmed,
    (SELECT count(*) FROM alert_follows f WHERE f.artist_id = a.id AND f.active_since IS NULL)::int AS follows_unconfirmed,
    (SELECT count(*) FROM alert_follows f JOIN alert_subscribers s ON s.id = f.subscriber_id
      WHERE f.artist_id = a.id AND s.status <> 'confirmed')::int AS follows_by_unconfirmed_subscribers,
    (SELECT count(*) FROM alert_deliveries d WHERE d.artist_id = a.id)::int AS deliveries,
    (SELECT count(*) FROM alert_deliveries d WHERE d.artist_id = a.id AND d.status = 'emailed')::int AS deliveries_emailed
  FROM artists a
  WHERE a.display_name LIKE '%/%'
  ORDER BY a.display_name
`;

/** Upcoming public events whose stored lineup still holds a " / " entry, and whether an admin locked the lineup. */
export const SLASH_LINEUP_EVENTS_SQL = `
  SELECT e.id, e.title, e.start_datetime, e.canonical_source_id, e.artists,
    ('artists' = ANY(e.overridden_fields)) AS artists_locked
  FROM events e
  WHERE EXISTS (SELECT 1 FROM unnest(e.artists) AS x WHERE x LIKE '%/%')
    AND e.published = true AND e.cancelled = false AND e.admin_unpublish_reason IS NULL AND e.source_cancelled_at IS NULL
    AND COALESCE(e.end_datetime, e.start_datetime + interval '1 day') > now()
  ORDER BY e.start_datetime
`;

export interface SlashArtistRow {
  id: string;
  display_name: string;
  status: string;
  merged_into_id: string | null;
  appearances: number;
  current_appearances: number;
  upcoming_events: number;
  follows: number;
  follows_confirmed: number;
  follows_unconfirmed: number;
  follows_by_unconfirmed_subscribers: number;
  deliveries: number;
  deliveries_emailed: number;
}

export interface SlashLineupEventRow {
  id: string;
  title: string;
  start_datetime: string | Date;
  canonical_source_id: string | null;
  artists: string[];
  artists_locked: boolean;
}

export interface SlashArtistsReport {
  /** Combined lineups (" / " with spaces): the erroneous records. */
  combined: SlashArtistRow[];
  /** A slash inside a real name ("VE/RA"), or a country code: kept as is. */
  kept: SlashArtistRow[];
  /** Combined records still listed publicly (status auto/verified, not merged). */
  listed: number;
  totals: {
    follows: number;
    followsConfirmed: number;
    followsUnconfirmed: number;
    followsByUnconfirmedSubscribers: number;
    deliveries: number;
    deliveriesEmailed: number;
  };
  /** Upcoming events with a stored " / " lineup entry (only the combined ones). */
  events: { id: string; title: string; start: string; sourceId: string | null; artistsLocked: boolean; combinedEntries: string[] }[];
}

export function buildSlashArtistsReport(artistRows: SlashArtistRow[], eventRows: SlashLineupEventRow[]): SlashArtistsReport {
  const combined = artistRows.filter((r) => isSlashSeparatedLineup(r.display_name));
  const kept = artistRows.filter((r) => !isSlashSeparatedLineup(r.display_name));
  const sum = (k: keyof SlashArtistRow) => combined.reduce((n, r) => n + Number(r[k] ?? 0), 0);
  const events = eventRows
    .map((e) => ({
      id: e.id,
      title: e.title,
      start: new Date(e.start_datetime).toISOString(),
      sourceId: e.canonical_source_id,
      artistsLocked: e.artists_locked === true,
      combinedEntries: (e.artists ?? []).filter((a) => isSlashSeparatedLineup(a)),
    }))
    .filter((e) => e.combinedEntries.length > 0);
  return {
    combined,
    kept,
    listed: combined.filter((r) => r.merged_into_id === null && (r.status === "auto" || r.status === "verified")).length,
    totals: {
      follows: sum("follows"),
      followsConfirmed: sum("follows_confirmed"),
      followsUnconfirmed: sum("follows_unconfirmed"),
      followsByUnconfirmedSubscribers: sum("follows_by_unconfirmed_subscribers"),
      deliveries: sum("deliveries"),
      deliveriesEmailed: sum("deliveries_emailed"),
    },
    events,
  };
}
