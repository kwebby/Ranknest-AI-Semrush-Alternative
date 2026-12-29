import { Suspense } from "react";
import { CarouselsView } from "@/components/carousels/CarouselsView";

/**
 * /ai/carousels — new carousel wizard (and the editor once one exists).
 */

export default function CarouselsPage() {
  return (
    <Suspense>
      <CarouselsView />
    </Suspense>
  );
}
