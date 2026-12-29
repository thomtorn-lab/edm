/** Same-origin POST to the admin login API; returns the JSON body or throws with a readable message. */
export async function postAdminAuth<T = Record<string, unknown>>(url: string, body: object = {}): Promise<T> {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const json = (await res.json().catch(() => null)) as (T & { error?: string; message?: string }) | null;
  if (res.ok) return (json ?? {}) as T;
  if (res.status === 429) {
    const seconds = Number(res.headers.get("x-retry-after"));
    throw new Error(`Too many attempts. Try again in ${seconds > 0 ? `${Math.ceil(seconds / 60)} min` : "15 min"}.`);
  }
  throw new Error(json?.error ?? json?.message ?? "Something went wrong. Try again.");
}

export const inputClass =
  "mt-1 w-full rounded border border-border-strong bg-surface-1 px-3 py-2 text-base text-text-primary focus:border-accent";
export const buttonClass =
  "rounded border border-accent bg-accent/10 px-4 py-2 text-xs font-semibold uppercase tracking-wide text-accent-strong hover:bg-accent/20 disabled:opacity-50";
