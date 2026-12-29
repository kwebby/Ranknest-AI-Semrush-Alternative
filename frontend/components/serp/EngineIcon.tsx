import { BrandIcon } from "@/components/ui/BrandIcon";
import { SERP_ENGINES, type SerpEngineKey } from "@/lib/serp/types";

export const engineLabel = (engine: SerpEngineKey): string => SERP_ENGINES.find((e) => e.key === engine)?.label ?? engine;

/** A search engine's official logo. Google AI Mode uses Google AI's, as it does in AI Visibility. */
export function EngineIcon({ engine, size = 18 }: { engine: SerpEngineKey; size?: number }) {
  return <BrandIcon name={SERP_ENGINES.find((e) => e.key === engine)?.brand ?? "googleai"} size={size} showTitle={false} />;
}
