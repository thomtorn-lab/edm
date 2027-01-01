import { randomUUID } from "node:crypto";
import { and, count, eq, gt, inArray, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { db } from "./client";
import { acquireSyncLock, releaseSyncLock } from "./sync";
import { alertDeliveries, alertEmails, alertFollows, alertSubscribers, artists, events, venues } from "./schema";
import { publicUpcomingEventCondition, reconcileArtistAppearances, type ReconcileSummary } from "./artistAppearances";
import { artistIdentityKey } from "../lib/artistIdentity/lineupIdentity";
import { cleanArtistDisplayName } from "../lib/enrichment/genreEnrichment";
import { ARTIST_ALERTS_CONSENT_VERSION, ARTIST_ALERTS_REPLY_TO, LIMITS, alertTiming, emailAllowed, type AlertTiming, type ArtistAlertsMode } from "../lib/artistAlerts/config";
import { confirmTokenFor, hashToken, manageTokenFor } from "../lib/artistAlerts/tokens";
import { buildAlertEmail, normalizeProfileUrl, unsubscribeUrl, type AlertEmailEvent } from "../lib/artistAlerts/emailContent";
import { notifyAdminOfFollowedReview } from "../lib/artistAlerts/notify";
import { planEmail } from "../lib/artistAlerts/planning";
import type { SendListEmailInput } from "../lib/email";
import type { SendNewsletterEmailResult } from "../lib/email";

/**
 * Artist Alerts persistence (2026-11-02): double opt-in, follows, artist
 * requests, delivery planning and sending. Kept apart from the newsletter.
 */

const FOLLOWABLE = ["auto", "verified"] as const;

export interface ArtistRequestInput {
  name: string;
  profileUrl?: string | null;
}

/** One counted email, so a failed send can be taken back. `countedAt` is unique per address. */
export interface EmailCount {
  subscriberId: string;
  countedAt: Date;
  previousAt: Date | null;
}

type EmailToSend =
  /** New or still unconfirmed address: the double opt-in confirmation. `artistNames` is every listed artist it will activate, also from earlier signups; requested ones are only mentioned (`hasRequests`), since their names are whatever a visitor typed. */
  | { outcome: "confirm"; confirmToken: string; artistNames: string[]; hasRequests: boolean; emailCount: EmailCount }
  /** Already confirmed: the manage link, where the stored suggestions can be added. */
  | { outcome: "manage"; manageToken: string; hasSuggestions: boolean; emailCount: EmailCount };

export type SignupResult =
  /** The artists are stored; send this email. */
  | EmailToSend
  /** The artists are stored; the link in the email sent within the last 24 hours covers them too. */
  | { outcome: "covered" }
  /** The global hourly cap on these emails was reached; nothing stored. */
  | { outcome: "busy" };

export type ResendResult = EmailToSend | { outcome: "limited" } | { outcome: "busy" } | { outcome: "nothing" };

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Resolves a requested name to one artist row, so the same artist is never
 * both followed and requested, and several requesters share one request:
 * - without a profile link: the one existing followable artist with that
 *   name, else the open request for it, else a new request;
 * - with a profile link: an artist (followable or requested) already known
 *   by that same link, else a new request — even if a same-named artist
 *   exists, since a different profile can document a different artist (the
 *   admin links the two if they turn out to be the same).
 * `mayCreate` is false once the subscriber has no room for another request.
 */
async function resolveRequestedArtist(req: ArtistRequestInput, now: Date, mayCreate: boolean): Promise<{ id: string; displayName: string; requested: boolean } | null> {
  const displayName = cleanArtistDisplayName(req.name).slice(0, 80);
  const key = artistIdentityKey(displayName);
  if (key.length < 2) return null;
  const profileUrl = normalizeProfileUrl(req.profileUrl);
  const existing = await db
    .select({ id: artists.id, displayName: artists.displayName, status: artists.status, profileUrl: artists.profileUrl })
    .from(artists)
    .where(and(eq(artists.nameKey, key), isNull(artists.mergedIntoId), inArray(artists.status, ["auto", "verified", "requested"])));
  const followable = existing.filter((a) => a.status !== "requested");
  const requested = existing.filter((a) => a.status === "requested");
  if (profileUrl) {
    const sameProfile = existing.find((a) => a.profileUrl === profileUrl);
    if (sameProfile) return { id: sameProfile.id, displayName: sameProfile.displayName, requested: sameProfile.status === "requested" };
  } else {
    if (followable.length === 1) return { id: followable[0].id, displayName: followable[0].displayName, requested: false };
    if (followable.length === 0 && requested.length > 0) return { id: requested[0].id, displayName: requested[0].displayName, requested: true };
  }
  if (!mayCreate) return null;
  const id = `art_${randomUUID()}`;
  await db.insert(artists).values({ id, displayName, nameKey: key, status: "requested", profileUrl, createdAt: now, updatedAt: now });
  return { id, displayName, requested: true };
}

export interface NewRequestNotice {
  artistId: string;
  displayName: string;
  profileUrl: string | null;
}

/**
 * Requested artists among `artistIds` that now have exactly one active
 * (confirmed) follower — i.e. the request just became real and the admin
 * has not been told yet. Later requesters of the same artist add no notice,
 * and an unconfirmed signup never notifies anyone.
 */
async function freshlyActiveRequests(artistIds: string[]): Promise<NewRequestNotice[]> {
  if (artistIds.length === 0) return [];
  const rows = await db
    .select({ artistId: artists.id, displayName: artists.displayName, profileUrl: artists.profileUrl, active: count(alertFollows.subscriberId) })
    .from(artists)
    .innerJoin(alertFollows, and(eq(alertFollows.artistId, artists.id), sql`${alertFollows.activeSince} IS NOT NULL`))
    .where(and(inArray(artists.id, artistIds), eq(artists.status, "requested")))
    .groupBy(artists.id);
  return rows.filter((r) => Number(r.active) === 1).map(({ artistId, displayName, profileUrl }) => ({ artistId, displayName, profileUrl }));
}

/**
 * Adds follows: active ones (`activeSince` set, manage page only) or inactive
 * ones waiting for the subscriber's own action. The two are capped apart, so
 * nothing picked on the public form takes room from the artists someone
 * actually follows. An active follow is never touched; an inactive one
 * becomes active only when it is named here with `activeSince`.
 */
async function addFollows(subscriberId: string, artistIds: string[], requests: ArtistRequestInput[], activeSince: Date | null, now: Date): Promise<{ addedIds: string[] }> {
  const activate = activeSince !== null;
  const rows = await db
    .select({ artistId: alertFollows.artistId, activeSince: alertFollows.activeSince, status: artists.status })
    .from(alertFollows)
    .innerJoin(artists, eq(artists.id, alertFollows.artistId))
    .where(eq(alertFollows.subscriberId, subscriberId));
  const mine = new Map(rows.map((r) => [r.artistId, { active: r.activeSince !== null, requested: r.status === "requested" }]));
  const sameKind = [...mine.values()].filter((f) => f.active === activate);
  let room = LIMITS.maxFollowsPerSubscriber - sameKind.length;
  let requestRoom = LIMITS.maxPendingRequestsPerSubscriber - sameKind.filter((f) => f.requested).length;
  const addedIds: string[] = [];

  // In one statement each, since a save can hold up to LIMITS.maxFollowsPerSubscriber artists.
  async function add(artistIdsToAdd: string[], requested: boolean) {
    const open = [...new Set(artistIdsToAdd)].filter((id) => !mine.get(id)?.active);
    const again = activate ? [] : open.filter((id) => mine.has(id));
    if (again.length) {
      // Picked again: kept for a new 7 days.
      await db.update(alertFollows).set({ createdAt: now }).where(and(eq(alertFollows.subscriberId, subscriberId), inArray(alertFollows.artistId, again), isNull(alertFollows.activeSince)));
    }
    const fresh = open.filter((id) => activate || !mine.has(id)).slice(0, Math.max(0, requested ? Math.min(room, requestRoom) : room));
    if (fresh.length === 0) return;
    const insert = db.insert(alertFollows).values(fresh.map((artistId) => ({ subscriberId, artistId, activeSince, createdAt: now })));
    const inserted = await (activate
      ? insert.onConflictDoUpdate({ target: [alertFollows.subscriberId, alertFollows.artistId], set: { activeSince }, setWhere: isNull(alertFollows.activeSince) })
      : insert.onConflictDoNothing()
    ).returning({ artistId: alertFollows.artistId });
    room -= inserted.length;
    if (requested) requestRoom -= inserted.length;
    for (const { artistId } of inserted) {
      mine.set(artistId, { active: activate, requested });
      addedIds.push(artistId);
    }
  }

  const ids = artistIds.slice(0, LIMITS.maxFollowsPerSubscriber);
  const followable = ids.length
    ? await db
        .select({ id: artists.id })
        .from(artists)
        .where(and(inArray(artists.id, ids), isNull(artists.mergedIntoId), inArray(artists.status, [...FOLLOWABLE])))
    : [];
  await add(followable.map((a) => a.id), false);
  // A requested artist can be named by id only when it is already waiting on this subscriber's own list.
  await add(ids.filter((id) => mine.get(id)?.requested), true);
  for (const req of requests.slice(0, LIMITS.maxPendingRequestsPerSubscriber)) {
    const resolved = await resolveRequestedArtist(req, now, room > 0 && requestRoom > 0);
    if (resolved) await add([resolved.id], resolved.requested);
  }
  return { addedIds };
}

/** The subscriber's inactive follows, in the order they were chosen: what a confirmation activates, or what a confirmed subscriber can add on the manage page. */
async function inactiveArtists(subscriberId: string): Promise<{ id: string; displayName: string; requested: boolean }[]> {
  const rows = await db
    .select({ id: artists.id, displayName: artists.displayName, status: artists.status })
    .from(alertFollows)
    .innerJoin(artists, eq(artists.id, alertFollows.artistId))
    .where(and(eq(alertFollows.subscriberId, subscriberId), isNull(alertFollows.activeSince), ne(artists.status, "rejected")))
    .orderBy(alertFollows.createdAt, artists.displayName);
  return rows.map(({ id, displayName, status }) => ({ id, displayName, requested: status === "requested" }));
}

/**
 * Public signup. The artists are stored as inactive follows for every
 * address, and one email per 24 hours is sent: its link covers everything
 * picked before and after it. A new or unconfirmed address gets the
 * confirmation; a confirmed one its manage link, where the picks wait until
 * the subscriber adds them. Nobody can activate, remove or change anyone's
 * alerts without their inbox.
 *
 * Whether an email is sent depends only on earlier use of this public form
 * for the address, never on whether it is signed up, because the visitor is
 * told which it was.
 */
export async function requestArtistAlerts(
  input: { email: string; artistIds: string[]; requests: ArtistRequestInput[] },
  now: Date = new Date(),
): Promise<SignupResult> {
  const email = normalizeEmail(input.email);
  // A signup past its 7 days is over even if the scheduled clean-up hasn't run yet: its link must not be counted on.
  await db.delete(alertSubscribers).where(and(eq(alertSubscribers.email, email), eq(alertSubscribers.status, "pending"), lte(alertSubscribers.createdAt, new Date(now.getTime() - LIMITS.unconfirmedRetentionMs))));
  let [sub] = await db.select().from(alertSubscribers).where(eq(alertSubscribers.email, email)).limit(1);
  if (!sub) {
    const id = `sub_${randomUUID()}`;
    await db.insert(alertSubscribers).values({ id, email, status: "pending", manageTokenHash: hashToken(manageTokenFor(id)), createdAt: now }).onConflictDoNothing();
    [sub] = await db.select().from(alertSubscribers).where(eq(alertSubscribers.email, email)).limit(1);
  }
  const claim = await claimSignupEmail(sub.id, now, (s) => (coveredByRecentEmail(s, now) || signupEmailsToday(s, now) >= LIMITS.maxConfirmEmailsPerAddressPerDay ? "covered" : null));
  if (claim === "busy") return { outcome: "busy" };
  if (claim === "covered") {
    await addFollows(sub.id, input.artistIds, input.requests, null, now);
    return { outcome: "covered" };
  }
  return prepareEmail(claim, () => addFollows(sub.id, input.artistIds, input.requests, null, now));
}

/** "Send the email again" on the public form: only while an email from the form is less than 24 hours old, which says nothing about whether the address is signed up. */
export async function requestEmailAgain(emailInput: string, now: Date = new Date()): Promise<ResendResult> {
  const [sub] = await db.select().from(alertSubscribers).where(eq(alertSubscribers.email, normalizeEmail(emailInput))).limit(1);
  if (!sub) return { outcome: "nothing" };
  const claim = await claimSignupEmail(sub.id, now, (s) => (!coveredByRecentEmail(s, now) ? "nothing" : signupEmailsToday(s, now) >= LIMITS.maxConfirmEmailsPerAddressPerDay ? "limited" : null));
  return typeof claim === "string" ? { outcome: claim } : prepareEmail(claim);
}

type SubscriberRow = typeof alertSubscribers.$inferSelect;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Arbitrary constant, unique among this app's advisory locks (see MIGRATION_LOCK_KEY in deployMigrations.ts).
const EMAIL_LIMIT_LOCK_KEY = 727_011_022;

/**
 * Every check of an email limit, and the counting that follows from it, runs
 * here one request at a time, so simultaneous requests can't all pass on the
 * same count. One lock for all addresses, because the hourly cap is shared.
 * Held for a few short queries, never while an email is sent.
 */
function withEmailLimitLock<T>(check: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${EMAIL_LIMIT_LOCK_KEY})`);
    return check(tx);
  });
}

interface SignupEmailClaim {
  sub: SubscriberRow;
  emailCount: EmailCount;
}

/** Counts one email for the address, unless `refuse` (the form's own rules, on the current counters) or the hourly cap says no. */
async function claimSignupEmail<R extends string>(subscriberId: string, now: Date, refuse: (sub: SubscriberRow) => R | null): Promise<SignupEmailClaim | R | "busy"> {
  return withEmailLimitLock(async (tx) => {
    const [sub] = await tx.select().from(alertSubscribers).where(eq(alertSubscribers.id, subscriberId)).limit(1).for("update");
    if (!sub) throw new Error("The signup was deleted while an email was being prepared");
    const refused = refuse(sub);
    if (refused) return refused;
    if (await hourlyCapReached(now, tx)) return "busy" as const;
    const previousAt = sub.lastConfirmEmailAt;
    const countedAt = previousAt && previousAt >= now ? new Date(previousAt.getTime() + 1) : now;
    await tx
      .update(alertSubscribers)
      .set({ confirmEmailsSent: signupEmailsToday(sub, now) + 1, lastConfirmEmailAt: countedAt, ...(sub.status !== "confirmed" && { confirmTokenHash: hashToken(confirmTokenFor(sub.id)) }) })
      .where(eq(alertSubscribers.id, sub.id));
    return { sub, emailCount: { subscriberId: sub.id, countedAt, previousAt } };
  });
}

/** Describes the counted email: the confirmation, or the manage link once confirmed. If storing the picks fails, nothing is sent, so it isn't counted either. */
async function prepareEmail({ sub, emailCount }: SignupEmailClaim, storePicks?: () => Promise<unknown>): Promise<EmailToSend> {
  try {
    await storePicks?.();
    const waiting = await inactiveArtists(sub.id);
    if (sub.status === "confirmed") return { outcome: "manage", manageToken: manageTokenFor(sub.id), hasSuggestions: waiting.length > 0, emailCount };
    return {
      outcome: "confirm",
      confirmToken: confirmTokenFor(sub.id),
      artistNames: waiting.filter((a) => !a.requested).map((a) => a.displayName),
      hasRequests: waiting.some((a) => a.requested),
      emailCount,
    };
  } catch (err) {
    await undoEmailCount(emailCount).catch(() => {});
    throw err;
  }
}

/**
 * The email could not be sent: don't count it, so the next try sends one
 * instead of pointing to an email that never came. Takes back only this
 * email: others counted in the meantime stay counted.
 */
export async function undoEmailCount(c: EmailCount): Promise<void> {
  const { confirmEmailsSent: sent, lastConfirmEmailAt: last } = alertSubscribers;
  await db
    .update(alertSubscribers)
    .set({
      confirmEmailsSent: sql`GREATEST(${sent} - 1, 0)`,
      lastConfirmEmailAt: sql`CASE WHEN ${sent} <= 1 THEN NULL WHEN ${last} = ${c.countedAt}::timestamptz THEN ${c.previousAt}::timestamptz ELSE ${last} END`,
    })
    .where(eq(alertSubscribers.id, c.subscriberId));
}

const DAY_MS = 86_400_000;

/**
 * Whether the last email from the public form still covers new picks: for 24
 * hours, but never past the 7 days its confirmation link can live. The same
 * rule for every address, confirmed or not.
 */
function coveredByRecentEmail(sub: SubscriberRow, now: Date): boolean {
  if (!sub.lastConfirmEmailAt) return false;
  const sentAt = sub.lastConfirmEmailAt.getTime();
  const linkExpires = sub.createdAt.getTime() + LIMITS.unconfirmedRetentionMs;
  const until = sentAt < linkExpires ? Math.min(sentAt + DAY_MS, linkExpires) : sentAt + DAY_MS;
  return now.getTime() < until;
}

function signupEmailsToday(sub: SubscriberRow, now: Date): number {
  return sub.lastConfirmEmailAt && sub.lastConfirmEmailAt > new Date(now.getTime() - DAY_MS) ? sub.confirmEmailsSent : 0;
}

/**
 * Emails from the "Manage Artist Alerts" form are logged as alert_emails rows
 * with this status (no content; deleted after a day), apart from the public
 * form's counters: they only ever go to confirmed subscribers, so letting them
 * affect what the public form answers would reveal who is one.
 */
const MANAGE_LINK_EMAIL = "manage_link";

async function manageLinkEmailsSince(tx: Tx, since: Date, subscriberId?: string): Promise<number> {
  const [{ value }] = await tx
    .select({ value: count() })
    .from(alertEmails)
    .where(and(eq(alertEmails.status, MANAGE_LINK_EMAIL), gt(alertEmails.createdAt, since), subscriberId ? eq(alertEmails.subscriberId, subscriberId) : undefined));
  return value;
}

/** Global hourly cap for emails requested through the public forms. */
async function hourlyCapReached(now: Date, tx: Tx): Promise<boolean> {
  const since = new Date(now.getTime() - 3_600_000);
  const [{ value }] = await tx.select({ value: count() }).from(alertSubscribers).where(gt(alertSubscribers.lastConfirmEmailAt, since));
  return value + (await manageLinkEmailsSince(tx, since)) >= LIMITS.maxConfirmEmailsPerHourGlobal;
}

/**
 * "Manage Artist Alerts" form: a confirmed address gets its manage link.
 * Unknown and unconfirmed addresses get nothing and are not counted, so the
 * route answers every address the same way. Up to 3 per address in any 24
 * hours, whatever the public form has sent.
 */
export async function requestManageLink(emailInput: string, now: Date = new Date()): Promise<{ manageToken: string; logId: string } | null> {
  const [sub] = await db.select().from(alertSubscribers).where(eq(alertSubscribers.email, normalizeEmail(emailInput))).limit(1);
  if (!sub || sub.status !== "confirmed") return null;
  const id = `aem_${randomUUID()}`;
  const counted = await withEmailLimitLock(async (tx) => {
    const today = await manageLinkEmailsSince(tx, new Date(now.getTime() - DAY_MS), sub.id);
    if (today >= LIMITS.maxConfirmEmailsPerAddressPerDay || (await hourlyCapReached(now, tx))) return false;
    await tx.insert(alertEmails).values({ id, subscriberId: sub.id, status: MANAGE_LINK_EMAIL, recipientEmail: "", subject: "", html: "", textBody: "", idempotencyKey: id, createdAt: now });
    return true;
  });
  return counted ? { manageToken: manageTokenFor(sub.id), logId: id } : null;
}

/** The management email was certainly not sent: take it out of the log, so it doesn't count. */
export async function forgetManageLinkEmail(logId: string): Promise<void> {
  await db.delete(alertEmails).where(and(eq(alertEmails.id, logId), eq(alertEmails.status, MANAGE_LINK_EMAIL)));
}

/** What the confirm page shows before the button: every artist waiting, or null when the link can't confirm anything (invalid, expired or used). */
export async function getPendingConfirmation(confirmToken: string): Promise<{ id: string; displayName: string }[] | null> {
  const [sub] = await db.select().from(alertSubscribers).where(eq(alertSubscribers.confirmTokenHash, hashToken(confirmToken))).limit(1);
  if (!sub || sub.status === "confirmed") return null;
  return inactiveArtists(sub.id);
}

/**
 * Double opt-in (POST from the confirm page only). Activates the waiting
 * follows the page showed (`shownIds`); one added in the meantime stays
 * inactive and is offered on the manage page. Works once per signup: afterwards every confirmation link of
 * that signup is "used", changes nothing and gives no manage access.
 */
export async function confirmArtistAlerts(confirmToken: string, now: Date = new Date(), shownIds?: string[]): Promise<{ manageToken: string; newRequests: NewRequestNotice[] } | "used" | null> {
  const [sub] = await db.select().from(alertSubscribers).where(eq(alertSubscribers.confirmTokenHash, hashToken(confirmToken))).limit(1);
  if (!sub) return null;
  const activated = await db.transaction(async (tx) => {
    // Conditional, so of two simultaneous presses only one confirms.
    const confirmed = await tx
      .update(alertSubscribers)
      .set({ status: "confirmed", confirmedAt: now, consentVersion: ARTIST_ALERTS_CONSENT_VERSION })
      .where(and(eq(alertSubscribers.id, sub.id), ne(alertSubscribers.status, "confirmed")))
      .returning({ id: alertSubscribers.id });
    if (confirmed.length === 0) return null;
    return tx
      .update(alertFollows)
      .set({ activeSince: now })
      .where(and(eq(alertFollows.subscriberId, sub.id), isNull(alertFollows.activeSince), shownIds ? inArray(alertFollows.artistId, shownIds) : undefined))
      .returning({ artistId: alertFollows.artistId });
  });
  if (!activated) return "used";
  return { manageToken: manageTokenFor(sub.id), newRequests: await freshlyActiveRequests(activated.map((a) => a.artistId)) };
}

async function subscriberByManageToken(manageToken: string) {
  const [sub] = await db.select().from(alertSubscribers).where(eq(alertSubscribers.manageTokenHash, hashToken(manageToken))).limit(1);
  return sub ?? null;
}

export interface ManageView {
  email: string;
  confirmed: boolean;
  follows: { artistId: string; displayName: string; state: "active" | "awaiting_confirmation" | "awaiting_verification" | "not_found" }[];
  /** Picked on the public form for a confirmed address: not followed until the subscriber adds them here. */
  suggestions: { artistId: string; displayName: string; requested: boolean }[];
}

export async function getManageView(manageToken: string): Promise<ManageView | null> {
  const sub = await subscriberByManageToken(manageToken);
  if (!sub) return null;
  const rows = await db
    .select({ artistId: artists.id, displayName: artists.displayName, status: artists.status, activeSince: alertFollows.activeSince })
    .from(alertFollows)
    .innerJoin(artists, eq(artists.id, alertFollows.artistId))
    .where(eq(alertFollows.subscriberId, sub.id))
    .orderBy(artists.displayName);
  const confirmed = sub.status === "confirmed";
  return {
    email: sub.email,
    confirmed,
    suggestions: confirmed ? (await inactiveArtists(sub.id)).map(({ id, displayName, requested }) => ({ artistId: id, displayName, requested })) : [],
    follows: rows.filter((r) => !confirmed || r.activeSince).map((r) => ({
      artistId: r.artistId,
      displayName: r.displayName,
      state: r.status === "rejected" ? "not_found" : r.status === "requested" ? "awaiting_verification" : r.activeSince ? "active" : "awaiting_confirmation",
    })),
  };
}

/** Manage page: the link itself proves inbox ownership, so changes take effect at once. Existing follows are never replaced, only added to or removed by name. */
export async function updateFollowsByManageToken(
  manageToken: string,
  change: { add: string[]; remove: string[]; requests: ArtistRequestInput[] },
  now: Date = new Date(),
): Promise<{ ok: true; newRequests: NewRequestNotice[] } | null> {
  const sub = await subscriberByManageToken(manageToken);
  if (!sub || sub.status !== "confirmed") return null;
  if (change.remove.length) {
    await db.delete(alertFollows).where(and(eq(alertFollows.subscriberId, sub.id), inArray(alertFollows.artistId, change.remove)));
  }
  const { addedIds } = await addFollows(sub.id, change.add, change.requests, now, now);
  return { ok: true, newRequests: await freshlyActiveRequests(addedIds) };
}

/** Immediate erasure: follows, deliveries and emails cascade with the row. Returns the address for one last confirmation; null when there was nothing (left) to delete. */
export async function unsubscribeArtistAlerts(manageToken: string): Promise<{ email: string } | null> {
  const rows = await db.delete(alertSubscribers).where(eq(alertSubscribers.manageTokenHash, hashToken(manageToken))).returning({ email: alertSubscribers.email });
  return rows[0] ?? null;
}

export interface ResolvedRequest {
  outcome: "approved" | "rejected";
  /** The artist the requesters now follow (approved), or the requested name (rejected). */
  artistName: string;
  /** Confirmed subscribers whose request this was — one result email each. */
  recipients: { subscriberId: string; email: string }[];
}

/**
 * Admin: resolve a requested artist. Every requester's follow is kept and
 * handled together: approving (verify, or link to the existing artist it
 * turned out to be) makes them follow it from now on — so nothing already
 * listed triggers an alert — and rejecting removes the pending follow.
 * Confirmed requesters are returned for their single result email;
 * unconfirmed ones get none (their address is not confirmed yet).
 */
export async function resolveRequestedArtist_admin(
  artistId: string,
  action: { verify: true } | { linkTo: string } | { reject: true },
  now: Date = new Date(),
): Promise<ResolvedRequest | null> {
  return db.transaction(async (tx) => {
    const [a] = await tx.select().from(artists).where(and(eq(artists.id, artistId), eq(artists.status, "requested"))).limit(1);
    if (!a) return null;
    const followers = await tx
      .select({ subscriberId: alertFollows.subscriberId, activeSince: alertFollows.activeSince, email: alertSubscribers.email, subStatus: alertSubscribers.status })
      .from(alertFollows)
      .innerJoin(alertSubscribers, eq(alertSubscribers.id, alertFollows.subscriberId))
      .where(eq(alertFollows.artistId, artistId));
    const recipients = followers.filter((f) => f.activeSince !== null && f.subStatus === "confirmed").map(({ subscriberId, email }) => ({ subscriberId, email }));

    if ("verify" in action) {
      await tx.update(artists).set({ status: "verified", updatedAt: now }).where(eq(artists.id, artistId));
      await tx.update(alertFollows).set({ activeSince: now }).where(and(eq(alertFollows.artistId, artistId), sql`${alertFollows.activeSince} IS NOT NULL`));
      return { outcome: "approved", artistName: a.displayName, recipients };
    }
    if ("linkTo" in action) {
      const [target] = await tx.select().from(artists).where(and(eq(artists.id, action.linkTo), inArray(artists.status, [...FOLLOWABLE]), isNull(artists.mergedIntoId))).limit(1);
      if (!target) return null;
      for (const f of followers) {
        await tx
          .insert(alertFollows)
          .values({ subscriberId: f.subscriberId, artistId: target.id, activeSince: f.activeSince ? now : null, createdAt: now })
          .onConflictDoNothing();
      }
      await tx.delete(alertFollows).where(eq(alertFollows.artistId, artistId));
      await tx.update(artists).set({ mergedIntoId: target.id, status: "rejected", updatedAt: now }).where(eq(artists.id, artistId));
      return { outcome: "approved", artistName: target.displayName, recipients };
    }
    await tx.delete(alertFollows).where(eq(alertFollows.artistId, artistId));
    await tx.update(artists).set({ status: "rejected", updatedAt: now }).where(eq(artists.id, artistId));
    return { outcome: "rejected", artistName: a.displayName, recipients };
  });
}

/** Open requests for the admin page, with how many confirmed subscribers wait on each and same-named artists already on the site (to link a duplicate). */
export async function listRequestedArtists() {
  const requests = await db
    .select({
      id: artists.id,
      displayName: artists.displayName,
      nameKey: artists.nameKey,
      profileUrl: artists.profileUrl,
      createdAt: artists.createdAt,
      followers: sql<number>`count(${alertFollows.subscriberId}) FILTER (WHERE ${alertFollows.activeSince} IS NOT NULL)`,
    })
    .from(artists)
    .leftJoin(alertFollows, eq(alertFollows.artistId, artists.id))
    .where(eq(artists.status, "requested"))
    .groupBy(artists.id)
    .orderBy(artists.createdAt);
  const keys = [...new Set(requests.map((r) => r.nameKey))];
  const matches = keys.length
    ? await db
        .select({ id: artists.id, displayName: artists.displayName, nameKey: artists.nameKey, profileUrl: artists.profileUrl })
        .from(artists)
        .where(and(inArray(artists.nameKey, keys), inArray(artists.status, [...FOLLOWABLE]), isNull(artists.mergedIntoId)))
    : [];
  return requests.map((r) => ({ ...r, followers: Number(r.followers), existing: matches.filter((m) => m.nameKey === r.nameKey) }));
}

// ---------------------------------------------------------------------------
// The scheduled run: reconcile -> plan deliveries -> send -> retention
// ---------------------------------------------------------------------------

/**
 * Creates one pending delivery per (subscriber, event) for every followed
 * appearance that became publicly visible after the follow started and whose
 * hold has passed, when it was either
 * - confirmed (by the rules or an admin) within the safety hold, or
 * - approved by an admin within the approval window (72h), directly or by
 *   confirming the same artist on another event after this one was listed,
 *   and only just now (lateApprovalGraceMs), so nothing decided long ago is
 *   sent afterwards. An identity the rules themselves accept late (new
 *   evidence, changed rules) never alerts.
 * Postponed events (no confirmed new date) are left out until they have one.
 * The primary key makes this a no-op for anything already delivered or dropped.
 */
export async function planDeliveries(now: Date, timing: AlertTiming): Promise<number> {
  const holdSeconds = Math.round(timing.holdMs / 1000);
  const approvalSeconds = Math.round(timing.approvalWindowMs / 1000);
  const lateApprovalSince = new Date(now.getTime() - timing.lateApprovalGraceMs);
  const minLead = new Date(now.getTime() + timing.minLeadMs);
  const result = await db.execute(sql`
    INSERT INTO alert_deliveries (subscriber_id, event_id, artist_id, status, created_at)
    SELECT DISTINCT ON (f.subscriber_id, ea.event_id) f.subscriber_id, ea.event_id, ea.artist_id, 'pending', ${now}
    FROM event_artists ea
    JOIN artists a ON a.id = ea.artist_id AND a.status IN ('auto', 'verified') AND a.merged_into_id IS NULL
    JOIN alert_follows f ON f.artist_id = ea.artist_id AND f.active_since IS NOT NULL
    JOIN alert_subscribers s ON s.id = f.subscriber_id AND s.status = 'confirmed'
    JOIN events e ON e.id = ea.event_id
    WHERE ea.confidence IN ('high', 'confirmed')
      AND ea.removed_at IS NULL
      AND ea.visible_since IS NOT NULL
      AND ea.confirmed_at IS NOT NULL
      AND ea.visible_since >= f.active_since
      AND (
        ea.confirmed_at <= ea.visible_since + make_interval(secs => ${holdSeconds})
        OR (
          ea.confirmed_at <= ea.visible_since + make_interval(secs => ${approvalSeconds})
          AND ea.confirmed_at >= ${lateApprovalSince}
          AND (
            ea.confidence = 'confirmed'
            OR EXISTS (
              SELECT 1 FROM event_artists admin_ok
              WHERE admin_ok.artist_id = ea.artist_id AND admin_ok.confidence = 'confirmed'
                AND admin_ok.confirmed_at >= ea.visible_since AND admin_ok.confirmed_at <= ea.confirmed_at
            )
          )
        )
      )
      AND ea.visible_since + make_interval(secs => ${holdSeconds}) <= ${now}
      AND e.published = true AND e.cancelled = false AND e.admin_unpublish_reason IS NULL AND e.source_cancelled_at IS NULL
      AND e.postponed = false
      AND e.start_datetime > ${minLead}
    ORDER BY f.subscriber_id, ea.event_id, ea.visible_since
    ON CONFLICT (subscriber_id, event_id) DO NOTHING
  `);
  return result.rowCount ?? 0;
}

export type Sender = (input: SendListEmailInput) => Promise<SendNewsletterEmailResult>;

const STALE_WINDOW_MS = 23 * 3_600_000;

async function sendEmailRow(row: typeof alertEmails.$inferSelect, send: Sender, now: Date): Promise<"sent" | "ambiguous" | "gone"> {
  // Unsubscribe-safety: the cascade may have removed the row since it was read.
  const [still] = await db.select({ id: alertEmails.id }).from(alertEmails).where(and(eq(alertEmails.id, row.id), eq(alertEmails.status, "pending"))).limit(1);
  if (!still) return "gone";
  if (!row.firstAttemptAt) await db.update(alertEmails).set({ firstAttemptAt: now }).where(eq(alertEmails.id, row.id));
  const result = await send({
    to: row.recipientEmail,
    subject: row.subject,
    html: row.html,
    text: row.textBody,
    idempotencyKey: row.idempotencyKey,
    listUnsubscribeUrl: unsubscribeUrl(manageTokenFor(row.subscriberId)),
    replyTo: ARTIST_ALERTS_REPLY_TO,
  });
  if (result.status === "sent") {
    await db.update(alertEmails).set({ status: "sent", sentAt: now, resendEmailId: result.resendEmailId }).where(eq(alertEmails.id, row.id));
    return "sent";
  }
  return "ambiguous";
}

export interface SendSummary {
  retried: number;
  emailsSent: number;
  ambiguous: number;
  deliveriesEmailed: number;
  deliveriesDropped: number;
  staleUnconfirmed: number;
}

export async function sendPendingAlerts(now: Date, timing: AlertTiming, mode: ArtistAlertsMode, send: Sender): Promise<SendSummary> {
  const summary: SendSummary = { retried: 0, emailsSent: 0, ambiguous: 0, deliveriesEmailed: 0, deliveriesDropped: 0, staleUnconfirmed: 0 };

  // 1. Retry emails that were built but not confirmed sent, within Resend's idempotency window.
  const stale = await db
    .update(alertEmails)
    .set({ status: "stale_unconfirmed" })
    .where(and(eq(alertEmails.status, "pending"), lt(alertEmails.firstAttemptAt, new Date(now.getTime() - STALE_WINDOW_MS))))
    .returning({ id: alertEmails.id });
  summary.staleUnconfirmed = stale.length;
  for (const row of await db.select().from(alertEmails).where(eq(alertEmails.status, "pending"))) {
    if (!emailAllowed(row.recipientEmail, mode)) continue;
    summary.retried++;
    const r = await sendEmailRow(row, send, now);
    if (r === "sent") summary.emailsSent++;
    else if (r === "ambiguous") summary.ambiguous++;
  }

  // 2. Compose at most one new email per subscriber from their pending deliveries.
  const pending = await db
    .select({
      subscriberId: alertDeliveries.subscriberId,
      eventId: alertDeliveries.eventId,
      artistId: alertDeliveries.artistId,
      createdAt: alertDeliveries.createdAt,
      email: alertSubscribers.email,
      title: events.title,
      slug: events.slug,
      startDatetime: events.startDatetime,
      endDatetime: events.endDatetime,
      venueName: venues.name,
      eventPublic: sql<boolean>`(${publicUpcomingEventCondition(now)} AND ${events.postponed} = false)`,
      // The name as this event bills it (e.g. "Black Coffee"), not as a requester typed it; falls back to the stored artist name.
      artistName: sql<string>`COALESCE((SELECT ea.display_name FROM event_artists ea WHERE ea.event_id = ${alertDeliveries.eventId} AND ea.artist_id = ${alertDeliveries.artistId} AND ea.removed_at IS NULL ORDER BY (ea.confidence IN ('high', 'confirmed')) DESC, ea.name_key LIMIT 1), ${artists.displayName})`,
      appearanceAlertable: sql<boolean>`EXISTS (SELECT 1 FROM event_artists ea WHERE ea.event_id = ${alertDeliveries.eventId} AND ea.artist_id = ${alertDeliveries.artistId} AND ea.removed_at IS NULL AND ea.confidence IN ('high', 'confirmed'))`,
    })
    .from(alertDeliveries)
    .innerJoin(alertSubscribers, eq(alertSubscribers.id, alertDeliveries.subscriberId))
    .innerJoin(events, eq(events.id, alertDeliveries.eventId))
    .innerJoin(venues, eq(venues.id, events.venueId))
    .innerJoin(artists, eq(artists.id, alertDeliveries.artistId))
    .where(eq(alertDeliveries.status, "pending"));

  const bySubscriber = new Map<string, typeof pending>();
  for (const p of pending) {
    if (!bySubscriber.has(p.subscriberId)) bySubscriber.set(p.subscriberId, []);
    bySubscriber.get(p.subscriberId)!.push(p);
  }

  for (const [subscriberId, rows] of bySubscriber) {
    const recipient = rows[0].email;
    if (!emailAllowed(recipient, mode)) continue;
    const [{ value: recentEmails }] = await db
      .select({ value: count() })
      .from(alertEmails)
      .where(and(eq(alertEmails.subscriberId, subscriberId), ne(alertEmails.status, MANAGE_LINK_EMAIL), gt(alertEmails.createdAt, new Date(now.getTime() - 86_400_000))));
    const plan = planEmail(rows, recentEmails, now, timing);

    if (plan.drop.length) {
      await db
        .update(alertDeliveries)
        .set({ status: "dropped" })
        .where(and(eq(alertDeliveries.subscriberId, subscriberId), inArray(alertDeliveries.eventId, plan.drop), eq(alertDeliveries.status, "pending")));
      summary.deliveriesDropped += plan.drop.length;
    }
    if (plan.send.length === 0) continue;

    const chosen = plan.send.map((id) => rows.find((r) => r.eventId === id)!);
    const content = buildAlertEmail({
      events: chosen.map<AlertEmailEvent>((r) => ({ artistName: r.artistName, title: r.title, slug: r.slug, startDatetime: r.startDatetime, endDatetime: r.endDatetime, venueName: r.venueName })),
      manageToken: manageTokenFor(subscriberId),
    });
    const emailId = `aem_${randomUUID()}`;
    const created = await db.transaction(async (tx) => {
      const claimed = await tx
        .update(alertDeliveries)
        .set({ status: "emailed", emailId })
        .where(and(eq(alertDeliveries.subscriberId, subscriberId), inArray(alertDeliveries.eventId, plan.send), eq(alertDeliveries.status, "pending")))
        .returning({ eventId: alertDeliveries.eventId });
      if (claimed.length !== plan.send.length) {
        tx.rollback();
      }
      await tx.insert(alertEmails).values({
        id: emailId,
        subscriberId,
        status: "pending",
        recipientEmail: recipient,
        subject: content.subject,
        html: content.html,
        textBody: content.text,
        idempotencyKey: `artist-alert:${emailId}`,
        createdAt: now,
      });
      return true;
    }).catch(() => false);
    if (!created) continue;
    summary.deliveriesEmailed += plan.send.length;
    const [row] = await db.select().from(alertEmails).where(eq(alertEmails.id, emailId)).limit(1);
    const r = await sendEmailRow(row, send, now);
    if (r === "sent") summary.emailsSent++;
    else if (r === "ambiguous") summary.ambiguous++;
  }
  return summary;
}

/** Storage limitation: unconfirmed signups and unconfirmed follows after 7 days, delivery history after 30. */
export async function sweepArtistAlertsRetention(now: Date = new Date()): Promise<{ subscribers: number; follows: number; deliveries: number; emails: number }> {
  const unconfirmedBefore = new Date(now.getTime() - LIMITS.unconfirmedRetentionMs);
  const historyBefore = new Date(now.getTime() - LIMITS.historyRetentionMs);
  const subscribers = await db
    .delete(alertSubscribers)
    .where(and(eq(alertSubscribers.status, "pending"), lt(alertSubscribers.createdAt, unconfirmedBefore)))
    .returning({ id: alertSubscribers.id });
  const follows = await db
    .delete(alertFollows)
    .where(and(isNull(alertFollows.activeSince), lt(alertFollows.createdAt, unconfirmedBefore)))
    .returning({ id: alertFollows.subscriberId });
  const deliveries = await db
    .delete(alertDeliveries)
    .where(
      and(
        lt(alertDeliveries.createdAt, historyBefore),
        sql`NOT EXISTS (SELECT 1 FROM events e WHERE e.id = ${alertDeliveries.eventId} AND e.start_datetime > ${now})`,
      ),
    )
    .returning({ id: alertDeliveries.eventId });
  const emails = await db
    .delete(alertEmails)
    .where(and(lt(alertEmails.createdAt, historyBefore), or(eq(alertEmails.status, "sent"), eq(alertEmails.status, "stale_unconfirmed"))))
    .returning({ id: alertEmails.id });
  await db.delete(alertEmails).where(and(eq(alertEmails.status, MANAGE_LINK_EMAIL), lt(alertEmails.createdAt, new Date(now.getTime() - DAY_MS))));
  return { subscribers: subscribers.length, follows: follows.length, deliveries: deliveries.length, emails: emails.length };
}

export interface RunSummary {
  mode: ArtistAlertsMode;
  skipped?: "off" | "locked";
  reconcile?: ReconcileSummary;
  deliveriesPlanned?: number;
  send?: SendSummary;
  retention?: Awaited<ReturnType<typeof sweepArtistAlertsRetention>>;
}

/** The whole scheduled run, under one lease so overlapping triggers never double-send. Counts only — never an email address. */
export async function runArtistAlerts(mode: ArtistAlertsMode, send: Sender, now: Date = new Date()): Promise<RunSummary> {
  if (mode === "off") return { mode, skipped: "off" };
  // observe: lineup reconciliation only — it writes nothing but artists and
  // event_artists, holds no lease row, and touches no subscriber table.
  if (mode === "observe") return { mode, reconcile: await reconcileArtistAppearances(now) };
  const lock = await acquireSyncLock("artist-alerts");
  if (!lock) return { mode, skipped: "locked" };
  try {
    const reconcile = await reconcileArtistAppearances(now, { onFollowedReview: notifyAdminOfFollowedReview });
    const summary: RunSummary = { mode, reconcile, retention: await sweepArtistAlertsRetention(now) };
    if (mode === "test" || mode === "live") {
      const timing = alertTiming();
      summary.deliveriesPlanned = await planDeliveries(now, timing);
      summary.send = await sendPendingAlerts(now, timing, mode, send);
    }
    return summary;
  } finally {
    await releaseSyncLock("artist-alerts", lock);
  }
}
