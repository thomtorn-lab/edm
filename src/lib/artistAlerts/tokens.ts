import { createHash, createHmac } from "node:crypto";

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Rejects anything that is not a plausible token before it reaches a query. */
export function isWellFormedToken(token: unknown): token is string {
  return typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token);
}

/**
 * The manage/unsubscribe token for a subscriber, derived — not stored — so
 * every alert email can carry it while the database holds only its hash.
 * HMAC with ARTIST_ALERTS_TOKEN_SECRET; without the secret nothing runs.
 */
export function manageTokenFor(subscriberId: string, secret: string | undefined = process.env.ARTIST_ALERTS_TOKEN_SECRET): string {
  return tokenFor("manage", subscriberId, secret);
}

/**
 * The double opt-in token, derived the same way, so every confirmation email
 * to one pending signup carries the same link, which works until one of them
 * has been used to confirm. The subscriber id is
 * random per signup: once the row is deleted (expired after 7 days, or
 * unsubscribed) the link is dead, and a new signup gets a different one.
 */
export function confirmTokenFor(subscriberId: string, secret: string | undefined = process.env.ARTIST_ALERTS_TOKEN_SECRET): string {
  return tokenFor("confirm", subscriberId, secret);
}

/** The purpose is part of the signed text, so one kind of token never works as the other. */
function tokenFor(purpose: "manage" | "confirm", subscriberId: string, secret: string | undefined): string {
  if (!secret || secret.length < 32) throw new Error("ARTIST_ALERTS_TOKEN_SECRET is not set (min. 32 characters).");
  return createHmac("sha256", secret).update(`${purpose}:${subscriberId}`, "utf8").digest("base64url");
}
