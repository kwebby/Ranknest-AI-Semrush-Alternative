import type { Metadata } from "next";
import { Suspense } from "react";
import { OpportunitiesPage } from "@/components/fanout/OpportunitiesPage";

export const metadata: Metadata = { title: "Query Fan-Out — Opportunities" };
export const dynamic = "force-dynamic";

/** GEO → Query Fan-Out → Opportunities: Knowledge Base coverage of every fan-out query, then "Analyze with AI". */
export default function Page() {
  return (
    <Suspense fallback={null}>
      <OpportunitiesPage />
    </Suspense>
  );
}
