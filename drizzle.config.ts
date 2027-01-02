import type { Config } from "drizzle-kit";
import { Client } from "pg";
import { databaseConfig } from "./src/db/databaseConnection";

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL must be set to run drizzle-kit (see .env.example).");
}

// drizzle-kit takes either a URL or separate fields with `ssl`; pg splits a Supabase URL the way it does everywhere else.
const config = databaseConfig(process.env.DATABASE_URL);
function withSsl() {
  const { host, port, user, password, database } = new Client(config);
  return { host, port, user, password: password ?? undefined, database: database ?? "postgres", ssl: config.ssl };
}

export default {
  schema: "./src/db/schema.ts",
  out: "./src/db/migrations",
  dialect: "postgresql",
  dbCredentials: config.ssl ? withSsl() : { url: process.env.DATABASE_URL },
} satisfies Config;
