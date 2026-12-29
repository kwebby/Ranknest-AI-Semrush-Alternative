/**
 * The price question for Thumb AI's paid images, as AI chat's image cards word it
 * (lib/ai/tools/social.ts). Each paid request from the page carries what was approved (`approved`), and
 * the routes refuse one whose approval isn't for exactly that job, before anything is paid. Server-only.
 */

import { listImageModels } from "@/lib/ai/image-models";
import { imageCostWords, imageModelWords } from "@/lib/ai/tools/social";

/** What the page says it approved: this many images, with this model. */
export interface Approved {
  images: number;
  model: string;
}

/** True only when the approval is for exactly `images` images with `model`. */
export function approves(approved: unknown, images: number, model: string): boolean {
  const a = approved as Partial<Approved> | null | undefined;
  return !!a && typeof a === "object" && a.images === images && a.model === model;
}

export const NOT_APPROVED =
  "Nothing was started or paid for, because the price for this wasn't approved. Press the button again to see the price.";

/** "3 images with GPT Image 2 on your OpenAI key: at most $0.57 for 3 (…)". Free: the model list is cached. */
export async function priceWords(opts: { images: number; model: string; quality?: string | null }): Promise<string> {
  const what = `${opts.images} image${opts.images === 1 ? "" : "s"}`;
  const listing = await listImageModels({ referenceOnly: false }).catch(() => null);
  const model = listing?.models.find((m) => m.id === opts.model);
  if (!model) return `${what} with ${opts.model}. Its price isn't listed, so RanknestAI can't say what it costs.`;
  return `${what} ${imageModelWords(model)}: ${imageCostWords(model, opts.images, opts.quality)}.`;
}
