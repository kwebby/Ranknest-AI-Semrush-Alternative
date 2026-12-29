import type { Metadata } from "next";
import { Suspense } from "react";
import { LibraryView } from "@/components/library/LibraryView";

/**
 * /library — everything in the Library of the property selected in the header: generated
 * reports, exports, uploads, plus carousels, thumbnails, Flow canvases and X Master files as live views.
 *
 * A thin page over LibraryView, which lists, searches and pages through GET /api/library
 * client-side. force-dynamic: the list is per property and changes as files are made, so
 * there is nothing worth prerendering. Suspense: the view reads ?q= (useSearchParams).
 */

export const metadata: Metadata = { title: "Library" };
export const dynamic = "force-dynamic";

export default function LibraryPage() {
  return (
    <Suspense>
      <LibraryView section="all" />
    </Suspense>
  );
}
