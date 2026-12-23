import { isPastEvent } from "./datetime";
import type { EventRecord, Venue } from "./types";

/**
 * Homepage event projection (performance work, 2026-10-10). The homepage
 * hands its whole event list to the client-side EventExplorer, so every
 * field on these objects is serialized into the page's RSC payload. It used
 * to send every published event — past ones included — with the full
 * EventRecord and Venue (admin/audit metadata, venue profiles, …), most of
 * which nothing on the page reads. These types name exactly what the page
 * does read; toHomepageEvent copies only those fields.
 */

/** What an event row (EventRow) and its helpers read: title/lineup, date/time, links, status badges, genres and the calendar button. */
export type EventRowFields = Pick<
  EventRecord,
  | "id"
  | "slug"
  | "title"
  | "description" // calendar button (Google/Outlook/ICS details) — kept whole, never truncated
  | "artists"
  | "startDatetime"
  | "endDatetime"
  | "subVenue"
  | "subgenres"
  | "officialEventUrl"
  | "ticketUrl"
  | "facebookUrl"
  | "residentAdvisorUrl"
  | "otherSourceUrls"
  | "canonicalSourceId" // link labelling (officialUrlRole)
  | "overriddenFields" // link labelling (officialUrlRole)
  | "priceFrom"
  | "soldOut"
  | "postponed"
  | "dateChanged"
>;

/** The venue fields an event row, the venue filter and search read: link, label, calendar location and search aliases. */
export type EventRowVenue = Pick<Venue, "id" | "slug" | "name" | "address" | "aliases">;

export interface EventRowEvent extends EventRowFields {
  venue: EventRowVenue;
  /** Lineup as displayed, only when it differs from `artists` (B2B pairs joined) — see src/lib/b2bLineup.ts. */
  lineupEntries?: string[];
  /** Set by the homepage only (VIDEO indicator) — see EventRow. */
  hasArtistPreview?: boolean;
  /** AUDIO indicator: set by every page that lists events (homepage, venue and genre pages) via getSoundcloudAvailabilityForEvents — see EventRow. */
  hasAudioLinks?: boolean;
}

/** An EventRow event plus what EventExplorer's search also reads. */
export interface HomepageEvent extends EventRowEvent {
  primaryGenre: EventRecord["primaryGenre"];
}

/** Copies exactly the HomepageEvent fields — nothing else from the full record reaches the client. */
export function toHomepageEvent(
  // Structural: a full EventRecord + Venue still fits, and so does the
  // narrower list projection the homepage now reads (ListEvent in
  // src/lib/queries.ts) — only the fields copied below are required.
  event: EventRowFields & Pick<EventRecord, "primaryGenre"> & { venue: EventRowVenue; lineupEntries?: string[] },
  hasArtistPreview: boolean,
  hasAudioLinks = false,
): HomepageEvent {
  return {
    id: event.id,
    slug: event.slug,
    title: event.title,
    description: event.description,
    artists: event.artists,
    ...(event.lineupEntries && { lineupEntries: event.lineupEntries }),
    startDatetime: event.startDatetime,
    endDatetime: event.endDatetime,
    subVenue: event.subVenue,
    primaryGenre: event.primaryGenre,
    subgenres: event.subgenres,
    officialEventUrl: event.officialEventUrl,
    ticketUrl: event.ticketUrl,
    facebookUrl: event.facebookUrl,
    residentAdvisorUrl: event.residentAdvisorUrl,
    otherSourceUrls: event.otherSourceUrls,
    canonicalSourceId: event.canonicalSourceId,
    overriddenFields: event.overriddenFields,
    priceFrom: event.priceFrom,
    soldOut: event.soldOut,
    postponed: event.postponed,
    dateChanged: event.dateChanged,
    venue: {
      id: event.venue.id,
      slug: event.venue.slug,
      name: event.venue.name,
      address: event.venue.address,
      aliases: event.venue.aliases,
    },
    hasArtistPreview,
    hasAudioLinks,
  };
}

/**
 * The events the homepage lists: not yet over at `now`, by the same
 * isPastEvent rule (Europe/Copenhagen nightlife day, 06:00 cutoff for
 * events without a trustworthy end) that EventExplorer itself applies on
 * the client. Filtering here only stops already-past events from being
 * shipped; EventExplorer keeps re-applying the rule as its clock advances.
 */
export function upcomingForHomepage<T extends Pick<EventRecord, "startDatetime" | "endDatetime">>(events: T[], now: Date): T[] {
  return events.filter((event) => !isPastEvent(event, now));
}
