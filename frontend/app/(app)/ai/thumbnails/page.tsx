import { Suspense } from "react";
import { ThumbsView } from "@/components/thumbs/ThumbsView";

/** AI → Thumb AI: build a thumbnail template library, then generate from it. */
export default function ThumbnailsPage() {
  return (
    <Suspense>
      <ThumbsView />
    </Suspense>
  );
}
