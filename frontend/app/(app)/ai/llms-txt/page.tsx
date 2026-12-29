import { Suspense } from "react";
import { LlmsLibrary } from "@/components/llms/LlmsLibrary";

/** /ai/llms-txt — the library of generated files. Creating a new one lives at /new. */

export default function LlmsTxtPage() {
  return (
    <Suspense>
      <LlmsLibrary />
    </Suspense>
  );
}
