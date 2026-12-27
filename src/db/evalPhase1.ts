import { checkStructuralEligibility, cleanArtistDisplayName, normalizeArtistName, cachedVideoMeetsContentRules, PINNED_TRUSTED_CHANNEL_IDS, MIN_DURATION_SECONDS } from "@/lib/enrichment/youtubePreviewMatching";
import { decodeHtmlEntities } from "@/lib/enrichment/youtubeClient";
import type { CacheRow, EventRow } from "./youtubePreviewRiskReport";
export function evalPhase1(rows: CacheRow[], events: EventRow[]) {
  const key = (n: string) => normalizeArtistName(cleanArtistDisplayName(n));
  const visible = new Map<string, string[]>();
  for (const e of events) for (const a of e.artists) visible.set(key(a), [...(visible.get(key(a)) ?? []), e.slug]);
  const byKey = new Map(rows.map((r) => [r.artist_name_normalized, r]));
  const now = Date.now(); const ages = { over30: 0, evidenceOver30: 0 };
  console.log(`EVAL visibleArtists=${visible.size} withRow=${[...visible.keys()].filter((k) => byKey.has(k)).length} noRow=${[...visible.keys()].filter((k) => !byKey.has(k)).length}`);
  console.log(`EVAL expired=${[...visible.keys()].filter((k) => { const r = byKey.get(k); return r && new Date(r.expires_at as string).getTime() < now; }).length}`);
  let badMatch = 0, badSearch = 0, oldest = 0; for (const r of rows) { const x = r as unknown as { matched_at: string; last_verified_at: string | null }; const age = (d: string) => (now - new Date(d).getTime()) / 864e5; if (r.video_id || r.video_title) { const a = age(x.last_verified_at ?? x.matched_at); oldest = Math.max(oldest, a); if (a >= 30) badMatch++; } if (/"(primaryAttempt|fallbackAttempt|lastKnownVideoId|unpinned)"/.test(JSON.stringify(r.evidence ?? "")) && age(x.matched_at) >= 30) badSearch++; }
  console.log(`CHECK30 matchesOver30=${badMatch} oldestMatchDays=${oldest.toFixed(1)} searchRecordsOver30=${badSearch}`);
  let hidden = 0, gain = 0, gainAll = 0;
  for (const r of rows) {
    const vis = visible.get(r.artist_name_normalized) ?? [];
    const x = r as unknown as { matched_at: string; last_verified_at: string | null };
    if (r.status === "accepted" && now - new Date(x.last_verified_at ?? x.matched_at).getTime() > 30 * 864e5) ages.over30++;
    const ev = r.evidence as Record<string, { rejected: { videoId: string; title: string; channelTitle: string }[]; structurallyEligible: { videoId: string; title: string; channelTitle: string; channelId: string; publishedAt: string }[]; verified: { videoId: string; durationSeconds: number }[] }> & { cleanedName: string };
    if (ev?.primaryAttempt && now - new Date(x.matched_at).getTime() > 30 * 864e5) ages.evidenceOver30++;
    if (r.status === "accepted" && !r.manual_block && /cover[\s-]?mix/i.test(r.video_title ?? "") ) { hidden++; console.log(`EVAL HIDDEN ${r.artist_name_normalized} | ${r.video_title} | meetsNow=${cachedVideoMeetsContentRules(r.video_title, r.channel_title, r.artist_name_normalized)} | visible: ${vis.join(",")}`); }
    if (r.status !== "abstain" || !ev?.primaryAttempt) continue;
    const seen = new Set<string>(); const out: string[] = [];
    for (const a of [ev.primaryAttempt, ev.fallbackAttempt]) for (const c of a?.rejected ?? []) {
      if (seen.has(c.videoId)) continue; seen.add(c.videoId);
      const channelTitle = decodeHtmlEntities(c.channelTitle), title = decodeHtmlEntities(c.title);
      const check = checkStructuralEligibility(ev.cleanedName, r.artist_name_normalized, { videoId: c.videoId, title, channelTitle, channelId: PINNED_TRUSTED_CHANNEL_IDS.get(channelTitle.toLowerCase()) ?? "", publishedAt: "", description: "" });
      if (check.eligible) out.push(`${c.videoId} "${title}" (${channelTitle}, ${check.channelMatch})`);
    }
    if (out.length) { gainAll++; if (vis.length) { gain++; console.log(`EVAL GAIN ${r.artist_name_normalized} | ${vis.join(",")} | ${out.join(" ;; ")}`); } }
  }
  console.log(`EVAL hiddenCoverMix=${hidden} abstainGainVisible=${gain} abstainGainAll=${gainAll} acceptedNotCheckedFor30d=${ages.over30} searchRecordsOver30d=${ages.evidenceOver30} floor=${MIN_DURATION_SECONDS}`);
  for (const [k, v] of visible) if (!byKey.has(k)) console.log(`EVAL NOROW ${k} | ${v.join(",")}`);
}
