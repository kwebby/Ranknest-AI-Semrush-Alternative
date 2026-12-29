import type { Metadata } from "next";
import { Suspense } from "react";
import { LibraryView } from "@/components/library/LibraryView";

/**
 * /library/spreadsheets — CSVs and CSV packs (ZIP): audit exports and report tables saved here.
 *
 * A thin page over LibraryView, which lists, searches and pages through GET /api/library
 * client-side. force-dynamic: the list is per property and changes as files are made, so
 * there is nothing worth prerendering. Suspense: the view reads ?q= (useSearchParams).
 */

export const metadata: Metadata = { title: "Library — Spreadsheets" };
export const dynamic = "force-dynamic";

export default function LibrarySpreadsheetsPage() {
  return (
    <Suspense>
      <LibraryView section="spreadsheets" />
    </Suspense>
  );
}
