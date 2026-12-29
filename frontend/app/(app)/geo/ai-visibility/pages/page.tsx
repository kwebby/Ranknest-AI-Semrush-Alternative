import type { Metadata } from "next";
import { Suspense } from "react";
import { CitedPagesPage } from "@/components/aivis/track/PagesIdeasPages";

export const metadata: Metadata = { title: "AI Visibility — Your pages" };
export const dynamic = "force-dynamic";

/** GEO → AI Visibility → Your pages. useSearchParams (the ?target= competitor) needs a Suspense boundary. */
export default function Page() {
  return (
    <Suspense fallback={null}>
      <CitedPagesPage />
    </Suspense>
  );
}
