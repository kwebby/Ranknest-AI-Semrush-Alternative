import type { Metadata } from "next";
import { Suspense } from "react";
import { LocalTool } from "@/components/local/LocalTool";

export const metadata: Metadata = { title: "Local — Competitors" };
export const dynamic = "force-dynamic";

export default function Page() {
  // Suspense: the page reads its own address (?business=, ?keyword=).
  return (
    <Suspense fallback={null}>
      <LocalTool view="competitors" />
    </Suspense>
  );
}
