import Link from "next/link";

/**
 * Homepage-only entry point to Artist Alerts (2026-11-12). The whole banner
 * is one link to /artists; "Find artists" is part of it, not a button.
 *
 * Mobile (below md, 2026-12-25): one compact line — "ARTIST ALERTS", "Follow
 * artists. Get alerts." and the arrow at the far right. It fits from 320px;
 * on anything narrower the text wraps rather than being cut off.
 *
 * Desktop (md+): unchanged since 2026-11-12 — one line, full-width band with
 * the content on the page's max-w-6xl column: label, explanation, "Find
 * artists →" at the right.
 *
 * Part of the header section (2026-12-25): a full-width band
 * directly under the navigation at every size, with no side borders. The
 * header's own divider sits 12px below the banner and closes the header
 * section: this wrapper draws it, and Header.tsx hides its line while
 * data-header-banner is on the page. The content uses the page's side padding (16/24px), so it lines up with the
 * logo and the page text.
 */
export default function ArtistAlertsBanner() {
  return (
    <div data-header-banner className="border-b border-border pb-3">
      <Link
        href="/artists"
        className="block border-y border-border-strong bg-accent/10 transition-colors md:hover:bg-accent/15"
      >
        {/* Mobile layout (below md): everything on one line. */}
        <span className="flex items-center gap-x-3 px-4 py-2.5 sm:px-6 md:hidden">
          <span className="shrink-0 font-display text-base font-bold uppercase leading-none tracking-tight text-accent">Artist Alerts</span>
          <span className="min-w-0 flex-1 text-xs text-text-secondary">Follow artists. Get alerts.</span>
          <span aria-hidden="true" className="-mr-px shrink-0 text-base font-semibold leading-none text-accent">
            →
          </span>
        </span>
        {/* Desktop layout (md+), exactly as before. */}
        <span className="mx-auto hidden max-w-6xl flex-wrap items-center gap-x-4 gap-y-1.5 px-3 py-2 md:flex md:min-h-[50px] md:flex-nowrap md:gap-x-6 md:px-6 md:py-0">
          <span className="order-1 shrink-0 font-display text-lg font-bold uppercase leading-none tracking-tight text-accent">
            Artist Alerts
          </span>
          <span className="order-2 ml-auto shrink-0 text-xs font-semibold uppercase tracking-wide text-accent md:order-3">
            Find artists <span aria-hidden="true">→</span>
          </span>
          <span className="order-3 basis-full text-[11px] leading-snug text-text-secondary sm:text-xs md:text-sm md:order-2 md:flex-1 md:basis-auto">
            Get email alerts for new events with artists you follow.
          </span>
        </span>
      </Link>
    </div>
  );
}
