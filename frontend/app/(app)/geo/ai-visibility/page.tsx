import type { Metadata } from "next";
import { Suspense } from "react";
import { OverviewPage } from "@/components/aivis/track/OverviewPage";

export const metadata: Metadata = { title: "AI Visibility" };
export const dynamic = "force-dynamic";

/**
 * GEO → AI Visibility: the tracking overview (the property's keywords checked on each AI
 * platform). The AI mentions database report is the Mentions tab (./mentions).
 * useSearchParams (the ?target= competitor) needs a Suspense boundary.
 */
export default function AiVisibilityPage() {
  return (
    <Suspense fallback={null}>
      <OverviewPage />
    </Suspense>
  );
}
