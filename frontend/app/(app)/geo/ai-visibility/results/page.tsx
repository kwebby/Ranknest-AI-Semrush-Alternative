import type { Metadata } from "next";
import { Suspense } from "react";
import { ResultsPage } from "@/components/aivis/track/ResultsPage";

export const metadata: Metadata = { title: "AI Visibility — Results" };
export const dynamic = "force-dynamic";

/** GEO → AI Visibility → Results. useSearchParams (the ?target= competitor) needs a Suspense boundary. */
export default function Page() {
  return (
    <Suspense fallback={null}>
      <ResultsPage />
    </Suspense>
  );
}
