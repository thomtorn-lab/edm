import { admissionStatus } from "./freeBefore";
import { calendarDateRange, dateKeyToIso, hasTimesTba } from "./datetime";
import type { EventWithVenue } from "./queries";

/**
 * schema.org Event structured data. Deliberately mirrors only what's
 * rendered on the page (spec section 52) — no invented fields.
 */
export function buildEventJsonLd(event: EventWithVenue, canonicalUrl: string) {
  // A stored 0 that the event's own text contradicts is not a price to publish.
  const price = event.priceFrom === 0 && admissionStatus(event) === null ? null : event.priceFrom;
  const offers =
    event.ticketUrl || price != null
      ? {
          "@type": "Offer",
          url: event.ticketUrl ?? event.officialEventUrl ?? canonicalUrl,
          price: price ?? undefined,
          priceCurrency: event.currency ?? "DKK",
          availability: event.soldOut
            ? "https://schema.org/SoldOut"
            : "https://schema.org/InStock",
        }
      : undefined;

  // Times not announced: dates only, which schema.org allows.
  const dates = event.endDatetime && hasTimesTba(event)
    ? calendarDateRange({ startDatetime: event.startDatetime, endDatetime: event.endDatetime })
    : null;

  return {
    "@context": "https://schema.org",
    "@type": "MusicEvent",
    name: event.title,
    startDate: dates ? dateKeyToIso(dates.first) : event.startDatetime,
    endDate: dates ? dateKeyToIso(dates.last) : (event.endDatetime ?? undefined),
    // Mirrors StatusBadge's own public-status precedence (event
    // lifecycle/status handling, 2026-08-28): cancelled first, then
    // postponed, then a confirmed reschedule (dateChanged only — a bare
    // timeChanged is an internal same-day correction, not a reschedule
    // worth structured data either).
    eventStatus: event.cancelled
      ? "https://schema.org/EventCancelled"
      : event.postponed
        ? "https://schema.org/EventPostponed"
        : event.dateChanged
          ? "https://schema.org/EventRescheduled"
          : "https://schema.org/EventScheduled",
    eventAttendanceMode: "https://schema.org/OfflineEventAttendanceMode",
    location: {
      "@type": "Place",
      name: event.venue.name,
      address: {
        "@type": "PostalAddress",
        streetAddress: event.venue.address || undefined,
        addressLocality: event.venue.city,
        addressCountry: "DK",
      },
    },
    performer: event.artists.map((name) => ({ "@type": "PerformingGroup", name })),
    description: event.description ?? undefined,
    image: event.imageUrl ?? undefined,
    url: canonicalUrl,
    offers,
  };
}

/**
 * JSON for an inline <script type="application/ld+json">. JSON.stringify does
 * not escape "<", so event text containing "</script>" would end the block and
 * run as markup. "\u003c" is the same character to any JSON parser, so the
 * structured data search engines read is unchanged. Every inline JSON-LD block
 * must go through this function.
 */
export function serializeJsonLd(data: object): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}
