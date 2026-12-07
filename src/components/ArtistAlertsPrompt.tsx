"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { ArtistLookupMatch } from "@/lib/artistAlerts/lookup";

/** Wait this long after the last keystroke before asking the server. */
export const ARTIST_LOOKUP_DEBOUNCE_MS = 300;

function parseMatch(value: unknown): ArtistLookupMatch | null {
  if (typeof value !== "object" || value === null) return null;
  const { id, displayName, upcomingEvents } = value as Record<string, unknown>;
  if (typeof id !== "string" || typeof displayName !== "string" || typeof upcomingEvents !== "number") return null;
  return { id, displayName, upcomingEvents };
}

/**
 * Asks /api/artist-alerts/lookup whether `query` is exactly one followable
 * artist. `null` = don't look up. The answer is kept together with the
 * query it answers and only used while that is still the query, and the
 * request for a query the visitor has moved on from is aborted — so a late
 * answer can never show an artist from an earlier search. Any failure is
 * "no match" (the general prompt).
 */
export function useArtistLookup(query: string | null): { pending: boolean; match: ArtistLookupMatch | null } {
  const [result, setResult] = useState<{ query: string; match: ArtistLookupMatch | null } | null>(null);

  useEffect(() => {
    if (query === null) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      let match: ArtistLookupMatch | null = null;
      try {
        const res = await fetch(`/api/artist-alerts/lookup?q=${encodeURIComponent(query)}`, { signal: controller.signal });
        if (res.ok) match = parseMatch(((await res.json()) as { match?: unknown } | null)?.match);
      } catch {
        match = null;
      }
      if (!controller.signal.aborted) setResult({ query, match });
    }, ARTIST_LOOKUP_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  if (query === null) return { pending: false, match: null };
  return result?.query === query ? { pending: false, match: result.match } : { pending: true, match: null };
}

/**
 * Artist Alerts in the homepage's empty search result (2026-12-07), in the
 * homepage banner's look (ArtistAlertsBanner) with the Artists page's button
 * style. Both lead into the existing signup on /artists: with an artist, it
 * opens with that artist already chosen (`?follow=`); without one, with the
 * search text in the artist search (`?q=`).
 */
export default function ArtistAlertsPrompt({ artist, query }: { artist: { id: string; displayName: string } | null; query: string }) {
  const href = artist ? `/artists?follow=${encodeURIComponent(artist.id)}` : `/artists?q=${encodeURIComponent(query)}`;
  return (
    <div className="flex w-full max-w-3xl flex-col gap-3 border border-border-strong bg-accent/10 px-3 py-3.5 md:flex-row md:items-center md:gap-6 md:px-4">
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <p className="font-display text-lg font-bold uppercase leading-none tracking-tight text-accent">Artist Alerts</p>
        <p className="text-[13px] leading-snug text-text-secondary sm:text-sm">
          {artist
            ? `Get notified when a new Copenhagen event featuring ${artist.displayName} is added.`
            : "Follow your favourite artists and get notified when new Copenhagen events featuring them are added."}
        </p>
      </div>
      <Link
        href={href}
        className="flex min-h-11 shrink-0 items-center justify-center gap-1 rounded border border-accent bg-accent/10 px-3.5 py-2 text-center text-xs font-semibold uppercase tracking-wide text-accent-strong hover:bg-accent/20 md:min-h-0"
      >
        {artist ? (
          `Follow ${artist.displayName}`
        ) : (
          <>
            Find artists <span aria-hidden="true">→</span>
          </>
        )}
      </Link>
    </div>
  );
}
