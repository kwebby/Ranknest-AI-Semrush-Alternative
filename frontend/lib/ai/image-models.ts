/**
 * The catalogue of image models the app can generate with, grouped by provider.
 *
 * TWO PROVIDERS, DELIBERATELY DIFFERENT SHAPES
 * --------------------------------------------
 * "openai" talks straight to api.openai.com with the user's own OPENAI_API_KEY, which is
 * what every existing feature already does. "openrouter" goes through OpenRouter's unified
 * Image API, which fronts Google, ByteDance, Black Forest Labs, Recraft, xAI and others.
 *
 * WHY THE CATALOGUE IS FETCHED, NOT HARDCODED
 * -------------------------------------------
 * OpenRouter's line-up and prices move constantly — a hardcoded table would be quietly
 * wrong within weeks, and wrong prices in a UI are worse than no prices. Two public
 * endpoints are merged:
 *
 *   GET /api/v1/images/models                  typed capabilities: how many reference
 *                                              images, how many variations, aspect ratios
 *   GET /api/v1/images/models/{id}/endpoints   pricing, with an explicit UNIT
 *
 * The unit matters and cannot be guessed: across the catalogue an output image is billed
 * per image, per megapixel OR per token depending on the model, and "0.03" means three
 * different prices in those three cases. So the per-model call is made and the whole
 * catalogue cached on disk for a day rather than inferred from a single number.
 *
 * Server-only.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { envValue } from "../env-file";

export type ImageProvider = "openai" | "openrouter";

export interface ImageModel {
  id: string;
  provider: ImageProvider;
  name: string;
  /** Maximum reference images accepted. 0 means it cannot be used for reference work. */
  maxReferences: number;
  /** Maximum images per request. */
  maxN: number;
  /** True when the model can produce a 16:9 frame, which is what a thumbnail needs. */
  wide: boolean;
  /**
   * The aspect ratios it takes ("1:1", "2:3"…), from the catalogue. Absent on the direct OpenAI
   * model (any WxH) and on a catalogue cached before this was kept: AI Flow's post images
   * (lib/flow/socialImages modelRatios) then assume the common set.
   */
  aspectRatios?: string[];
  /**
   * The encodings it can return ("png", "jpeg", "webp"), from the catalogue's output_format. Absent
   * when the catalogue does not say: then nothing is asked and the model's own default comes back.
   */
  outputFormats?: string[];
  /** Normalised estimate for ONE 1536x1024 image, in USD. Null when unpriced. */
  pricePerImage: number | null;
  /** How the upstream actually bills, so the UI can be honest about estimates. */
  priceUnit: "image" | "megapixel" | "token" | null;
  priceRaw: number | null;
  /**
   * What this model accepts for output fidelity — and the enums genuinely differ:
   * gpt-image-2 takes auto|low|medium|high, Grok takes low|medium, Gemini 3 Pro takes
   * 1K|2K|4K, Seedream Pro takes 1K|2K, and 24 of 43 models take neither. So the control
   * has to be built from the model, not from a fixed list.
   */
  qualities: string[];
  resolutions: string[];
  notes?: string;
}

/** Our thumbnail output, used to turn per-megapixel pricing into a per-image figure. */
const OUT_W = 1536;
const OUT_H = 1024;
const OUT_MP = (OUT_W * OUT_H) / 1_000_000; // ≈ 1.573

/**
 * Tokens a single generated image costs on token-billed models.
 *
 * An ESTIMATE. Google documents ~1290 output tokens for a 1K image, and 0.00003 × 1290 =
 * $0.039, which matches Nano Banana's published per-image price — so the constant is
 * calibrated rather than invented. It still varies with resolution, which is why anything
 * derived from it is labelled approximate in the UI.
 */
const TOKENS_PER_IMAGE = 1290;

const OR_BASE = "https://openrouter.ai/api/v1";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

/** Models reachable with the user's own OpenAI key, bypassing OpenRouter entirely. */
const OPENAI_MODELS: ImageModel[] = [
  {
    id: "gpt-image-2",
    provider: "openai",
    name: "GPT Image 2",
    maxReferences: 16,
    maxN: 10,
    wide: true,
    // OpenAI bills per image by size and quality; this is the high-quality landscape rate.
    pricePerImage: 0.19,
    priceUnit: "image",
    priceRaw: 0.19,
    qualities: ["auto", "low", "medium", "high"],
    resolutions: [],
    notes: "Direct on your OpenAI key. Strongest text rendering.",
  },
];

interface CatalogueEntry {
  id: string;
  name?: string;
  architecture?: { input_modalities?: string[]; output_modalities?: string[] };
  supported_parameters?: {
    input_references?: { max?: number };
    n?: { max?: number };
    aspect_ratio?: { values?: string[] };
    quality?: { values?: string[] };
    resolution?: { values?: string[] };
    output_format?: { values?: string[] };
  };
}

interface PriceRow {
  billable?: string;
  unit?: string;
  cost_usd?: number;
}

function cacheFile(): string {
  const base = process.env.SEOFY_DATA_DIR || join(process.cwd(), ".data");
  return join(base, "image-models-cache.json");
}

async function readCache(): Promise<ImageModel[] | null> {
  try {
    const raw = JSON.parse(await readFile(cacheFile(), "utf8")) as { at: number; models: ImageModel[] };
    if (!raw?.at || Date.now() - raw.at > CACHE_TTL_MS) return null;
    return Array.isArray(raw.models) ? raw.models : null;
  } catch {
    return null;
  }
}

async function writeCache(models: ImageModel[]): Promise<void> {
  try {
    const file = cacheFile();
    await mkdir(join(file, ".."), { recursive: true });
    await writeFile(file, JSON.stringify({ at: Date.now(), models }));
  } catch {
    /* a cold cache only costs a slower next load */
  }
}

/** Turn a billing row into "what one of our thumbnails costs". */
function normalisePrice(row: PriceRow | undefined): Pick<ImageModel, "pricePerImage" | "priceUnit" | "priceRaw"> {
  const cost = typeof row?.cost_usd === "number" ? row.cost_usd : null;
  if (cost === null) return { pricePerImage: null, priceUnit: null, priceRaw: null };
  switch (row?.unit) {
    case "image":
      return { pricePerImage: cost, priceUnit: "image", priceRaw: cost };
    case "megapixel":
      return { pricePerImage: cost * OUT_MP, priceUnit: "megapixel", priceRaw: cost };
    case "token":
      return { pricePerImage: cost * TOKENS_PER_IMAGE, priceUnit: "token", priceRaw: cost };
    default:
      return { pricePerImage: null, priceUnit: null, priceRaw: cost };
  }
}

async function fetchOpenRouterModels(): Promise<ImageModel[]> {
  const listRes = await fetch(`${OR_BASE}/images/models`, { signal: AbortSignal.timeout(30_000) });
  if (!listRes.ok) throw new Error(`openrouter ${listRes.status}`);
  const list = (await listRes.json()) as { data?: CatalogueEntry[] };
  const entries = list.data ?? [];

  // Pricing is per-model. Batched so a 45-model catalogue does not open 45 sockets at once.
  const out: ImageModel[] = [];
  const BATCH = 8;
  for (let i = 0; i < entries.length; i += BATCH) {
    const batch = entries.slice(i, i + BATCH);
    const priced = await Promise.all(
      batch.map(async (m) => {
        let row: PriceRow | undefined;
        let params = m.supported_parameters;
        try {
          const res = await fetch(`${OR_BASE}/images/models/${m.id}/endpoints`, {
            signal: AbortSignal.timeout(20_000),
          });
          if (res.ok) {
            const detail = (await res.json()) as {
              endpoints?: { pricing?: PriceRow[]; supported_parameters?: CatalogueEntry["supported_parameters"] }[];
            };
            const ep = detail.endpoints?.[0];
            row = ep?.pricing?.find((p) => p.billable === "output_image");
            // The endpoint's own parameters are more specific than the catalogue's.
            params = ep?.supported_parameters ?? params;
          }
        } catch {
          /* keep the model, just without a price */
        }
        const aspect = params?.aspect_ratio?.values ?? [];
        return {
          id: m.id,
          provider: "openrouter" as const,
          name: m.name ?? m.id,
          maxReferences: params?.input_references?.max ?? 0,
          maxN: params?.n?.max ?? 1,
          wide: aspect.includes("16:9"),
          aspectRatios: aspect.filter((r) => typeof r === "string" && /^\d+(?:\.\d+)?:\d+(?:\.\d+)?$/.test(r)).slice(0, 20),
          qualities: params?.quality?.values ?? [],
          resolutions: params?.resolution?.values ?? [],
          outputFormats: (params?.output_format?.values ?? []).filter((f) => typeof f === "string").map((f) => f.toLowerCase()).slice(0, 8),
          ...normalisePrice(row),
        };
      }),
    );
    out.push(...priced);
  }
  return out;
}

/**
 * Every usable image model, OpenAI first.
 *
 * `referenceOnly` (the default) drops anything that cannot take a reference image — this
 * feature composites a template and a person's photo, so a model without references cannot
 * do the job and listing it would only invite a confusing failure.
 */
export async function listImageModels(opts: { referenceOnly?: boolean } = {}): Promise<{
  models: ImageModel[];
  openrouterConfigured: boolean;
  openaiConfigured: boolean;
  stale: boolean;
}> {
  const [openaiKey, orKey] = await Promise.all([envValue("OPENAI_API_KEY"), envValue("OPENROUTER_API_KEY")]);

  let openrouter = await readCache();
  let stale = false;
  if (!openrouter) {
    try {
      openrouter = await fetchOpenRouterModels();
      await writeCache(openrouter);
    } catch {
      openrouter = [];
      stale = true;
    }
  }

  let models = [...OPENAI_MODELS, ...openrouter];
  if (opts.referenceOnly !== false) models = models.filter((m) => m.maxReferences > 0);

  // Cheapest first within each provider; unpriced last, since "unknown" should not look free.
  models.sort((a, b) => {
    if (a.provider !== b.provider) return a.provider === "openai" ? -1 : 1;
    const ap = a.pricePerImage ?? Number.POSITIVE_INFINITY;
    const bp = b.pricePerImage ?? Number.POSITIVE_INFINITY;
    return ap - bp;
  });

  return {
    models,
    openaiConfigured: !!openaiKey,
    openrouterConfigured: !!orKey,
    stale,
  };
}

export function findImageModel(models: ImageModel[], id: string): ImageModel | null {
  return models.find((m) => m.id === id) ?? null;
}
