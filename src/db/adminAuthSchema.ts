import { bigint, boolean, index, integer, pgSchema, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Tables Better Auth needs for the single admin account
 * (src/lib/adminAuth/auth.ts). They live in their own Postgres schema, not
 * `public`: Supabase's Data API exposes `public` by default, and login data
 * must not be reachable that way whatever that setting is. Property names are
 * Better Auth's own field names.
 */
export const adminAuthSchema = pgSchema("admin_auth");

const createdAt = timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

export const adminUser = adminAuthSchema.table("user", {
  /** Always "admin" (ADMIN_USER_ID): the primary key is what limits the table to one account. */
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt,
  updatedAt,
  twoFactorEnabled: boolean("two_factor_enabled").notNull().default(false),
});

export const adminSession = adminAuthSchema.table(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    token: text("token").notNull().unique(),
    createdAt,
    updatedAt,
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => adminUser.id, { onDelete: "cascade" }),
    /** True only for a session issued by a passed second factor. Nothing else grants admin access. */
    twoFactorVerified: boolean("two_factor_verified").notNull().default(false),
  },
  (table) => [index("admin_session_user_idx").on(table.userId)],
);

export const adminAccount = adminAuthSchema.table(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => adminUser.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    /** scrypt hash. */
    password: text("password"),
    createdAt,
    updatedAt,
  },
  (table) => [index("admin_account_user_idx").on(table.userId)],
);

export const adminVerification = adminAuthSchema.table(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt,
    updatedAt,
  },
  (table) => [index("admin_verification_identifier_idx").on(table.identifier)],
);

export const adminTwoFactor = adminAuthSchema.table("two_factor", {
  id: text("id").primaryKey(),
  /** Encrypted with BETTER_AUTH_SECRET, which is never in the database. */
  secret: text("secret").notNull(),
  /** Encrypted likewise; a used code is removed atomically. */
  backupCodes: text("backup_codes").notNull(),
  userId: text("user_id")
    .notNull()
    .unique()
    .references(() => adminUser.id, { onDelete: "cascade" }),
  verified: boolean("verified").default(true),
  failedVerificationCount: integer("failed_verification_count").default(0),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
});

export const adminRateLimit = adminAuthSchema.table("rate_limit", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});
