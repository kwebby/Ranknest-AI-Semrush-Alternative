/**
 * What the Carousels page's paid actions cost, for the question asked before each one, and
 * the approval the routes check before anything is spent.
 *
 *   - "Generate carousel" (POST /api/carousels/job): one AI request writes the slides; a YouTube source
 *     is read through DataForSEO first, and "research" asks two web-searching AIs through DataForSEO.
 *   - A slide's image (POST /api/carousels/image): the carousel's own image model, at its quality, with
 *     the same price wording as Thumb AI and AI chat's cards (lib/thumbs/price).
 *
 * Finding out spends nothing: it only reads settings, the saved carousel and the model list. Server-only.
 */

import { aiCapabilities } from "@/lib/ai/provider";
import { LLM_ANSWER_FALLBACK } from "@/lib/dataforseo/prices";
import { envValue } from "@/lib/env-file";
import { priceWords } from "@/lib/thumbs/price";
import { pg } from "@/lib/db/pg";

const NAME: Record<string, string> = { openai: "OpenAI", openrouter: "OpenRouter", chatgpt: "ChatGPT", claude: "Claude" };

/** What "Generate carousel" is approved for: the price depends on these. */
export interface JobApproval {
  kind: string;
  research: boolean;
}

export const jobApproval = (source: { kind?: unknown; research?: unknown } | null | undefined): JobApproval => ({
  kind: typeof source?.kind === "string" ? source.kind : "topic",
  research: source?.research === true || source?.kind === "research",
});

export function approvesJob(approved: unknown, source: { kind?: unknown; research?: unknown } | null | undefined): boolean {
  const a = approved as Partial<JobApproval> | null | undefined;
  const want = jobApproval(source);
  return !!a && typeof a === "object" && a.kind === want.kind && a.research === want.research;
}

/** The research step's two answers (lib/carousels/source webResearch), at the most each could cost. */
const RESEARCH = ["perplexity", "chat_gpt"] as const;

export async function jobPriceWords(want: JobApproval): Promise<string> {
  const provider = (await aiCapabilities().catch(() => null))?.provider ?? null;
  const name = provider ? (NAME[provider] ?? provider) : "your AI";
  const writing =
    provider === "openai" || provider === "openrouter"
      ? `One request to ${(await envValue("AI_MODEL").catch(() => null)) || "your model"} on your ${name} key writes the slides. ${name} bills it at that model's rate.`
      : `The slides are written on your ${name} plan, so nothing extra is billed. It counts toward your plan's limits.`;
  const parts = [writing];
  if (want.kind === "youtube") parts.push("Reading the video takes 2 DataForSEO YouTube requests, billed to your DataForSEO account. RanknestAI doesn't list their price.");
  if (want.research) {
    const low = RESEARCH.reduce((t, p) => t + LLM_ANSWER_FALLBACK[p].low, 0);
    const high = RESEARCH.reduce((t, p) => t + LLM_ANSWER_FALLBACK[p].high, 0);
    parts.push(`Web research asks Perplexity and ChatGPT through DataForSEO: 2 requests, an estimated $${low.toFixed(2)} to $${high.toFixed(2)} in all.`);
  }
  parts.push("Slide images aren't made yet: each asks first, with its price.");
  return parts.join(" ");
}

/** What a slide image is approved for: the carousel's image model and quality, which set its price. */
export interface ImageApproval {
  model: string;
  quality: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The model and quality a carousel's images are made with now, by its id or short number, as getCarousel
 * finds it (and as lib/carousels/render paints it). Null when there's no such carousel. Throws when it
 * can't be read. Only those three columns: the rest of the carousel isn't needed to price an image.
 */
export async function imageApprovalFor(idOrSeq: string): Promise<ImageApproval | null> {
  const bySeq = /^\d{1,9}$/.test(idOrSeq);
  if (!bySeq && !UUID.test(idOrSeq)) return null;
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<{ quality: string | null; model_id: string | null; provider: string | null }>(
    `SELECT quality, model_id, provider FROM carousels WHERE ${bySeq ? "seq" : "id"} = $1`,
    [bySeq ? Number(idOrSeq) : idOrSeq],
  );
  const row = rows[0];
  if (!row) return null;
  return { model: row.provider === "openrouter" && row.model_id ? row.model_id : "gpt-image-2", quality: row.quality ?? "medium" };
}

export function approvesImage(approved: unknown, want: ImageApproval): boolean {
  const a = approved as Partial<ImageApproval> | null | undefined;
  return !!a && typeof a === "object" && a.model === want.model && a.quality === want.quality;
}

export const imagePriceWords = (want: ImageApproval, images: number): Promise<string> => priceWords({ images, model: want.model, quality: want.quality });

/**
 * A template's analysis (Add template): one vision request, to the plan, or the configured model, or OpenAI's
 * gpt-4o when that model can't see pictures (lib/ai/vision).
 */
export async function analysisPriceWords(): Promise<string> {
  const provider = (await aiCapabilities().catch(() => null))?.provider ?? null;
  const name = provider ? (NAME[provider] ?? provider) : null;
  const what = "One AI request looks at the cover and one inner slide to write the template's style.";
  const who =
    provider === "openai" || provider === "openrouter"
      ? `It goes to ${(await envValue("AI_MODEL").catch(() => null)) || "your model"} on your ${name} key, or to OpenAI's gpt-4o on your OpenAI key if that model can't see pictures, at that model's rate. RanknestAI doesn't list its price.`
      : name
        ? `It's answered on your ${name} plan, so nothing extra is billed. It counts toward your plan's limits.`
        : "It goes to OpenAI's gpt-4o on your OpenAI key, at its rate. RanknestAI doesn't list its price.";
  return `${what} ${who}`;
}

export const NOT_APPROVED = "Nothing was started or paid for, because the price for this wasn't approved. Press the button again to see the price.";
