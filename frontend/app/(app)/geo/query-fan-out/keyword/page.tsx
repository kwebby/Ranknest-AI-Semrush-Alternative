import type { Metadata } from "next";
import { Suspense } from "react";
import { KeywordPage } from "@/components/fanout/KeywordPage";

export const metadata: Metadata = { title: "Query Fan-Out — Keyword" };
export const dynamic = "force-dynamic";

/** GEO → Query Fan-Out → one keyword (?q=): what is saved for it, free; a fresh lookup asks first. useSearchParams needs a Suspense boundary. */
export default function Page() {
  return (
    <Suspense fallback={null}>
      <KeywordPage />
    </Suspense>
  );
}
