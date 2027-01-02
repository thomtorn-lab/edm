import type { ReactNode } from "react";
import type { Metadata } from "next";
import { buildShareMetadata, shareTitle } from "@/lib/shareMetadata";
import Link from "next/link";
import AnalyticsConsentSettings from "@/components/AnalyticsConsentSettings";
import { artistAlertsMode, subscriptionsEnabled } from "@/lib/artistAlerts/config";
import { isNewsletterEnabled } from "@/lib/newsletter/featureFlag";

const title = "Privacy";
const description =
  "How Electronic CPH handles personal data: hosting, visitor statistics only with your consent, YouTube videos loaded only when you press play, and the contact forms.";

/**
 * Privacy page (GDPR review, 2026-10-30). Describes what the site does,
 * verified in code, plus facts the owner confirmed: hosting on Vercel's Pro
 * plan (since 2026-11; the page states the plan and makes no compliance
 * claim about it), Vercel Web Analytics
 * only after consent
 * (src/components/PrivacyAwareAnalytics.tsx, AnalyticsConsentSettings), the
 * session-storage "back to list" record, YouTube videos loaded only after
 * the visitor presses play (src/components/ArtistVideoPreview.tsx),
 * Contact/Suggest-an-event sent via Resend to our @electroniccph.com inbox
 * (mail hosting at Simply.com) and deleted
 * after 6 months, the Supabase database in the EU (Paris), and artist data
 * built from public listings. The Artist Alerts section (2026-11-09) shows
 * whenever Artist Alerts takes signups (ARTIST_ALERTS_MODE test or live);
 * its retention periods are LIMITS in src/lib/artistAlerts/config.ts.
 *
 * The assessments behind the Artist Alerts signup's legal basis and the
 * Art. 14 exemption for artists are in docs/gdpr-assessments.md (2027-01-02).
 *
 * Deliberately not stated, because it can't be verified from here:
 * how long Vercel's and Resend's own logs are kept, and whether Vercel's
 * platform sets a cookie of its own — hence "Electronic CPH itself doesn't
 * set cookies", not "no cookies".
 */
export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: "/privacy" },
  ...buildShareMetadata({ title: shareTitle(title), description, path: "/privacy" }),
};

const linkClass = "underline hover:text-text-primary";

function SectionHeading({ children }: { children: ReactNode }) {
  return (
    <h2 className="mt-10 text-[11px] font-semibold uppercase tracking-wide text-text-tertiary">{children}</h2>
  );
}

export default function PrivacyPage() {
  const artistAlerts = subscriptionsEnabled(artistAlertsMode());
  return (
    <div className="mx-auto max-w-2xl px-4 py-8 sm:px-6 sm:py-12">
      <h1 className="font-display text-3xl font-extrabold uppercase leading-none tracking-tight text-text-primary sm:text-4xl">
        Privacy
      </h1>

      <div className="mt-6 space-y-4 text-sm leading-relaxed text-text-secondary">
        <p>
          Electronic CPH is a non-commercial hobby project run by Thomas Tornerup, who is the data controller
          for the personal data described on this page. For any privacy question or to exercise any of the
          rights below, use{" "}
          <Link href="/contact" className={linkClass}>Contact</Link>.
        </p>
      </div>

      <SectionHeading>When you visit the site</SectionHeading>
      <div className="mt-2 space-y-3 text-sm leading-relaxed text-text-secondary">
        <p>
          To deliver pages and protect the site against abuse, our hosting provider, Vercel, processes your IP
          address, information about your browser and the address of the page you request. The legal basis is
          our legitimate interest in running a working and secure website (GDPR Art. 6(1)(f)). We don&rsquo;t save
          this information in our own database. Vercel keeps technical logs for a limited time, set by its
          retention periods for our plan.
        </p>
      </div>

      <SectionHeading>
        <span id="statistics" className="scroll-mt-4">Visitor statistics</span>
      </SectionHeading>
      <div className="mt-2 space-y-3 text-sm leading-relaxed text-text-secondary">
        <p>
          Only if you allow it, we use Vercel Web Analytics to count page views and see which pages are
          popular. Until you press &ldquo;Allow&rdquo;, the analytics script isn&rsquo;t loaded and nothing is
          sent. According to Vercel, it sets no cookies and counts visitors using a hash of request data that
          is reset every day, so visitors can&rsquo;t be followed from one day to the next or across other
          websites. Before anything is sent, we remove any query string from the page address. We only see
          aggregated numbers. According to Vercel, the hash is discarded after 24 hours. We can see the
          statistics reports for at least 12 months on our plan. That is how long the reports are available, not a
          deletion deadline: we haven&rsquo;t been able to confirm when Vercel finally deletes the underlying
          statistics. The legal basis is your consent (GDPR Art. 6(1)(a)). We don&rsquo;t use
          advertising, tracking pixels or any other analytics.
        </p>
        <p>You can change your choice at any time here. Declining after allowing stops sending immediately.</p>
        <AnalyticsConsentSettings />
      </div>

      <SectionHeading>Cookies and browser storage</SectionHeading>
      <div className="mt-2 space-y-3 text-sm leading-relaxed text-text-secondary">
        <p>
          Electronic CPH itself doesn&rsquo;t set cookies. Your choice about visitor statistics is saved in
          your browser&rsquo;s local storage (only the choice, the version of this wording and when you made
          it), so we don&rsquo;t ask again on every page; it stays until you change it or clear your browser
          data. When you open an event from the event list, your
          browser remembers which list view you came from (in session storage, for up to two hours and only in
          that browser tab), so &ldquo;All events&rdquo; takes you back to it. This stays on your device, is
          never sent to us, and is gone when you close the tab.
        </p>
      </div>

      <SectionHeading>YouTube videos</SectionHeading>
      <div className="mt-2 space-y-3 text-sm leading-relaxed text-text-secondary">
        <p>
          Some event pages offer a YouTube video for one of the artists. Nothing is loaded from YouTube until
          you press the video&rsquo;s play button. When you do, the video is loaded from YouTube in its
          privacy-enhanced mode: Google receives your IP address and information about your browser, and may
          store information on your device. By pressing play you consent to this for that video (GDPR Art.
          6(1)(a)); we don&rsquo;t remember the choice, so each video asks again. What Google does with the
          data once the video is loaded is covered by{" "}
          <a href="https://policies.google.com/privacy" className={linkClass} rel="noopener noreferrer">
            Google&rsquo;s Privacy Policy
          </a>
          .
        </p>
      </div>

      <SectionHeading>Contact and event suggestions</SectionHeading>
      <div className="mt-2 space-y-3 text-sm leading-relaxed text-text-secondary">
        <p>
          If you use <Link href="/contact" className={linkClass}>Contact</Link> or{" "}
          <Link href="/suggest-event" className={linkClass}>Suggest an event</Link>, what you submit (your name,
          email address and message, or the event details, your email address and note) is sent by email via
          our email-sending provider, Resend, to our @electroniccph.com inbox, which is hosted by Simply.com.
          It isn&rsquo;t stored in our website database and is used only to reply to you or review your
          suggestion. Your IP address is used briefly in server memory to
          block repeated automated submissions and isn&rsquo;t stored. The legal basis is our legitimate
          interest in answering enquiries and keeping the calendar accurate (GDPR Art. 6(1)(f)). We delete
          messages from our inbox 6 months after our last exchange with you. Resend keeps its own copy of the
          emails it sends: according to Resend, for 30 days on its Free, Pro and Scale plans.
        </p>
      </div>

      <SectionHeading>Artists and event information</SectionHeading>
      <div className="mt-2 space-y-3 text-sm leading-relaxed text-text-secondary">
        <p>
          The calendar is built from publicly available listings from venues, promoters and ticketing services,
          which include the names of performing artists and DJs. We may add a public YouTube video found via
          Google&rsquo;s YouTube Data API or chosen by us, genre information from Discogs, and SoundCloud
          profile links found via Discogs, published by a venue in its own lineup or added by us. The legal basis is our legitimate
          interest in providing an accurate and useful event guide (GDPR Art. 6(1)(f)).
          {artistAlerts &&
            " If a visitor asks us to add an artist, we also store the name and any Spotify or SoundCloud link they give us."}
        </p>
        <p>
          We keep event and artist information for as long as it is used in the event guide, which includes
          events that have taken place. It isn&rsquo;t deleted automatically after a fixed period. Video titles
          and channel names from YouTube are refreshed or deleted within 30 days.
        </p>
        <p>
          If we are already in contact with an artist, we refer them to this page. We don&rsquo;t
          systematically collect contact details for artists. Where we have none, finding them only to inform
          each artist would in our assessment take a disproportionate effort (GDPR Art. 14(5)(b)), so we give the
          information here instead. If you&rsquo;re an
          artist and want a video or link removed or corrected, or want to object, use{" "}
          <Link href="/contact" className={linkClass}>Contact</Link> and we&rsquo;ll act on it.
        </p>
      </div>

      {isNewsletterEnabled() && (
        <>
          <SectionHeading>Newsletter</SectionHeading>
          <div className="mt-2 space-y-3 text-sm leading-relaxed text-text-secondary">
            <p>
              If you sign up for the weekly newsletter, we store your email address and, if you choose, your
              genre preferences in our application database. We do not deliberately collect or use your IP
              address or other identifiers for newsletter personalization or marketing purposes.
            </p>
            <p>
              The legal basis for this processing is your consent, given by confirming via the link we email
              you. You can withdraw your consent at any time using the unsubscribe link in every newsletter.
            </p>
            <p>
              Unsubscribing deletes your email address and genre preferences from our application database
              immediately.
            </p>
            <p>
              Our hosting, database and email-sending providers may process standard technical logs or
              backups as part of operating their services, subject to their own retention and
              data-processing terms.
            </p>
            <p>We do not use open or click tracking in newsletter emails.</p>
            <p>
              Sending is handled by Resend as our email processor. We keep a short record of each
              week&rsquo;s send for up to 30 days to troubleshoot delivery problems, then delete it
              automatically. An unconfirmed signup that is never confirmed is also deleted automatically
              after 30 days.
            </p>
          </div>
        </>
      )}

      {artistAlerts && (
        <>
          <SectionHeading>Artist Alerts</SectionHeading>
          <div className="mt-2 space-y-3 text-sm leading-relaxed text-text-secondary">
            <p>
              If you sign up for Artist Alerts, we store your email address, the artists you follow, any artists
              you ask us to add (name and an optional Spotify or SoundCloud link), and when you confirmed. We use
              this only to email you when a new event with one of your artists is listed.
            </p>
            <p>
              Before you confirm your signup, we temporarily store your email address and artist selections to
              verify your email address and complete your registration. The legal basis is our legitimate interest
              in operating a secure signup process (GDPR Art. 6(1)(f)). Once you confirm, the legal basis for
              sending Artist Alerts is your consent (GDPR Art. 6(1)(a)).
            </p>
            <p>
              Once your registration is confirmed, you can manage your artists or unsubscribe using the links in
              your Artist Alerts emails.
            </p>
            <p>
              Unsubscribing deletes your email address and your followed artists immediately, and we send you one
              last email to confirm it. A signup that is never confirmed is deleted after 7 days, and so are artists picked with your address that you never
              add. We keep a short record of each alert sent for 30 days, or until
              the event has taken place if that is later, to avoid duplicate alerts and troubleshoot delivery, then
              delete it automatically.
            </p>
            <p>
              If artists are picked on the signup form with an address that is already confirmed, we store them
              until the subscriber adds them using the link we email. Until then they aren&rsquo;t followed and
              trigger no alerts, and if they aren&rsquo;t added, they are deleted after 7 days. The legal basis is
              our legitimate interest in letting only the owner of the address change its alerts (GDPR Art.
              6(1)(f)).
            </p>
            <p>
              These deletions apply to our own database. Sending is handled by Resend as our email processor, and
              Resend separately keeps the emails it has sent, including your email address and the content.
              According to Resend, it keeps them for 30 days on its Free, Pro and Scale plans. Unsubscribing, or
              not confirming, doesn&rsquo;t delete them sooner. We do not use open or click tracking in Artist
              Alerts emails.
            </p>
          </div>
        </>
      )}

      <SectionHeading>Service providers and transfers</SectionHeading>
      <div className="mt-2 space-y-3 text-sm leading-relaxed text-text-secondary">
        <p>We use these providers:</p>
        <ul className="list-disc space-y-1 pl-5">
          <li>Vercel Inc. (USA) — hosting and visitor statistics, on Vercel&rsquo;s Pro plan</li>
          <li>
            Supabase — the database for event information
            {artistAlerts &&
              " and for Artist Alerts (email addresses, chosen artists, confirmations and records of emails sent)"}
            , hosted in the EU (Paris), under Supabase&rsquo;s data processing addendum
          </li>
          <li>
            Resend Inc. (USA) — sending Contact and Suggest-an-event messages to our inbox
            {artistAlerts && ", and sending Artist Alerts emails"}
          </li>
          <li>Simply.com — hosting of our @electroniccph.com email inbox</li>
        </ul>
        <p>
          Google also receives data when you load a YouTube video, as described above. Vercel, Resend and Google
          may process personal data outside the EU/EEA, including in the USA, and Supabase may do so for
          limited parts of its service. Vercel and Resend state that they are certified under the EU-U.S. Data
          Privacy Framework, and Supabase&rsquo;s data processing addendum uses the EU Standard Contractual
          Clauses. Use <Link href="/contact" className={linkClass}>Contact</Link> if you have questions about
          these transfers.
        </p>
      </div>

      <SectionHeading>Your rights</SectionHeading>
      <div className="mt-2 space-y-3 text-sm leading-relaxed text-text-secondary">
        <p>
          You have the right to access, correct or erase your personal data, to restrict its processing, to
          data portability, and to object to processing based on our legitimate interests. Where processing is
          based on consent, you can withdraw it at any time. Use{" "}
          <Link href="/contact" className={linkClass}>Contact</Link> for any of these requests; we reply within
          one month. You also have the right to lodge a complaint with the Danish Data Protection Agency
          (Datatilsynet).
        </p>
      </div>

      <SectionHeading>Changes</SectionHeading>
      <div className="mt-2 space-y-3 text-sm leading-relaxed text-text-secondary">
        <p>
          If we ever add tracking that requires your consent, this page is updated first, and we&rsquo;ll ask
          for your consent before it&rsquo;s activated.
        </p>
      </div>

      <p className="mt-10 text-xs text-text-tertiary">
        <Link href="/" className="underline hover:text-text-secondary">Back to the calendar</Link>
      </p>
    </div>
  );
}
