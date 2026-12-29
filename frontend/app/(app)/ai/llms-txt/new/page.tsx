import { Suspense } from "react";
import { LlmsView } from "@/components/llms/LlmsView";

/** /ai/llms-txt/new — generate a new llms.txt. Its own page, not a mode of the library. */

export default function NewLlmsTxtPage() {
  return (
    <Suspense>
      <LlmsView />
    </Suspense>
  );
}
