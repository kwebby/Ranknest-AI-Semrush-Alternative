import { Suspense } from "react";
import { ThumbHistory } from "@/components/thumbs/ThumbHistory";

/** AI → Thumb AI → history: every generation, paginated. */
export default function ThumbHistoryPage() {
  return (
    <Suspense>
      <ThumbHistory />
    </Suspense>
  );
}
