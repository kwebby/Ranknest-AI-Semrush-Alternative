import type { Metadata } from "next";
import { Suspense } from "react";
import { LibraryView } from "@/components/library/LibraryView";

/**
 * /library/pdfs — PDFs: client reports from a Site Audit, and any PDF saved here.
 *
 * A thin page over LibraryView, which lists, searches and pages through GET /api/library
 * client-side. force-dynamic: the list is per property and changes as files are made, so
 * there is nothing worth prerendering. Suspense: the view reads ?q= (useSearchParams).
 */

export const metadata: Metadata = { title: "Library — PDFs" };
export const dynamic = "force-dynamic";

export default function LibraryPdfsPage() {
  return (
    <Suspense>
      <LibraryView section="pdfs" />
    </Suspense>
  );
}
