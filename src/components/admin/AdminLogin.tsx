"use client";

import { useMemo, useState, type FormEvent } from "react";
import { renderSVG } from "uqr";
import BackupCodes from "./BackupCodes";
import { buttonClass, inputClass, postAdminAuth } from "./adminAuthClient";

type Step =
  | { name: "setup" }
  | { name: "password" }
  | { name: "code"; backup: boolean }
  | { name: "enroll"; totpURI: string; backupCodes: string[] };

const API = "/api/admin/auth";

/**
 * Password, then a code from an authenticator app (or a backup code). An
 * account without two-factor goes straight to setting it up: the server gives
 * a password-only session no admin access at all.
 */
export default function AdminLogin({ firstRun, passwordMinLength }: { firstRun: boolean; passwordMinLength: number }) {
  const [step, setStep] = useState<Step>(firstRun ? { name: "setup" } : { name: "password" });
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function submit(action: () => Promise<void>) {
    return async (e: FormEvent) => {
      e.preventDefault();
      setBusy(true);
      setError(null);
      try {
        await action();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Something went wrong. Try again.");
      } finally {
        setBusy(false);
      }
    };
  }

  async function signIn() {
    const result = await postAdminAuth<{ twoFactorRedirect?: boolean }>(`${API}/sign-in/email`, { email, password });
    if (result.twoFactorRedirect) {
      setPassword("");
      setStep({ name: "code", backup: false });
      return;
    }
    const enrollment = await postAdminAuth<{ totpURI: string; backupCodes: string[] }>(`${API}/two-factor/enable`, { password });
    setPassword("");
    setStep({ name: "enroll", ...enrollment });
  }

  async function createAccount() {
    await postAdminAuth("/api/admin/setup", { email, password });
    // From here on a failure must not send the form back to creating the account.
    setStep({ name: "password" });
    await signIn();
  }

  async function verify(path: string) {
    await postAdminAuth(`${API}${path}`, { code: code.trim() });
    // A full load on purpose: no admin content may survive in the client router cache.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign("/admin");
  }

  const alert = error && <p role="alert" className="text-sm text-status-bad">{error}</p>;

  if (step.name === "setup" || step.name === "password") {
    const setup = step.name === "setup";
    return (
      <form onSubmit={submit(setup ? createAccount : signIn)} className="space-y-4">
        {setup && (
          <p className="text-sm text-text-secondary">
            Create the admin account. Use a new password of at least {passwordMinLength} characters. The browser then asks for the setup credentials, ADMIN_USERNAME and ADMIN_PASSWORD.
          </p>
        )}
        <label className="block text-sm text-text-primary">
          Email
          <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} className={inputClass} />
        </label>
        <label className="block text-sm text-text-primary">
          Password
          <input
            type="password"
            autoComplete={setup ? "new-password" : "current-password"}
            required
            minLength={setup ? passwordMinLength : undefined}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={inputClass}
          />
        </label>
        {alert}
        <button type="submit" disabled={busy} className={buttonClass}>{setup ? "Create account" : "Continue"}</button>
      </form>
    );
  }

  if (step.name === "enroll") {
    return (
      <form onSubmit={submit(() => verify("/two-factor/verify-totp"))} className="space-y-6">
        <Authenticator totpURI={step.totpURI} />
        <BackupCodes codes={step.backupCodes} />
        <label className="flex items-start gap-2 text-sm text-text-primary">
          <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} className="mt-1" />
          I have saved the backup codes
        </label>
        <CodeField label="6-digit code from the app" value={code} onChange={setCode} numeric />
        {alert}
        <button type="submit" disabled={busy || !saved} className={buttonClass}>Turn on two-factor</button>
      </form>
    );
  }

  const backup = step.backup;
  return (
    <form onSubmit={submit(() => verify(backup ? "/two-factor/verify-backup-code" : "/two-factor/verify-totp"))} className="space-y-4">
      <CodeField key={String(backup)} label={backup ? "Backup code" : "6-digit code from your authenticator app"} value={code} onChange={setCode} numeric={!backup} />
      {alert}
      <div className="flex flex-wrap items-center gap-4">
        <button type="submit" disabled={busy} className={buttonClass}>Log in</button>
        <button
          type="button"
          className="text-xs text-text-secondary underline hover:text-text-primary"
          onClick={() => {
            setCode("");
            setError(null);
            setStep({ name: "code", backup: !backup });
          }}
        >
          {backup ? "Use the authenticator app" : "Use a backup code"}
        </button>
      </div>
    </form>
  );
}

function CodeField({ label, value, onChange, numeric }: { label: string; value: string; onChange: (v: string) => void; numeric: boolean }) {
  return (
    <label className="block text-sm text-text-primary">
      {label}
      <input
        type="text"
        inputMode={numeric ? "numeric" : "text"}
        autoComplete={numeric ? "one-time-code" : "off"}
        autoCapitalize="none"
        spellCheck={false}
        required
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={`${inputClass} font-mono tracking-widest`}
      />
    </label>
  );
}

/** The QR code is drawn in the browser; the key never goes to a third-party service. */
function Authenticator({ totpURI }: { totpURI: string }) {
  const qr = useMemo(() => `data:image/svg+xml;utf8,${encodeURIComponent(renderSVG(totpURI))}`, [totpURI]);
  const key = new URL(totpURI).searchParams.get("secret") ?? "";
  return (
    <div className="space-y-3">
      <p className="text-sm text-text-secondary">Add this account to your authenticator app: scan the code, open the app on this device, or type in the key.</p>
      {/* eslint-disable-next-line @next/next/no-img-element -- a generated data: URI, nothing to optimise */}
      <img src={qr} alt="QR code for your authenticator app" width={200} height={200} className="rounded bg-white p-2" />
      <a href={totpURI} className="inline-block text-sm text-accent-strong underline">Open in authenticator app</a>
      <p className="break-all font-mono text-xs text-text-primary">{key}</p>
    </div>
  );
}
