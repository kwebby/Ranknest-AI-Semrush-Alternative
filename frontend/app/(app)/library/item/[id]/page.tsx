import type { Metadata } from "next";
import { LibraryItemView } from "@/components/library/LibraryItemView";

/**
 * /library/item/<#seq or id> — one file registered in the Library, at reading size, with
 * Download and Delete. Its #seq is the number users quote ("#12"); a pending item (saved
 * while the database was down) has only its id until it is indexed. Carousels, thumbnails and
 * Flow canvases have no page here: they open on their own.
 */

export const metadata: Metadata = { title: "Library — File" };
export const dynamic = "force-dynamic";

export default async function LibraryItemPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <LibraryItemView id={id} />;
}
