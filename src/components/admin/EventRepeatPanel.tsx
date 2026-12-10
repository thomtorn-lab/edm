"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { formatRowDateLabel, formatTimeLabel } from "@/lib/format";
import { MAX_RECURRENCE_OCCURRENCES, type RecurrenceFrequency } from "@/lib/recurrence";

/**
 * Repeat an event every week, month or year (recurring events, 2026-12-10).
 * Creates independent copies through /api/admin/events/[id]/repeat — see
 * createRecurringEventCopies for what a copy carries over. Saves on its own
 * button, like EventYoutubePanel/EventSoundcloudPanel.
 */

const FREQUENCY_LABELS: Record<RecurrenceFrequency, string> = {
  weekly: "Every week",
  monthly: "Every month (same date)",
  yearly: "Every year",
};

const buttonCls =
  "rounded border border-accent bg-accent/10 px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-accent-strong hover:bg-accent/20 disabled:opacity-50";
const inputCls = "mt-1 w-full rounded border border-border-strong bg-surface-1 px-2 py-1 text-xs text-text-primary";
const labelCls = "block text-[10px] font-semibold uppercase tracking-wide text-text-tertiary";

interface RepeatResult {
  created: string[];
  skipped: { startDatetime: string; existingEventId: string }[];
}

export default function EventRepeatPanel({ eventId }: { eventId: string }) {
  const router = useRouter();
  const [frequency, setFrequency] = useState<RecurrenceFrequency>("weekly");
  const [until, setUntil] = useState("");
  const [copyLinks, setCopyLinks] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RepeatResult | null>(null);

  async function createRepeats() {
    if (!until) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const res = await fetch(`/api/admin/events/${eventId}/repeat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ frequency, until, copyLinks }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json.error ?? "Repeat failed.");
        return;
      }
      setResult({ created: json.created ?? [], skipped: json.skipped ?? [] });
      router.refresh();
    } catch {
      setError("Network error.");
    } finally {
      setBusy(false);
    }
  }

  const idPrefix = `event-${eventId}-repeat`;
  return (
    <section aria-label="Repeat event" className="mt-3 space-y-2 rounded border border-border-strong p-3">
      <p className="text-[10px] font-semibold uppercase tracking-wide text-text-tertiary">Repeat (recurring event)</p>
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <label htmlFor={`${idPrefix}-frequency`} className={labelCls}>Repeat</label>
          <select
            id={`${idPrefix}-frequency`}
            value={frequency}
            onChange={(e) => setFrequency(e.target.value as RecurrenceFrequency)}
            className={inputCls}
          >
            {(Object.keys(FREQUENCY_LABELS) as RecurrenceFrequency[]).map((f) => (
              <option key={f} value={f}>{FREQUENCY_LABELS[f]}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`${idPrefix}-until`} className={labelCls}>Until (last date, included)</label>
          <input id={`${idPrefix}-until`} type="date" value={until} onChange={(e) => setUntil(e.target.value)} className={inputCls} />
        </div>
      </div>
      <label className="flex items-center gap-2 text-xs text-text-secondary">
        <input type="checkbox" checked={copyLinks} onChange={(e) => setCopyLinks(e.target.checked)} />
        Also copy official, ticket and RA links (only if they are the same for every date)
      </label>
      <p className="text-[11px] text-text-tertiary">
        Creates a separate published event for each date, with the same time, venue, lineup, genres and description. Each copy can
        be edited or unpublished on its own. Sold out / cancelled are not copied, and a date where this venue already has a matching
        event is skipped. At most {MAX_RECURRENCE_OCCURRENCES} repeats at a time; a monthly repeat on the 29th–31st falls on the last
        day of shorter months.
      </p>
      <button type="button" disabled={busy || !until} onClick={createRepeats} className={buttonCls}>
        {busy ? "Creating…" : "Create repeats"}
      </button>
      {error && <p className="text-xs text-status-bad">{error}</p>}
      {result && (
        <div className="text-xs text-text-secondary">
          <p className="text-accent-strong">
            Created {result.created.length} {result.created.length === 1 ? "event" : "events"}.
          </p>
          {result.skipped.length > 0 && (
            <ul className="mt-1 list-disc pl-4">
              {result.skipped.map((s) => (
                <li key={s.startDatetime}>
                  Skipped {formatRowDateLabel(s.startDatetime)} {formatTimeLabel(s.startDatetime)} — already listed as{" "}
                  <a href={`#event-${s.existingEventId}`} className="underline decoration-dotted underline-offset-2">{s.existingEventId}</a>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
