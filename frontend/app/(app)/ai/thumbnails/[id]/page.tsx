import { ThumbBuilder } from "@/components/thumbs/ThumbBuilder";

/** Reopen a saved thumbnail project at whichever page it left off on. */
export default async function ThumbnailProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ThumbBuilder projectId={id} />;
}
