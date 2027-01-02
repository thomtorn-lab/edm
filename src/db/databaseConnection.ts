import type { TLSSocket } from "node:tls";
import type { Client, ClientConfig } from "pg";
import { SUPABASE_ROOT_CA } from "./supabaseCa";

/**
 * The one place that decides how a connection to Postgres is encrypted
 * (2027-01-02). A Supabase host always gets TLS, with its certificate checked
 * against Supabase's own root and its name against the host; a connection
 * that can't meet that fails. Every other database (local development, tests)
 * connects exactly as its connection string says.
 *
 * Imports nothing at run time but the certificate: the GitHub workflows' inline
 * scripts and drizzle.config.ts load this file too.
 */
const SUPABASE_HOST = /(?:@|\/\/|[?&]host=)[^@/?&]*\.supabase\.(?:com|co)\.?(?::\d*)?(?:[/?&]|$)/i;
/** pg lets these in a connection string override the `ssl` it is given, so they are taken out. */
const SSL_PARAMETER = /^(?:ssl|sslmode|sslcert|sslkey|sslrootcert|sslnegotiation|uselibpqcompat)(?:=|$)/i;

export function databaseConfig(connectionString: string | undefined): Pick<ClientConfig, "connectionString" | "ssl"> {
  const url = connectionString?.trim();
  if (!url || !SUPABASE_HOST.test(url)) return { connectionString };
  if (!SUPABASE_ROOT_CA) throw new Error("src/db/supabaseCa.ts holds no certificate: refusing to connect to Supabase without checking the server.");
  const [base, ...rest] = url.split("?");
  const query = rest.join("?").split("&").filter((p) => p && !SSL_PARAMETER.test(p)).join("&");
  return { connectionString: query ? `${base}?${query}` : base, ssl: { ca: SUPABASE_ROOT_CA, rejectUnauthorized: true } };
}

/** For the log of a deploy or a read-only inspection: whether this open connection is encrypted and its server verified. */
export function describeEncryption(client: Client): string {
  const { stream } = (client as unknown as { connection: { stream: Partial<TLSSocket> } }).connection;
  if (!stream.encrypted) return "database connection: not encrypted";
  return `database connection: encrypted (${stream.getProtocol?.()}), server certificate ${stream.authorized ? "verified" : "NOT verified"}`;
}
