import type { Metadata } from "next";
import { Suspense } from "react";
import { studyTable } from "@/components/xmaster/composer/study";
import { ComposerPage } from "@/components/xmaster/ComposerPage";

export const metadata: Metadata = { title: "X Master — Composer" };
export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ handle: string }> }) {
  const { handle } = await params;
  // `key`: a different profile starts from a clean page, so nothing of the last one can stay on it.
  return (
    <Suspense fallback={null}>
      <ComposerPage key={handle} handle={handle} study={studyTable()} />
    </Suspense>
  );
}
