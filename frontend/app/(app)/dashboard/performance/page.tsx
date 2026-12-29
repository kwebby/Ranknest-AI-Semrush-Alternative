import { Suspense } from "react";
import type { Metadata } from "next";
import { PerformanceView } from "@/components/dashboard/PerformanceView";

/**
 * /dashboard/performance — 28-day Search Console clicks, impressions, CTR and position for the
 * property in the sidebar. The view is components/dashboard/PerformanceView, this page is the thin shell around it.
 */

export const metadata: Metadata = { title: "Search performance" };

export default function PerformancePage() {
  // PerformanceView reads its view from the address, which needs a Suspense boundary.
  return (
    <Suspense>
      <PerformanceView />
    </Suspense>
  );
}
