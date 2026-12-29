import { Suspense } from "react";
import { CarouselsView } from "@/components/carousels/CarouselsView";

/**
 * /ai/carousels/[id] — the same screen as /ai/carousels, told which doc to open.
 * CarouselsView loads it client-side and then keeps the URL in sync itself.
 */

export default async function CarouselPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <Suspense>
      <CarouselsView initialId={id} />
    </Suspense>
  );
}
