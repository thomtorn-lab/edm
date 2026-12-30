"use client";

import Link from "next/link";
import { useId, useState, type FormEvent } from "react";
import { BUTTON, INPUT } from "./ArtistAlertsForm";
import ResendArtistAlertsEmail from "./ResendArtistAlertsEmail";
import { isValidEmail } from "@/lib/validation";

type Props =
  /** A known artist (`/artists?follow=<id>`): only the email is left. */
  | { kind: "follow"; artist: { id: string; displayName: string; disambiguation?: string | null } }
  /** No artist matches the homepage search (`/artists?q=` with no match): ask for it. */
  | { kind: "request"; name: string };

const LABEL = "text-[11px] font-semibold uppercase tracking-wide text-text-tertiary";
const EYEBROW = "font-display text-lg font-bold uppercase leading-none tracking-tight text-accent";
const H1 = "font-display text-3xl font-extrabold uppercase leading-none tracking-tight text-text-primary sm:text-4xl";
const FOOTNOTE = "text-xs text-text-tertiary";

/**
 * Focused Artist Alerts signup for one artist, reached from the homepage's
 * empty search (2026-12-07). One form, one action, through the same
 * /api/artist-alerts/subscribe as the Artists page, so new and existing
 * subscribers are handled exactly as there (confirmation email, or the
 * manage link where the pick waits). That answer never says which applied,
 * only whether an email was sent now or an earlier one covers the pick.
 */
export default function ArtistAlertsFocusedForm(props: Props) {
  const id = useId();
  const [name, setName] = useState(props.kind === "request" ? props.name : "");
  const [profileUrl, setProfileUrl] = useState("");
  const [email, setEmail] = useState("");
  const [company, setCompany] = useState("");
  const [status, setStatus] = useState<"idle" | "submitting" | "success" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const [emailSent, setEmailSent] = useState(true);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const artistName = name.trim();
    if (props.kind === "request" && artistName.length < 2) return fail("Enter the artist's name.");
    if (!isValidEmail(email)) return fail("Enter a valid email address.");
    setStatus("submitting");
    setError(null);
    const body =
      props.kind === "follow"
        ? { email, company, artistIds: [props.artist.id], requests: [] }
        : { email, company, artistIds: [], requests: [{ name: artistName, profileUrl: profileUrl.trim() }] };
    try {
      const res = await fetch("/api/artist-alerts/subscribe", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string; emailSent?: boolean } | null;
      if (!res.ok || !data?.ok) return fail(data?.error ?? "Something went wrong. Please try again in a moment.");
      setEmailSent(data.emailSent !== false);
      setStatus("success");
    } catch {
      fail("Something went wrong. Please try again in a moment.");
    }
  }

  function fail(message: string) {
    setStatus("error");
    setError(message);
  }

  if (status === "success") {
    return (
      <div className="space-y-5" role="status">
        <div className="space-y-2.5">
          <p className={EYEBROW}>Artist Alerts</p>
          <h1 className={H1}>Check your inbox</h1>
        </div>
        <div className="space-y-2">
          <p className="text-sm text-text-secondary">
            {emailSent
              ? "Your artist is saved, and we’ve sent you an email. Follow the link to get started."
              : "Your artist is saved. We haven’t sent a new email: use the link in our latest one."}
          </p>
          <p className={FOOTNOTE}>Can&rsquo;t find the email? Check your spam folder.</p>
          <ResendArtistAlertsEmail email={email.trim()} />
        </div>
        <Link href="/artists" className={`${BUTTON} inline-flex min-h-11 items-center gap-1`}>
          Find more artists <span aria-hidden="true">→</span>
        </Link>
      </div>
    );
  }

  const heading = props.kind === "follow" ? props.artist.displayName : name.trim() || props.name;
  return (
    <div className="space-y-5">
      <div className="space-y-2.5">
        <p className={EYEBROW}>Artist Alerts</p>
        <h1 className={`${H1} break-words`}>{heading}</h1>
        {props.kind === "follow" && props.artist.disambiguation && <p className="text-sm text-text-tertiary">{props.artist.disambiguation}</p>}
      </div>
      <p className="text-sm text-text-secondary">
        {props.kind === "follow"
          ? `Get notified by email when a new Copenhagen event featuring ${props.artist.displayName} is added.`
          : "This artist isn’t in our database yet. Help us identify the artist and we’ll email you once the artist has been added."}
      </p>
      <form onSubmit={onSubmit} noValidate className="space-y-3.5">
        {props.kind === "request" && (
          <>
            <div className="space-y-1.5">
              <label htmlFor={`${id}-name`} className={LABEL}>
                Artist name
              </label>
              <input id={`${id}-name`} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="off" className={INPUT} />
            </div>
            <div className="space-y-1.5">
              <label htmlFor={`${id}-url`} className={LABEL}>
                Spotify or SoundCloud URL (optional)
              </label>
              <input id={`${id}-url`} type="url" inputMode="url" value={profileUrl} onChange={(e) => setProfileUrl(e.target.value)} maxLength={300} autoComplete="off" className={INPUT} />
            </div>
          </>
        )}
        <div className="space-y-1.5">
          <label htmlFor={`${id}-email`} className={LABEL}>
            Your email address
          </label>
          <div className={props.kind === "follow" ? "flex flex-col gap-2 sm:flex-row" : ""}>
            <input
              id={`${id}-email`}
              type="email"
              inputMode="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className={`${INPUT} ${props.kind === "follow" ? "sm:w-72" : ""}`}
            />
            {props.kind === "follow" && (
              <button type="submit" disabled={status === "submitting"} className={`${BUTTON} min-h-11 sm:min-h-0`}>
                {status === "submitting" ? "…" : "Get notified"}
              </button>
            )}
          </div>
        </div>
        {/* Spam trap: not rendered (display:none), so browsers and password managers don't autofill it; simple bots still fill it. */}
        <div hidden aria-hidden="true">
          <input type="text" name="company" value={company} onChange={(e) => setCompany(e.target.value)} tabIndex={-1} autoComplete="off" />
        </div>
        {props.kind === "request" && (
          <button type="submit" disabled={status === "submitting"} className={`${BUTTON} min-h-11 w-full sm:w-auto`}>
            {status === "submitting" ? "…" : "Request artist"}
          </button>
        )}
        {error && (
          <p role="alert" className="text-xs text-status-bad">
            {error}
          </p>
        )}
      </form>
      {props.kind === "follow" && (
        <div className="space-y-2">
          <p className={FOOTNOTE}>Every email includes a link to manage your artists or unsubscribe.</p>
          <p className={FOOTNOTE}>
            Already getting Artist Alerts?{" "}
            <Link href="/artists/manage" className="underline hover:text-text-secondary">
              Manage your artists
            </Link>
            .
          </p>
        </div>
      )}
    </div>
  );
}
