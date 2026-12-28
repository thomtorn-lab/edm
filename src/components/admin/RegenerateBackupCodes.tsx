"use client";

import { useState, type FormEvent } from "react";
import BackupCodes from "./BackupCodes";
import { buttonClass, inputClass, postAdminAuth } from "./adminAuthClient";

export default function RegenerateBackupCodes() {
  const [password, setPassword] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await postAdminAuth<{ backupCodes: string[] }>("/api/admin/auth/two-factor/generate-backup-codes", { password });
      setCodes(result.backupCodes);
      setPassword("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (codes) return <BackupCodes codes={codes} />;
  return (
    <form onSubmit={submit} className="space-y-4">
      <p className="text-sm text-text-secondary">New codes replace every earlier backup code.</p>
      <label className="block text-sm text-text-primary">
        Password
        <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} className={inputClass} />
      </label>
      {error && <p role="alert" className="text-sm text-status-bad">{error}</p>}
      <button type="submit" disabled={busy} className={buttonClass}>Create new backup codes</button>
    </form>
  );
}
