"use client";

import { useState } from "react";
import { EMAIL_RESENT_MESSAGE, RESEND_FAILED_MESSAGE } from "@/lib/artistAlerts/messages";

/** "Send the email again" under a signup's confirmation, for the address it was made with. */
export default function ResendArtistAlertsEmail({ email }: { email: string }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  async function resend() {
    setBusy(true);
    setResult(null);
    try {
      const res = await fetch("/api/artist-alerts/subscribe", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, resend: true }) });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      setResult(res.ok && data?.ok ? { ok: true, text: EMAIL_RESENT_MESSAGE } : { ok: false, text: data?.error ?? RESEND_FAILED_MESSAGE });
    } catch {
      setResult({ ok: false, text: RESEND_FAILED_MESSAGE });
    }
    setBusy(false);
  }

  return (
    <div className="mt-2 space-y-1 text-xs">
      <span className="text-text-tertiary">Can&rsquo;t find it, or already used the link?</span>{" "}
      <button type="button" disabled={busy} onClick={resend} className="text-text-secondary underline hover:text-text-primary disabled:opacity-50">
        Send the email again
      </button>
      {result && (
        <p role={result.ok ? "status" : "alert"} className={result.ok ? "text-text-secondary" : "text-status-bad"}>
          {result.text}
        </p>
      )}
    </div>
  );
}
