import { READ_ONLY_TX_STATEMENTS, type EventSection, type EventSectionSkipped, type QueryClient } from "./youtubePreviewRiskReport";

/**
 * Editorial decisions and SoundCloud links as plain, sorted lines, so two
 * runs of the read-only report can be compared before and after a deployment.
 * Runs on the report's own connection, after its role check, in its own
 * read-only transaction. SELECT only, on tables the shared report role may read.
 */
export const EDITORIAL_STATE_QUERIES: Record<string, string> = {
  event_choice: `SELECT o.event_id AS key, concat_ws(' | ', o.mode, o.video_id, o.artist_name, o.available::text) AS value FROM event_youtube_preview_overrides o ORDER BY 1`,
  artist_block: `SELECT artist_name_normalized AS key, 'blocked' AS value FROM artist_youtube_preview_cache WHERE manual_block ORDER BY 1`,
  artist_pin: `SELECT artist_name_normalized AS key, video_id AS value FROM artist_youtube_preview_cache WHERE match_rule = 'manual' ORDER BY 1`,
  rejected_video: `SELECT c.artist_name_normalized AS key, r->>'videoId' AS value FROM artist_youtube_preview_cache c CROSS JOIN LATERAL jsonb_array_elements(c.rejected_videos) r ORDER BY 1, 2`,
  video_review: `SELECT c.artist_name_normalized AS key, concat_ws(' | ', r->>'videoId', r->>'verdict', 'length ' || (r->>'durationSeconds'), 'confirmed ' || (r->>'confirmedAt'), 'changed ' || (r->>'changed'), 'events ' || (r->>'events'), 'current ' || (coalesce(c.video_id, '') = r->>'videoId')::text) AS value FROM artist_youtube_preview_cache c CROSS JOIN LATERAL jsonb_array_elements(c.video_reviews) r ORDER BY 1, 2`,
  review_candidate: `SELECT artist_name_normalized AS key, concat_ws(' | ', evidence->'reviewCandidate'->>'videoId', 'current ' || video_id) AS value FROM artist_youtube_preview_cache WHERE jsonb_typeof(evidence) = 'object' AND evidence ? 'reviewCandidate' ORDER BY 1`,
  soundcloud_link: `SELECT concat_ws(' | ', event_id, source_id, artist_name) AS key, url AS value FROM event_soundcloud_links ORDER BY 1`,
  soundcloud_block: `SELECT url AS key, 'blocked' AS value FROM soundcloud_link_blocks ORDER BY 1`,
  soundcloud_lookup: `SELECT artist_name_normalized AS key, md5((evidence->'soundcloud')::text) AS value FROM artist_genre_cache WHERE jsonb_typeof(evidence) = 'object' AND evidence ? 'soundcloud' ORDER BY 1`,
};

export async function readEditorialState(client: QueryClient): Promise<string[]> {
  const lines: string[] = [];
  await client.query(READ_ONLY_TX_STATEMENTS.begin);
  try {
    await client.query(READ_ONLY_TX_STATEMENTS.timeout);
    const [mode] = (await client.query(READ_ONLY_TX_STATEMENTS.verify)).rows as { transaction_read_only: string }[];
    if (mode?.transaction_read_only !== "on") throw new Error("Transaction is not read-only; refusing to continue.");
    for (const [kind, sql] of Object.entries(EDITORIAL_STATE_QUERIES)) {
      const rows = (await client.query(sql)).rows as { key: string; value: string | null }[];
      lines.push(`STATE count ${kind} = ${rows.length}`, ...rows.map((r) => `STATE ${kind} ${r.key} = ${r.value ?? ""}`));
    }
  } finally {
    await client.query(READ_ONLY_TX_STATEMENTS.rollback);
  }
  return lines;
}

/** The video each upcoming event's page shows. */
export function shownVideoLines(section: EventSection | EventSectionSkipped): string[] {
  if (section.skipped) return ["STATE shown unavailable"];
  return section.events.map((e) => `STATE shown ${e.slug} = ${e.shownToday ? `${e.shownToday.videoId} | ${e.shownToday.artist ?? ""} | ${e.shownToday.channelTitle ?? ""} | ${e.shownToday.source}` : "none"}`);
}
