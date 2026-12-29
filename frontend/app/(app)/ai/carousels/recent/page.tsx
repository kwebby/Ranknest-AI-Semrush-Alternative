import { Suspense } from "react";
import { CarouselsRecent } from "@/components/carousels/CarouselsRecent";

/**
 * /ai/carousels/recent — gallery of every saved carousel.
 */

export default function CarouselsRecentPage() {
  return (
    <Suspense>
      <CarouselsRecent />
    </Suspense>
  );
}
