import { Suspense } from "react";
import { DomainResearchView } from "@/components/domain/DomainResearchView";

/**
 * /seo/domain — "Competitor Analysis" in the nav. The view reads ?target= with
 * useSearchParams(), which needs a Suspense boundary.
 */

export default function DomainPage() {
  return (
    <Suspense>
      <DomainResearchView />
    </Suspense>
  );
}
