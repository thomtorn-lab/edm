"use client";

import { useState } from "react";
import { EMAIL_RESENT_MESSAGE, RESEND_FAILED_MESSAGE } from "@/lib/artistAlerts/messages";

/** "Didn't receive the email? Request a new email" under a signup's status message, for the address it was made with. The parent shows the result in place of that message. */
export default function ResendArtistAlertsEmail({ email, onResult }: { email: string; onResult: (result: { ok: boolean; text: string }) => void }) {
  const [busy, setBusy] = useState(false);

  async function resend() {
    setBusy(true);
    let result = { ok: false, text: RESEND_FAILED_MESSAGE };
    try {
      const res = await fetch("/api/artist-alerts/subscribe", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, resend: true }) });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      result = res.ok && data?.ok ? { ok: true, text: EMAIL_RESENT_MESSAGE } : { ok: false, text: data?.error ?? RESEND_FAILED_MESSAGE };
    } catch {
      // keeps RESEND_FAILED_MESSAGE
    }
    setBusy(false);
    onResult(result);
  }

  return (
    <p className="text-xs text-text-secondary">
      Didn&#39;t receive the email?{" "}
      <button type="button" disabled={busy} onClick={resend} className="underline hover:text-text-primary disabled:opacity-50">
        Request a new email
      </button>
    </p>
  );
}
