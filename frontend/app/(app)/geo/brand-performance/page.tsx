import { Suspense } from "react";
import { BrandPerfView } from "@/components/brandperf/BrandPerfView";

/** GEO → Brand Performance: how AI engines portray a brand vs its competitors. */
export default function BrandPerformancePage() {
  return (
    <Suspense>
      <BrandPerfView />
    </Suspense>
  );
}
