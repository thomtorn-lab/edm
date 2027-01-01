/**
 * Errors for the log without personal data (2027-01-01). Drizzle puts every
 * query parameter in an error's message (addresses, tokens), and Postgres and
 * Resend can quote a value back. Kept: the query text, Postgres' code, table,
 * column and constraint, and the message with any address masked.
 */
const maskAddresses = (text: string) => text.replace(/[^\s<>"'(),;:=]+(?:@|%40)[^\s<>"'(),;:]+/gi, "[address]");

function messageWithoutValues(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const e = err as Error & { query?: unknown; params?: unknown; code?: unknown; table?: unknown; column?: unknown; constraint?: unknown };
  if (typeof e.query === "string" && e.params !== undefined) {
    return `Failed query: ${e.query}${e.cause ? ` | cause: ${messageWithoutValues(e.cause)}` : ""}`;
  }
  const code = typeof e.code === "string" ? e.code : null;
  // SQLSTATE class 22 (data exception) quotes the offending value in its message; the code says what went wrong.
  const parts = [code && /^22[0-9A-Z]{3}$/.test(code) ? "invalid data value" : e.message || e.name];
  for (const key of ["code", "table", "column", "constraint"] as const) if (typeof e[key] === "string") parts.push(`${key}=${e[key]}`);
  return parts.join(" ");
}

export function describeError(err: unknown): string {
  return maskAddresses(messageWithoutValues(err));
}

/** Runs `work`; an error is thrown on without personal data, since Next.js logs an uncaught one whole. The stack is kept. */
export async function withSafeErrors<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    const safe = new Error(describeError(err));
    const frames = err instanceof Error ? (err.stack ?? "").split("\n").filter((line) => /^\s+at .+:\d+:\d+\)?$/.test(line)) : [];
    if (frames.length) safe.stack = maskAddresses([`Error: ${safe.message}`, ...frames].join("\n"));
    throw safe;
  }
}
