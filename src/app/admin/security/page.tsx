import type { Metadata } from "next";
import Link from "next/link";
import RegenerateBackupCodes from "@/components/admin/RegenerateBackupCodes";
import { requireAdminPage } from "@/lib/adminAuth/guard";

export const metadata: Metadata = { title: "Backup codes", robots: { index: false, follow: false } };
export const revalidate = 0;

export default async function AdminSecurityPage() {
  await requireAdminPage();
  return (
    <div className="mx-auto max-w-md px-4 py-8 sm:px-6 sm:py-12">
      <Link href="/admin" className="text-xs text-text-secondary hover:text-text-primary">← Admin</Link>
      <h1 className="font-display mt-2 text-2xl font-extrabold uppercase tracking-tight text-text-primary">Backup codes</h1>
      <div className="mt-6">
        <RegenerateBackupCodes />
      </div>
    </div>
  );
}
