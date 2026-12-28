import { createHash } from "node:crypto";
import { lt } from "drizzle-orm";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { twoFactor } from "better-auth/plugins";
import { db } from "@/db/client";
import { adminAccount, adminRateLimit, adminSession, adminTwoFactor, adminUser, adminVerification } from "@/db/schema";
import { SITE_URL } from "../siteUrl";

/** The one admin account. Better Auth's sign-up is off; only /api/admin/setup creates this row, once. */
export const ADMIN_USER_ID = "admin";
export const ADMIN_AUTH_BASE_PATH = "/api/admin/auth";
export const ADMIN_PASSWORD_MIN_LENGTH = 14;
export const ADMIN_SESSION_SECONDS = 12 * 60 * 60;

/** The only two ways to complete a second factor, and so the only ways a session gets twoFactorVerified. */
const SECOND_FACTOR_PATHS = new Set(["/two-factor/verify-totp", "/two-factor/verify-backup-code"]);

export class AdminAuthNotConfiguredError extends Error {}

/** The origin the admin is served from. BETTER_AUTH_URL is for local runs only; Production needs no value. */
export function adminOrigin(): string {
  const configured = process.env.BETTER_AUTH_URL;
  if (configured) return new URL(configured).origin;
  return process.env.NODE_ENV === "production" ? SITE_URL : "http://localhost:3000";
}

export function isAdminAuthConfigured(): boolean {
  return (process.env.BETTER_AUTH_SECRET ?? "").length >= 32;
}

const TOTP_PATH = "/two-factor/verify-totp";

/**
 * RFC 6238 §5.2: a code works once. Better Auth (1.7.32) does not enforce that
 * itself; its own fix was merged and then reverted. Remove this function and its
 * call below once a release we run rejects used codes
 * (github.com/better-auth/better-auth/issues/10387); the "used codes" tests stay.
 *
 * One statement, so of two simultaneous uses only one gets a row back. Better
 * Auth's own cleanup deletes the expired rows.
 */
async function claimTotpCode(userId: string, code: string): Promise<boolean> {
  const id = `totp-used:${createHash("sha256").update(`${userId}:${code}`).digest("hex")}`;
  const now = new Date();
  // Better Auth accepts a code for at most 90 seconds.
  const row = { id, identifier: id, value: "used", expiresAt: new Date(now.getTime() + 120_000), createdAt: now, updatedAt: now };
  const claimed = await db
    .insert(adminVerification)
    .values(row)
    .onConflictDoUpdate({ target: adminVerification.id, set: row, setWhere: lt(adminVerification.expiresAt, now) })
    .returning({ id: adminVerification.id });
  return claimed.length === 1;
}

function createAdminAuth() {
  if (!isAdminAuthConfigured()) {
    throw new AdminAuthNotConfiguredError("BETTER_AUTH_SECRET is missing or shorter than 32 characters.");
  }
  return betterAuth({
    appName: "Electronic CPH Admin",
    baseURL: adminOrigin(),
    basePath: ADMIN_AUTH_BASE_PATH,
    secret: process.env.BETTER_AUTH_SECRET,
    trustedOrigins: [adminOrigin()],
    telemetry: { enabled: false },
    logger: { level: "error" },
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: {
        user: adminUser,
        session: adminSession,
        account: adminAccount,
        verification: adminVerification,
        twoFactor: adminTwoFactor,
        rateLimit: adminRateLimit,
      },
    }),
    emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: ADMIN_PASSWORD_MIN_LENGTH },
    session: {
      expiresIn: ADMIN_SESSION_SECONDS,
      disableSessionRefresh: true,
      // Never answer from a cookie: every check reads the session row, so a revoked session stops at once.
      cookieCache: { enabled: false },
      additionalFields: {
        twoFactorVerified: { type: "boolean", required: false, defaultValue: false, input: false },
      },
    },
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 30,
      customRules: {
        "/sign-in/email": { window: 15 * 60, max: 5 },
        "/two-factor/*": { window: 60, max: 5 },
      },
    },
    advanced: { defaultCookieAttributes: { httpOnly: true, sameSite: "lax", path: "/" }, cookiePrefix: "ecph-admin" },
    plugins: [
      twoFactor({
        issuer: "Electronic CPH Admin",
        // Trusted devices are off: zero lifetime here, refused below, and such a session would lack twoFactorVerified.
        trustDeviceMaxAge: 0,
        backupCodeOptions: { storeBackupCodes: "encrypted" },
        accountLockout: { enabled: true, maxFailedAttempts: 10, durationSeconds: 15 * 60 },
      }),
    ],
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        const body = ctx.body as Record<string, unknown> | undefined;
        if (body?.trustDevice) throw new APIError("FORBIDDEN", { message: "Trusted devices are disabled." });
        // Would spend a backup code without signing anyone in.
        if (body?.disableSession) throw new APIError("FORBIDDEN", { message: "Not available." });
      }),
    },
    databaseHooks: {
      session: {
        create: {
          before: async (session, ctx) => {
            // Runs only once the code has been found correct, and before any session exists.
            if (ctx?.path === TOTP_PATH && !(await claimTotpCode(session.userId, String(ctx.body?.code)))) {
              throw new APIError("UNAUTHORIZED", { message: "This code has already been used. Reload the page and sign in again with the next one.", code: "CODE_ALREADY_USED" });
            }
            return { data: { ...session, twoFactorVerified: SECOND_FACTOR_PATHS.has(ctx?.path ?? "") } };
          },
        },
      },
    },
  });
}

let instance: ReturnType<typeof createAdminAuth> | undefined;

/** Created on first use, so a missing secret only closes the admin and never the public site or the build. */
export function getAdminAuth() {
  return (instance ??= createAdminAuth());
}
