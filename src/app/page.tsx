import type { Metadata } from "next";
import { buildShareMetadata, SITE_DEFAULT_DESCRIPTION, SITE_DEFAULT_TITLE } from "@/lib/shareMetadata";
import {
  getPreviewAvailabilityForEvents,
  getSoundcloudAvailabilityForEvents,
  getUpcomingPublishedEventsForList,
} from "@/lib/queries";
import { toHomepageEvent, upcomingForHomepage } from "@/lib/homepageEvents";
import ArtistAlertsBanner from "@/components/ArtistAlertsBanner";
import EventExplorer from "@/components/EventExplorer";
import NewsletterSignupForm from "@/components/NewsletterSignupForm";
import { isNewsletterEnabled } from "@/lib/newsletter/featureFlag";
import { artistAlertsMode, subscriptionsEnabled } from "@/lib/artistAlerts/config";

export const metadata: Metadata = {
  alternates: { canonical: "/" },
  // Title/description are the layout's site defaults; repeated here only so
  // the link preview also carries og:url.
  ...buildShareMetadata({ title: SITE_DEFAULT_TITLE, description: SITE_DEFAULT_DESCRIPTION, path: "/" }),
};

// Events are admin-editable now; always read the current DB state rather
// than serving a stale prerendered page after a publish/edit/hide.
export const revalidate = 0;

export default async function HomePage() {
  const artistAlerts = subscriptionsEnabled(artistAlertsMode());
  // Computed here (server request time, same as /venues/[slug]) rather than
  // left for the client to fill in post-hydration — see EventExplorer's
  // `serverNow` prop doc comment for why. The same instant decides which
  // events are still upcoming below, so the server never ships an event
  // EventExplorer's own isPastEvent check would immediately drop.
  const now = new Date();
  const serverNow = now.toISOString();
  // Only upcoming events, as the minimal HomepageEvent projection
  // (performance work, 2026-10-10): past events and fields nothing on the
  // page reads used to make up most of this page's HTML/RSC payload.
  // The query itself already leaves out events that are clearly over and
  // reads only the columns the list renders (Supabase egress work,
  // 2026-11-01); upcomingForHomepage still applies the exact rule.
  const events = upcomingForHomepage(await getUpcomingPublishedEventsForList(now), now);
  // Homepage VIDEO indicator (2026-09-26): batched reads for every event
  // combined (never per-event — see getPreviewAvailabilityForEvents), using
  // the exact same rule as the event-detail page (getEventYoutubePreview:
  // per-event admin override first, then the automated artist match), so the
  // indicator only ever shows when that event's own detail page would
  // actually render a video. No YouTube API call and no matcher
  // execution happen here — this only reads the existing cache table.
  // AUDIO indicator: the same kind of single batched read, for the
  // venue-provided SoundCloud links (see getSoundcloudAvailabilityForEvents).
  const [previewAvailability, audioAvailability] = await Promise.all([
    getPreviewAvailabilityForEvents(events),
    getSoundcloudAvailabilityForEvents(events),
  ]);
  const homepageEvents = events.map((event, i) => toHomepageEvent(event, previewAvailability[i], audioAvailability[i]));

  return (
    <div>
      {/* Artist Alerts entry point: homepage only, whenever /artists takes signups. */}
      {artistAlerts && <ArtistAlertsBanner />}
      {/* With the banner, the space above the headline's capitals equals the
          space between the banner and the divider (12px, 16px from sm); the
          headline's own line box adds about 2px. */}
      <div className={`mx-auto max-w-6xl px-4 pb-2 sm:px-6 ${artistAlerts ? "pt-2.5 sm:pt-3.5" : "pt-4 sm:pt-8"}`}>
        <h1 className="font-display text-2xl font-extrabold uppercase leading-none tracking-tight text-text-primary sm:text-[2rem]">
          Electronic music in Copenhagen
        </h1>
        {/* Below sm the last two sentences are an inline-block, so they start
            on a line of their own and still wrap freely on small screens.
            -mr-2: that line fills a 390px screen almost exactly, so it may run
            slightly into the page padding instead of wrapping. From sm only
            the last sentence is, so "Non-commercial." ends the first line. */}
        <p className="-mr-2 mt-1.5 max-w-xl text-pretty text-sm text-text-secondary sm:mr-0">
          A curated, up-to-date guide. Independent.{" "}
          <span className="inline-block sm:inline">
            <span className="whitespace-nowrap">Non-commercial.</span>{" "}
            <span className="sm:inline-block">Built for the love of electronic music.</span>
          </span>
        </p>
        {/* Newsletter signup (2026-10-05) — placed here, above
            EventExplorer's own sticky filter bar, deliberately: it costs
            one compact row of initial scroll height and then scrolls away
            like any other page content once browsing starts, rather than
            sitting inside/below the sticky bar where it would cost that
            space on every scroll position. Feature-flagged off by default
            (isNewsletterEnabled) until launch is approved — see
            src/lib/newsletter/featureFlag.ts. */}
        {isNewsletterEnabled() && (
          <div className="mt-4">
            <NewsletterSignupForm />
          </div>
        )}
      </div>
      <EventExplorer events={homepageEvents} serverNow={serverNow} artistAlerts={artistAlerts} />
    </div>
  );
}
