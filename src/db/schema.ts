import {
  pgTable,
  text,
  timestamp,
  boolean,
  integer,
  primaryKey,
  unique,
  jsonb,
  index,
} from "drizzle-orm/pg-core";
import type { VideoReview } from "../lib/enrichment/youtubeVideoReview";

/**
 * Canonical persistent schema. Mirrors the shapes in src/lib/types.ts
 * closely on purpose — the app-facing query layer (src/lib/queries.ts)
 * keeps the same function signatures/return shapes it had over the static
 * fixtures, so swapping the storage backend didn't require touching pages
 * or components.
 */

export const venues = pgTable("venues", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  aliases: text("aliases").array().notNull().default([]),
  address: text("address").notNull(),
  city: text("city").notNull(), // "Copenhagen" | "Frederiksberg"
  postalCode: text("postal_code").notNull(),
  websiteUrl: text("website_url"),
  // Legacy single-purpose field, superseded by shortDescription/venueProfile
  // below but kept (nullable-compatible callers still read it) until every
  // venue has been migrated onto the new two-field content model.
  description: text("description").notNull(),
  /** ~20-35 words for the /venues overview list: type + electronic relevance + broad programming. */
  shortDescription: text("short_description"),
  /** ~100-170 words for the venue's own detail page — genuinely more than the short description, not a restatement of it. */
  venueProfile: text("venue_profile"),
  /**
   * Optional rooms/stages of a parent venue/complex (generalized sub-venue
   * model, 2026-09-06 — VEGA venue model cleanup follow-up). A room is
   * matched by resolveVenue() the same exact-normalized-match way an alias
   * is, but resolving to a room additionally reports which room via
   * VenueResolution.subVenue instead of collapsing into the parent with no
   * trace (the gap the earlier alias-only VEGA fix left open). Deliberately
   * NOT a separate venue row or a parentVenueId relationship — a room is not
   * an independent venue identity (see PROTECTED_SUB_VENUE_NAMES in
   * src/lib/venueCreation.ts), and every existing venue defaults to `[]`
   * (no behavior change for Culture Box/Pumpehuset, whose room concepts stay
   * exactly as they are — adapter-authored title/description text, not this
   * field — until a separate, later migration decision).
   */
  rooms: jsonb("rooms").notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const sources = pgTable("sources", {
  id: text("id").primaryKey(),
  sourceName: text("source_name").notNull(),
  sourceType: text("source_type").notNull(),
  baseUrl: text("base_url").notNull(),
  roles: text("roles").array().notNull().default([]),
  adapter: text("adapter"),
  trustLevel: text("trust_level").notNull(),
  autoPublish: boolean("auto_publish").notNull().default(false),
  /** See CancellationPolicy in src/lib/types.ts — "none" | "review" | "trusted". Defaults "none": a source has no cancellation authority unless explicitly granted it in the registry. */
  cancellationPolicy: text("cancellation_policy").notNull().default("none"),
  syncFrequency: text("sync_frequency").notNull(),
  active: boolean("active").notNull().default(true),
  lastSuccessfulSync: timestamp("last_successful_sync", { withTimezone: true }),
  lastAttemptedSync: timestamp("last_attempted_sync", { withTimezone: true }),
  /**
   * Set only when a sync both succeeded AND is known to have fetched its
   * FULL candidate set — never on a partial fetch (unknown-venue visibility
   * work package, 2026-08-31; see SourceAdapter.lastFetchWasComplete in
   * src/lib/adapters/types.ts). Deliberately separate from
   * lastSuccessfulSync, which stays true to its existing meaning ("the fetch
   * didn't throw") and keeps being used for existing source-health
   * reporting unchanged — e.g. billettoAdapter's own multi-page resilience
   * already treats a later-page failure as a successful sync (it returns
   * whatever it gathered rather than discarding a partial success), which is
   * correct for health/monitoring but MUST NOT be trusted as evidence that
   * every previously-seen candidate was re-checked this cycle. Only this
   * column is safe to compare a discovery_queue row's lastSeenAt against to
   * derive "no longer returned by the source" — comparing against
   * lastSuccessfulSync instead would wrongly mark unseen-this-cycle
   * candidates from Billetto's unfetched later pages as stale.
   */
  lastCompleteSyncAt: timestamp("last_complete_sync_at", { withTimezone: true }),
  lastError: text("last_error"),
  eventsFound: integer("events_found").notNull().default(0),
  eventsUpdated: integer("events_updated").notNull().default(0),
  integrationNote: text("integration_note").notNull().default(""),
});

export const events = pgTable("events", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  slug: text("slug").notNull().unique(),
  description: text("description"),
  artists: text("artists").array().notNull().default([]),
  startDatetime: timestamp("start_datetime", { withTimezone: true }).notNull(),
  endDatetime: timestamp("end_datetime", { withTimezone: true }),
  timezone: text("timezone").notNull().default("Europe/Copenhagen"),
  venueId: text("venue_id").notNull().references(() => venues.id),
  /**
   * Which room/stage of a parent venue/complex this event is at (generalized
   * sub-venue model, 2026-09-06), e.g. "Store VEGA" — null when the venue has
   * no rooms configured, or when a room-having venue's raw source text named
   * no specific room (bare "VEGA"). Structural, never folded into `title` —
   * see src/lib/eventPresentation.ts's subVenueLabel() for how it's
   * displayed. Nullable/additive; no backfill for historical events.
   */
  subVenue: text("sub_venue"),
  primaryGenre: text("primary_genre").notNull(),
  subgenres: text("subgenres").array().notNull().default([]),
  genreConfidence: text("genre_confidence").notNull().default("medium"),
  officialEventUrl: text("official_event_url"),
  ticketUrl: text("ticket_url"),
  facebookUrl: text("facebook_url"),
  residentAdvisorUrl: text("resident_advisor_url"),
  otherSourceUrls: text("other_source_urls").array().notNull().default([]),
  imageUrl: text("image_url"),
  priceFrom: integer("price_from"),
  currency: text("currency"),
  soldOut: boolean("sold_out").notNull().default(false),
  cancelled: boolean("cancelled").notNull().default(false),
  /**
   * Explicitly postponed with no confirmed replacement date yet (event
   * lifecycle/status handling, 2026-08-28) — distinct from cancelled (the
   * event may still happen) and from dateChanged/rescheduled (no new date is
   * known). No source currently signals this reliably; admin-set only via
   * the same field-level override path as soldOut/cancelled. Cleared
   * automatically once a genuine new date arrives via sync (see
   * buildSyncPatch in lib/sync.ts).
   */
  postponed: boolean("postponed").notNull().default(false),
  dateChanged: boolean("date_changed").notNull().default(false),
  timeChanged: boolean("time_changed").notNull().default(false),
  published: boolean("published").notNull().default(true),
  /**
   * Persistent admin publication override (admin unpublish/cancellation
   * safety, 2026-09-06). Non-null means this event was explicitly taken
   * down by an admin (via adminUnpublishEvent) rather than by an automated
   * process (e.g. applySyncHoldUnpublish's negative-relevance auto-
   * unpublish, which never sets this) — the distinction the whole feature
   * exists to make enforceable: "ADMIN-UNPUBLISHED -> source sync cannot
   * set published=true". One of "cancelled" | "irrelevant" | "duplicate" |
   * "incorrect_data" | "other". Cleared (set back to null) only by
   * adminRepublishEvent ("Publish Again"), which also sets published=true.
   * Deliberately a separate field from manualOverride/overriddenFields
   * (the existing generic field-level sync-protection mechanism) — those
   * answer "which fields has an admin hand-corrected", not "did an admin
   * specifically decide this event should stay unpublished", and conflating
   * the two would make an unrelated field edit silently start (or stop)
   * suppressing publication.
   */
  adminUnpublishReason: text("admin_unpublish_reason"),
  /**
   * Optional free-text detail alongside adminUnpublishReason (admin
   * unpublish/cancellation safety follow-up, 2026-09-07) — editorial/audit
   * metadata only, e.g. "promoter confirmed by email" or "dup of e-abc123".
   * Never rendered on any public page (see EventRecord's own doc comment
   * and StatusBadge.tsx's "no Cancelled badge" precedent for why internal
   * unpublish detail stays admin-only); shown only in the admin UI
   * alongside the reason. Cleared alongside adminUnpublishReason by
   * adminRepublishEvent, same lifecycle as the reason itself.
   */
  adminUnpublishNote: text("admin_unpublish_note"),
  adminUnpublishedAt: timestamp("admin_unpublished_at", { withTimezone: true }),
  /**
   * Source-driven cancellation tracking (source-driven cancellation safety,
   * 2026-09-07) — structurally distinct from adminUnpublishReason, exactly
   * as that column's own doc comment requires ("admin and source
   * cancellation are different concepts"): this is set by an AUTOMATED sync
   * decision (see src/lib/sync.ts::decideSourceCancellationSyncAction),
   * never by an admin edit, and adminUnpublishEvent/adminRepublishEvent
   * never touch it. Non-null sourceCancelledAt means "the system itself
   * unpublished this event because a TRUSTED source explicitly reported it
   * cancelled" — the one condition src/db/writes.ts::
   * applySourceCancellationRestore is later allowed to auto-reverse (only
   * when the SAME source, sourceCancelledBySourceId, later explicitly
   * un-cancels; see that function's own doc comment). All three fields are
   * cleared together, by either an automated restore or an explicit admin
   * override (applySourceCancellationRestore /
   * adminOverrideSourceCancellation) — never independently. If an admin
   * separately unpublishes this same event (adminUnpublishReason set), that
   * always takes precedence for publish state, but these three fields are
   * left alone until the source itself clears its own signal, so the
   * evidence of what the source said is never silently lost.
   */
  sourceCancelledAt: timestamp("source_cancelled_at", { withTimezone: true }),
  sourceCancelledBySourceId: text("source_cancelled_by_source_id").references(() => sources.id),
  /** Short raw evidence string from the source at the moment of cancellation (e.g. Pumpehuset's ticket_status "aflyst", Billetto's state "cancelled") — admin-UI display only, never public. Null whenever sourceCancelledAt is null. */
  sourceCancellationEvidence: text("source_cancellation_evidence"),
  manualOverride: boolean("manual_override").notNull().default(false),
  /**
   * Field-level manual-override protection (spec section 46 / user
   * directive step 3): names of fields an admin has hand-corrected.
   * runIngestionPipeline's merge step must never let an automated sync
   * overwrite a field listed here. See src/lib/sync.ts::mergeSourceUpdate.
   */
  overriddenFields: text("overridden_fields").array().notNull().default([]),
  confidence: text("confidence").notNull().default("medium"),
  canonicalSourceId: text("canonical_source_id").references(() => sources.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  lastSourceCheck: timestamp("last_source_check", { withTimezone: true }),
  lastChanged: timestamp("last_changed", { withTimezone: true }),
});

export const discoveryQueue = pgTable("discovery_queue", {
  id: text("id").primaryKey(),
  probableTitle: text("probable_title").notNull(),
  probableStart: timestamp("probable_start", { withTimezone: true }),
  /**
   * Optional pre-publish end time, ticket URL and explicit free-admission
   * flag (admin/manual-event work package, 2026-08-24) — so an admin
   * editing a candidate before publish (or a source adapter that already
   * extracted this data) never has to publish an incomplete event and edit
   * it again afterward just to add these. Carried straight onto the created
   * event's endDatetime/ticketUrl/priceFrom by publishDiscoveryItem.
   * probableFree mirrors EventManager's own Free checkbox semantics
   * (src/lib/links.ts's canonical priceFrom=0 representation) — unchecked
   * is "not marked free" (unknown), never inferred from ticketUrl's
   * absence.
   */
  probableEnd: timestamp("probable_end", { withTimezone: true }),
  probableTicketUrl: text("probable_ticket_url"),
  /**
   * Admin-entered Resident Advisor URL for an unpublished candidate (unified
   * event create/edit model, 2026-09-08) — mirrors probableOfficialEventUrl/
   * probableTicketUrl exactly. Published events already have a
   * residentAdvisorUrl field/column; DQ previously had no equivalent, so an
   * RA link found (or corrected) pre-publish had nowhere to live. Carried
   * onto the created event's residentAdvisorUrl by publishDiscoveryItem.
   */
  probableResidentAdvisorUrl: text("probable_resident_advisor_url"),
  /**
   * Admin-entered/extracted description for an unpublished candidate
   * (unified event create/edit model, 2026-09-08) — published events already
   * carry a description column; DQ had none, so publishDiscoveryItem always
   * hardcoded the new event's description to null regardless of what an
   * admin (or the "Add event from URL" OG-description extraction) actually
   * found. Carried onto the created event's description by
   * publishDiscoveryItem.
   */
  description: text("description"),
  /**
   * Admin-entered Official Event URL for an unpublished candidate (admin +
   * public link integrity, 2026-09-08) — mirrors probableTicketUrl exactly:
   * the DQ editor previously had no field for this at all, so admin review
   * could never set a real official-event link before publish (it always
   * defaulted to this row's own sourceUrl — the discovery page itself —
   * carried into the canonical event unconditionally). Carried onto the
   * created event's officialEventUrl by publishDiscoveryItem (preferred
   * over sourceUrl when set), and — like every other admin-touched
   * DiscoveryEditPatch field — recorded in this row's own overriddenFields
   * the moment it's edited, then threaded into the new event's initial
   * overriddenFields so a later sync can never silently revert it.
   */
  probableOfficialEventUrl: text("probable_official_event_url"),
  probableFree: boolean("probable_free").notNull().default(false),
  /**
   * Admin-set (or source-hinted) SOLD OUT flag for an unpublished candidate
   * (2026-11-17) — lets an event created via Analyze be marked sold out
   * before it is published. Carried onto the created event's soldOut by
   * publishDiscoveryItem; an admin edit is recorded in overriddenFields like
   * every other DiscoveryEditPatch field and threaded through as a "soldOut"
   * override so a later sync can't silently clear it.
   */
  probableSoldOut: boolean("probable_sold_out").notNull().default(false),
  probableVenueName: text("probable_venue_name"),
  /**
   * Companion to probableVenueName (generalized sub-venue model, 2026-09-06)
   * — which room/stage the raw venue text resolved to, e.g. "Store VEGA",
   * or null when the venue has no rooms configured or none was named. Self-
   * heals on every sync alongside venue resolution (see
   * src/lib/sync.ts::buildDiscoveryQueueClassificationPatch), but only when
   * this run's venue resolution actually succeeded — a transient resolution
   * miss never erases a previously-known room. Carried onto the created
   * event's `subVenue` by publishDiscoveryItem, exactly like
   * probableTicketUrl -> ticketUrl.
   */
  probableSubVenue: text("probable_sub_venue"),
  sourceName: text("source_name").notNull(),
  sourceUrl: text("source_url").notNull(),
  /**
   * Registered source this item came from (src-hangaren, etc.), so
   * publishDiscoveryItem can persist provenance immediately instead of
   * relying on a later sync to reconstruct it via fuzzy matching. Null for
   * items with no registered source — e.g. the admin "Add event from URL"
   * tool, which isn't tied to any src-* row.
   */
  sourceId: text("source_id").references(() => sources.id),
  detectedLineup: text("detected_lineup").array().notNull().default([]),
  predictedGenre: text("predicted_genre"),
  /**
   * Optional admin-selected second genre for a still-unpublished candidate
   * (Discovery two-genre support, 2026-10-06) — mirrors the published-event
   * admin editor's existing primary/secondary genre controls (max-two-
   * genres-per-event, 2026-10-05), extended one step earlier in the
   * pipeline. A plain nullable text column, not an array: Discovery's
   * override-tracking (overriddenFields, below) is a list of FIELD NAMES,
   * so this stays a single scalar — exactly like predictedGenre — rather
   * than converting to events.subgenres' array shape. Never set by
   * automated classification (src/lib/sync.ts's pipeline only ever produces
   * one genre); admin-only, same as predictedGenre's own admin-edit path.
   * Carried onto the created event's `subgenres` (alongside primaryGenre)
   * by publishDiscoveryItem, preserving primary-then-secondary ordering.
   */
  predictedSecondaryGenre: text("predicted_secondary_genre"),
  genreConfidence: text("genre_confidence").notNull().default("low"),
  suspectedDuplicateOfEventId: text("suspected_duplicate_of_event_id").references(() => events.id),
  missingFields: text("missing_fields").array().notNull().default([]),
  overallConfidence: text("overall_confidence").notNull().default("low"),
  /** pending | published | ignored | merged — persisted so a refresh never loses admin decisions. */
  status: text("status").notNull().default("pending"),
  /**
   * Field-level manual-override protection, mirroring events.overriddenFields
   * (src/lib/override.ts). Set by updateDiscoveryItem whenever an admin
   * hand-edits a field on a still-pending item; a later sync refreshing this
   * item's machine-generated classification (src/lib/sync.ts::
   * buildDiscoveryQueueClassificationPatch) must never clobber a field listed
   * here.
   */
  overriddenFields: text("overridden_fields").array().notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  /**
   * Source-freshness tracking (unknown-venue visibility work package,
   * 2026-08-31). Set to "now" every time a sync's fetch actually returns
   * this exact candidate again (src/db/sync.ts's existingPending branch),
   * and at first insertion — never touched by anything else (an admin edit,
   * a classification refresh with nothing to say about freshness, etc. never
   * bumps it). NULL for every row created before this column existed —
   * deliberately never backfilled with a fabricated value (see the
   * migration's own comment): unknown historical freshness must read as
   * "stale/unknown", never as "just seen". Compared against
   * sources.lastCompleteSyncAt (never sources.lastSuccessfulSync, which
   * also covers a partial-fetch success — see that column's own comment) to
   * derive current-vs-stale without ever storing a computed boolean that
   * could itself go stale.
   */
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  /**
   * The venue-resolution counterfactual (venue-block visibility precision
   * fix, follow-up to 2026-08-31's freshness work) — what the SAME quality
   * gate (src/lib/adapters/pipeline.ts's computeDecision, via
   * computeVenueResolvedCounterfactual) would decide for this exact
   * candidate if venue resolution were the only thing fixed, with every
   * other signal held exactly as the most recent sync actually observed it.
   * 'auto_publish' | 'review_queue' | 'hold', or NULL when not applicable
   * (venue already resolved, no venue name was ever given, or — for a row
   * created before this column existed — not yet recomputed by a later
   * sync). Recomputed on EVERY sync alongside predictedGenre/genreConfidence
   * (see buildDiscoveryQueueClassificationPatch) so it can move in either
   * direction, unlike missingFields' one-directional self-heal — this is
   * purely derived diagnostic state, never something an admin edits.
   * Real motivation: the first cut of the venue-blocks diagnostic treated
   * every genre-evidenced, venue-unresolved row as an actionable
   * onboarding opportunity, which silently over-counted rows that would
   * still hold for an unrelated reason (missing another required field, a
   * negative-relevance read once genre is considered, confidence below the
   * bar) even once their venue registered.
   */
  venueResolvedDecision: text("venue_resolved_decision"),
  /**
   * Companion to venueResolvedDecision above: WHY the counterfactual landed
   * on "hold" (incomplete_data | low_confidence | negative_relevance), so a
   * diagnostic can show the exact remaining blocker without re-deriving it.
   * NULL whenever venueResolvedDecision is null or not "hold".
   */
  venueResolvedHoldReason: text("venue_resolved_hold_reason"),
  /**
   * The REAL (non-counterfactual) pipeline holdReason for this row's most
   * recent classification (admin Discovery Queue cleanup/actionable views,
   * 2026-09-06) — "incomplete_data" | "low_confidence" | "negative_relevance"
   * | "no_genre_evidence", or NULL when the fresh decision isn't "hold" at
   * all (review_queue/auto_publish) or for a row not yet re-synced since
   * this column existed (deliberately never backfilled — see
   * venueResolvedDecision's own doc comment for why). Distinct from
   * venueResolvedHoldReason, which answers "why would the venue-fixed
   * counterfactual still hold" — this answers "why does the row ACTUALLY
   * hold right now", the fact src/lib/adminQueue.ts::classifyAdminQueueRow
   * needs to tell REJECTED (negative_relevance) apart from INSUFFICIENT
   * EVIDENCE (every other hold reason) without re-deriving relevance/
   * quality-gate logic in the UI. Self-heals on every sync alongside
   * overallConfidence (see buildDiscoveryQueueClassificationPatch) — purely
   * derived diagnostic state, never something an admin edits.
   */
  holdReason: text("hold_reason"),
});

/**
 * Append-only audit trail: every admin write and every sync-driven change
 * gets one row. This is what makes "a page refresh must not lose changes"
 * and "preserve provenance" verifiable rather than asserted.
 */
export const eventChangeLog = pgTable("event_change_log", {
  id: text("id").primaryKey(),
  eventId: text("event_id").notNull().references(() => events.id),
  changedBy: text("changed_by").notNull(), // "admin" | a source id, e.g. "src-culture-box"
  changeType: text("change_type").notNull(), // "create" | "update" | "publish" | "unpublish" | "merge" | "sync"
  fieldsChanged: text("fields_changed").array().notNull().default([]),
  note: text("note"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Genre enrichment cache (Discogs MVP). One row per distinct artist name,
 * reused across every event and every future source — never looked up more
 * than once per TTL window. See src/lib/enrichment/genreEnrichment.ts for
 * the lookup/aggregation logic and src/db/enrichment.ts for the Postgres
 * wiring. This table IS the evidence store a reviewer consults (join by
 * artist name against a discovery-queue item's `detectedLineup`) — no
 * separate evidence table.
 */
export const artistGenreCache = pgTable("artist_genre_cache", {
  artistNameNormalized: text("artist_name_normalized").primaryKey(),
  lookupStatus: text("lookup_status").notNull(), // "found" | "not_found" | "ambiguous"
  proposedGenre: text("proposed_genre"), // GenreSlug, null if unresolved/ambiguous
  genreConfidence: text("genre_confidence"), // ConfidenceLevel, null if no genre proposed — NEVER "high" for this source
  identityConfidence: text("identity_confidence"), // "medium" | "low", null if not_found
  discogsArtistId: integer("discogs_artist_id"),
  evidence: jsonb("evidence").notNull().default([]),
  classificationMethod: text("classification_method").notNull(),
  lookedUpAt: timestamp("looked_up_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

/**
 * Per-source sync concurrency lease (replaces a session-scoped
 * pg_advisory_lock design that broke under Supavisor's connection pooling
 * — see src/db/sync.ts's acquireSyncLock/releaseSyncLock). One row per
 * source that currently has a sync in flight; expiresAt is what guarantees
 * a crashed/killed sync can never leave a permanent lock — no row is ever
 * treated as held once its expiresAt has passed, regardless of whether the
 * request that created it ever runs its release step.
 */
export const syncLocks = pgTable("sync_locks", {
  sourceId: text("source_id").primaryKey(),
  lockToken: text("lock_token").notNull(),
  lockedAt: timestamp("locked_at", { withTimezone: true }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

/**
 * YouTube Artist Preview cache — automated V1, Rule A only (feasibility
 * audit 2026-09-25: 100% precision, 0 wrong matches, 53.3% usable-preview
 * coverage on a 30-artist benchmark; approved for implementation the same
 * day). One row per distinct artist name, reused across every event and
 * every future sync — mirrors artistGenreCache's exact shape/purpose above
 * (cache-first, TTL-bounded, self-heals via a later lookup rather than a
 * backfill) rather than a new first-class Artist domain model, since
 * events.artists is (and stays) a plain string array with no other stable
 * per-artist identity anywhere in this schema. See
 * src/lib/enrichment/youtubePreviewMatching.ts for the matching logic and
 * src/db/youtubePreview.ts for the Postgres wiring.
 */
export const artistYoutubePreviewCache = pgTable("artist_youtube_preview_cache", {
  artistNameNormalized: text("artist_name_normalized").primaryKey(),
  provider: text("provider").notNull().default("youtube"),
  /** "accepted" | "abstain" — what the automated matcher decided. Never "blocked": that's manualBlock below, kept independent so an admin override survives the next automated re-lookup instead of being silently overwritten by it. */
  status: text("status").notNull(),
  /** "A" for an accepted match (Rule A is the only rule implemented in V1); null when status is "abstain". */
  matchRule: text("match_rule"),
  query: text("query").notNull(),
  videoId: text("video_id"),
  videoTitle: text("video_title"),
  channelId: text("channel_id"),
  channelTitle: text("channel_title"),
  /** Raw evidence for the decision (candidates considered, which check failed/passed) — admin/debugging visibility, mirrors artistGenreCache.evidence. */
  evidence: jsonb("evidence").notNull().default([]),
  /**
   * Cheap admin override (public UI, 2026-09-25): true means never serve a
   * preview for this artist name regardless of `status` — set directly via
   * src/db/writes.ts::blockArtistYoutubePreview, no dedicated admin screen
   * in V1. Survives re-matching: getOrMatchArtistYoutubePreview never
   * clears this on a fresh lookup, only an explicit unblock call does.
   */
  manualBlock: boolean("manual_block").notNull().default(false),
  /**
   * Videos an editor rejected for this artist (2026-12-27): [{ videoId,
   * rejectedAt }]. Unlike manualBlock it leaves the artist open to any other
   * suitable video. Our own decision, so it has its own column instead of
   * living in `evidence` (YouTube API data, removed after at most 30 days —
   * src/lib/youtubeDataRetention.ts). Written only by
   * src/db/youtubeVideoRejection.ts, never by the matcher.
   */
  rejectedVideos: jsonb("rejected_videos").$type<{ videoId: string; rejectedAt: string }[]>().notNull().default([]),
  /**
   * Manual review verdicts per video for this artist (2026-12-30; rules in
   * src/lib/enrichment/youtubeVideoReview.ts). Written only by
   * src/db/youtubeVideoReviews.ts and the rejection, never by the matcher.
   * An unsuitable video goes in rejected_videos above.
   */
  videoReviews: jsonb("video_reviews").$type<VideoReview[]>().notNull().default([]),
  matchedAt: timestamp("matched_at", { withTimezone: true }).notNull().defaultNow(),
  /**
   * Last time an ACCEPTED match's embeddable/public status was confirmed
   * still true (re-verification, item 9) — null for an abstain, or for an
   * accepted match that hasn't been re-checked since it was first matched
   * (matchedAt itself counts as the first verification). Refreshed by
   * getOrMatchArtistYoutubePreview via a single cheap videos.list call
   * (never a new search) whenever this is more than
   * VERIFY_STALE_DAYS old — see that function's own doc comment for why
   * this piggybacks on the ingestion-triggered cache-warm call rather than
   * a dedicated schedule.
   */
  lastVerifiedAt: timestamp("last_verified_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

/**
 * Admin-chosen YouTube video for ONE event (2026-10-23), set only by the
 * event-youtube-override workflow (src/db/eventYoutubeOverride.ts). It wins
 * over the automated per-artist match (artist_youtube_preview_cache) on this
 * event only, and is never read or written by the matcher, so later automatic
 * matching can neither overwrite it nor be locked by it. Display rules live in
 * src/lib/eventYoutubeOverride.ts:
 *   - mode "video" + available      -> show video_id
 *   - mode "video" + not available  -> no video at all (no artist fallback)
 *   - mode "hidden"                 -> no video at all
 *   - no row                        -> normal automated artist matching
 * `available` is maintained by the weekly verify run (videos.list only); a
 * video that comes back is shown again after it re-verifies. The video's
 * id/title are kept in every mode, so an override that went unavailable or
 * was hidden still records what was chosen.
 */
export const eventYoutubePreviewOverrides = pgTable("event_youtube_preview_overrides", {
  eventId: text("event_id")
    .primaryKey()
    .references(() => events.id, { onDelete: "cascade" }),
  /** "video" | "hidden". */
  mode: text("mode").notNull(),
  videoId: text("video_id"),
  videoTitle: text("video_title"),
  channelId: text("channel_id"),
  channelTitle: text("channel_title"),
  /** Lineup name the video was chosen for (display/audit only; never matched on). */
  artistName: text("artist_name"),
  available: boolean("available").notNull().default(true),
  lastVerifiedAt: timestamp("last_verified_at", { withTimezone: true }),
  unavailableSince: timestamp("unavailable_since", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const sourceEventLinks = pgTable(
  "source_event_links",
  {
    eventId: text("event_id").notNull().references(() => events.id),
    sourceId: text("source_id").notNull().references(() => sources.id),
    sourceUrl: text("source_url").notNull(),
    role: text("role").notNull(), // "official" | "ticket" | "facebook" | "resident-advisor" | "other"
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.eventId, table.sourceId, table.role] })],
);

/**
 * Venue-provided artist SoundCloud profile links (Culture Box, 2026-10-13).
 * One row per (event, source, exact lineup name): the profile URL that
 * source's own event listing linked that name to for that night. Written
 * only by the sync (src/db/soundcloudLinks.ts) from links the adapter
 * accepted (src/lib/adapters/cultureBoxSoundcloudLinks.ts); never looked up
 * on SoundCloud and never matched by name across events. A row only renders
 * while its artistName is still in the event's own current lineup, and never
 * when its url is in soundcloud_link_blocks.
 */
export const eventSoundcloudLinks = pgTable(
  "event_soundcloud_links",
  {
    eventId: text("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    sourceId: text("source_id")
      .notNull()
      .references(() => sources.id),
    /** Exact lineup display name, as stored in events.artists. */
    artistName: text("artist_name").notNull(),
    /** Normalized profile URL: https://soundcloud.com/<handle>. */
    url: text("url").notNull(),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.eventId, table.sourceId, table.artistName] })],
);

/**
 * Manual blocks for SoundCloud profile links, keyed by normalized profile
 * URL. Set/cleared only by the soundcloud-link-block workflow
 * (src/db/soundcloudLinkBlock.ts); the sync never reads or writes this table,
 * so a block survives every later sync and applies to every event.
 */
export const soundcloudLinkBlocks = pgTable("soundcloud_link_blocks", {
  url: text("url").primaryKey(),
  reason: text("reason"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Newsletter subscribers (weekly digest MVP, 2026-10-05). No account/login —
 * `confirmToken`/`manageToken` are the entire auth model, matching the
 * task's explicit "no account creation" requirement. `genres` stores
 * genre filter values from the shared genre model (see src/lib/taxonomy.ts
 * NEWSLETTER_GENRE_OPTIONS / isNewsletterGenreValue — values from the
 * earlier 12-group model stay valid, so no data migration) — an
 * empty array means "all events", not a separate boolean/enum field, so
 * there's exactly one way to represent "no filter" rather than two that
 * could disagree.
 *
 * `confirmed` starts false (double opt-in, product requirement) and a
 * subscriber is never sent anything, and never counted for matching, until
 * it's true — see getConfirmedSubscribers in db/newsletter.ts, the only
 * read path the weekly send job uses. Unsubscribing deletes the row
 * entirely (no soft-delete/retention window) — the simplest way to satisfy
 * the right-to-erasure requirement without a separate purge job.
 */
export const newsletterSubscribers = pgTable("newsletter_subscribers", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  genres: text("genres").array().notNull().default([]),
  confirmed: boolean("confirmed").notNull().default(false),
  confirmToken: text("confirm_token").notNull().unique(),
  manageToken: text("manage_token").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  /** Consent evidence (GDPR accountability principle) — when and how confirmed, nothing more. */
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  /**
   * Which exact consent wording/purpose text (see src/lib/newsletter/
   * consent.ts's NEWSLETTER_CONSENT_VERSION) was in effect on the
   * signup/confirmation pages at the moment this subscriber confirmed —
   * final GDPR hardening round, 2026-10-06. Deliberately a short version
   * tag, not the full wording or an IP address: the actual wording for any
   * version is recoverable from git history, which is sufficient evidence
   * of what a given version meant without duplicating that text (or
   * collecting anything beyond what's already stored) per subscriber. Set
   * once, by confirmSubscriberByToken, at the same moment as confirmedAt;
   * null for a row that's never completed double opt-in.
   */
  consentVersion: text("consent_version"),
});

/**
 * One row per (subscriber, week) the weekly send job has ever queued —
 * this table IS the idempotency/resume mechanism (weekly delivery safety
 * design, 2026-10-05), not just a log. `UNIQUE(isoWeek, subscriberId)`
 * guarantees a subscriber can only ever be queued once per week, but on
 * its own does NOT stop two parallel workers both reading the same
 * `pending` row and both attempting to send it — the atomic claim query in
 * db/newsletter.ts (`FOR UPDATE SKIP LOCKED`) is what actually prevents
 * that race; this table's job is to hold the state that query operates on.
 *
 * `payloadHtml`/`payloadSubject`/`payloadText` are snapshotted ONCE, when
 * the row is first queued, and never recomputed on retry — this is what
 * makes reusing the same `idempotencyKey` on a retry safe even if the
 * underlying event data changes between the original attempt and the
 * retry (an event could be cancelled, sold out, etc. in between): the
 * retry always resends exactly what was originally queued, never a
 * silently different list. See db/newsletter.ts's claim/send functions.
 *
 * status: 'pending' (queued, not yet attempted) -> 'sending' (claimed by a
 * worker, claimedAt set) -> 'sent' (resendEmailId set, terminal) or back to
 * 'pending'-eligible-for-reclaim if a 'sending' row's claimedAt is older
 * than the reclaim window (the worker likely crashed). A row stuck in
 * 'sending' for more than Resend's 24h idempotency-key window becomes
 * 'stale_unconfirmed' instead of being auto-retried — see
 * reclaimStaleSends's own doc comment for why that one case needs a human.
 */
export const newsletterSends = pgTable(
  "newsletter_sends",
  {
    id: text("id").primaryKey(),
    isoWeek: text("iso_week").notNull(),
    /**
     * `onDelete: "cascade"` is load-bearing (delivery-safety requirement
     * 19: an unsubscribed address can never be sent a queued or retried
     * newsletter): unsubscribeByManageToken hard-deletes the subscriber
     * row, and this cascade is what guarantees every one of their
     * newsletter_sends rows — queued, in-flight, or already sent — goes
     * with it in the same atomic statement, rather than needing a
     * separate "delete their pending sends first" step that could itself
     * race with a concurrent send-claim.
     */
    subscriberId: text("subscriber_id")
      .notNull()
      .references(() => newsletterSubscribers.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("pending"), // 'pending' | 'sending' | 'sent' | 'skipped_no_match' | 'stale_unconfirmed'
    /**
     * Snapshotted at queue time alongside the content payload, for the
     * same reason: the claim step must be able to send without a second
     * lookup back to newsletter_subscribers (which, by claim time, may no
     * longer even have a row — the subscriber could have unsubscribed
     * between queueing and sending; the cascade delete removes this send
     * row too in that case, but while it still exists it must remain
     * fully self-contained). `manageToken` is immutable for a
     * subscriber's lifetime, so snapshotting it is exactly as safe as
     * snapshotting the HTML body itself.
     */
    recipientEmail: text("recipient_email").notNull(),
    manageToken: text("manage_token").notNull(),
    payloadSubject: text("payload_subject"),
    payloadHtml: text("payload_html"),
    payloadText: text("payload_text"),
    eventCount: integer("event_count").notNull().default(0),
    /** Deterministic: `newsletter:{subscriberId}:{isoWeek}` — see db/newsletter.ts. Reused verbatim on every retry. */
    idempotencyKey: text("idempotency_key").notNull(),
    resendEmailId: text("resend_email_id"),
    queuedAt: timestamp("queued_at", { withTimezone: true }).notNull().defaultNow(),
    /**
     * Set once, on the row's very first claim, and never updated again —
     * this anchors Resend's 24h idempotency-key window (see
     * reclaimStaleSends's doc comment): the question "is it still safe to
     * reuse this idempotencyKey" depends on when it was FIRST sent to
     * Resend, not when a later retry most recently picked the row up.
     */
    firstAttemptAt: timestamp("first_attempt_at", { withTimezone: true }),
    /** Updated on every claim (first attempt or a later retry/reclaim) — what the short crashed-worker reclaim window (RECLAIM_WINDOW_MS) checks. */
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
  },
  (table) => [unique().on(table.isoWeek, table.subscriberId)],
);

/**
 * Artist Alerts (2026-11-02). Stable artist identities, owned by Artist
 * Alerts; other enrichments (SoundCloud) contribute evidence, never a second
 * key. One row per performer, found by artistIdentityKey() of a lineup name
 * (src/lib/artistIdentity/lineupIdentity.ts). `nameKey` is deliberately not
 * unique: two different artists may share a name, and only an admin may
 * split or merge identities (mergedIntoId keeps follows working).
 */
export const artists = pgTable(
  "artists",
  {
    id: text("id").primaryKey(),
    displayName: text("display_name").notNull(),
    nameKey: text("name_key").notNull(),
    /** "auto" (seen in a lineup) | "verified" (admin) | "requested" (asked for by a subscriber, not yet confirmed) | "rejected". */
    status: text("status").notNull().default("auto"),
    /** Optional public profile a requester or admin gave for identification (Spotify/SoundCloud URL). Never fetched. */
    profileUrl: text("profile_url"),
    /** Short text telling same-named artists apart, e.g. "DK, techno". */
    disambiguation: text("disambiguation"),
    mergedIntoId: text("merged_into_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("artists_name_key_idx").on(table.nameKey)],
);

/**
 * One row per (event, performer key): the reconciler's observation of a
 * lineup appearance (src/db/artistAppearances.ts). State-based: every run
 * recomputes it from events.artists, so a missed run only delays alerts.
 *
 * `visibleSince` is set once, the first time the appearance is seen on a
 * publicly listed event, and never reset — a later republish or a lineup
 * entry that disappears and returns is not "new". `confirmedAt` is when the
 * appearance first reached confidence high/confirmed. An alert needs
 * confirmedAt within the safety hold after visibleSince, or an admin approval
 * within the approval window that was just made (planDeliveries in
 * src/db/artistAlerts.ts), so an old confirmation never produces a historical alert.
 */
export const eventArtists = pgTable(
  "event_artists",
  {
    eventId: text("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    nameKey: text("name_key").notNull(),
    /** Null while the identity is unresolved (review). */
    artistId: text("artist_id").references(() => artists.id),
    lineupEntry: text("lineup_entry").notNull(),
    displayName: text("display_name").notNull(),
    /** "high" | "confirmed" (admin) | "review" | "excluded" (not a performer) | "rejected" (admin). */
    confidence: text("confidence").notNull(),
    reason: text("reason"),
    visibleSince: timestamp("visible_since", { withTimezone: true }),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.eventId, table.nameKey] }), index("event_artists_artist_idx").on(table.artistId)],
);

/**
 * Artist Alerts subscribers — separate from newsletter_subscribers on
 * purpose (different purpose and consent). No account: hashed tokens are
 * the whole auth model. Unsubscribing deletes the row; every follow,
 * request, delivery and email cascades with it.
 */
export const alertSubscribers = pgTable("alert_subscribers", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  /** "pending" until double opt-in, then "confirmed". */
  status: text("status").notNull().default("pending"),
  confirmTokenHash: text("confirm_token_hash").unique(),
  manageTokenHash: text("manage_token_hash").notNull().unique(),
  consentVersion: text("consent_version"),
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  confirmEmailsSent: integer("confirm_emails_sent").notNull().default(0),
  lastConfirmEmailAt: timestamp("last_confirm_email_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Followed artists. `activeSince` is null until the follow is confirmed by
 * email; alerts only cover appearances that became visible after it, so
 * following an artist never mails about events that were already listed.
 */
export const alertFollows = pgTable(
  "alert_follows",
  {
    subscriberId: text("subscriber_id")
      .notNull()
      .references(() => alertSubscribers.id, { onDelete: "cascade" }),
    artistId: text("artist_id")
      .notNull()
      .references(() => artists.id, { onDelete: "cascade" }),
    activeSince: timestamp("active_since", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.subscriberId, table.artistId] }), index("alert_follows_artist_idx").on(table.artistId)],
);

/** One alert per (subscriber, event), ever — the primary key is the duplicate guard. */
export const alertDeliveries = pgTable(
  "alert_deliveries",
  {
    subscriberId: text("subscriber_id")
      .notNull()
      .references(() => alertSubscribers.id, { onDelete: "cascade" }),
    eventId: text("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    artistId: text("artist_id").notNull(),
    /** "pending" | "emailed" | "dropped" (no longer relevant when its turn came). */
    status: text("status").notNull().default("pending"),
    emailId: text("email_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.subscriberId, table.eventId] })],
);

/**
 * One row per alert email. The content is built once, when the row is
 * created, and every retry resends exactly it with the same Resend
 * idempotency key. A row still unconfirmed past Resend's 24h key window is
 * marked "stale_unconfirmed" and never retried automatically.
 */
export const alertEmails = pgTable("alert_emails", {
  id: text("id").primaryKey(),
  subscriberId: text("subscriber_id")
    .notNull()
    .references(() => alertSubscribers.id, { onDelete: "cascade" }),
  /** "pending" | "sent" | "stale_unconfirmed", or "manage_link": an empty log row for the manage form's daily limit, not an alert. */
  status: text("status").notNull().default("pending"),
  recipientEmail: text("recipient_email").notNull(),
  subject: text("subject").notNull(),
  html: text("html").notNull(),
  textBody: text("text_body").notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  resendEmailId: text("resend_email_id"),
  firstAttemptAt: timestamp("first_attempt_at", { withTimezone: true }),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Admin login tables, in their own Postgres schema (Better Auth). */
export * from "./adminAuthSchema";
