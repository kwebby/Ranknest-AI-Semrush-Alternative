import type { Metadata } from "next";
import { Suspense } from "react";
import { GroundingPage } from "@/components/fanout/GroundingPage";

export const metadata: Metadata = { title: "Query Fan-Out — Grounding" };
export const dynamic = "force-dynamic";

/** GEO → Query Fan-Out → Grounding: which pages AI read, which it cited, and where you stand. */
export default function Page() {
  return (
    <Suspense fallback={null}>
      <GroundingPage />
    </Suspense>
  );
}
