import type { Metadata } from "next";
import { Suspense } from "react";
import { KeywordsPage } from "@/components/aivis/track/KeywordsPage";

export const metadata: Metadata = { title: "AI Visibility — Keywords" };
export const dynamic = "force-dynamic";

/** GEO → AI Visibility → Keywords. useSearchParams (the ?target= competitor) needs a Suspense boundary. */
export default function Page() {
  return (
    <Suspense fallback={null}>
      <KeywordsPage />
    </Suspense>
  );
}
