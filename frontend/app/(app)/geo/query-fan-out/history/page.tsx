import type { Metadata } from "next";
import { Suspense } from "react";
import { HistoryPage } from "@/components/fanout/HistoryPage";

export const metadata: Metadata = { title: "Query Fan-Out — History" };
export const dynamic = "force-dynamic";

/** GEO → Query Fan-Out → History: every lookup, one row each, as it was saved. */
export default function Page() {
  return (
    <Suspense fallback={null}>
      <HistoryPage />
    </Suspense>
  );
}
