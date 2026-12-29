import type { Metadata } from "next";
import { Suspense } from "react";
import { TrackersPage } from "@/components/xmaster/TrackersPage";

export const metadata: Metadata = { title: "X Master — Trackers" };
export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ handle: string }> }) {
  const { handle } = await params;
  // `key`: a different profile starts from a clean page, so nothing of the last one can stay on it.
  // Suspense: the page reads its own address (useSearchParams).
  return (
    <Suspense fallback={null}>
      <TrackersPage key={handle} handle={handle} />
    </Suspense>
  );
}
