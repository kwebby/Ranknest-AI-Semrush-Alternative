import type { Metadata } from "next";
import { Suspense } from "react";
import { ComparePage } from "@/components/fanout/grounding/ComparePage";

export const metadata: Metadata = { title: "Query Fan-Out — Compare with cited pages" };
export const dynamic = "force-dynamic";

/** GEO → Query Fan-Out → Grounding → Compare: one keyword's cited pages read next to yours, and an AI report. */
export default function Page() {
  return (
    <Suspense fallback={null}>
      <ComparePage />
    </Suspense>
  );
}
