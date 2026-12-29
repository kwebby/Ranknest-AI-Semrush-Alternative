import { Suspense } from "react";
import { LlmsView } from "@/components/llms/LlmsView";

/** /ai/llms-txt/[id] — open one saved file for editing, preview and download. */

export default async function SavedLlmsTxtPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return (
    <Suspense>
      <LlmsView savedId={id} />
    </Suspense>
  );
}
