import type { Metadata } from "next";
import { Suspense } from "react";
import { LibraryView } from "@/components/library/LibraryView";

/**
 * /library/carousels — painted carousels, each opening on its own page.
 *
 * A thin page over LibraryView, which lists, searches and pages through GET /api/library
 * client-side. force-dynamic: the list is per property and changes as files are made, so
 * there is nothing worth prerendering. Suspense: the view reads ?q= (useSearchParams).
 */

export const metadata: Metadata = { title: "Library — Carousels" };
export const dynamic = "force-dynamic";

export default function LibraryCarouselsPage() {
  return (
    <Suspense>
      <LibraryView section="carousels" />
    </Suspense>
  );
}
