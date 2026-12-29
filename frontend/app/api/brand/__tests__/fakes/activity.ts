// Stands in for lib/brain/activity: what the Brain remembers about a brand voice.
import type { BrandBrain } from "@/lib/brand/types";
import { touch } from "./ledger";

export const recordBrandVoice = (brain: BrandBrain | null) => {
  if (brain) touch("recordBrandVoice", brain.property);
};
export async function forgetBrandVoice(property: string) {
  touch("forgetBrandVoice", property);
}
