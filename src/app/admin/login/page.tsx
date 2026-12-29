import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import AdminLogin from "@/components/admin/AdminLogin";
import { ADMIN_PASSWORD_MIN_LENGTH, isAdminAuthConfigured } from "@/lib/adminAuth/auth";
import { adminSessionState } from "@/lib/adminAuth/guard";
import { adminAccountExists } from "@/lib/adminAuth/setup";

export const metadata: Metadata = { title: "Admin login", robots: { index: false, follow: false } };
export const revalidate = 0;

/** The one admin page without requireAdminPage(): it shows no admin data. */
export default async function AdminLoginPage() {
  if (!isAdminAuthConfigured()) {
    return <Shell><p className="text-sm text-text-secondary">Admin login is not configured: BETTER_AUTH_SECRET is missing on the server.</p></Shell>;
  }
  if ((await adminSessionState(await headers())) === "verified") redirect("/admin");
  return (
    <Shell>
      <AdminLogin firstRun={!(await adminAccountExists())} passwordMinLength={ADMIN_PASSWORD_MIN_LENGTH} />
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto max-w-md px-4 py-8 sm:px-6 sm:py-12">
      <h1 className="font-display text-2xl font-extrabold uppercase tracking-tight text-text-primary">Admin login</h1>
      <div className="mt-6">{children}</div>
    </div>
  );
}
