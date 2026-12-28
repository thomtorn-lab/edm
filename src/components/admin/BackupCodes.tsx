"use client";

import { useState } from "react";
import { buttonClass } from "./adminAuthClient";

/** Shown once; the server never returns existing codes again. */
export default function BackupCodes({ codes }: { codes: string[] }) {
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <p className="text-sm text-text-secondary">
        Save these backup codes in your password manager. Each works once, if you lose your authenticator app. They are not shown again.
      </p>
      <ul aria-label="Backup codes" className="mt-3 grid grid-cols-2 gap-x-6 gap-y-1 font-mono text-sm text-text-primary">
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <button
        type="button"
        className={`${buttonClass} mt-3`}
        onClick={() => navigator.clipboard.writeText(codes.join("\n")).then(() => setCopied(true), () => setCopied(false))}
      >
        {copied ? "Copied" : "Copy codes"}
      </button>
    </div>
  );
}
