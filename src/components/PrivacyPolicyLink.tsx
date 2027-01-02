import Link from "next/link";

/** The Privacy Policy link beside a form that collects personal data (GDPR Art. 13). Opens in a new tab so nothing typed in the form is lost. */
export default function PrivacyPolicyLink() {
  return (
    <Link href="/privacy" target="_blank" aria-label="Privacy Policy (opens in a new tab)" className="underline hover:text-text-secondary">
      Privacy Policy
    </Link>
  );
}
