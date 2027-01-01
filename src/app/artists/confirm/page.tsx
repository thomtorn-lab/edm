import type { Metadata } from "next";
import Link from "next/link";
import { getPendingConfirmation } from "@/db/artistAlerts";
import { ARTIST_ALERTS_CONSENT_PURPOSE, ARTIST_ALERTS_CONSENT_TERMS } from "@/lib/artistAlerts/config";
import { isWellFormedToken } from "@/lib/artistAlerts/tokens";
import { withSafeErrors } from "@/lib/safeErrors";

export const metadata: Metadata = { title: "Confirm artist alerts", robots: { index: false } };
export const revalidate = 0;

/** GET-safe: loading performs no write. Only the button (POST) confirms, so link scanners can't. */
export default async function ConfirmArtistAlertsPage({ searchParams }: { searchParams: Promise<{ token?: string; invalid?: string }> }) {
  const { token, invalid } = await searchParams;
  if (!token || invalid) {
    return (
      <div className="mx-auto max-w-md px-4 py-12 text-center sm:px-6">
        <h1 className="font-display text-2xl font-extrabold uppercase tracking-tight text-text-primary">Link not valid</h1>
        <p className="mt-3 text-sm text-text-secondary">This confirmation link is invalid or has expired. You can sign up again on the Artists page.</p>
        <p className="mt-6 text-xs text-text-tertiary">
          <Link href="/artists" className="underline hover:text-text-secondary">Artists</Link>
        </p>
      </div>
    );
  }
  const waiting = isWellFormedToken(token) ? await withSafeErrors(() => getPendingConfirmation(token)) : null;
  return (
    <div className="mx-auto max-w-md px-4 py-12 text-center sm:px-6">
      <h1 className="font-display text-2xl font-extrabold uppercase tracking-tight text-text-primary">Confirm your Artist Alerts</h1>
      <p className="mt-3 text-sm text-text-secondary">{ARTIST_ALERTS_CONSENT_PURPOSE}</p>
      <p className="mt-3 text-sm text-text-secondary">{ARTIST_ALERTS_CONSENT_TERMS}</p>
      {waiting && waiting.length > 0 && (
        <div className="mt-3 break-words text-sm text-text-primary">
          <p id="waiting-artists">Artists:</p>
          <ul aria-labelledby="waiting-artists">
            {waiting.map((a) => (
              <li key={a.id}>{a.displayName}</li>
            ))}
          </ul>
        </div>
      )}
      <form method="POST" action="/api/artist-alerts/confirm" className="mt-6">
        <input type="hidden" name="token" value={token} />
        {waiting && <input type="hidden" name="artists" value={waiting.map((a) => a.id).join(",")} />}
        <button type="submit" className="rounded border border-accent bg-accent/10 px-5 py-2 text-sm font-semibold uppercase tracking-wide text-accent-strong hover:bg-accent/20">
          Confirm Artist Alerts
        </button>
      </form>
    </div>
  );
}
