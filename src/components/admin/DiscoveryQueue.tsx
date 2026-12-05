"use client";

import { useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { DiscoveryQueueItem } from "@/lib/types";
import type { Venue } from "@/lib/types";
import { getGenre } from "@/lib/taxonomy";
import { resolveVenue } from "@/lib/normalize";
import { isProtectedSubVenueName } from "@/lib/venueCreation";
import { copenhagenDateTimeInputToIso, formatFullDateLabel, formatTimeLabel, toCopenhagenDateTimeInput } from "@/lib/format";
import { isValidHttpUrl } from "@/lib/urlValidation";
import { EventFieldEditorTop, EventFieldEditorBottom } from "./EventFieldEditor";
import EventYoutubePanel from "./EventYoutubePanel";
import EventSoundcloudPanel from "./EventSoundcloudPanel";

interface Props {
  items: DiscoveryQueueItem[];
  venues: Venue[];
  /** Optional extra block shown under a row's title (e.g. why it was prioritised); never changes the row's actions. */
  annotate?: (item: DiscoveryQueueItem) => ReactNode;
  emptyMessage?: string;
}

/** An item published from this queue during this visit: its new event, for the YouTube choice right after publishing. */
interface JustPublished {
  eventId: string;
  title: string;
}

export default function DiscoveryQueue({ items, venues, annotate, emptyMessage }: Props) {
  // The published row leaves the queue on refresh, so the existing manual
  // YouTube and SoundCloud panels are shown here instead — the same panels
  // "All events" shows for this event later.
  const [justPublished, setJustPublished] = useState<JustPublished[]>([]);
  const onPublished = (p: JustPublished) => setJustPublished((prev) => [p, ...prev.filter((x) => x.eventId !== p.eventId)]);

  return (
    <>
      {justPublished.map((p) => (
        <div key={p.eventId} className="mb-3 rounded border border-accent/40 p-3">
          <p className="text-xs text-accent-strong">
            Published: <span className="font-semibold">{p.title}</span> — check or set its YouTube video and SoundCloud links now, or later under &ldquo;All events&rdquo;.
          </p>
          <EventYoutubePanel eventId={p.eventId} />
          <EventSoundcloudPanel eventId={p.eventId} />
        </div>
      ))}
      {items.length === 0 ? (
        <p className="text-sm text-text-secondary">{emptyMessage ?? "Queue is empty — nothing needs manual review right now."}</p>
      ) : (
        <ul>
          {items.map((item) => (
            <QueueRow key={item.id} item={item} venues={venues} annotation={annotate?.(item)} onPublished={onPublished} />
          ))}
        </ul>
      )}
    </>
  );
}

function QueueRow({
  item,
  venues,
  annotation,
  onPublished,
}: {
  item: DiscoveryQueueItem;
  venues: Venue[];
  annotation?: ReactNode;
  onPublished?: (p: JustPublished) => void;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [venuesLocal, setVenuesLocal] = useState(venues);
  const guessedVenue = item.probableVenueName ? resolveVenue(item.probableVenueName, venuesLocal) : undefined;
  const [venueId, setVenueId] = useState(guessedVenue?.venue.id ?? "");

  const [title, setTitle] = useState(item.probableTitle);
  const [startLocal, setStartLocal] = useState(item.probableStart ? toCopenhagenDateTimeInput(item.probableStart) : "");
  const [dateTouched, setDateTouched] = useState(false);
  const [endLocal, setEndLocal] = useState(item.probableEnd ? toCopenhagenDateTimeInput(item.probableEnd) : "");
  const [endTouched, setEndTouched] = useState(false);
  const [endCleared, setEndCleared] = useState(false);
  const [officialEventUrl, setOfficialEventUrl] = useState(item.probableOfficialEventUrl ?? "");
  const [ticketUrl, setTicketUrl] = useState(item.probableTicketUrl ?? "");
  const [residentAdvisorUrl, setResidentAdvisorUrl] = useState(item.probableResidentAdvisorUrl ?? "");
  const [description, setDescription] = useState(item.description ?? "");
  const [free, setFree] = useState(item.probableFree);
  const [soldOut, setSoldOut] = useState(item.probableSoldOut ?? false);
  const [venueNameText, setVenueNameText] = useState(item.probableVenueName ?? "");
  const [subVenueText, setSubVenueText] = useState(item.probableSubVenue ?? "");
  const [lineup, setLineup] = useState(item.detectedLineup.join(", "));
  const [genre, setGenre] = useState(item.predictedGenre ?? "");
  // Discovery two-genre support (2026-10-06): mirrors EventManager's own
  // secondaryGenre state exactly.
  const [secondaryGenre, setSecondaryGenre] = useState(item.predictedSecondaryGenre ?? "");

  // The fields above are seeded from `item` once, at mount. A save made
  // outside this row (e.g. Analyze's "Review & correct" panel) reaches this
  // row only as a new `item` prop after router.refresh() — so without a
  // re-seed, Edit (e.g. after a failed Publish) would reopen with the values
  // the row first mounted with, hiding what is actually saved. Re-seed on
  // opening Edit, and only when the persisted values changed since the last
  // seed — never while the editor is open, so in-progress typing is kept.
  const seededFrom = useRef(editorSnapshot(item));
  function openEditor() {
    const snapshot = editorSnapshot(item);
    if (snapshot !== seededFrom.current) {
      seededFrom.current = snapshot;
      setTitle(item.probableTitle);
      setStartLocal(item.probableStart ? toCopenhagenDateTimeInput(item.probableStart) : "");
      setDateTouched(false);
      setEndLocal(item.probableEnd ? toCopenhagenDateTimeInput(item.probableEnd) : "");
      setEndTouched(false);
      setOfficialEventUrl(item.probableOfficialEventUrl ?? "");
      setTicketUrl(item.probableTicketUrl ?? "");
      setResidentAdvisorUrl(item.probableResidentAdvisorUrl ?? "");
      setDescription(item.description ?? "");
      setFree(item.probableFree);
      setSoldOut(item.probableSoldOut ?? false);
      setVenueNameText(item.probableVenueName ?? "");
      setSubVenueText(item.probableSubVenue ?? "");
      setLineup(item.detectedLineup.join(", "));
      setGenre(item.predictedGenre ?? "");
      setSecondaryGenre(item.predictedSecondaryGenre ?? "");
    }
    setEditing(true);
  }

  // ---- Admin-driven venue creation (human-gated: never wired into any
  // automated ingestion path — see src/lib/venueCreation.ts) ----
  const [creatingVenue, setCreatingVenue] = useState(false);
  const [newVenueName, setNewVenueName] = useState(item.probableVenueName ?? "");
  const [newVenueAddress, setNewVenueAddress] = useState("");
  const [newVenueCity, setNewVenueCity] = useState<"Copenhagen" | "Frederiksberg">("Copenhagen");
  const [newVenuePostalCode, setNewVenuePostalCode] = useState("");
  const [newVenueWebsite, setNewVenueWebsite] = useState("");
  const [venueCreateBusy, setVenueCreateBusy] = useState(false);
  const [venueCreateError, setVenueCreateError] = useState<string | null>(null);
  const [venueNeedsConfirmation, setVenueNeedsConfirmation] = useState<string | null>(null);

  const newVenueNameTrimmed = newVenueName.trim();
  const liveExistingMatch = useMemo(
    () => (newVenueNameTrimmed ? resolveVenue(newVenueNameTrimmed, venuesLocal) : undefined),
    [newVenueNameTrimmed, venuesLocal],
  );
  const liveProtectedName = newVenueNameTrimmed ? isProtectedSubVenueName(newVenueNameTrimmed) : false;

  async function handleCreateVenue(confirmed: boolean) {
    setVenueCreateBusy(true);
    setVenueCreateError(null);
    if (!confirmed) setVenueNeedsConfirmation(null);
    try {
      const res = await fetch("/api/admin/venues", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: newVenueNameTrimmed,
          address: newVenueAddress.trim(),
          city: newVenueCity,
          postalCode: newVenuePostalCode.trim(),
          websiteUrl: newVenueWebsite.trim() || undefined,
          confirmed,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (json.needsConfirmation) {
          setVenueNeedsConfirmation(json.error ?? "This name is normally a sub-area of an existing venue.");
        } else {
          setVenueCreateError(json.error ?? "Venue creation failed.");
        }
        return;
      }
      const venue: Venue = json.venue;
      setVenuesLocal((prev) => (prev.some((v) => v.id === venue.id) ? prev : [...prev, venue]));
      setVenueId(venue.id);
      setCreatingVenue(false);
      setVenueNeedsConfirmation(null);
      setNewVenueAddress("");
      setNewVenuePostalCode("");
      setNewVenueWebsite("");
    } catch {
      setVenueCreateError("Network error.");
    } finally {
      setVenueCreateBusy(false);
    }
  }

  async function handlePublish() {
    if (!venueId) {
      setError("Pick a venue before publishing.");
      return;
    }
    const json = await callPost(`/api/admin/discovery/${item.id}/publish`, { venueId }, router, setBusy, setError);
    if (json && typeof json.eventId === "string") onPublished?.({ eventId: json.eventId, title: title || item.probableTitle });
  }

  async function handleIgnore() {
    await callPost(`/api/admin/discovery/${item.id}/ignore`, undefined, router, setBusy, setError);
  }

  async function handleMerge() {
    if (!item.suspectedDuplicateOfEventId) return;
    await callPost(
      `/api/admin/discovery/${item.id}/merge`,
      { targetEventId: item.suspectedDuplicateOfEventId },
      router,
      setBusy,
      setError,
    );
  }

  async function handleSaveEdit() {
    // A native datetime-local input reports value="" for any incomplete/
    // unparseable typed entry (e.g. the user only got partway through typing
    // digits) — it never throws or otherwise signals the attempt. Silently
    // omitting the date from the patch in that case would save every other
    // field while leaving "Missing: date" unresolved, with no indication
    // anything went wrong. `dateTouched` distinguishes "the user interacted
    // with this field and it never resolved to a valid value" from "this
    // field was never touched" (e.g. genuinely still unknown) — only the
    // former blocks save.
    if (dateTouched && !startLocal) {
      setError("Date & time isn't a complete, valid date — use the picker or finish typing it before saving.");
      return;
    }
    if (endTouched && !endLocal && item.probableEnd) {
      setError("End time isn't a complete, valid date — use the picker, finish typing it, or press \"Clear end time\" to remove it.");
      return;
    }
    const officialEventUrlTrimmed = officialEventUrl.trim();
    if (officialEventUrlTrimmed && !isValidHttpUrl(officialEventUrlTrimmed)) {
      setError("Official event URL isn't a valid http(s) link — fix it or clear the field.");
      return;
    }
    const ticketUrlTrimmed = ticketUrl.trim();
    if (ticketUrlTrimmed && !isValidHttpUrl(ticketUrlTrimmed)) {
      setError("Ticket URL isn't a valid http(s) link — fix it or clear the field.");
      return;
    }
    const residentAdvisorUrlTrimmed = residentAdvisorUrl.trim();
    if (residentAdvisorUrlTrimmed && !isValidHttpUrl(residentAdvisorUrlTrimmed)) {
      setError("Resident Advisor URL isn't a valid http(s) link — fix it or clear the field.");
      return;
    }
    const patch: Record<string, unknown> = {
      probableTitle: title,
      description: description.trim() || null,
      probableVenueName: venueNameText || null,
      probableSubVenue: subVenueText.trim() || null,
      detectedLineup: lineup.split(",").map((s) => s.trim()).filter(Boolean),
      predictedGenre: genre || null,
      // Discovery two-genre support (2026-10-06): never sends a duplicate —
      // same guard EventManager's own save path uses for primary/secondary.
      predictedSecondaryGenre: secondaryGenre && secondaryGenre !== genre ? secondaryGenre : null,
      probableOfficialEventUrl: officialEventUrlTrimmed || null,
      probableTicketUrl: ticketUrlTrimmed || null,
      probableResidentAdvisorUrl: residentAdvisorUrlTrimmed || null,
      probableFree: free,
      probableSoldOut: soldOut,
    };
    if (startLocal) patch.probableStart = copenhagenDateTimeInputToIso(startLocal);
    if (endLocal) patch.probableEnd = copenhagenDateTimeInputToIso(endLocal);
    else if (endTouched || endCleared) patch.probableEnd = null; // explicitly cleared
    const ok = await callPatch(`/api/admin/discovery/${item.id}`, patch, router, setBusy, setError);
    if (ok) setEditing(false);
  }

  return (
    <li id={`dq-${item.id}`} className="scroll-mt-4 border-b border-border py-4 last:border-b-0 target:ring-2 target:ring-status-warn">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm font-semibold text-text-primary">{item.probableTitle}</p>
        <span className="text-[10px] font-semibold uppercase tracking-wide text-text-tertiary">
          {item.overallConfidence} confidence
        </span>
      </div>
      <p className="mt-1 text-xs text-text-secondary">
        {item.probableStart ? `${formatFullDateLabel(item.probableStart)} · ${formatTimeLabel(item.probableStart)}` : "Date unresolved"}
        {" · "}
        {item.probableVenueName ?? "Venue unresolved"}
        {item.probableSubVenue ? ` (${item.probableSubVenue})` : ""} · source: {item.sourceName}
      </p>
      {annotation}
      {item.detectedLineup.length > 0 && (
        <p className="mt-1 text-xs text-text-tertiary">Lineup: {item.detectedLineup.join(", ")}</p>
      )}
      {item.description && <p className="mt-1 line-clamp-2 text-xs text-text-tertiary">{item.description}</p>}
      <p className="mt-1 text-xs text-text-tertiary">
        Genre: {item.predictedGenre ? `${getGenre(item.predictedGenre).label} (${item.genreConfidence})` : "unresolved"}
        {item.predictedSecondaryGenre && ` + ${getGenre(item.predictedSecondaryGenre).label}`}
      </p>
      {item.missingFields.length > 0 && (
        <p className="mt-1 text-xs text-status-warn">Missing: {item.missingFields.join(", ")}</p>
      )}
      <p className="mt-1 text-xs">
        <a href={item.sourceUrl} target="_blank" rel="noreferrer" className="text-accent-strong underline decoration-dotted underline-offset-2">
          Source
        </a>
        {item.probableOfficialEventUrl && (
          <>
            {" · "}
            <a href={item.probableOfficialEventUrl} target="_blank" rel="noreferrer" className="text-accent-strong underline decoration-dotted underline-offset-2">
              Official event
            </a>
          </>
        )}
        {item.probableTicketUrl && (
          <>
            {" · "}
            <a href={item.probableTicketUrl} target="_blank" rel="noreferrer" className="text-accent-strong underline decoration-dotted underline-offset-2">
              Tickets
            </a>
          </>
        )}
        {item.probableResidentAdvisorUrl && (
          <>
            {" · "}
            <a href={item.probableResidentAdvisorUrl} target="_blank" rel="noreferrer" className="text-accent-strong underline decoration-dotted underline-offset-2">
              Resident Advisor
            </a>
          </>
        )}
      </p>
      {item.suspectedDuplicateOfEventId && (
        <p className="mt-1 rounded border border-status-warn/50 bg-status-warn/10 px-2 py-1 text-xs font-semibold text-status-warn">
          ⚠ Possible duplicate of{" "}
          <a href={`/admin#event-${item.suspectedDuplicateOfEventId}`} className="underline decoration-dotted underline-offset-2">
            event {item.suspectedDuplicateOfEventId}
          </a>
          {" "}— resolve via Merge below before publishing as a new event.
        </p>
      )}

      {editing ? (
        <div className="mt-3 space-y-2 rounded border border-border-strong p-3">
          <EventFieldEditorTop
            idPrefix={`dq-${item.id}`}
            title={title}
            onTitleChange={setTitle}
            description={description}
            onDescriptionChange={setDescription}
            startLocal={startLocal}
            onStartLocalChange={(v) => {
              setStartLocal(v);
              setDateTouched(true);
            }}
            endLocal={endLocal}
            onEndLocalChange={(v) => {
              setEndLocal(v);
              setEndTouched(true);
            }}
            onEndClear={() => {
              // Explicit clear: not "touched" in the incomplete-entry sense,
              // so the save guard lets an empty end through as a deliberate null.
              setEndLocal("");
              setEndTouched(false);
              setEndCleared(true);
            }}
          />
          <div>
            <label htmlFor={`dq-venue-name-${item.id}`} className="block text-[10px] font-semibold uppercase tracking-wide text-text-tertiary">Venue name (free text)</label>
            <input id={`dq-venue-name-${item.id}`} value={venueNameText} onChange={(e) => setVenueNameText(e.target.value)} className="mt-1 w-full rounded border border-border-strong bg-surface-1 px-2 py-1 text-xs text-text-primary" />
          </div>
          <div>
            <label htmlFor={`dq-sub-venue-${item.id}`} className="block text-[10px] font-semibold uppercase tracking-wide text-text-tertiary">Room / sub-venue (optional)</label>
            <input id={`dq-sub-venue-${item.id}`} value={subVenueText} onChange={(e) => setSubVenueText(e.target.value)} className="mt-1 w-full rounded border border-border-strong bg-surface-1 px-2 py-1 text-xs text-text-primary" />
          </div>
          <EventFieldEditorBottom
            idPrefix={`dq-${item.id}`}
            mode="draft"
            genre={genre}
            onGenreChange={setGenre}
            allowUnresolvedGenre
            // Discovery two-genre support (2026-10-06): same opt-in prop
            // pair EventManager already passes for published events — the
            // secondary select's own options already exclude whatever the
            // primary select currently shows (see EventFieldEditor.tsx),
            // so duplicate selection is impossible through this control.
            secondaryGenre={secondaryGenre}
            onSecondaryGenreChange={setSecondaryGenre}
            artists={lineup}
            onArtistsChange={setLineup}
            officialEventUrl={officialEventUrl}
            onOfficialEventUrlChange={setOfficialEventUrl}
            ticketUrl={ticketUrl}
            onTicketUrlChange={setTicketUrl}
            residentAdvisorUrl={residentAdvisorUrl}
            onResidentAdvisorUrlChange={setResidentAdvisorUrl}
            free={free}
            onFreeChange={setFree}
            soldOut={soldOut}
            onSoldOutChange={setSoldOut}
          />
          <div className="flex gap-2 pt-1">
            <button type="button" disabled={busy} onClick={handleSaveEdit} className="rounded border border-accent bg-accent/10 px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-accent-strong hover:bg-accent/20 disabled:opacity-50">
              Save
            </button>
            <button type="button" onClick={() => setEditing(false)} className="rounded border border-border-strong px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-text-secondary">
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <select
            value={venueId}
            onChange={(e) => setVenueId(e.target.value)}
            className="rounded border border-border-strong bg-surface-1 px-2 py-1 text-[11px] text-text-secondary"
          >
            <option value="">Select venue to publish…</option>
            {venuesLocal.map((v) => (
              <option key={v.id} value={v.id}>{v.name}</option>
            ))}
          </select>
          {item.suspectedDuplicateOfEventId && (
            <button type="button" disabled={busy} onClick={handleMerge} className="rounded border border-status-warn bg-status-warn/10 px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-status-warn hover:bg-status-warn/20 disabled:opacity-50">
              Merge into {item.suspectedDuplicateOfEventId}
            </button>
          )}
          <button type="button" disabled={busy} onClick={handlePublish} className="rounded border border-accent bg-accent/10 px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-accent-strong hover:bg-accent/20 disabled:opacity-50">
            {item.suspectedDuplicateOfEventId ? "Publish as new anyway" : "Publish"}
          </button>
          <button type="button" disabled={busy} onClick={openEditor} className="rounded border border-border-strong px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-text-secondary hover:border-accent-dim hover:text-text-primary">
            Edit
          </button>
          <button type="button" disabled={busy} onClick={handleIgnore} className="rounded border border-border-strong px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-text-secondary hover:border-accent-dim hover:text-text-primary">
            Ignore
          </button>
          {!creatingVenue && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setCreatingVenue(true);
                setVenueCreateError(null);
                setVenueNeedsConfirmation(null);
              }}
              className="rounded border border-border-strong px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-text-tertiary hover:border-accent-dim hover:text-text-primary"
            >
              + Create new venue
            </button>
          )}
        </div>
      )}

      {!editing && creatingVenue && (
        <div className="mt-3 space-y-2 rounded border border-border-strong p-3">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-text-tertiary">
            New venue identity — not added to the curated /venues directory
          </p>
          <div>
            <label htmlFor={`new-venue-name-${item.id}`} className="block text-[10px] font-semibold uppercase tracking-wide text-text-tertiary">Name</label>
            <input
              id={`new-venue-name-${item.id}`}
              value={newVenueName}
              onChange={(e) => setNewVenueName(e.target.value)}
              className="mt-1 w-full rounded border border-border-strong bg-surface-1 px-2 py-1 text-xs text-text-primary"
            />
            {liveExistingMatch && (
              <p className="mt-1 text-[11px] text-status-warn">
                Matches existing venue &ldquo;{liveExistingMatch.venue.name}&rdquo;
                {liveExistingMatch.subVenue ? ` (room: ${liveExistingMatch.subVenue})` : ""} — select it from the dropdown above instead of creating a new one.
              </p>
            )}
            {!liveExistingMatch && liveProtectedName && (
              <p className="mt-1 text-[11px] text-status-warn">
                &ldquo;{newVenueNameTrimmed}&rdquo; is normally a sub-area/room of an existing venue (Byhaven → Pumpehuset,
                Black Box/Red Box → Culture Box), not a standalone venue. You can still create it if this is genuinely a
                different venue — creating will ask you to confirm.
              </p>
            )}
          </div>
          <div>
            <label htmlFor={`new-venue-address-${item.id}`} className="block text-[10px] font-semibold uppercase tracking-wide text-text-tertiary">Address</label>
            <input
              id={`new-venue-address-${item.id}`}
              value={newVenueAddress}
              onChange={(e) => setNewVenueAddress(e.target.value)}
              className="mt-1 w-full rounded border border-border-strong bg-surface-1 px-2 py-1 text-xs text-text-primary"
            />
          </div>
          <div className="flex gap-2">
            <div className="flex-1">
              <label htmlFor={`new-venue-city-${item.id}`} className="block text-[10px] font-semibold uppercase tracking-wide text-text-tertiary">City</label>
              <select
                id={`new-venue-city-${item.id}`}
                value={newVenueCity}
                onChange={(e) => setNewVenueCity(e.target.value as "Copenhagen" | "Frederiksberg")}
                className="mt-1 w-full rounded border border-border-strong bg-surface-1 px-2 py-1 text-xs text-text-primary"
              >
                <option value="Copenhagen">Copenhagen</option>
                <option value="Frederiksberg">Frederiksberg</option>
              </select>
            </div>
            <div className="flex-1">
              <label htmlFor={`new-venue-postal-${item.id}`} className="block text-[10px] font-semibold uppercase tracking-wide text-text-tertiary">Postal code</label>
              <input
                id={`new-venue-postal-${item.id}`}
                value={newVenuePostalCode}
                onChange={(e) => setNewVenuePostalCode(e.target.value)}
                className="mt-1 w-full rounded border border-border-strong bg-surface-1 px-2 py-1 text-xs text-text-primary"
              />
            </div>
          </div>
          <div>
            <label htmlFor={`new-venue-website-${item.id}`} className="block text-[10px] font-semibold uppercase tracking-wide text-text-tertiary">Website (optional)</label>
            <input
              id={`new-venue-website-${item.id}`}
              value={newVenueWebsite}
              onChange={(e) => setNewVenueWebsite(e.target.value)}
              className="mt-1 w-full rounded border border-border-strong bg-surface-1 px-2 py-1 text-xs text-text-primary"
            />
          </div>

          {venueNeedsConfirmation && (
            <div className="rounded border border-status-warn/50 bg-status-warn/10 p-2">
              <p className="text-[11px] text-status-warn">{venueNeedsConfirmation}</p>
              <button
                type="button"
                disabled={venueCreateBusy}
                onClick={() => handleCreateVenue(true)}
                className="mt-2 rounded border border-status-warn px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-status-warn hover:bg-status-warn/10 disabled:opacity-50"
              >
                Yes, this is a genuinely different venue — create it
              </button>
            </div>
          )}

          <div className="flex gap-2 pt-1">
            <button
              type="button"
              disabled={venueCreateBusy || !newVenueNameTrimmed || !newVenueAddress.trim() || !newVenuePostalCode.trim() || !!liveExistingMatch}
              onClick={() => handleCreateVenue(false)}
              className="rounded border border-accent bg-accent/10 px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-accent-strong hover:bg-accent/20 disabled:opacity-50"
            >
              Create venue
            </button>
            <button
              type="button"
              onClick={() => {
                setCreatingVenue(false);
                setVenueCreateError(null);
                setVenueNeedsConfirmation(null);
              }}
              className="rounded border border-border-strong px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-text-secondary"
            >
              Cancel
            </button>
          </div>
          {venueCreateError && <p className="text-xs text-status-bad">{venueCreateError}</p>}
        </div>
      )}
      {error && <p className="mt-2 text-xs text-status-bad">{error}</p>}
    </li>
  );
}

/** The persisted values the editor fields are seeded from (see QueueRow's openEditor). */
function editorSnapshot(item: DiscoveryQueueItem): string {
  return JSON.stringify([
    item.probableTitle,
    item.probableStart,
    item.probableEnd,
    item.probableOfficialEventUrl,
    item.probableTicketUrl,
    item.probableResidentAdvisorUrl,
    item.description,
    item.probableFree,
    item.probableSoldOut ?? false,
    item.probableVenueName,
    item.probableSubVenue,
    item.detectedLineup,
    item.predictedGenre,
    item.predictedSecondaryGenre,
  ]);
}

async function callPost(
  path: string,
  body: unknown,
  router: ReturnType<typeof useRouter>,
  setBusy: (b: boolean) => void,
  setError: (e: string | null) => void,
) {
  setBusy(true);
  setError(null);
  try {
    const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(json.error ?? "Action failed.");
      return null;
    }
    router.refresh();
    return json as Record<string, unknown>;
  } catch {
    setError("Network error.");
    return null;
  } finally {
    setBusy(false);
  }
}

async function callPatch(
  path: string,
  patch: unknown,
  router: ReturnType<typeof useRouter>,
  setBusy: (b: boolean) => void,
  setError: (e: string | null) => void,
) {
  setBusy(true);
  setError(null);
  try {
    const res = await fetch(path, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ patch }) });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(json.error ?? "Action failed.");
      return false;
    }
    router.refresh();
    return true;
  } catch {
    setError("Network error.");
    return false;
  } finally {
    setBusy(false);
  }
}
