import { normalizeEventTitle } from "./eventTitle";

export function slugify(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** e.g. "kasst-culture-box-copenhagen-2026-09-19" */
export function eventSlug(title: string, venueName: string, startDatetime: string, city = "copenhagen"): string {
  const dateKey = startDatetime.slice(0, 10); // YYYY-MM-DD, wall-clock as stored
  return `${slugify(title)}-${slugify(venueName)}-${slugify(city)}-${dateKey}`;
}

/**
 * Slug of a newly created event row: the title's slug plus the event id,
 * e.g. "our-house-nye-party-e-f8d6e73e". Same convention as before (lowercase,
 * every run of other characters becomes "-"), but the title is NFKC-normalized
 * first so styled Unicode letters count as the plain letters they stand for,
 * and a title with nothing slug-able left gets "event-" instead of a bare
 * leading dash. Only used when a row is created: existing slugs never change.
 */
export function eventSlugWithId(title: string | null | undefined, eventId: string): string {
  const base = normalizeEventTitle(title ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${base || "event"}-${eventId}`;
}
