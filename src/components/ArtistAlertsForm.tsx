"use client";

import Link from "next/link";
import { useMemo, useState, type FormEvent } from "react";
import PrivacyPolicyLink from "./PrivacyPolicyLink";
import ResendArtistAlertsEmail from "./ResendArtistAlertsEmail";
import { isValidEmail } from "@/lib/validation";
import { LIMITS } from "@/lib/artistAlerts/config";
import { MAX_ARTISTS_MANAGE_MESSAGE, MAX_ARTISTS_MESSAGE, MAX_REQUESTS_MESSAGE, SAVED_EMAIL_SENT_MESSAGE, SAVED_NO_EMAIL_MESSAGE } from "@/lib/artistAlerts/messages";
import { artistSearchKey, artistsMatching, artistsStartingWith } from "@/lib/artistAlerts/artistSearch";

export interface ArtistOption {
  id: string;
  displayName: string;
  disambiguation: string | null;
  upcomingEvents: number;
}

interface FollowedArtist {
  artistId: string;
  displayName: string;
  state: "active" | "awaiting_confirmation" | "awaiting_verification" | "not_found";
}

interface RequestPick {
  name: string;
  profileUrl?: string | null;
}

type Status = "idle" | "submitting" | "success" | "error";

export const INPUT =
  "w-full min-w-0 rounded border border-border-strong bg-surface-1 px-3 py-1.5 text-base leading-5 text-text-primary placeholder:text-text-tertiary focus:border-accent sm:text-sm";
export const BUTTON =
  "shrink-0 rounded border border-accent bg-accent/10 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-accent-strong hover:bg-accent/20 disabled:opacity-50";
const QUIET_BUTTON = "shrink-0 rounded border border-border-strong px-2.5 py-1 text-xs font-semibold uppercase tracking-wide text-text-secondary hover:text-text-primary";

const STATE_LABEL: Record<FollowedArtist["state"], string> = {
  active: "Following",
  awaiting_confirmation: "Not confirmed yet",
  awaiting_verification: "Pending",
  not_found: "Couldn't be added",
};

const normalize = artistSearchKey;
const requestKey = (r: { name: string; profileUrl: string }) => `${normalize(r.name)} ${r.profileUrl}`;

/**
 * The Artists page and the manage page share this one component (no new
 * event components): search the artist list, pick artists, or ask for one
 * that is not on the site yet. In "signup" mode it ends with the email field
 * and posts to /api/artist-alerts/subscribe; in "manage" mode it edits the
 * subscriber's follows through the token from their email.
 */
export default function ArtistAlertsForm(
  props:
    | {
        artists: ArtistOption[];
        mode: "signup";
        initialQuery?: string;
        /** Arriving from the homepage's empty search (`/artists?q=`): no email form; Follow opens the focused signup (`?follow=`) and "Request an artist" the focused request (`?request=`). */
        followLinks?: boolean;
      }
    | { artists: ArtistOption[]; mode: "manage"; token: string; followed: FollowedArtist[]; suggestions?: { artistId: string; displayName: string; requested: boolean }[]; picks?: { artists: ArtistOption[]; requests: RequestPick[] } },
) {
  const { artists } = props;
  const followedIds = new Set(props.mode === "manage" ? props.followed.map((f) => f.artistId) : []);
  const [query, setQuery] = useState(props.mode === "signup" ? (props.initialQuery ?? "") : "");
  const [selected, setSelected] = useState<ArtistOption[]>([]);
  const [requests, setRequests] = useState<{ name: string; profileUrl: string }[]>([]);
  const [requestName, setRequestName] = useState("");
  const [requestUrl, setRequestUrl] = useState("");
  const [email, setEmail] = useState("");
  const [company, setCompany] = useState("");
  const [status, setStatus] = useState<Status>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [requestOpen, setRequestOpen] = useState(false);
  /** What this visit has saved, and for which address: the server can't say that a list is full without revealing something about the address. */
  const [saved, setSaved] = useState<{ email: string; artists: ArtistOption[]; requests: { name: string; profileUrl: string }[] } | null>(null);
  /** The email field: before the first save, and again after "Change". */
  const [editingEmail, setEditingEmail] = useState(true);
  /** Where the one message is shown: above the search (saves and new emails) or by the button (what stopped a save). */
  const [messageOnTop, setMessageOnTop] = useState(false);

  const matches = useMemo(() => {
    const pool = artists.filter((a) => !followedIds.has(a.id) && !selected.some((s) => s.id === a.id));
    // Search-only: no default list, so the page works however many artists exist.
    return artistsStartingWith(pool, query).slice(0, 24);
    // followedIds is derived from props and stable for this render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [artists, query, selected]);

  // "Nothing found" means no artist on the site has the text anywhere in its
  // name (so searching a surname doesn't suggest requesting a listed artist),
  // not that every match
  // is already chosen or followed: otherwise picking the last match with
  // Follow would open the request form as if the artist did not exist.
  const nothingFound = useMemo(() => query.trim().length >= 2 && artistsMatching(artists, query).length === 0, [artists, query]);
  const showRequest = requestOpen || nothingFound || requestName !== "";
  const chosenCount = selected.length + requests.length;
  const [requestError, setRequestError] = useState<string | null>(null);

  /**
   * One artist is either followed or requested, never both: a request whose
   * name matches an artist already on the site (or already chosen) is only
   * accepted with a profile link, which marks it as a different artist of
   * the same name.
   */
  function requestProblem(name: string, profileUrl: string): string | null {
    if (name.length < 2) return "Enter the artist's name.";
    const key = normalize(name);
    const followedNames = props.mode === "manage" ? props.followed.map((f) => normalize(f.displayName)) : [];
    if (followedNames.includes(key) || requests.some((r) => normalize(r.name) === key)) return `You already have ${name} on your list.`;
    if (!profileUrl && (artists.some((a) => normalize(a.displayName) === key) || selected.some((a) => normalize(a.displayName) === key))) {
      return `${name} is already on Electronic CPH — search for them above. If you mean a different artist with the same name, add their Spotify or SoundCloud link.`;
    }
    return null;
  }

  function onRequest() {
    const name = requestName.trim() || query.trim();
    const profileUrl = requestUrl.trim();
    const problem = requestProblem(name, profileUrl);
    setRequestError(problem);
    setMessage(null); // one message at a time
    if (problem) return;
    if (props.mode === "manage") {
      void saveManage({ requests: [{ name, profileUrl }] });
      return;
    }
    if (requests.length >= 10) return;
    setRequests([...requests, { name, profileUrl }]);
    setRequestName("");
    setRequestUrl("");
    setQuery("");
    setRequestOpen(false);
  }

  async function submit(path: string, body: Record<string, unknown>, successMessage: (data: { emailSent?: boolean }) => string) {
    setStatus("submitting");
    setMessage(null);
    setMessageOnTop(false);
    setRequestError(null);
    try {
      const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string; emailSent?: boolean } | null;
      if (!res.ok || !data?.ok) {
        setStatus("error");
        setMessage(data?.error ?? "Something went wrong. Please try again in a moment.");
        return false;
      }
      setStatus("success");
      setMessage(successMessage(data));
      setMessageOnTop(props.mode === "signup");
      return true;
    } catch {
      setStatus("error");
      setMessage("Something went wrong. Please try again in a moment.");
      return false;
    }
  }

  /** Another address: what this visit saved is chosen again, and goes to the new address only when the visitor saves. */
  function changeEmail() {
    if (!saved) return;
    setSelected((now) => [...saved.artists, ...now.filter((a) => !saved.artists.some((s) => s.id === a.id))]);
    setRequests((now) => [...saved.requests, ...now.filter((r) => !saved.requests.some((s) => requestKey(s) === requestKey(r)))]);
    setEditingEmail(true);
    setStatus("idle");
    setMessage(null);
  }

  async function handleSignup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessageOnTop(false);
    setRequestError(null);
    if (chosenCount === 0) {
      setStatus("error");
      setMessage("Choose at least one artist.");
      return;
    }
    if (!isValidEmail(email)) {
      setStatus("error");
      setMessage("Enter a valid email address.");
      return;
    }
    const ok = await saveSignup(selected, requests);
    if (!ok) return;
    setEditingEmail(false);
    // Ready for more artists: clear what was sent,
    // but keep anything the visitor picked while the request was under way.
    setSelected((now) => now.filter((a) => !selected.includes(a)));
    setRequests((now) => now.filter((r) => !requests.includes(r)));
    setQuery("");
    setRequestName("");
    setRequestUrl("");
    setRequestError(null);
    setRequestOpen(false);
  }

  /** After the first save, Follow saves the artist at once. One that couldn't be saved stays chosen, with "Save artists" to try again. */
  async function followNow(artist: ArtistOption) {
    const ok = await saveSignup([artist], []);
    if (!ok) setSelected((now) => [...now, artist]);
  }

  /** Saves for the address in the form. A visit's earlier saves count towards the limits. */
  async function saveSignup(newArtists: ArtistOption[], newRequests: { name: string; profileUrl: string }[]): Promise<boolean> {
    const address = email.trim().toLowerCase();
    const earlier = saved?.email === address ? saved : { artists: [], requests: [] };
    const total = {
      email: address,
      artists: [...earlier.artists.filter((a) => !newArtists.some((s) => s.id === a.id)), ...newArtists],
      requests: [...earlier.requests.filter((r) => !newRequests.some((s) => requestKey(s) === requestKey(r))), ...newRequests],
    };
    const tooMany = total.requests.length > LIMITS.maxPendingRequestsPerSubscriber ? MAX_REQUESTS_MESSAGE : total.artists.length + total.requests.length > LIMITS.maxFollowsPerSubscriber ? MAX_ARTISTS_MESSAGE : null;
    if (tooMany) {
      setStatus("error");
      setMessage(tooMany);
      return false;
    }
    const ok = await submit(
      "/api/artist-alerts/subscribe",
      { email, company, artistIds: newArtists.map((a) => a.id), requests: newRequests },
      (data) => (data.emailSent === false ? SAVED_NO_EMAIL_MESSAGE : SAVED_EMAIL_SENT_MESSAGE),
    );
    if (ok) setSaved(total);
    return ok;
  }

  async function saveManage(change: { add?: string[]; remove?: string[]; requests?: RequestPick[] }) {
    if (props.mode !== "manage") return;
    if (props.followed.length + (change.add?.length ?? 0) + (change.requests?.length ?? 0) > LIMITS.maxFollowsPerSubscriber && !change.remove) {
      setStatus("error");
      setMessage(MAX_ARTISTS_MANAGE_MESSAGE);
      return;
    }
    const ok = await submit("/api/artist-alerts/manage", { token: props.token, add: [], remove: [], requests: [], ...change }, () => "Saved.");
    // Reload without the picks in the URL, so they are not offered again.
    if (ok) window.location.replace(`/artists/manage?token=${encodeURIComponent(props.token)}`);
  }

  const picks = (props.mode === "manage" && props.picks) || { artists: [], requests: [] };
  const suggestions = props.mode === "manage" ? (props.suggestions ?? []) : [];
  // Not while the address is being changed (those artists wait for "Save artists"), nor while an artist that couldn't be saved is waiting.
  const savesAtOnce = props.mode === "signup" && saved !== null && !editingEmail && selected.length === 0;
  const pickCount = picks.artists.length + picks.requests.length + suggestions.length;

  return (
    <div className="mt-6 space-y-6">
      {saved && !editingEmail && (
        <div className="space-y-1">
          {message && messageOnTop && (
            <p role={status === "error" ? "alert" : "status"} className={`text-sm ${status === "error" ? "text-status-bad" : "text-accent"}`}>
              {message}
            </p>
          )}
          <ResendArtistAlertsEmail
            email={saved.email}
            onResult={({ ok, text }) => {
              setStatus(ok ? "success" : "error");
              setMessage(text);
              setMessageOnTop(true);
              setRequestError(null);
            }}
          />
        </div>
      )}

      {pickCount > 0 && (
        <section className="rounded border border-accent p-3">
          <h2 className="text-[11px] font-semibold uppercase tracking-wide text-text-tertiary">Artists you picked</h2>
          {picks.artists.length + picks.requests.length > 0 && (
            <p className="mt-2 text-sm text-text-primary">
              {[...picks.artists.map((a) => a.displayName), ...picks.requests.map((r) => `${r.name} (request)`)].join(", ")}
            </p>
          )}
          {suggestions.length > 0 && (
            <ul className="mt-2">
              {suggestions.map((s) => (
                <li key={s.artistId} className="flex items-center justify-between gap-3 border-b border-border py-2">
                  <span className="text-sm text-text-primary">
                    {s.displayName}
                    {s.requested && " (request)"}
                  </span>
                  <button type="button" className={QUIET_BUTTON} aria-label={`Remove ${s.displayName}`} onClick={() => saveManage({ remove: [s.artistId] })}>
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
          <button
            type="button"
            disabled={status === "submitting"}
            className={`${BUTTON} mt-3`}
            onClick={() => saveManage({ add: [...picks.artists.map((a) => a.id), ...suggestions.map((s) => s.artistId)], requests: picks.requests })}
          >
            {pickCount === 1 ? "Add this artist" : `Add these ${pickCount} artists`}
          </button>
          <p className="mt-2 text-xs text-text-tertiary">
            Not followed until you add them.{suggestions.length > 0 && " Deleted after 7 days."}
          </p>
        </section>
      )}

      {props.mode === "manage" && (
        <section>
          <h2 className="text-[11px] font-semibold uppercase tracking-wide text-text-tertiary">Your artists</h2>
          {props.followed.length === 0 ? (
            <p className="mt-2 text-sm text-text-secondary">You are not following any artists.</p>
          ) : (
            <ul className="mt-2">
              {props.followed.map((f) => (
                <li key={f.artistId} className="flex items-center justify-between gap-3 border-b border-border py-2">
                  <span className="text-sm text-text-primary">
                    {f.displayName} <span className="text-xs text-text-tertiary">· {STATE_LABEL[f.state]}</span>
                  </span>
                  <button type="button" className={QUIET_BUTTON} onClick={() => saveManage({ remove: [f.artistId] })}>
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <section>
        <label htmlFor="artist-search" className="text-[11px] font-semibold uppercase tracking-wide text-text-tertiary">
          {props.mode === "manage" ? "Add artists" : saved ? "Add more artists" : "Find artists"}
        </label>
        <input
          id="artist-search"
          type="search"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setRequestError(null);
          }}
          placeholder="Search artists"
          autoComplete="off"
          className={`${INPUT} mt-2`}
        />
        <div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          {query.trim() !== "" && props.mode === "signup" && props.followLinks && (
            <Link href={`/artists?request=${encodeURIComponent(query.trim())}`} className="text-xs text-text-secondary underline hover:text-text-primary">
              Can&rsquo;t find them? Request an artist
            </Link>
          )}
          {query.trim() !== "" && !showRequest && !(props.mode === "signup" && props.followLinks) && (
            <button type="button" onClick={() => setRequestOpen(true)} className="text-xs text-text-secondary underline hover:text-text-primary">
              Can&rsquo;t find them? Request an artist
            </button>
          )}
        </div>
        {showRequest && (
          <div className="mt-3 rounded border border-border p-3">
            <p className="text-sm text-text-secondary">
              Request an artist. Alerts start once we&rsquo;ve added them.
            </p>
            <div className="mt-2 flex flex-col gap-2 sm:flex-row">
              <input aria-label="Artist name" placeholder="Artist name" value={requestName || query} onChange={(e) => setRequestName(e.target.value)} className={`${INPUT} sm:w-44 sm:flex-none`} maxLength={80} />
              <input aria-label="Spotify or SoundCloud URL (optional)" value={requestUrl} onChange={(e) => setRequestUrl(e.target.value)} placeholder="Spotify or SoundCloud URL (optional)" className={`${INPUT} sm:flex-1`} maxLength={300} />
              <button
                type="button"
                className={BUTTON}
                onClick={onRequest}
              >
                Request
              </button>
            </div>
            {requestError && (
              <p role="alert" className="mt-2 text-xs text-status-bad">
                {requestError}
              </p>
            )}
          </div>
        )}
        <ul className="mt-2">
          {matches.map((a) => (
            <li key={a.id} className="flex items-center justify-between gap-3 border-b border-border py-2">
              <span className="min-w-0 text-sm text-text-primary">
                {a.displayName}
                {a.disambiguation && <span className="text-text-tertiary"> ({a.disambiguation})</span>}
                {a.upcomingEvents > 0 && (
                  <Link href={`/?q=${encodeURIComponent(a.displayName)}`} className="ml-2 text-xs text-text-tertiary underline hover:text-text-secondary">
                    {a.upcomingEvents} upcoming
                  </Link>
                )}
              </span>
              {props.mode === "signup" && props.followLinks ? (
                <Link href={`/artists?follow=${encodeURIComponent(a.id)}`} className={QUIET_BUTTON}>
                  Follow
                </Link>
              ) : (
                <button
                  type="button"
                  className={QUIET_BUTTON}
                  disabled={savesAtOnce && status === "submitting"}
                  onClick={() => {
                    if (props.mode === "manage") {
                      void saveManage({ add: [a.id] });
                      return;
                    }
                    setQuery("");
                    setRequestError(null);
                    if (savesAtOnce) void followNow(a);
                    else setSelected([...selected, a]);
                  }}
                >
                  Follow
                </button>
              )}
            </li>
          ))}
        </ul>

      </section>

      {props.mode === "signup" && !props.followLinks && (
        <form onSubmit={handleSignup} noValidate className="space-y-3">
          {chosenCount > 0 && (
            <ul className="flex flex-wrap gap-2" aria-label="Chosen artists">
              {selected.map((a) => (
                <li key={a.id}>
                  <button type="button" className={QUIET_BUTTON} onClick={() => setSelected(selected.filter((s) => s.id !== a.id))} aria-label={`Remove ${a.displayName}`}>
                    {a.displayName} ×
                  </button>
                </li>
              ))}
              {requests.map((r, i) => (
                <li key={`r${i}`}>
                  <button type="button" className={QUIET_BUTTON} onClick={() => setRequests(requests.filter((_, j) => j !== i))} aria-label={`Remove request ${r.name}`}>
                    {r.name} (request) ×
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex gap-2">
            {editingEmail && (
              <input
                type="email"
                inputMode="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                aria-label="Email address"
                className={`${INPUT} sm:w-72`}
              />
            )}
            {/* Spam trap: not rendered (display:none), so browsers and password managers don't autofill it; simple bots still fill it. */}
            <div hidden aria-hidden="true">
              <input type="text" name="company" value={company} onChange={(e) => setCompany(e.target.value)} tabIndex={-1} autoComplete="off" />
            </div>
            {(!saved || chosenCount > 0) && (
              <button type="submit" disabled={status === "submitting"} className={BUTTON}>
                {status === "submitting" ? "…" : `${saved ? "Save artists" : "Get alerts"}${chosenCount ? ` (${chosenCount})` : ""}`}
              </button>
            )}
          </div>
          {editingEmail ? (
            <p className="text-xs text-text-tertiary">Only Artist Alerts, no newsletter. Unsubscribe anytime. <PrivacyPolicyLink /></p>
          ) : (
            <p className="break-words text-xs text-text-tertiary">
              Email: {saved?.email} ·{" "}
              <button type="button" onClick={changeEmail} className="underline hover:text-text-secondary">
                Change
              </button>
            </p>
          )}
        </form>
      )}

      {message && status === "error" && !messageOnTop && (
        <p role="alert" className="text-xs text-status-bad">
          {message}
        </p>
      )}
    </div>
  );
}
