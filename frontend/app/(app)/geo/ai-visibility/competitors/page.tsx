import type { Metadata } from "next";
import { Suspense } from "react";
import { CompetitorsPage } from "@/components/aivis/track/CompetitorsPage";

export const metadata: Metadata = { title: "AI Visibility — Competitors" };
export const dynamic = "force-dynamic";

/** GEO → AI Visibility → Competitors. useSearchParams (the ?target= competitor) needs a Suspense boundary. */
export default function Page() {
  return (
    <Suspense fallback={null}>
      <CompetitorsPage />
    </Suspense>
  );
}
