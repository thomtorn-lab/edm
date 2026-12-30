"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { youtubeEmbedUrl } from "@/components/ArtistVideoPreview";
import type { ReviewAction, ReviewItem, ReviewQueue } from "@/db/youtubeVideoReviews";
import { formatRowDateLabel } from "@/lib/format";

const BUTTON = "rounded border border-border-strong px-3 py-2 text-xs font-semibold uppercase tracking-wide text-text-secondary hover:text-text-primary disabled:opacity-40";
const HEADING = "text-sm font-semibold uppercase tracking-wide text-text-secondary";

/** Every matched video is at least 20 minutes long, so these exist even when the length is not stored. */
const FALLBACK_SECONDS = 20 * 60;

/** Where to look: past any intro, the middle, and before any outro. */
export function jumpPoints(durationSeconds: number | null): { label: string; seconds: number }[] {
  const length = durationSeconds ?? FALLBACK_SECONDS;
  return [
    { label: "Start", seconds: Math.min(60, Math.floor(length * 0.1)) },
    { label: durationSeconds === null ? "10 min" : "Middle", seconds: Math.floor(length / 2) },
    { label: durationSeconds === null ? "18 min" : "End", seconds: Math.floor(length * 0.9) },
  ];
}

const KIND_NOTE: Record<ReviewItem["kind"], string | null> = {
  shown: null,
  preferred: "Not shown: the event keeps its approved video. Approving this one lets it take over.",
  newer: "Not shown: newer video of an artist whose current video is approved. Approving this one replaces it.",
};

function VideoCard({ item, busy, onDecide }: { item: ReviewItem; busy: boolean; onDecide: (action: ReviewAction, item: Pick<ReviewItem, "artistName" | "videoId">) => void }) {
  const [start, setStart] = useState<number | null>(null);
  const title = item.videoTitle ?? item.videoId;
  const note = item.changed ? "Approved earlier, but the video's length has changed since. Watch it again." : KIND_NOTE[item.kind];
  return (
    <li aria-label={`${item.artistName}: ${title}`} className="border-b border-border py-5">
      <p className="text-sm text-text-primary">
        <strong>{item.artistName}</strong> <span className="text-text-tertiary">· {item.risk === "higher" ? "Higher risk (not a channel that films sets)" : "Lower risk (channel that films sets)"}</span>
      </p>
      <p className="mt-0.5 text-xs text-text-secondary">
        <a href={`https://www.youtube.com/watch?v=${item.videoId}`} target="_blank" rel="noopener noreferrer" className="underline break-words">{title}</a>
        {item.channelTitle && ` · ${item.channelTitle}`}
      </p>
      <ul className="mt-1 text-xs text-text-tertiary">
        {item.events.map((e) => (
          <li key={e.id}>
            {formatRowDateLabel(e.start)} · <a href={`/events/${e.slug}`} className="underline">{e.title}</a>
          </li>
        ))}
      </ul>
      {note && <p className="mt-1 text-xs text-status-warn">{note}</p>}
      {start !== null && (
        <div className="mt-3 aspect-video w-full overflow-hidden rounded border border-border-strong bg-black">
          <iframe
            className="h-full w-full"
            src={`${youtubeEmbedUrl(item.videoId, window.location.origin)}&start=${start}`}
            title={`YouTube video: ${title}`}
            allow="autoplay; encrypted-media; picture-in-picture"
            referrerPolicy="strict-origin-when-cross-origin"
            allowFullScreen
          />
        </div>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {jumpPoints(item.durationSeconds).map((p) => (
          <button key={p.label} type="button" className={BUTTON} onClick={() => setStart(p.seconds)}>▶ {p.label}</button>
        ))}
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className={`${BUTTON} border-accent text-accent-strong`} disabled={busy} onClick={() => onDecide("approve", item)}>Approve</button>
        <button type="button" className={BUTTON} disabled={busy} onClick={() => onDecide("reject", item)}>Reject video</button>
        {!item.unresolved && <button type="button" className={BUTTON} disabled={busy} onClick={() => onDecide("unresolved", item)}>Unresolved</button>}
      </div>
    </li>
  );
}

/** The queue. Every decision applies to that artist and video on all events; the page is read again after each one. */
export default function VideoReview({ queue }: { queue: ReviewQueue }) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const busy = saving || refreshing;
  const unreviewed = queue.waiting.filter((i) => !i.unresolved);
  const unresolved = queue.waiting.filter((i) => i.unresolved);

  async function decide(action: ReviewAction, { artistName, videoId }: Pick<ReviewItem, "artistName" | "videoId">) {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/admin/video-reviews", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, artistName, videoId }) });
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) setError(data?.error ?? "Saving failed.");
      else {
        setNotice({ approve: `Approved for ${artistName}.`, reject: `Rejected for ${artistName}. Undo is at the bottom of the page.`, unresolved: `Left unresolved for ${artistName}.`, "undo-reject": `Rejection undone for ${artistName}.` }[action]);
        startRefresh(() => router.refresh());
      }
    } catch {
      setError("Saving failed — check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  const { withVideo, approved, manual } = queue.counts;
  return (
    <div className="mt-4 space-y-10">
      <div className="space-y-2 text-xs text-text-secondary">
        <p>Upcoming events with a video: {withVideo} · approved here: {approved} · chosen by hand: {manual} · not verified: {withVideo - approved - manual}</p>
        <p>Approve only when all of this holds: moving pictures from a real live performance or DJ set; the sound comes from that performance, not a studio track laid over it; it is the right artist; picture and sound are acceptable. In doubt, choose Unresolved: the video stays on the page as before.</p>
        {/* Always mounted, so a screen reader announces each result. */}
        <p role="status" className="text-accent-strong">{notice}</p>
        {error && <p role="alert" className="text-status-bad">{error}</p>}
      </div>
      <section>
        <h2 className={HEADING}>To review ({unreviewed.length})</h2>
        {unreviewed.length === 0 && <p className="mt-3 text-sm text-text-tertiary">Nothing to review.</p>}
        <ul>{unreviewed.map((i) => <VideoCard key={`${i.artistName}|${i.videoId}`} item={i} busy={busy} onDecide={decide} />)}</ul>
      </section>
      {unresolved.length > 0 && (
        <section>
          <h2 className={HEADING}>Unresolved ({unresolved.length})</h2>
          <ul>{unresolved.map((i) => <VideoCard key={`${i.artistName}|${i.videoId}`} item={i} busy={busy} onDecide={decide} />)}</ul>
        </section>
      )}
      <section>
        <h2 className={HEADING}>Approved ({queue.approved.length})</h2>
        <ul>
          {queue.approved.map((i) => (
            <li key={`${i.artistName}|${i.videoId}`} className="flex flex-wrap items-center justify-between gap-2 border-b border-border py-2 text-xs text-text-secondary">
              <span>
                <strong>{i.artistName}</strong> · <a href={`https://www.youtube.com/watch?v=${i.videoId}`} target="_blank" rel="noopener noreferrer" className="underline break-words">{i.videoTitle ?? i.videoId}</a> · {i.events.length} event(s)
              </span>
              <span className="flex gap-2">
                <button type="button" className={BUTTON} disabled={busy} aria-label={`Undo approval of ${i.artistName}`} onClick={() => decide("unresolved", i)}>Undo</button>
                <button type="button" className={BUTTON} disabled={busy} aria-label={`Reject the approved video of ${i.artistName}`} onClick={() => decide("reject", i)}>Reject video</button>
              </span>
            </li>
          ))}
        </ul>
      </section>
      {queue.rejected.length > 0 && (
        <section>
          <h2 className={HEADING}>Rejected ({queue.rejected.length})</h2>
          <ul>
            {queue.rejected.map((r) => (
              <li key={`${r.artistName}|${r.videoId}`} className="flex flex-wrap items-center justify-between gap-2 border-b border-border py-2 text-xs text-text-secondary">
                <span>
                  <strong>{r.artistName}</strong> · <a href={`https://www.youtube.com/watch?v=${r.videoId}`} target="_blank" rel="noopener noreferrer" className="underline">{r.videoId}</a>
                </span>
                <button type="button" className={BUTTON} disabled={busy} aria-label={`Undo rejection of ${r.videoId}`} onClick={() => decide("undo-reject", r)}>Undo</button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
