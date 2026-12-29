import { Suspense } from "react";
import { BacklinkAnalyzerView } from "@/components/backlinks/BacklinkAnalyzerView";

/**
 * /seo/backlinks — the view reads ?target=&mode= with useSearchParams(), which needs a
 * Suspense boundary to keep the route statically shell-renderable.
 */

export default function BacklinksPage() {
  return (
    <Suspense>
      <BacklinkAnalyzerView />
    </Suspense>
  );
}
