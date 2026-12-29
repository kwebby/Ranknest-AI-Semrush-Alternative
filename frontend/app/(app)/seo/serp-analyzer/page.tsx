import { Suspense } from "react";
import { SerpAnalyzerView } from "@/components/serp/SerpAnalyzerView";

/**
 * /seo/serp-analyzer — the view reads deep-link params with useSearchParams(), which
 * needs a Suspense boundary to keep the route statically shell-renderable.
 */

export default function SerpAnalyzerPage() {
  return (
    <Suspense>
      <SerpAnalyzerView />
    </Suspense>
  );
}
