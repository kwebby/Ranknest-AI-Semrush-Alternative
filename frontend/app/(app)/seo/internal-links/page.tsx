import { Suspense } from "react";
import { InternalLinksView } from "@/components/internal-links/InternalLinksView";

/**
 * /seo/internal-links — internal link graph, orphan finder and AI auto-linker.
 *
 * The Suspense boundary is
 * what lets the view's dynamically-imported BlockNote editor stream in.
 */
export default function InternalLinksPage() {
  return (
    <Suspense>
      <InternalLinksView />
    </Suspense>
  );
}
