import type { Metadata } from "next";
import Link from "next/link";
import VideoReview from "@/components/admin/VideoReview";
import { getReviewQueue } from "@/db/youtubeVideoReviews";
import { requireAdminPage } from "@/lib/adminAuth/guard";

export const metadata: Metadata = { title: "Video review", robots: { index: false, follow: false } };
export const revalidate = 0;

/** Manual review of the YouTube videos shown on upcoming event pages (admin only). */
export default async function AdminVideosPage() {
  await requireAdminPage();
  const queue = await getReviewQueue();
  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
      <Link href="/admin" className="text-xs text-text-secondary hover:text-text-primary">← Admin</Link>
      <h1 className="font-display mt-2 text-2xl font-extrabold uppercase tracking-tight text-text-primary">Video review</h1>
      <VideoReview queue={queue} />
    </div>
  );
}
