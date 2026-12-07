import type { Metadata } from "next";
import { buildShareMetadata, shareTitle } from "@/lib/shareMetadata";
import Link from "next/link";
import { notFound } from "next/navigation";
import ArtistAlertsForm from "@/components/ArtistAlertsForm";
import { listFollowableArtists } from "@/db/artistAppearances";
import { artistAlertsMode, subscriptionsEnabled } from "@/lib/artistAlerts/config";

export const revalidate = 0;

export async function generateMetadata(): Promise<Metadata> {
  const title = "Artists";
  const description = "Follow your favourite artists and get an email when they play in Copenhagen.";
  return {
    title,
    description,
    alternates: { canonical: "/artists" },
    ...buildShareMetadata({ title: shareTitle(title), description, path: "/artists" }),
    robots: artistAlertsMode() === "live" ? undefined : { index: false },
  };
}

/**
 * `?follow=<artist id>` opens the signup with that artist already chosen and
 * `?q=` with that text in the artist search — the homepage's empty search
 * result leads here (src/components/ArtistAlertsPrompt.tsx). An unknown id
 * is ignored.
 */
export default async function ArtistsPage({ searchParams }: { searchParams: Promise<{ unsubscribed?: string; follow?: string | string[]; q?: string | string[] }> }) {
  if (!subscriptionsEnabled(artistAlertsMode())) notFound();
  const { unsubscribed, follow, q } = await searchParams;
  const artists = await listFollowableArtists();
  const followed = typeof follow === "string" ? artists.find((a) => a.id === follow) : undefined;
  const initialQuery = !followed && typeof q === "string" ? q.trim().slice(0, 80) : "";
  return (
    <div className="mx-auto max-w-2xl px-4 py-8 sm:px-6 sm:py-12">
      <h1 className="font-display text-3xl font-extrabold uppercase leading-none tracking-tight text-accent sm:text-4xl">Artists</h1>
      <p className="mt-2 max-w-xl text-sm text-text-secondary">
        Follow your favourite artists. We&rsquo;ll email you when a new event with one of them is listed on Electronic CPH.
      </p>
      <p className="mt-2 max-w-xl text-xs text-text-tertiary">
        Already getting Artist Alerts?{" "}
        <Link href="/artists/manage" className="underline hover:text-text-secondary">
          Manage your artists
        </Link>
        .
      </p>
      {unsubscribed && (
        <p role="status" className="mt-4 text-sm text-text-secondary">
          You&rsquo;re unsubscribed and your data is deleted.
        </p>
      )}
      <ArtistAlertsForm mode="signup" artists={artists} initialSelected={followed ? [followed] : undefined} initialQuery={initialQuery} />
    </div>
  );
}
