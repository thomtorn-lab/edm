import { randomUUID } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "./client";
import { discoveryQueue, eventChangeLog, events, sourceEventLinks, sources, venues } from "./schema";
import { venueRowToRecord } from "./mappers";
import { addOverriddenFields, partitionAdminPatch, stripLockedSyncFields, type EditableEventField } from "../lib/override";
import { isEndAfterStart, END_BEFORE_START_ERROR } from "../lib/datetime";
import { assessDuplicate } from "../lib/dedup";
import { planRecurrence, type RecurrenceFrequency } from "../lib/recurrence";
import { isResidentAdvisorUrl } from "../lib/links";
import { allowedOfficialEventUrl, isHvaderpaaUrl } from "../lib/officialUrlPolicy";
import { planVenueCreation, type NewVenueInput } from "../lib/venueCreation";
import type { DiscoveryQueueNotificationItem } from "../lib/discoveryNotification";
import { shouldRecordWithheldDescription, WITHHELD_DESCRIPTION_CHANGE_TYPE } from "../lib/withheldDescriptions";
import type { AdminUnpublishReason, ConfidenceLevel, Venue } from "../lib/types";
import { GENRE_LOCK_FIELDS, expandGenreLockGroup, genreEditError, genreFieldsFromTags, resolveAdminGenreTags, type GenreSlug } from "../lib/taxonomy";
import type { PublishDecision } from "../lib/classification";
import type { HoldReason } from "../lib/adapters/pipeline";
import { classifyAdminQueueRow } from "../lib/adminQueue";
import { enrichArtistYoutubePreviews } from "./youtubePreview";
import { after } from "next/server";

/**
 * All admin/sync write operations go through this module — API routes stay
 * thin, and this is the single place field-level override protection
 * (src/lib/override.ts) actually gets enforced against the database.
 */

function logId(): string {
  return `log-${randomUUID()}`;
}

/**
 * Runs `fn` after the current request has already been sent (next/server's
 * after()), so its caller's own completion never waits on it; falls back to
 * a plain synchronous await outside an active request — after() throws
 * synchronously when called with no active request (confirmed:
 * node_modules/next/dist/server/after/after.js), which is exactly the case
 * for every non-request caller of this module (src/db/verifyProductionBootstrap.ts,
 * src/db/verifySync.ts, run via tsx directly, never through Next's server
 * runtime) — those fall back to a real await, where latency was never a
 * user-facing concern in the first place. Extracted (YouTube Artist Preview
 * Discovery-stage rollout, 2026-09-26) from createEvent's own original
 * inline try/catch, which now reuses it too, so every optional cache-first
 * enrichment call site in this file (createEvent's publish-time warm-up, and
 * the three Discovery write paths below) shares this one deferral policy
 * instead of repeating it.
 */
async function deferOrRun(fn: () => Promise<void>): Promise<void> {
  try {
    after(fn);
  } catch {
    await fn();
  }
}

/**
 * Discovery-stage YouTube Artist Preview enrichment (2026-09-26 rollout) —
 * the moment a discovery_queue row's CURRENT state (as it stands right after
 * an insert or update) would actually land in the NEEDS_REVIEW or
 * VENUE_BLOCKED admin-queue category, its lineup is run through the exact
 * same cache-first Rule A matcher createEvent already warms on publish (see
 * enrichArtistYoutubePreviews's own doc comment) — never a second matcher,
 * never a second cache. Reuses classifyAdminQueueRow (src/lib/adminQueue.ts)
 * verbatim — the identical function the admin queue itself groups rows
 * with — rather than re-deriving "is this row actionable" here, so this can
 * never silently disagree with what an admin actually sees. A row that would
 * classify as INSUFFICIENT/REJECTED/PAST_STALE is skipped entirely: it will
 * either resolve into a real category on some later sync/edit (reclassified
 * again then, since this runs on every insert/update) or never become
 * publicly visible at all, so spending quota on it now would be premature.
 *
 * lastCompleteSyncAt is looked up fresh here (one lightweight indexed read
 * on sources.id, only when the row has a registered source at all) rather
 * than threaded through from the caller — classifyAdminQueueRow needs the
 * REAL, currently-stored value (the same one the admin queue's own read path
 * uses), not an approximation, and this keeps the classification-parity
 * guarantee self-contained in one place instead of asking every call site to
 * get it right. This is a per-row-write query, never per-artist and never a
 * YouTube API call, so it costs nothing against quota.
 *
 * Never mutates the discovery_queue row itself, never throws (errors are
 * caught and logged only — enrichArtistYoutubePreviews already never
 * rejects; this is belt-and-suspenders exactly like createEvent's own call),
 * and is always run via deferOrRun so it never adds latency to Discovery
 * ingestion.
 */
interface DiscoveryEnrichmentInput {
  id: string;
  overallConfidence: ConfidenceLevel;
  holdReason: HoldReason;
  venueResolvedDecision: PublishDecision | null;
  missingFields: string[];
  probableStart: Date | null;
  probableEnd: Date | null;
  lastSeenAt: Date | null;
  sourceId: string | null;
  probableTitle: string;
  detectedLineup: string[];
  predictedGenre: GenreSlug | null;
}

async function triggerDiscoveryEnrichment(row: DiscoveryEnrichmentInput): Promise<void> {
  if (row.detectedLineup.length === 0) return;

  let lastCompleteSyncAt: string | null = null;
  if (row.sourceId) {
    const [sourceRow] = await db
      .select({ lastCompleteSyncAt: sources.lastCompleteSyncAt })
      .from(sources)
      .where(eq(sources.id, row.sourceId))
      .limit(1);
    lastCompleteSyncAt = sourceRow?.lastCompleteSyncAt ? sourceRow.lastCompleteSyncAt.toISOString() : null;
  }

  const category = classifyAdminQueueRow(
    {
      overallConfidence: row.overallConfidence,
      holdReason: row.holdReason,
      venueResolvedDecision: row.venueResolvedDecision,
      missingFields: row.missingFields,
      probableStart: row.probableStart ? row.probableStart.toISOString() : null,
      probableEnd: row.probableEnd ? row.probableEnd.toISOString() : null,
      lastSeenAt: row.lastSeenAt ? row.lastSeenAt.toISOString() : null,
      sourceId: row.sourceId,
      probableTitle: row.probableTitle,
      detectedLineup: row.detectedLineup,
      predictedGenre: row.predictedGenre,
    },
    { lastCompleteSyncAt, now: new Date() },
  );
  if (category !== "needs_review" && category !== "venue_blocked") return;

  await enrichArtistYoutubePreviews(row.detectedLineup).catch((err) => {
    console.error(`[youtube-preview] discovery enrichment failed for ${row.id}: ${err instanceof Error ? err.message : String(err)}`);
  });
}

async function writeChangeLog(
  eventId: string,
  changedBy: string,
  changeType: string,
  fieldsChanged: string[],
  note?: string,
) {
  await db.insert(eventChangeLog).values({
    id: logId(),
    eventId,
    changedBy,
    changeType,
    fieldsChanged,
    note: note ?? null,
  });
}

type EventInsert = typeof events.$inferInsert;
export type EventEditPatch = Partial<Pick<EventInsert, EditableEventField>>;

/**
 * Applies an admin-authored edit: the touched fields are written AND marked
 * as manually overridden, so a later sync (src/lib/sync.ts) can never
 * silently revert them.
 *
 * This is the single write funnel every "published" edit reaches —
 * setEventPublished's own {published} patch, and the generic admin PATCH
 * route (EDITABLE_EVENT_FIELDS still lists "published", kept for
 * setEventPublished's own type-constrained call and two historical
 * one-off scripts that call it directly) both go through here. Admin
 * unpublish/cancellation safety, 2026-09-06: a plain {published: true}
 * edit reaching this function must never leave a STALE
 * adminUnpublishReason behind — that would silently re-expose an
 * admin-cancelled event on the public site (published=true) while every
 * other admin-unpublish-aware code path still reads it as unpublished,
 * a broken, self-contradictory state. Whenever this patch sets
 * published=true on a row that's still admin-unpublished, this clears the
 * override in the SAME write, exactly as adminRepublishEvent's own
 * dedicated "Publish Again" path does — so the invariant "published=true
 * implies adminUnpublishReason=null" holds regardless of which route
 * reaches this function.
 */
export async function applyAdminEventEdit(eventId: string, patch: EventEditPatch) {
  const [existing] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
  if (!existing) throw new Error(`Event ${eventId} not found`);

  // Ended-event write-path integrity (2026-09-20): only checked when this
  // patch actually touches start/end — an unrelated edit (title, genre...)
  // to an already-malformed pre-existing row must never be blocked by it.
  // Rejects outright rather than "fixing" the value; see isEndAfterStart's
  // own doc comment for why an automatic +1 day would be wrong as often as
  // it's right.
  // Only fields the admin actually changed or deliberately cleared are
  // written and newly protected (editorial screening, priority 1 —
  // 2026-10-17): a form that re-submits a displayed-but-untouched value must
  // not freeze that field against later source corrections. Existing
  // overrides are kept as they are. "published" keeps its old always-applied
  // behavior because its write clears a stale admin-unpublish (below).
  // Genre fields are decided as one classification, not field by field
  // (genre storage, 2026-11-02): subgenres is authoritative and primaryGenre
  // always mirrors subgenres[0]. A save that changes the shown genres writes
  // and locks BOTH fields — so changing only the secondary genre keeps the
  // chosen main genre and still protects the whole classification from sync;
  // a save that leaves them as shown writes and locks neither. A stored
  // primaryGenre that disagrees with subgenres is not silently repaired by
  // an unrelated save (no implicit backfill).
  const nonGenrePatch: EventEditPatch = { ...patch };
  delete nonGenrePatch.primaryGenre;
  delete nonGenrePatch.subgenres;
  const nextGenreTags = resolveAdminGenreTags(existing as { primaryGenre: GenreSlug; subgenres: GenreSlug[] }, patch);
  const partitioned = partitionAdminPatch(existing, nonGenrePatch, { alwaysTouched: ["published"] });
  const effectivePatch: Partial<EventEditPatch> = { ...partitioned.effectivePatch };
  const touchedFields = [...partitioned.touchedFields];
  const { cleared } = partitioned;
  if (nextGenreTags) {
    // Classification rules (taxonomy.ts validateGenreTags) run only when the
    // shown genres really change, on the tags that will be stored; the
    // current tags are allowed as legacy, so an untouched legacy value may stay.
    const error = genreEditError(nextGenreTags, [existing.primaryGenre, ...(existing.subgenres ?? [])]);
    if (error) throw new Error(error);
    Object.assign(effectivePatch, genreFieldsFromTags(nextGenreTags));
    touchedFields.push(...GENRE_LOCK_FIELDS);
  }

  // The end/start check runs only when this save really changes start or end,
  // and on the values that will actually be stored: an unchanged start is
  // not written, so the stored one is what counts.
  if ("startDatetime" in effectivePatch || "endDatetime" in effectivePatch) {
    const effectiveStart = "startDatetime" in effectivePatch ? effectivePatch.startDatetime : existing.startDatetime;
    const effectiveEnd = "endDatetime" in effectivePatch ? effectivePatch.endDatetime : existing.endDatetime;
    if (effectiveStart && !isEndAfterStart(effectiveStart, effectiveEnd)) {
      throw new Error(END_BEFORE_START_ERROR);
    }
  }
  if (touchedFields.length === 0) return;
  const overriddenFields = addOverriddenFields(existing.overriddenFields, touchedFields);
  const clearsAdminUnpublish = effectivePatch.published === true && existing.adminUnpublishReason != null;
  await db
    .update(events)
    .set({
      ...effectivePatch,
      ...(clearsAdminUnpublish ? { adminUnpublishReason: null, adminUnpublishNote: null, adminUnpublishedAt: null } : {}),
      overriddenFields,
      manualOverride: true,
      updatedAt: new Date(),
      lastChanged: new Date(),
    })
    .where(eq(events.id, eventId));

  await writeChangeLog(eventId, "admin", "update", touchedFields, cleared.length > 0 ? `cleared: ${cleared.join(", ")}` : undefined);
}

export async function setEventPublished(eventId: string, published: boolean) {
  await applyAdminEventEdit(eventId, { published });
  await writeChangeLog(eventId, "admin", published ? "publish" : "unpublish", ["published"]);
}

/**
 * Explicit, reason-tracked admin unpublish (admin unpublish/cancellation
 * safety, 2026-09-06) — the sanctioned path for the admin UI's UNPUBLISH
 * action, superseding the bare setEventPublished(id, false) the UI used
 * before this feature (setEventPublished itself is kept only for the
 * existing one-time Production correction scripts that already call it —
 * see tonserCleanup.ts/cultureBoxRoomConsolidation.ts — never delete a
 * function a historical script still depends on).
 *
 * Sets published=false AND stamps adminUnpublishReason/adminUnpublishedAt
 * — the persistent override every automated publish path (pipeline.ts's
 * computeDecision, publishDiscoveryItem below) now checks before ever
 * creating a new published row that might be the same real-world event.
 * Also sets manualOverride/overriddenFields exactly like any other admin
 * edit (src/lib/override.ts), so a routine field-level sync patch on this
 * event is protected too — belt-and-suspenders alongside the dedicated
 * adminUnpublishReason check, never a substitute for it (manualOverride
 * alone was never reason-specific — see the schema column's own comment).
 * Never deletes the event, never touches source_event_links or any other
 * record.
 */
export async function adminUnpublishEvent(eventId: string, reason: AdminUnpublishReason, note?: string | null) {
  const [existing] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
  if (!existing) throw new Error(`Event ${eventId} not found`);

  const overriddenFields = addOverriddenFields(existing.overriddenFields, ["published"]);
  const now = new Date();
  const trimmedNote = note?.trim();

  await db
    .update(events)
    .set({
      published: false,
      adminUnpublishReason: reason,
      adminUnpublishNote: trimmedNote ? trimmedNote : null,
      adminUnpublishedAt: now,
      manualOverride: true,
      overriddenFields,
      updatedAt: now,
      lastChanged: now,
    })
    .where(eq(events.id, eventId));

  await writeChangeLog(
    eventId,
    "admin",
    "admin_unpublish",
    ["published", "adminUnpublishReason"],
    trimmedNote ? `reason: ${reason}; note: ${trimmedNote}` : `reason: ${reason}`,
  );
}

/**
 * "Publish Again" — clears the admin-unpublish override and republishes.
 * Safe to call on an event that was never admin-unpublished (e.g. one
 * auto-unpublished by applySyncHoldUnpublish, or never unpublished at
 * all): adminUnpublishReason is simply left/set to null and published set
 * to true either way, matching the ordinary "Publish"/"Unhide" behavior
 * those events already had (no admin-override-specific requirement blocks
 * this path — see EventManager.tsx). Only ever removes "published" from
 * overriddenFields, keeping any other hand-corrected field's protection
 * intact; manualOverride is recomputed from whatever remains.
 */
export async function adminRepublishEvent(eventId: string) {
  const [existing] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
  if (!existing) throw new Error(`Event ${eventId} not found`);

  const overriddenFields = existing.overriddenFields.filter((f) => f !== "published");
  const now = new Date();

  await db
    .update(events)
    .set({
      published: true,
      adminUnpublishReason: null,
      adminUnpublishNote: null,
      adminUnpublishedAt: null,
      manualOverride: overriddenFields.length > 0,
      overriddenFields,
      updatedAt: now,
      lastChanged: now,
    })
    .where(eq(events.id, eventId));

  await writeChangeLog(eventId, "admin", "admin_republish", ["published", "adminUnpublishReason"]);
}

/**
 * Automated-sync unpublish for an event whose fresh classification is now
 * "hold" on genuine, complete-data negative-relevance evidence (data-quality
 * Workstream A follow-up — existing published events that now resolve to
 * HOLD; see src/lib/sync.ts::decidePublishedEventSyncAction for the decision
 * this authorizes). Deliberately NOT setEventPublished/applyAdminEventEdit:
 * this is a SYNC-driven action, not an admin edit —
 * it must never set manualOverride (that would silently block every future
 * field-level sync patch for this event, via applySourceSyncPatch's own
 * override-stripping) and must never be misattributed as "admin" in the
 * audit trail. Only ever touches `published` on this one row: never deletes
 * it, never touches source_event_links or any other record.
 */
export async function applySyncHoldUnpublish(eventId: string, sourceId: string, reason: string) {
  await db
    .update(events)
    .set({ published: false, updatedAt: new Date(), lastChanged: new Date(), lastSourceCheck: new Date() })
    .where(eq(events.id, eventId));
  await writeChangeLog(eventId, sourceId, "auto_unpublish", ["published"], reason);
}

/**
 * Automated-sync unpublish for a TRUSTED source's explicit cancellation
 * signal (source-driven cancellation safety, 2026-09-07 — see
 * src/lib/sync.ts::decideSourceCancellationSyncAction, the only decision
 * this write authorizes). Deliberately NOT applyAdminEventEdit/
 * adminUnpublishEvent: this is a sync-driven action, never an admin edit —
 * it must never set manualOverride/adminUnpublishReason, both of which are
 * reserved for an admin's own decision (see adminUnpublishReason's own
 * schema doc comment: "admin and source cancellation are different
 * concepts"). Stamps sourceCancelledAt/sourceCancelledBySourceId/
 * sourceCancellationEvidence — the provenance a later "same source
 * explicitly reverses" restore (applySourceCancellationRestore below) and
 * the admin UI both depend on. Only ever touches this one row: never
 * deletes it, never touches source_event_links or any other record.
 */
export async function applySourceCancellationUnpublish(eventId: string, sourceId: string, evidence: string | null) {
  const now = new Date();
  await db
    .update(events)
    .set({
      published: false,
      sourceCancelledAt: now,
      sourceCancelledBySourceId: sourceId,
      sourceCancellationEvidence: evidence,
      updatedAt: now,
      lastChanged: now,
      lastSourceCheck: now,
    })
    .where(eq(events.id, eventId));
  await writeChangeLog(
    eventId,
    sourceId,
    "auto_unpublish",
    ["published", "sourceCancelledAt", "sourceCancelledBySourceId"],
    evidence ? `Source-driven cancellation (trusted source): ${evidence}` : "Source-driven cancellation (trusted source)",
  );
}

/**
 * Automated-sync restore — the one reversal path
 * decideSourceCancellationSyncAction authorizes as "restore": the SAME
 * trusted source that caused sourceCancelledAt (never a different one) has
 * now explicitly reported cancelledHint:false for this exact event, and it
 * was never admin-unpublished in the meantime (that precondition is
 * decideSourceCancellationSyncAction's, enforced before this is ever
 * called). Clears all three source-cancellation fields together — never
 * left partially set — and republishes. Never sets manualOverride/
 * overriddenFields (a sync-driven action, not an admin edit, same
 * convention as applySyncHoldUnpublish/applySourceCancellationUnpublish).
 */
export async function applySourceCancellationRestore(eventId: string, sourceId: string) {
  const now = new Date();
  await db
    .update(events)
    .set({
      published: true,
      sourceCancelledAt: null,
      sourceCancelledBySourceId: null,
      sourceCancellationEvidence: null,
      updatedAt: now,
      lastChanged: now,
      lastSourceCheck: now,
    })
    .where(eq(events.id, eventId));
  await writeChangeLog(
    eventId,
    sourceId,
    "auto_publish",
    ["published", "sourceCancelledAt", "sourceCancelledBySourceId"],
    "Same trusted source that reported this event cancelled has now explicitly reversed that signal",
  );
}

/**
 * Explicit admin override of an ACTIVE trusted source cancellation (source-
 * driven cancellation safety, 2026-09-07, Section 5: "block republish while
 * trusted cancellation remains active OR require an explicit admin override
 * acknowledging the cancellation" — this implements the second option).
 * Distinct from adminRepublishEvent: that function reverses an admin's OWN
 * prior unpublish decision (adminUnpublishReason) and is safe to call
 * unconditionally; this one is for an event the SYSTEM unpublished due to a
 * source's cancellation signal, which the admin is choosing to override
 * because they judge the source's signal wrong/stale. Sets manualOverride/
 * overriddenFields (["published"]) so the very next sync — the source may
 * well still report cancelledHint:true — can never silently re-unpublish
 * this event out from under the admin's explicit decision (mirrors
 * decideSourceCancellationSyncAction's own manualOverride check). Clears
 * the source-cancellation tracking fields since they no longer describe the
 * event's current (admin-overridden) state.
 */
export async function adminOverrideSourceCancellation(eventId: string) {
  const [existing] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
  if (!existing) throw new Error(`Event ${eventId} not found`);

  const overriddenFields = addOverriddenFields(existing.overriddenFields, ["published"]);
  const now = new Date();

  await db
    .update(events)
    .set({
      published: true,
      sourceCancelledAt: null,
      sourceCancelledBySourceId: null,
      sourceCancellationEvidence: null,
      manualOverride: true,
      overriddenFields,
      updatedAt: now,
      lastChanged: now,
    })
    .where(eq(events.id, eventId));

  await writeChangeLog(
    eventId,
    "admin",
    "admin_override_source_cancellation",
    ["published", "sourceCancelledAt"],
    "Admin explicitly overrode an active trusted source cancellation",
  );
}

/**
 * Clears an incorrect/outdated "Rescheduled" status (rescheduled-status
 * correction, 2026-10-06). "Rescheduled" is displayed (StatusBadge/jsonld)
 * purely from `dateChanged`, a one-way flag sync sets when an incoming
 * event's calendar day differs from what's currently stored
 * (src/lib/sync.ts::buildSyncPatch) — sync itself never resets it, and
 * until now nothing else could either.
 *
 * Deliberately NOT routed through applyAdminEventEdit/EDITABLE_EVENT_FIELDS:
 * that path would add "dateChanged" to `overriddenFields`, which would
 * PERMANENTLY block sync from ever setting it again — even for a genuine
 * future reschedule. That is explicitly not the desired behavior here. This
 * function only resets the two change-detection flags themselves and never
 * touches `overriddenFields`/`manualOverride`, so the very next sync's own
 * comparison (current stored startDatetime vs incoming) is what decides
 * whether "Rescheduled" should reappear — exactly the same comparison that
 * would run if this event had never been flagged at all. A sync that finds
 * no actual date difference proposes no `dateChanged` patch (buildSyncPatch
 * only ever includes the key when it computes true), so clearing this does
 * not get immediately re-asserted by routine sync; a sync that finds a
 * genuine new date difference still sets it, because nothing protects this
 * field from that write.
 *
 * Idempotent no-op when neither flag is currently set — clicking this on an
 * already-correct event does nothing rather than writing a redundant row/
 * change-log entry. Never touches `postponed` or any other field.
 */
export async function adminClearRescheduledStatus(eventId: string) {
  const [existing] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
  if (!existing) throw new Error(`Event ${eventId} not found`);
  if (!existing.dateChanged && !existing.timeChanged) return;

  const now = new Date();
  await db
    .update(events)
    .set({
      dateChanged: false,
      timeChanged: false,
      updatedAt: now,
      lastChanged: now,
    })
    .where(eq(events.id, eventId));

  await writeChangeLog(
    eventId,
    "admin",
    "admin_clear_rescheduled_status",
    ["dateChanged", "timeChanged"],
    "Admin cleared an incorrect/outdated Rescheduled status — not recorded as a manual override, so a genuine future date change can still set it again",
  );
}

/**
 * Reverses an unintended manualOverride side effect: clears manualOverride
 * and removes the given field names from overriddenFields, touching nothing
 * else on the row. For correcting a write that went through
 * applyAdminEventEdit/setEventPublished (which always sets manualOverride)
 * when the actual intent was a sync/system-driven correction, not a
 * deliberate editorial decision — e.g. a one-off lifecycle cleanup script
 * that reused setEventPublished for convenience and thereby mis-flagged a
 * stale row as admin-protected. Never touches any other event, never
 * touches provenance (source_event_links).
 */
export async function clearManualOverride(eventId: string, fieldsToUnprotect: string[]) {
  const [existing] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
  if (!existing) throw new Error(`Event ${eventId} not found`);

  // Unlocking either genre field unlocks the whole classification (one lock).
  const unprotect = expandGenreLockGroup(fieldsToUnprotect);
  const overriddenFields = existing.overriddenFields.filter((f) => !unprotect.includes(f));

  await db
    .update(events)
    .set({
      manualOverride: false,
      overriddenFields,
      updatedAt: new Date(),
      lastChanged: new Date(),
    })
    .where(eq(events.id, eventId));

  await writeChangeLog(
    eventId,
    "admin",
    "update",
    ["manualOverride", "overriddenFields"],
    "Corrected unintended manualOverride side effect from a prior write",
  );
}

/**
 * Applies an automated sync's proposed patch, but only to fields the admin
 * hasn't manually corrected — the enforcement point for manual-override
 * protection during real ingestion (task 5/6). A start change blocked by a
 * lock also holds back the status flags derived from it (see
 * stripLockedSyncFields), so the stored status is kept as it was.
 */
export async function applySourceSyncPatch(
  eventId: string,
  sourceId: string,
  proposedPatch: Record<string, unknown>,
) {
  const [existing] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
  if (!existing) throw new Error(`Event ${eventId} not found`);

  const { safePatch, heldBack } = stripLockedSyncFields(proposedPatch, existing.overriddenFields);
  // HvadErPå ban (src/lib/officialUrlPolicy.ts): a stored hvaderpaa.dk
  // Official Event URL is replaced/cleared even under an admin override —
  // the override protects an editorial choice, and this value never is one.
  if ("officialEventUrl" in proposedPatch && isHvaderpaaUrl(existing.officialEventUrl)) {
    (safePatch as Record<string, unknown>).officialEventUrl = allowedOfficialEventUrl(proposedPatch.officialEventUrl as string | null);
  }
  const skippedFields = Object.keys(proposedPatch).filter((k) => !(k in safePatch));
  const lockedFields = skippedFields.filter((k) => !heldBack.includes(k));

  if (Object.keys(safePatch).length > 0) {
    await db
      .update(events)
      .set({ ...safePatch, updatedAt: new Date(), lastChanged: new Date(), lastSourceCheck: new Date() })
      .where(eq(events.id, eventId));
  } else {
    await db.update(events).set({ lastSourceCheck: new Date() }).where(eq(events.id, eventId));
  }

  await writeChangeLog(
    eventId,
    sourceId,
    "sync",
    Object.keys(safePatch),
    skippedFields.length > 0
      ? `skipped manually-overridden fields: ${lockedFields.join(", ")}` +
          (heldBack.length > 0 ? `; held back with the blocked start: ${heldBack.join(", ")}` : "")
      : undefined,
  );

  return { applied: Object.keys(safePatch), skipped: skippedFields, heldBack };
}

/**
 * Keeps a source's withheld (not publicly shown) description for admin and
 * the editorial audit — see src/lib/withheldDescriptions.ts. Writes only to
 * event_change_log, never to the event row.
 */
export async function recordWithheldDescription(
  eventId: string,
  sourceId: string,
  withheld: string,
  storedDescription: string | null,
): Promise<boolean> {
  if (!shouldRecordWithheldDescription(withheld, storedDescription, null)) return false;
  const [last] = await db
    .select({ note: eventChangeLog.note })
    .from(eventChangeLog)
    .where(and(eq(eventChangeLog.eventId, eventId), eq(eventChangeLog.changeType, WITHHELD_DESCRIPTION_CHANGE_TYPE)))
    .orderBy(desc(eventChangeLog.createdAt))
    .limit(1);
  if (!shouldRecordWithheldDescription(withheld, storedDescription, last?.note ?? null)) return false;
  await writeChangeLog(eventId, sourceId, WITHHELD_DESCRIPTION_CHANGE_TYPE, [], withheld);
  return true;
}

interface NewEventInput {
  id: string;
  title: string;
  slug: string;
  description: string | null;
  artists: string[];
  startDatetime: Date;
  endDatetime: Date | null;
  venueId: string;
  /** Which room/stage of venueId this event is at (generalized sub-venue model, 2026-09-06). Null when not applicable/unknown. */
  subVenue: string | null;
  primaryGenre: GenreSlug;
  subgenres: GenreSlug[];
  genreConfidence: ConfidenceLevel;
  officialEventUrl: string | null;
  ticketUrl: string | null;
  facebookUrl: string | null;
  residentAdvisorUrl: string | null;
  imageUrl: string | null;
  priceFrom: number | null;
  currency: "DKK" | null;
  /**
   * Explicit sold-out/cancelled state at creation time (event
   * lifecycle/status handling, 2026-08-28) — callers pass the source's own
   * hint (raw.soldOutHint/cancelledHint) when creating from a sync
   * candidate, defaulting to false via `?? false` at the call site when the
   * source gives no signal. Almost always false for a brand-new event.
   */
  soldOut: boolean;
  cancelled: boolean;
  published: boolean;
  confidence: ConfidenceLevel;
  canonicalSourceId: string | null;
  /**
   * Provenance URL for source_event_links (admin + public link integrity,
   * 2026-09-08) — the source's OWN discovery-page URL, decoupled from
   * `officialEventUrl` above. Before this, `createEvent`'s provenance write
   * always reused `officialEventUrl` itself, which was safe only because
   * every caller happened to set officialEventUrl to the source's own URL
   * (publishDiscoveryItem's old unconditional `item.sourceUrl`). Now that
   * publishDiscoveryItem can set officialEventUrl to a DIFFERENT,
   * admin-entered URL, provenance must keep recording what the source
   * actually served, never a human's own edit — see Section 7 of the
   * KultuNaut link-integrity audit. Falls back to officialEventUrl when
   * omitted, preserving every other existing caller's behavior exactly.
   */
  provenanceUrl?: string | null;
  /**
   * Seeds the new event's own overriddenFields (admin + public link
   * integrity, 2026-09-08) — lets a caller (publishDiscoveryItem) carry
   * forward which fields an admin already hand-corrected at the Discovery
   * Queue stage (e.g. a manually-entered officialEventUrl/ticketUrl) so a
   * later sync can never silently overwrite them, exactly like every other
   * post-publish admin edit already protects via applyAdminEventEdit.
   * Defaults to [] (createEvent's prior, unconditional behavior) when
   * omitted.
   */
  overriddenFields?: string[];
}

/** A fresh event id and its slug ("<title>-<id>"), shared by every admin create path. */
function newEventIdAndSlug(title: string): { eventId: string; slug: string } {
  const eventId = `e-${randomUUID().slice(0, 8)}`;
  return { eventId, slug: `${title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}-${eventId}` };
}

export async function createEvent(input: NewEventInput, createdBy: string, changeLogNote?: string) {
  const now = new Date();
  const { provenanceUrl, overriddenFields, ...eventFields } = input;
  await db.insert(events).values({
    ...eventFields,
    // HvadErPå ban (src/lib/officialUrlPolicy.ts) — last line of defense on
    // every create path.
    officialEventUrl: allowedOfficialEventUrl(input.officialEventUrl),
    // One genre truth on every create path (sync, Discovery Queue publish,
    // admin paste): subgenres is authoritative, primaryGenre mirrors
    // subgenres[0], and an event never starts without a genre tag.
    ...genreFieldsFromTags(input.subgenres.length > 0 ? input.subgenres : [input.primaryGenre]),
    timezone: "Europe/Copenhagen",
    otherSourceUrls: [],
    // postponed is never known at creation time — no source has evidence
    // for it, and a brand-new event can't already be "postponed" (that
    // requires a prior normal state); admin-only via applyAdminEventEdit.
    postponed: false,
    dateChanged: false,
    timeChanged: false,
    manualOverride: (overriddenFields?.length ?? 0) > 0,
    overriddenFields: overriddenFields ?? [],
    createdAt: now,
    updatedAt: now,
    lastSourceCheck: now,
    lastChanged: now,
  });
  const provenance = provenanceUrl ?? input.officialEventUrl;
  if (input.canonicalSourceId && provenance) {
    await recordSourceLink(input.id, input.canonicalSourceId, provenance, "official");
  }
  await writeChangeLog(input.id, createdBy, "create", Object.keys(eventFields), changeLogNote);

  // YouTube Artist Preview cache warm-up (Rule A V1, 2026-09-25) — every
  // newly-ingested/approved event's lineup, from every write path that
  // reaches createEvent (sync auto-publish and admin publishDiscoveryItem
  // alike), gets its artists' matches looked up once and cached, never on
  // page render. enrichArtistYoutubePreviews never throws (see its own doc
  // comment) — the .catch below is belt-and-suspenders only, so a
  // genuinely unexpected failure here can never fail event creation
  // itself, matching this same file's Discogs-enrichment call sites' own
  // "never blocks the write" discipline.
  //
  // Deferred via deferOrRun (2026-09-25 latency review; extracted into the
  // shared helper 2026-09-26) rather than awaited inline: `await`ing
  // enrichArtistYoutubePreviews here would make createEvent's own completion
  // synchronously depend on YouTube's response time (up to ~4 sequential API
  // calls per uncached artist — search.list + videos.list, doubled if the
  // "live" fallback query is needed — each with its own 8s timeout and up to
  // two 429 retries), even though errors from it were already swallowed.
  // "Errors don't propagate" and "the call doesn't delay completion" are NOT
  // the same guarantee — only after() gets the second one. See deferOrRun's
  // own doc comment for the full after()/non-request-caller reasoning.
  await deferOrRun(() =>
    enrichArtistYoutubePreviews(input.artists).catch((err) => {
      console.error(`[youtube-preview] cache warm-up failed for event ${input.id}: ${err instanceof Error ? err.message : String(err)}`);
    }),
  );
}

export async function recordSourceLink(
  eventId: string,
  sourceId: string,
  sourceUrl: string,
  role: "official" | "ticket" | "facebook" | "resident-advisor" | "other",
) {
  await db
    .insert(sourceEventLinks)
    .values({ eventId, sourceId, sourceUrl, role })
    .onConflictDoNothing();
}

/**
 * Updates the sourceUrl on an EXISTING source_event_links row in place —
 * unlike recordSourceLink (insert-only, onConflictDoNothing), for the rare
 * case where a source's own URL shape for an already-linked event legitimately
 * changes (e.g. Culture Box's one-time room-consolidation transition, which
 * moves an event's canonical link from a per-room #fragment URL to the new
 * per-night base URL so future syncs keep matching it via this table).
 */
export async function updateSourceLinkUrl(
  eventId: string,
  sourceId: string,
  role: "official" | "ticket" | "facebook" | "resident-advisor" | "other",
  newSourceUrl: string,
) {
  await db
    .update(sourceEventLinks)
    .set({ sourceUrl: newSourceUrl })
    .where(and(eq(sourceEventLinks.eventId, eventId), eq(sourceEventLinks.sourceId, sourceId), eq(sourceEventLinks.role, role)));
}

/**
 * Corrects a venue's address in place. Venues are seeded once from
 * src/lib/data/venues.ts at bootstrap and never re-synced from that fixture
 * automatically, so a code-level address correction there does not by
 * itself reach an already-seeded Production/Preview database — this is the
 * one-time write that actually does.
 */
export async function updateVenueAddress(venueId: string, newAddress: string) {
  const [existing] = await db.select().from(venues).where(eq(venues.id, venueId)).limit(1);
  if (!existing) throw new Error(`Venue ${venueId} not found`);
  await db.update(venues).set({ address: newAddress, updatedAt: new Date() }).where(eq(venues.id, venueId));
}

/**
 * Corrects a venue's postal code in place (venue coverage expansion
 * follow-up, 2026-08-29) — a narrow sibling to updateVenueAddress for the
 * case where an address correction changes the postal code too and the
 * two writes need to stay independently auditable. Never touches address,
 * name, or any other field.
 */
export async function updateVenuePostalCode(venueId: string, newPostalCode: string) {
  const [existing] = await db.select().from(venues).where(eq(venues.id, venueId)).limit(1);
  if (!existing) throw new Error(`Venue ${venueId} not found`);
  await db.update(venues).set({ postalCode: newPostalCode, updatedAt: new Date() }).where(eq(venues.id, venueId));
}

/**
 * Replaces a venue's full aliases array (VEGA venue model cleanup,
 * 2026-09-06) — a narrow sibling to updateVenueAddress/updateVenuePostalCode
 * for the same reason: venues.ts changes never reach an already-seeded
 * Production database on their own. Replaces the whole array rather than
 * add/remove-one, matching how the array is always specified in venues.ts.
 * Never touches name/address/identity fields.
 */
export async function updateVenueAliases(venueId: string, newAliases: string[]) {
  const [existing] = await db.select().from(venues).where(eq(venues.id, venueId)).limit(1);
  if (!existing) throw new Error(`Venue ${venueId} not found`);
  await db.update(venues).set({ aliases: newAliases, updatedAt: new Date() }).where(eq(venues.id, venueId));
}

/**
 * Replaces a venue's full rooms array (generalized sub-venue model,
 * 2026-09-06) — a narrow sibling to updateVenueAliases for the same reason:
 * venues.ts changes never reach an already-seeded Production database on
 * their own. Replaces the whole array rather than add/remove-one, matching
 * how the array is always specified in venues.ts. Never touches
 * name/address/identity/aliases fields.
 */
export async function updateVenueRooms(venueId: string, newRooms: { name: string; aliases?: string[] }[]) {
  const [existing] = await db.select().from(venues).where(eq(venues.id, venueId)).limit(1);
  if (!existing) throw new Error(`Venue ${venueId} not found`);
  await db.update(venues).set({ rooms: newRooms, updatedAt: new Date() }).where(eq(venues.id, venueId));
}

/**
 * Sets a venue's editorial copy fields (venue coverage expansion, 2026-08-29)
 * — used when a venue is promoted to curated `/venues` and needs the
 * factual description/shortDescription/venueProfile the guide's own
 * fallback chain (venue.shortDescription ?? venue.description,
 * venue.venueProfile ?? venue.description) expects, matching the tone of
 * every other curated entry. Never touches address/name/identity fields —
 * that stays updateVenueAddress's job.
 */
export async function updateVenueProfile(
  venueId: string,
  patch: { description?: string; shortDescription?: string | null; venueProfile?: string | null },
) {
  const [existing] = await db.select().from(venues).where(eq(venues.id, venueId)).limit(1);
  if (!existing) throw new Error(`Venue ${venueId} not found`);
  await db.update(venues).set({ ...patch, updatedAt: new Date() }).where(eq(venues.id, venueId));
}

/**
 * Human-gated venue creation (source onboarding follow-up: closing the
 * runtime venue-creation gap — see DiscoveryQueue.tsx's "Create new venue"
 * action). All the actual decision logic — duplicate prevention via the same
 * conservative resolveVenue() normalization, and the Byhaven/Black Box/Red
 * Box sub-venue guard — lives in the pure, unit-tested planVenueCreation();
 * this is only the DB-touching wrapper around it. Never adds the new venue
 * to CURATED_VENUE_SLUGS or /venues — that stays a separate, explicit
 * editorial decision, unaffected by this write.
 */
export class VenueNeedsConfirmationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VenueNeedsConfirmationError";
  }
}

export async function createVenue(
  input: NewVenueInput,
  options: { confirmed?: boolean } = {},
): Promise<{ created: boolean; venue: Venue }> {
  const existingRows = await db.select().from(venues);
  const existing = existingRows.map(venueRowToRecord);
  const plan = planVenueCreation(input, existing, options);

  if (plan.kind === "existing") return { created: false, venue: plan.venue };
  if (plan.kind === "needs-confirmation") throw new VenueNeedsConfirmationError(plan.reason);

  const now = new Date();
  try {
    await db.insert(venues).values({ ...plan.venue, createdAt: now, updatedAt: now });
  } catch (err) {
    // Postgres unique_violation (23505) on the slug/id — two different
    // source names that happened to normalize to the same slug. Never
    // silently overwrite; surface it as a clear, actionable error instead of
    // a raw driver exception.
    const cause = err instanceof Error ? err.cause : undefined;
    const code = (cause as { code?: string } | undefined)?.code ?? (err as { code?: string } | undefined)?.code;
    if (code === "23505") {
      throw new Error(`A venue with a conflicting identity already exists (slug "${plan.venue.slug}"). Use a more specific name.`);
    }
    throw err;
  }
  return { created: true, venue: plan.venue };
}

// ---- Discovery queue actions ----

export async function publishDiscoveryItem(queueId: string, resolvedVenueId: string) {
  const [item] = await db.select().from(discoveryQueue).where(eq(discoveryQueue.id, queueId)).limit(1);
  if (!item) throw new Error(`Discovery item ${queueId} not found`);
  if (item.status !== "pending") throw new Error(`Discovery item ${queueId} already ${item.status}`);
  if (!item.probableStart) throw new Error("Cannot publish without a resolved date/time");
  // Ended-event write-path integrity (2026-09-20) — belt-and-suspenders at
  // the actual events-table write boundary, in case a bad probableEnd ever
  // reaches discovery_queue through some path other than the edit route
  // above (e.g. a future one). Never reachable today via the admin edit UI,
  // which already rejects this at updateDiscoveryItem.
  if (!isEndAfterStart(item.probableStart, item.probableEnd)) {
    throw new Error(END_BEFORE_START_ERROR);
  }

  // Admin unpublish safety (2026-09-06): publishing this item would create
  // a BRAND NEW event row — if it's a suspected duplicate of an event an
  // admin already deliberately took down, that new row would make the
  // same real-world event publicly visible again, defeating the whole
  // point of the override (see adminUnpublishEvent's own doc comment).
  // Refuses outright rather than silently publishing; the admin's actual
  // options are to Merge this item into the existing event, or to use
  // "Publish Again" on that event if they've genuinely changed their mind.
  if (item.suspectedDuplicateOfEventId) {
    const [suspectedDuplicate] = await db.select().from(events).where(eq(events.id, item.suspectedDuplicateOfEventId)).limit(1);
    if (suspectedDuplicate?.adminUnpublishReason) {
      throw new Error(
        `Cannot publish: this looks like a duplicate of an admin-unpublished event ("${suspectedDuplicate.title}", reason: ${suspectedDuplicate.adminUnpublishReason}). Merge this item into it instead, or use "Publish Again" on that event if it should come back.`,
      );
    }
  }

  const { eventId, slug } = newEventIdAndSlug(item.probableTitle);

  await createEvent(
    {
      id: eventId,
      title: item.probableTitle,
      slug,
      // Unified event create/edit model (2026-09-08): DQ previously had no
      // description column at all, so this was always hardcoded null
      // regardless of what an admin (or Analyze's OG-description
      // extraction) actually found. Carried straight through when set.
      description: item.description,
      artists: item.detectedLineup,
      startDatetime: item.probableStart,
      endDatetime: item.probableEnd,
      venueId: resolvedVenueId,
      // Carried straight from the Discovery Queue row (generalized sub-venue
      // model, 2026-09-06) — same pattern as every other probable* -> event
      // field here.
      subVenue: item.probableSubVenue,
      primaryGenre: (item.predictedGenre as GenreSlug) ?? "electronic-other",
      // Must stay in lockstep with primaryGenre's own fallback — see the
      // matching comment in db/sync.ts's auto-publish branch. Discovery
      // two-genre support (2026-10-06): carries an admin-selected
      // predictedSecondaryGenre through, preserving primary-then-secondary
      // ordering, same as EventManager's own primary/secondary save
      // convention — never duplicated (predictedSecondaryGenre can't equal
      // predictedGenre; the admin editor's secondary select already
      // excludes whatever the primary select shows, same guard as the
      // published-event editor).
      subgenres: item.predictedGenre
        ? item.predictedSecondaryGenre && item.predictedSecondaryGenre !== item.predictedGenre
          ? [item.predictedGenre as GenreSlug, item.predictedSecondaryGenre as GenreSlug]
          : [item.predictedGenre as GenreSlug]
        : ["electronic-other"],
      genreConfidence: item.genreConfidence as ConfidenceLevel,
      // Admin + public link integrity (2026-09-08): an admin-entered
      // probableOfficialEventUrl (added at the DQ review stage — see
      // src/db/schema.ts's column comment) is a deliberate editorial
      // decision and always wins; falling back to this row's own sourceUrl
      // (the discovery page itself) preserves every existing publish's
      // exact prior behavior when the admin never touched this field.
      // HvadErPå ban (src/lib/officialUrlPolicy.ts): neither fallback may
      // ever be a hvaderpaa.dk URL — the row's sourceUrl for a HvadErPå
      // candidate is the aggregator page, so it publishes with no Official
      // Event URL rather than that page.
      officialEventUrl: allowedOfficialEventUrl(item.probableOfficialEventUrl) ?? allowedOfficialEventUrl(item.sourceUrl),
      ticketUrl: item.probableTicketUrl,
      // Facebook decision (unified event create/edit model, 2026-09-08):
      // Facebook is no longer a distinct public link role (see
      // src/lib/links.ts's getExternalLinks) — a Facebook event URL is
      // already carried as officialEventUrl above (either admin-entered via
      // probableOfficialEventUrl, or this row's own sourceUrl when the
      // source itself is a Facebook event page). Setting facebookUrl here
      // too would only ever duplicate officialEventUrl, never add real
      // information; the column itself stays (legacy published events may
      // still carry a genuinely distinct value, editable in EventManager).
      facebookUrl: null,
      // Admin-entered Resident Advisor URL for an unpublished candidate
      // (unified event create/edit model, 2026-09-08) — same
      // admin-wins-over-source-heuristic pattern as officialEventUrl above;
      // the sourceUrl-is-an-RA-URL fallback (hostname check via
      // isResidentAdvisorUrl, never a substring) preserves every existing
      // RA-sourced publish's exact prior behavior when the admin never
      // touched this field.
      // A deliberately edited or cleared RA link (probableResidentAdvisorUrl
      // in overriddenFields) is carried exactly as the admin left it: a
      // cleared value must not be restored from an RA-page sourceUrl
      // (RA link integrity, 2026-10-17).
      residentAdvisorUrl: item.overriddenFields?.includes("probableResidentAdvisorUrl")
        ? item.probableResidentAdvisorUrl
        : (item.probableResidentAdvisorUrl ?? (isResidentAdvisorUrl(item.sourceUrl) ? item.sourceUrl : null)),
      imageUrl: null,
      // Explicit FREE flag (never inferred from ticketUrl's absence) — same
      // canonical priceFrom=0 representation as EventManager's own Free
      // checkbox (src/lib/links.ts). Unset means "not marked free" (unknown
      // price), never a guessed default.
      priceFrom: item.probableFree ? 0 : null,
      currency: item.probableFree ? "DKK" : null,
      // SOLD OUT can be set on the candidate itself (probableSoldOut,
      // 2026-11-17 — e.g. when the admin creates the event via Analyze).
      // Cancelled is still never carried from the queue (a DQ candidate has
      // its own holdReason concept for that) — always false at publish time.
      soldOut: item.probableSoldOut ?? false,
      cancelled: false,
      published: true,
      confidence: item.overallConfidence as ConfidenceLevel,
      // Provenance is persisted immediately here (via createEvent's own
      // recordSourceLink call, triggered whenever canonicalSourceId +
      // officialEventUrl are both set) rather than left for a later sync to
      // reconstruct via fuzzy matching. Deliberately item.sourceUrl (the
      // source's own page), NOT the officialEventUrl field above — those two
      // can now differ (see provenanceUrl's own doc comment on NewEventInput).
      canonicalSourceId: item.sourceId,
      provenanceUrl: item.sourceUrl,
      // DQ-stage manual edits (officialEventUrl/ticketUrl) must stay
      // protected from a later sync the same way any post-publish admin
      // edit already is (src/lib/override.ts) — otherwise the very field an
      // admin just deliberately set at review time could be silently
      // reverted by the next sync run. Extended (unified event create/edit
      // model, 2026-09-08) to every DQ field with a direct canonical-event
      // equivalent, not just the URL pair — title/description/date/venue/
      // lineup edits made pre-publish must survive exactly like a
      // post-publish admin edit already does.
      overriddenFields: [
        ...(item.overriddenFields?.includes("probableOfficialEventUrl") ? ["officialEventUrl"] : []),
        ...(item.overriddenFields?.includes("probableTicketUrl") ? ["ticketUrl"] : []),
        ...(item.overriddenFields?.includes("probableResidentAdvisorUrl") ? ["residentAdvisorUrl"] : []),
        ...(item.overriddenFields?.includes("description") ? ["description"] : []),
        ...(item.overriddenFields?.includes("probableTitle") ? ["title"] : []),
        ...(item.overriddenFields?.includes("probableStart") ? ["startDatetime"] : []),
        ...(item.overriddenFields?.includes("probableEnd") ? ["endDatetime"] : []),
        ...(item.overriddenFields?.includes("probableVenueName") ? ["venueId"] : []),
        ...(item.overriddenFields?.includes("probableSubVenue") ? ["subVenue"] : []),
        ...(item.overriddenFields?.includes("detectedLineup") ? ["artists"] : []),
        ...(item.overriddenFields?.includes("probableSoldOut") ? ["soldOut"] : []),
        ...(item.overriddenFields?.includes("predictedGenre") || item.overriddenFields?.includes("predictedSecondaryGenre")
          ? ["primaryGenre", "subgenres"]
          : []),
      ],
    },
    "admin",
  );

  await db
    .update(discoveryQueue)
    .set({ status: "published", resolvedAt: new Date() })
    .where(eq(discoveryQueue.id, queueId));

  return eventId;
}

export interface RecurringCopiesResult {
  /** Ids of the new events, in date order. */
  created: string[];
  /** Repeats not created because an event already looks like it on that night. */
  skipped: { startDatetime: string; existingEventId: string }[];
}

/**
 * Recurring events (2026-12-10): creates a copy of an existing event every
 * week, month or year up to `until` (see src/lib/recurrence.ts for the
 * dates). Each copy is an ordinary, independent, published event: editing,
 * unpublishing or cancelling one never touches the others.
 *
 * A copy takes the original's title, description, lineup, genres, venue,
 * room, image and price. It is not tied to the original's source
 * (canonicalSourceId null, no source link), so no source sync can rewrite or
 * unpublish it on the strength of the original's source page. Links are
 * copied only when the admin asks for it (`copyLinks`): ticket, RA and most
 * official event pages are for one date, so by default a copy starts without
 * them. Sold out / cancelled / postponed are never copied.
 *
 * A repeat on a night where the venue already has an event that the normal
 * duplicate check (assessDuplicate) calls a high or medium match — published
 * or not, so a night an admin took down is not brought back — is skipped and
 * reported instead of created.
 */
export async function createRecurringEventCopies(
  eventId: string,
  options: { frequency: RecurrenceFrequency; until: string; copyLinks: boolean },
): Promise<RecurringCopiesResult> {
  const [original] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
  if (!original) throw new Error(`Event ${eventId} not found`);

  const occurrences = planRecurrence({
    startDatetime: original.startDatetime,
    endDatetime: original.endDatetime,
    frequency: options.frequency,
    until: options.until,
  });

  const sameVenueEvents = await db.select().from(events).where(eq(events.venueId, original.venueId));
  const links = options.copyLinks
    ? {
        officialEventUrl: original.officialEventUrl,
        ticketUrl: original.ticketUrl,
        facebookUrl: original.facebookUrl,
        residentAdvisorUrl: original.residentAdvisorUrl,
      }
    : { officialEventUrl: null, ticketUrl: null, facebookUrl: null, residentAdvisorUrl: null };

  const result: RecurringCopiesResult = { created: [], skipped: [] };
  for (const occurrence of occurrences) {
    const startIso = occurrence.startDatetime.toISOString();
    const existing = sameVenueEvents.find(
      (row) =>
        row.id !== original.id &&
        ["high", "medium"].includes(
          assessDuplicate(
            {
              title: original.title,
              artists: original.artists,
              venueId: original.venueId,
              subVenue: original.subVenue,
              startDatetime: startIso,
              ...links,
            },
            {
              title: row.title,
              artists: row.artists,
              venueId: row.venueId,
              subVenue: row.subVenue,
              startDatetime: row.startDatetime.toISOString(),
              officialEventUrl: row.officialEventUrl,
              ticketUrl: row.ticketUrl,
              residentAdvisorUrl: row.residentAdvisorUrl,
            },
          ).confidence,
        ),
    );
    if (existing) {
      result.skipped.push({ startDatetime: startIso, existingEventId: existing.id });
      continue;
    }

    const { eventId: copyId, slug } = newEventIdAndSlug(original.title);
    await createEvent(
      {
        id: copyId,
        title: original.title,
        slug,
        description: original.description,
        artists: original.artists,
        startDatetime: occurrence.startDatetime,
        endDatetime: occurrence.endDatetime,
        venueId: original.venueId,
        subVenue: original.subVenue,
        primaryGenre: original.primaryGenre as GenreSlug,
        subgenres: original.subgenres as GenreSlug[],
        genreConfidence: original.genreConfidence as ConfidenceLevel,
        ...links,
        imageUrl: original.imageUrl,
        priceFrom: original.priceFrom,
        currency: original.currency as "DKK" | null,
        soldOut: false,
        cancelled: false,
        published: true,
        confidence: original.confidence as ConfidenceLevel,
        canonicalSourceId: null,
      },
      "admin",
      `${options.frequency} repeat of ${original.id}`,
    );
    result.created.push(copyId);
  }
  return result;
}

export async function ignoreDiscoveryItem(queueId: string) {
  await db
    .update(discoveryQueue)
    .set({ status: "ignored", resolvedAt: new Date() })
    .where(eq(discoveryQueue.id, queueId));
}

/** Merges a discovery item into an existing event, preserving provenance instead of discarding it. */
export async function mergeDiscoveryItem(queueId: string, targetEventId: string) {
  const [item] = await db.select().from(discoveryQueue).where(eq(discoveryQueue.id, queueId)).limit(1);
  if (!item) throw new Error(`Discovery item ${queueId} not found`);
  const [target] = await db.select().from(events).where(eq(events.id, targetEventId)).limit(1);
  if (!target) throw new Error(`Target event ${targetEventId} not found`);

  const otherSourceUrls = Array.from(new Set([...target.otherSourceUrls, item.sourceUrl]));
  await db
    .update(events)
    .set({ otherSourceUrls, updatedAt: new Date() })
    .where(eq(events.id, targetEventId));

  // Only record a source link when this discovery item actually came from a
  // registered source — recordSourceLink's sourceId is a NOT NULL FK into
  // `sources`, so a fabricated id here (as a previous version of this
  // function used) would throw on every merge of an admin-pasted item.
  if (item.sourceId) {
    await recordSourceLink(targetEventId, item.sourceId, item.sourceUrl, "other");
  }
  await writeChangeLog(targetEventId, "admin", "merge", ["otherSourceUrls"], `merged discovery item ${queueId}`);

  await db
    .update(discoveryQueue)
    .set({ status: "merged", resolvedAt: new Date(), suspectedDuplicateOfEventId: targetEventId })
    .where(eq(discoveryQueue.id, queueId));
}

export interface DiscoveryEditPatch {
  probableTitle?: string;
  probableStart?: Date | null;
  probableEnd?: Date | null;
  probableTicketUrl?: string | null;
  /** Admin-entered Official Event URL — see src/db/schema.ts's probableOfficialEventUrl column comment. */
  probableOfficialEventUrl?: string | null;
  /** Admin-entered Resident Advisor URL — see src/db/schema.ts's probableResidentAdvisorUrl column comment. */
  probableResidentAdvisorUrl?: string | null;
  /** Admin-entered/extracted description — see src/db/schema.ts's description column comment. */
  description?: string | null;
  probableFree?: boolean;
  /** See src/db/schema.ts's probableSoldOut column comment. */
  probableSoldOut?: boolean;
  probableVenueName?: string | null;
  probableSubVenue?: string | null;
  detectedLineup?: string[];
  predictedGenre?: GenreSlug | null;
  /** Optional admin-selected second genre (Discovery two-genre support, 2026-10-06) — see src/db/schema.ts's column comment. Flows through this same generic patch/overriddenFields path as predictedGenre; updateDiscoveryItem itself needs no other change. */
  predictedSecondaryGenre?: GenreSlug | null;
}

/**
 * Lets an admin fill in fields a generic extraction couldn't determine (date,
 * venue, lineup) before publishing. Touched fields are recorded in
 * overriddenFields (mirrors applyAdminEventEdit for events) so a later sync's
 * refreshed classification (buildDiscoveryQueueClassificationPatch) can never
 * silently revert a hand-correction — most importantly, an admin-set
 * predictedGenre.
 */
export async function updateDiscoveryItem(id: string, patch: DiscoveryEditPatch) {
  const [existing] = await db.select().from(discoveryQueue).where(eq(discoveryQueue.id, id)).limit(1);
  if (!existing) throw new Error(`Discovery item ${id} not found`);
  if (existing.status !== "pending") throw new Error(`Discovery item ${id} already ${existing.status}`);

  // Ended-event write-path integrity (2026-09-20) — same rule and same
  // "only when this patch touches start/end" scoping as applyAdminEventEdit.
  // Same changed/cleared/unchanged split as applyAdminEventEdit: the DQ
  // editor posts every field, but only the ones the admin actually changed
  // or cleared become overrides — and publishDiscoveryItem carries exactly
  // these onto the published event's overriddenFields.
  const { effectivePatch, touchedFields } = partitionAdminPatch(existing, patch);

  if ("probableStart" in effectivePatch || "probableEnd" in effectivePatch) {
    const effectiveStart = "probableStart" in effectivePatch ? effectivePatch.probableStart : existing.probableStart;
    const effectiveEnd = "probableEnd" in effectivePatch ? effectivePatch.probableEnd : existing.probableEnd;
    if (effectiveStart && !isEndAfterStart(effectiveStart, effectiveEnd)) {
      throw new Error(END_BEFORE_START_ERROR);
    }
  }

  // Same genre rules as a published-event edit (applyAdminEventEdit),
  // checked only when this save changes a genre field.
  if ("predictedGenre" in effectivePatch || "predictedSecondaryGenre" in effectivePatch) {
    const nextPrimary = "predictedGenre" in effectivePatch ? effectivePatch.predictedGenre : existing.predictedGenre;
    const nextSecondary = "predictedSecondaryGenre" in effectivePatch ? effectivePatch.predictedSecondaryGenre : existing.predictedSecondaryGenre;
    const nextTags = [nextPrimary, nextSecondary].filter((g): g is string => Boolean(g));
    const currentTags = [existing.predictedGenre, existing.predictedSecondaryGenre].filter((g): g is string => Boolean(g));
    if (!nextPrimary && nextSecondary) throw new Error("Choose a primary genre before a secondary genre.");
    const error = genreEditError(nextTags, currentTags);
    if (error) throw new Error(error);
  }

  const missingFields = existing.missingFields.filter((f) => {
    if (f.startsWith("date") && patch.probableStart) return false;
    if (f.startsWith("venue") && patch.probableVenueName) return false;
    if (f.startsWith("title") && patch.probableTitle) return false;
    return true;
  });

  const overriddenFields = addOverriddenFields(existing.overriddenFields, touchedFields);

  await db
    .update(discoveryQueue)
    .set({ ...effectivePatch, missingFields, overriddenFields })
    .where(eq(discoveryQueue.id, id));

  // YouTube Artist Preview Discovery-stage enrichment (2026-09-26 rollout;
  // narrowed 2026-09-26 performance review) — see triggerDiscoveryEnrichment's
  // own doc comment. Classifies the ROW AS IT NOW STANDS (existing state
  // merged with this patch), so an admin edit that resolves a venue or
  // adds/corrects the lineup is covered the same as a sync-driven change.
  // Only bothers when the patch actually touches something that could
  // change either the lineup to enrich (detectedLineup) or the computed
  // category (predictedGenre/probableStart/probableEnd feed classification
  // directly; probableTitle feeds it indirectly via the positive-review-
  // signal text scan — see classifyAdminQueueRow/hasStrongPositiveReviewSignal
  // in src/lib/adminQueue.ts) — an edit that only touches e.g. ticketUrl,
  // description, or venue name never needs a re-check here. Deferred via
  // deferOrRun so this never adds latency to the admin edit request.
  const ENRICHMENT_RELEVANT_EDIT_KEYS = ["detectedLineup", "predictedGenre", "probableStart", "probableEnd", "probableTitle"] as const;
  const editMayAffectEnrichment = ENRICHMENT_RELEVANT_EDIT_KEYS.some((key) => key in effectivePatch);
  if (editMayAffectEnrichment) {
    await deferOrRun(() =>
      triggerDiscoveryEnrichment({
        id: existing.id,
        overallConfidence: existing.overallConfidence as ConfidenceLevel,
        holdReason: existing.holdReason as HoldReason,
        venueResolvedDecision: existing.venueResolvedDecision as PublishDecision | null,
        missingFields,
        probableStart: "probableStart" in patch ? (patch.probableStart ?? null) : existing.probableStart,
        probableEnd: "probableEnd" in patch ? (patch.probableEnd ?? null) : existing.probableEnd,
        lastSeenAt: existing.lastSeenAt,
        sourceId: existing.sourceId,
        probableTitle: patch.probableTitle ?? existing.probableTitle,
        detectedLineup: patch.detectedLineup ?? existing.detectedLineup,
        predictedGenre: "predictedGenre" in patch ? (patch.predictedGenre ?? null) : (existing.predictedGenre as GenreSlug | null),
      }).catch((err) => {
        console.error(`[youtube-preview] discovery enrichment trigger failed for ${existing.id}: ${err instanceof Error ? err.message : String(err)}`);
      }),
    );
  }
}

/**
 * Applies a later sync's refreshed genre classification
 * (buildDiscoveryQueueClassificationPatch) to an existing pending
 * discovery_queue row — never creates a row, never touches status or any
 * identity field. Also carries the same function's narrow, one-directional
 * venue-resolution/duplicate-suspicion self-healing (stale discovery-queue
 * audit, 2026-08-25): missingFields can only ever shrink (never gains a new
 * entry) and suspectedDuplicateOfEventId can only ever move from null to a
 * real id (never overwritten or cleared) — see buildDiscoveryQueueClassificationPatch's
 * own doc comment for the full safety reasoning. The status='pending' guard
 * is belt-and-suspenders against an admin resolving the item (publish/ignore/
 * merge) between this sync's read and this write; a no-op patch is skipped
 * entirely rather than issuing an empty UPDATE.
 */
export async function applyDiscoveryClassificationUpdate(
  queueId: string,
  patch: {
    /** May be explicitly null (generalized discovery-queue genre self-heal,
     *  2026-09-06) to clear a stale predictedGenre once a fresh
     *  classification authoritatively finds none — see
     *  src/lib/sync.ts::buildDiscoveryQueueClassificationPatch. Omitting the
     *  key entirely (undefined) still means "don't touch it", exactly as
     *  before; only an explicit `null` clears the column. */
    predictedGenre?: GenreSlug | null;
    genreConfidence?: ConfidenceLevel;
    overallConfidence?: ConfidenceLevel;
    missingFields?: string[];
    suspectedDuplicateOfEventId?: string;
    /**
     * Which room the raw venue text resolved to (generalized sub-venue
     * model, 2026-09-06) — may be explicitly null to clear a stale room once
     * a fresh, successful venue resolution says there isn't one. Omitting
     * the key entirely still means "don't touch it" — see
     * src/lib/sync.ts::buildDiscoveryQueueClassificationPatch's own guard
     * (only ever included when this run's venue resolution actually
     * succeeded, so a transient resolution miss never erases a
     * previously-known room).
     */
    probableSubVenue?: string | null;
    /** Source-freshness bump (unknown-venue visibility work package,
     *  2026-08-31) — see discoveryQueue.lastSeenAt's own doc comment.
     *  Always passed by src/db/sync.ts whenever this row's own candidate was
     *  matched again in this sync's fetch, independent of whether anything
     *  else in the patch changed. */
    lastSeenAt?: Date;
    /**
     * Venue-block visibility precision fix (follow-up to 2026-08-31's
     * freshness work) — see discoveryQueue.venueResolvedDecision's own doc
     * comment. Recomputed alongside genre on every sync so it can move in
     * either direction (unlike missingFields' one-directional self-heal),
     * including back to null once venue resolution stops being applicable.
     */
    venueResolvedDecision?: PublishDecision | null;
    venueResolvedHoldReason?: HoldReason;
    /** See discoveryQueue.holdReason's own doc comment. */
    holdReason?: HoldReason;
    /**
     * KultuNaut link-role integrity self-heal (2026-09-08) — may be
     * explicitly null to clear a stale same-host ticket URL a pre-fix
     * adapter run wrote; omitting the key entirely still means "don't
     * touch it". See src/lib/sync.ts::buildDiscoveryQueueClassificationPatch's
     * own doc comment for the exact bug this reverses.
     */
    probableTicketUrl?: string | null;
    /**
     * OFFICIAL-EVENT-URL ENRICHMENT (Pylonen DQ identity stabilization,
     * 2026-09-13) — set-only (never null) once a fresh adapter parse finds a
     * genuine officialEventUrl for a row whose own identity doesn't move
     * when that URL appears (RawCandidateEvent.stableSourceUrl); omitting
     * the key entirely still means "don't touch it". See
     * src/lib/sync.ts::buildDiscoveryQueueClassificationPatch's own doc
     * comment.
     */
    probableOfficialEventUrl?: string | null;
    /** RA-REFERENCE FILL (RA link integrity, 2026-10-17): set-only into an empty column; see buildDiscoveryQueueClassificationPatch. */
    probableResidentAdvisorUrl?: string | null;
    /** DESCRIPTION FILL (2026-10-23): set-only into an empty, admin-untouched column; see buildDiscoveryQueueClassificationPatch. */
    description?: string;
  },
) {
  if (Object.keys(patch).length === 0) return;
  await db
    .update(discoveryQueue)
    .set(patch)
    .where(and(eq(discoveryQueue.id, queueId), eq(discoveryQueue.status, "pending")));

  // YouTube Artist Preview Discovery-stage enrichment (2026-09-26 rollout;
  // narrowed 2026-09-26 performance review) — see
  // triggerDiscoveryEnrichment's own doc comment. This function runs on
  // EVERY sync cycle for every still-pending row the sync re-matched
  // (lastSeenAt is unconditional — see its own doc comment above), which for
  // a row that sits in NEEDS_REVIEW/VENUE_BLOCKED across many consecutive
  // syncs would otherwise re-run the full enrichment check (a `sources`
  // lookup plus a cache read per lineup artist) every single cycle even
  // though nothing that could change its category or its lineup ever
  // changed — this function's own patch type never includes detectedLineup
  // at all, so the lineup literally cannot change here. buildDiscoveryQueue
  // ClassificationPatch (src/lib/sync.ts) only ever includes a key when its
  // fresh value differs from what's already stored (confirmed by reading
  // that function: every field is set behind its own `!== existing.X`
  // check), so "does this patch touch any classification-relevant field" is
  // an exact, not approximate, proxy for "could this write actually change
  // which category the row lands in" — skipping the read-modify-classify
  // work entirely when it's absent costs nothing in missed transitions.
  const CLASSIFICATION_RELEVANT_PATCH_KEYS = ["holdReason", "venueResolvedDecision", "overallConfidence", "missingFields", "predictedGenre"] as const;
  const patchMayChangeCategory = CLASSIFICATION_RELEVANT_PATCH_KEYS.some((key) => key in patch);
  if (!patchMayChangeCategory) return;

  // This function never sees the row's full prior state (only a partial
  // classification patch), so the merged post-update row is re-read here
  // rather than assembled from pieces — one small extra SELECT, never
  // per-artist, and now only reached when the patch actually touched a
  // classification-relevant field. A miss (row no longer "pending" —
  // resolved by an admin between this sync's read and this write, the same
  // race the UPDATE's own guard defends against) is a silent no-op,
  // matching that guard's own behavior.
  const [updated] = await db.select().from(discoveryQueue).where(eq(discoveryQueue.id, queueId)).limit(1);
  if (!updated) return;
  await deferOrRun(() =>
    triggerDiscoveryEnrichment({
      id: updated.id,
      overallConfidence: updated.overallConfidence as ConfidenceLevel,
      holdReason: updated.holdReason as HoldReason,
      venueResolvedDecision: updated.venueResolvedDecision as PublishDecision | null,
      missingFields: updated.missingFields,
      probableStart: updated.probableStart,
      probableEnd: updated.probableEnd,
      lastSeenAt: updated.lastSeenAt,
      sourceId: updated.sourceId,
      probableTitle: updated.probableTitle,
      detectedLineup: updated.detectedLineup,
      predictedGenre: updated.predictedGenre as GenreSlug | null,
    }).catch((err) => {
      console.error(`[youtube-preview] discovery enrichment trigger failed for ${updated.id}: ${err instanceof Error ? err.message : String(err)}`);
    }),
  );
}

/**
 * Resolves a pending discovery_queue row as "published" without creating a
 * new event — used when a later sync's auto_publish decision creates the
 * event directly (src/db/sync.ts), for a candidate that already had a
 * pending row from an earlier, lower-confidence sync. Mirrors exactly the
 * status transition publishDiscoveryItem makes for an admin-initiated
 * publish (status "published", resolvedAt set); only the discoveryQueue
 * side of that transition happens here, since the event itself is already
 * created by the caller. The status='pending' guard mirrors
 * applyDiscoveryClassificationUpdate's — never resolves a row an admin
 * already acted on (published/ignored/merged) between this sync's read and
 * this write.
 */
export async function resolveDiscoveryItemAsPublished(queueId: string) {
  await db
    .update(discoveryQueue)
    .set({ status: "published", resolvedAt: new Date() })
    .where(and(eq(discoveryQueue.id, queueId), eq(discoveryQueue.status, "pending")));
}

export async function insertDiscoveryItem(item: {
  id: string;
  probableTitle: string;
  probableStart: Date | null;
  probableEnd?: Date | null;
  probableTicketUrl?: string | null;
  /** Admin/Analyze-entered Official Event URL at insert time — see src/db/schema.ts's probableOfficialEventUrl column comment. */
  probableOfficialEventUrl?: string | null;
  /** Admin/Analyze-entered Resident Advisor URL at insert time — see src/db/schema.ts's probableResidentAdvisorUrl column comment. */
  probableResidentAdvisorUrl?: string | null;
  /** Admin/Analyze-extracted description at insert time — see src/db/schema.ts's description column comment. */
  description?: string | null;
  probableFree?: boolean;
  /** See src/db/schema.ts's probableSoldOut column comment. */
  probableSoldOut?: boolean;
  probableVenueName: string | null;
  /** Which room the raw venue text resolved to (generalized sub-venue model, 2026-09-06). Null when not applicable/unknown. */
  probableSubVenue?: string | null;
  sourceName: string;
  sourceUrl: string;
  /** Registered source (e.g. "src-hangaren") this candidate came from, so
   *  publishing later can persist provenance immediately. Omit/null for
   *  candidates with no registered source (e.g. admin "Add event from URL"). */
  sourceId?: string | null;
  detectedLineup: string[];
  predictedGenre: GenreSlug | null;
  /** Conservative automatic secondary-genre suggestion (Discovery secondary-
   *  genre V1, 2026-10-08) — see src/lib/adapters/secondaryGenreSuggestion.ts.
   *  Insert-time only, same convention as `description` above: never set by
   *  any later resync of an already-pending row, so it can never overwrite
   *  an admin's own manual secondary-genre pick (or the lack of one). */
  predictedSecondaryGenre?: GenreSlug | null;
  genreConfidence: ConfidenceLevel;
  suspectedDuplicateOfEventId: string | null;
  missingFields: string[];
  overallConfidence: ConfidenceLevel;
  /** First-sighting timestamp (unknown-venue visibility work package,
   *  2026-08-31) — see discoveryQueue.lastSeenAt's own doc comment. Always
   *  "now" when src/db/sync.ts inserts a fresh sync candidate. Omitted (left
   *  NULL) by the admin "Add event from URL" tool — a manually-added item
   *  was never observed via a source sync, so it correctly never appears in
   *  source-freshness/venue-block reporting regardless (that reporting is
   *  scoped to rows with a real sourceId, which this kind of row also
   *  never has). */
  lastSeenAt?: Date;
  /** See discoveryQueue.venueResolvedDecision's own doc comment. */
  venueResolvedDecision?: PublishDecision | null;
  venueResolvedHoldReason?: HoldReason;
  /** See discoveryQueue.holdReason's own doc comment. */
  holdReason?: HoldReason;
}): Promise<DiscoveryQueueNotificationItem> {
  // HvadErPå ban (src/lib/officialUrlPolicy.ts) — never stored as the row's Official Event URL.
  await db.insert(discoveryQueue).values({
    ...item,
    ...(item.probableOfficialEventUrl !== undefined ? { probableOfficialEventUrl: allowedOfficialEventUrl(item.probableOfficialEventUrl) } : {}),
    status: "pending",
  });

  // YouTube Artist Preview Discovery-stage enrichment (2026-09-26 rollout)
  // — see triggerDiscoveryEnrichment's own doc comment. Every field it needs
  // is already right here in `item` (no re-read needed); deferred via
  // deferOrRun exactly like createEvent's own warm-up, so this never adds
  // latency to a sync's per-candidate insert loop.
  await deferOrRun(() =>
    triggerDiscoveryEnrichment({
      id: item.id,
      overallConfidence: item.overallConfidence,
      holdReason: item.holdReason ?? null,
      venueResolvedDecision: item.venueResolvedDecision ?? null,
      missingFields: item.missingFields,
      probableStart: item.probableStart,
      probableEnd: item.probableEnd ?? null,
      lastSeenAt: item.lastSeenAt ?? null,
      sourceId: item.sourceId ?? null,
      probableTitle: item.probableTitle,
      detectedLineup: item.detectedLineup,
      predictedGenre: item.predictedGenre,
    }).catch((err) => {
      console.error(`[youtube-preview] discovery enrichment trigger failed for ${item.id}: ${err instanceof Error ? err.message : String(err)}`);
    }),
  );

  // Deliberately does NOT send the notification itself: a per-candidate
  // sync loop must not serialize DB writes behind an external HTTP round-
  // trip (see notifyDiscoveryQueueInsertBatch in lib/discoveryNotification —
  // callers batch this echoed item and notify after all DB writes finish).
  // Echoing back exactly what was inserted, rather than making each caller
  // reconstruct the notification shape, keeps the two from drifting apart.
  return {
    id: item.id,
    probableTitle: item.probableTitle,
    probableStart: item.probableStart,
    probableVenueName: item.probableVenueName,
    sourceName: item.sourceName,
    sourceUrl: item.sourceUrl,
    predictedGenre: item.predictedGenre,
    genreConfidence: item.genreConfidence,
    overallConfidence: item.overallConfidence,
    missingFields: item.missingFields,
  };
}

/** Finds the strongest duplicate among currently published events, for merge suggestions. */
export async function findDuplicateEventId(
  candidate: {
    title: string;
    artists: string[];
    venueId: string | null;
    subVenue?: string | null;
    startDatetime: string;
    sourceId?: string | null;
    officialEventUrl?: string | null;
    ticketUrl?: string | null;
    residentAdvisorUrl?: string | null;
  },
): Promise<string | null> {
  const rows = await db.select().from(events).where(eq(events.published, true));
  let best: { id: string; confidence: string } | null = null;
  for (const row of rows) {
    const assessment = assessDuplicate(candidate, {
      title: row.title,
      artists: row.artists,
      venueId: row.venueId,
      subVenue: row.subVenue,
      startDatetime: row.startDatetime.toISOString(),
      sourceId: row.canonicalSourceId,
      officialEventUrl: row.officialEventUrl,
      ticketUrl: row.ticketUrl,
      residentAdvisorUrl: row.residentAdvisorUrl,
    });
    if (assessment.confidence === "none") continue;
    if (!best || rank(assessment.confidence) > rank(best.confidence)) {
      best = { id: row.id, confidence: assessment.confidence };
    }
  }
  return best?.id ?? null;
}

function rank(c: string): number {
  return { high: 3, medium: 2, low: 1, none: 0 }[c] ?? 0;
}

export async function touchSourceSyncStats(
  sourceId: string,
  outcome: {
    success: boolean;
    eventsFound?: number;
    eventsUpdated?: number;
    error?: string | null;
    /**
     * Whether this sync's fetch is known to have gathered its FULL
     * candidate set (unknown-venue visibility work package, 2026-08-31) —
     * see SourceAdapter.lastFetchWasComplete and sources.lastCompleteSyncAt's
     * own doc comments. Defaults to true (every adapter without partial-
     * fetch semantics is complete by construction whenever it succeeds at
     * all) — only ever passed false by src/db/sync.ts when the adapter
     * itself reports a partial result.
     */
    complete?: boolean;
    /**
     * The exact timestamp already stamped onto every discovery_queue row's
     * lastSeenAt during this same sync (src/db/sync.ts's `seenAt`, captured
     * once before the candidate loop runs). Bug fixed 2026-08-31: this used
     * to default to `now` computed HERE, after the entire per-candidate
     * write loop had finished — on a real Production sync that loop takes
     * tens of seconds, so lastCompleteSyncAt ended up strictly LATER than
     * the lastSeenAt just written for every candidate touched in that same
     * sync, and isDiscoveryRowCurrent (lastSeenAt >= lastCompleteSyncAt)
     * marked every one of them stale immediately — confirmed live via the
     * venue-blocks diagnostic returning an empty ACTIVE list right after a
     * real sync. Passing the same instant used for lastSeenAt guarantees
     * every row this sync touched satisfies `>=` (equality), while rows
     * NOT touched (still holding an older or null lastSeenAt) correctly
     * stay behind it. Falls back to `now` only for a failed/partial-only
     * call path that never reaches the lastSeenAt-writing loop at all.
     */
    completeSyncAt?: Date;
  },
) {
  const now = new Date();
  const { sources } = await import("./schema");
  if (outcome.success) {
    await db
      .update(sources)
      .set({
        lastSuccessfulSync: now,
        lastAttemptedSync: now,
        ...(outcome.complete ?? true ? { lastCompleteSyncAt: outcome.completeSyncAt ?? now } : {}),
        // Usually cleared on a clean success — but a partial-failure run
        // (fetch succeeded, some candidates failed to write) is still
        // "success" for stats purposes and must keep its error visible
        // rather than being wiped, so source health monitoring can see it.
        lastError: outcome.error ?? null,
        eventsFound: outcome.eventsFound ?? sql`events_found`,
        eventsUpdated: outcome.eventsUpdated ?? sql`events_updated`,
      })
      .where(eq(sources.id, sourceId));
  } else {
    await db
      .update(sources)
      .set({ lastAttemptedSync: now, lastError: outcome.error ?? "Unknown sync failure" })
      .where(eq(sources.id, sourceId));
  }
}
