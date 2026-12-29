import type { Metadata } from "next";
import { Suspense } from "react";
import { QueriesPage } from "@/components/fanout/QueriesPage";

export const metadata: Metadata = { title: "Query Fan-Out" };
export const dynamic = "force-dynamic";

/** GEO → Query Fan-Out → Queries: every fan-out query for the sidebar's property, and the box that opens a keyword's own page. */
export default function Page() {
  return (
    <Suspense fallback={null}>
      <QueriesPage />
    </Suspense>
  );
}
