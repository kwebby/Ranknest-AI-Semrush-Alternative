import type { Metadata } from "next";
import { Suspense } from "react";
import { LibraryView } from "@/components/library/LibraryView";

/**
 * /library/images — images: carousel slides, thumbnails, X Master images and saved images.
 *
 * A thin page over LibraryView, which lists, searches and pages through GET /api/library
 * client-side. force-dynamic: the list is per property and changes as files are made, so
 * there is nothing worth prerendering. Suspense: the view reads ?q= (useSearchParams).
 */

export const metadata: Metadata = { title: "Library — Images" };
export const dynamic = "force-dynamic";

export default function LibraryImagesPage() {
  return (
    <Suspense>
      <LibraryView section="images" />
    </Suspense>
  );
}
