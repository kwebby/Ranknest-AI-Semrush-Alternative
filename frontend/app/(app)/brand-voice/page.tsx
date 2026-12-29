import { Suspense } from "react";
import { BrandBrainView } from "@/components/brand/BrandBrainView";

/**
 * /brand-voice — per-property brand identity (colors, fonts, tokens, voice) that
 * every AI feature writes against. The old /brand-brain URL redirects here
 * (next.config.ts). Code and storage say "brand brain" — see lib/brand/types.ts.
 *
 * Suspense: the view reads its address (useSearchParams).
 */
export default function BrandVoicePage() {
  return (
    <Suspense>
      <BrandBrainView />
    </Suspense>
  );
}
