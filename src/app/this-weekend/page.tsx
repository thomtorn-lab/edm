import type { Metadata } from "next";
import Link from "next/link";
import { getPreviewAvailabilityForEvents, getSoundcloudAvailabilityForEvents, getUpcomingPublishedEventsForList } from "@/lib/queries";
import { selectThisWeekendEvents, thisWeekendRange } from "@/lib/datetime";
import { formatWeekendRangeLabel } from "@/lib/format";
import { toHomepageEvent } from "@/lib/homepageEvents";
import { buildShareMetadata, shareTitle } from "@/lib/shareMetadata";
import { THIS_WEEKEND_CONTENT, THIS_WEEKEND_PATH } from "@/lib/thisWeekendPage";
import EventRow from "@/components/EventRow";
import EmptyState from "@/components/EmptyState";

// This weekend landing page (2026-11-29): the homepage's This weekend
// filter as one fixed, indexable URL. Which events it lists — and which
// Friday–Sunday it covers — is decided by the same shared datetime logic
// the filter uses (selectThisWeekendEvents / thisWeekendRange: Europe/
// Copenhagen, starts from Friday 00:00 to Monday 06:00), evaluated at request time, and
// rendered on the server with the same EventRow cards.

// Always read the current DB state and the current weekend.
export const revalidate = 0;

export const metadata: Metadata = {
  // absolute: the SEO title already carries the brand, so the root layout's
  // title template must not add it again.
  title: { absolute: THIS_WEEKEND_CONTENT.seoTitle },
  description: THIS_WEEKEND_CONTENT.description,
  alternates: { canonical: THIS_WEEKEND_PATH },
  ...buildShareMetadata({ title: shareTitle(THIS_WEEKEND_CONTENT.h1), description: THIS_WEEKEND_CONTENT.description, path: THIS_WEEKEND_PATH }),
};

export default async function ThisWeekendPage() {
  const now = new Date();
  const range = thisWeekendRange(now);
  const events = selectThisWeekendEvents(await getUpcomingPublishedEventsForList(now), now);
  // The same batched VIDEO/AUDIO reads as the homepage, so each card looks
  // exactly like it does under the homepage filter.
  const [previewAvailability, audioAvailability] = await Promise.all([
    getPreviewAvailabilityForEvents(events),
    getSoundcloudAvailabilityForEvents(events),
  ]);
  const rows = events.map((event, i) => toHomepageEvent(event, previewAvailability[i], audioAvailability[i]));

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6 sm:py-12">
      <Link href="/" className="text-xs font-medium uppercase tracking-wide text-text-tertiary hover:text-text-secondary">
        ← All events
      </Link>

      <h1 className="font-display mt-4 text-3xl font-extrabold uppercase leading-none tracking-tight text-text-primary sm:text-4xl">
        {THIS_WEEKEND_CONTENT.h1}
      </h1>
      <p className="mt-3 text-sm font-semibold text-accent" data-testid="weekend-dates">
        {formatWeekendRangeLabel(range)}
      </p>

      <div className="mt-6">
        {rows.length === 0 ? (
          <EmptyState
            title={THIS_WEEKEND_CONTENT.emptyTitle}
            hint={
              <Link href="/" className="underline underline-offset-2 hover:text-text-primary">
                All events
              </Link>
            }
          />
        ) : (
          <ul>
            {rows.map((event) => (
              <EventRow key={event.id} event={event} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
