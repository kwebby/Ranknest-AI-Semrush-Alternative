/** The models OpenAI and OpenRouter list, with their prices, and OpenRouter's image models. */
import { SAMPLE_AI } from "../../world";

/** Dollars for a million tokens read and written. */
const OPENAI: [id: string, read: number, written: number][] = [
  ["gpt-5", 1.25, 10], ["gpt-5-mini", 0.25, 2], ["gpt-5-nano", 0.05, 0.4], ["gpt-4.1", 2, 8], ["gpt-4.1-mini", 0.4, 1.6], ["gpt-4.1-nano", 0.1, 0.4],
  ["gpt-4o", 2.5, 10], ["gpt-4o-mini", 0.15, 0.6], ["o3", 2, 8], ["o3-mini", 1.1, 4.4], ["o4-mini", 1.1, 4.4],
];
/** OpenAI lists these too. The app leaves them out of its chat models. */
const OPENAI_OTHER = ["gpt-image-2", "text-embedding-3-small", "text-embedding-3-large", "omni-moderation-latest", "tts-1", "whisper-1"];

const ALL = ["max_tokens", "temperature", "tools", "tool_choice", "response_format", "structured_outputs"], THINKS = [...ALL, "reasoning", "include_reasoning"];
const OPENROUTER: [id: string, name: string, read: number, written: number, takes: string[], sees: boolean, context: number][] = [
  // The model setup.ts chooses, so every AI feature uses it unless someone picks another.
  [SAMPLE_AI.model, SAMPLE_AI.name, 0.25, 2, ALL, true, 400_000],
  ["openai/gpt-5", "OpenAI: GPT-5", 1.25, 10, THINKS, true, 400_000], ["openai/gpt-5-mini", "OpenAI: GPT-5 Mini", 0.25, 2, THINKS, true, 400_000], ["openai/gpt-4.1", "OpenAI: GPT-4.1", 2, 8, ALL, true, 1_047_576], ["openai/gpt-4.1-mini", "OpenAI: GPT-4.1 Mini", 0.4, 1.6, ALL, true, 1_047_576],
  ["openai/gpt-4o", "OpenAI: GPT-4o", 2.5, 10, ALL, true, 128_000], ["openai/gpt-4o-mini", "OpenAI: GPT-4o-mini", 0.15, 0.6, ALL, true, 128_000],
  ["anthropic/claude-sonnet-4.5", "Anthropic: Claude Sonnet 4.5", 3, 15, THINKS, true, 1_000_000], ["anthropic/claude-opus-4.5", "Anthropic: Claude Opus 4.5", 5, 25, THINKS, true, 200_000], ["anthropic/claude-haiku-4.5", "Anthropic: Claude Haiku 4.5", 1, 5, THINKS, true, 200_000], ["anthropic/claude-sonnet-4", "Anthropic: Claude Sonnet 4", 3, 15, THINKS, true, 200_000],
  ["google/gemini-2.5-pro", "Google: Gemini 2.5 Pro", 1.25, 10, THINKS, true, 1_048_576], ["google/gemini-2.5-flash", "Google: Gemini 2.5 Flash", 0.3, 2.5, THINKS, true, 1_048_576], ["google/gemini-2.5-flash-lite", "Google: Gemini 2.5 Flash Lite", 0.1, 0.4, THINKS, true, 1_048_576],
  ["meta-llama/llama-3.3-70b-instruct", "Meta: Llama 3.3 70B Instruct", 0.13, 0.39, ALL, false, 131_072], ["mistralai/mistral-large", "Mistral Large", 2, 6, ALL, false, 128_000], ["deepseek/deepseek-chat", "DeepSeek: DeepSeek V3", 0.3, 0.85, ALL, false, 163_840], ["deepseek/deepseek-r1", "DeepSeek: R1", 0.4, 2, ["max_tokens", "temperature", "reasoning", "include_reasoning"], false, 163_840], ["qwen/qwen3-235b-a22b", "Qwen: Qwen3 235B A22B", 0.2, 0.6, THINKS, false, 40_960],
];

/** Whether a service offers a chat model. Both offer the demo model, so switching between them still works. */
export function offers(provider: "openai" | "openrouter", model: string): boolean {
  const bare = model.replace(/:(free|nitro|floor|online|thinking)$/, "");
  return bare === SAMPLE_AI.model || (provider === "openai" ? OPENAI.some(([id]) => bare === id || (bare.startsWith(`${id}-`) && /-\d{4}-\d{2}-\d{2}$/.test(bare))) : OPENROUTER.some(([id]) => id === bare));
}

export function priceOf(model: string): { in: number; out: number } {
  const bare = model.replace(/:.*$/, ""), a = OPENAI.find(([id]) => id === bare), b = OPENROUTER.find(([id]) => id === bare);
  const [read, written] = a ? [a[1], a[2]] : b ? [b[2], b[3]] : [0.25, 2];
  return { in: read / 1e6, out: written / 1e6 };
}

/** A model that can't look at pictures. OpenRouter refuses a request that sends it one. */
export const seesPictures = (model: string): boolean => OPENROUTER.find(([id]) => id === model.replace(/:.*$/, ""))?.[5] ?? !/(^|\/)(o3-mini|gpt-3\.5)/.test(model);
export const runsTools = (model: string): boolean => OPENROUTER.find(([id]) => id === model.replace(/:.*$/, ""))?.[4].includes("tools") ?? true;

export const openaiModels = () => ({ object: "list", data: [...OPENAI.map(([id]) => id), ...OPENAI_OTHER].map((id) => ({ id, object: "model", created: 1_756_000_000, owned_by: "system" })) });

const perToken = (n: number): string => String(Number((n / 1e6).toPrecision(6)));
export const openrouterModels = () => ({
  data: OPENROUTER.map(([id, name, read, written, supported_parameters, sees, context_length]) => ({
    id, name, created: 1_756_000_000, description: "", context_length, supported_parameters,
    architecture: { modality: sees ? "text+image->text" : "text->text", input_modalities: sees ? ["text", "image"] : ["text"], output_modalities: ["text"], tokenizer: "Other", instruct_type: null },
    pricing: { prompt: perToken(read), completion: perToken(written), request: "0", image: "0" },
    top_provider: { context_length, max_completion_tokens: 32_000, is_moderated: false },
  })),
});

/* ───────────────────────────── OpenRouter's image models ───────────────────────────── */

interface ImageModel { id: string; name: string; references: number; n: number; ratios: string[]; quality?: string[]; resolution?: string[]; formats: string[]; price: [unit: "image" | "megapixel" | "token", dollars: number] }
const RATIOS = ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9"];
export const IMAGE_MODELS: ImageModel[] = [
  { id: "google/gemini-2.5-flash-image", name: "Google: Gemini 2.5 Flash Image", references: 3, n: 4, ratios: RATIOS, formats: ["png"], price: ["token", 0.00003] },
  { id: "google/gemini-3-pro-image", name: "Google: Gemini 3 Pro Image", references: 10, n: 4, ratios: [...RATIOS, "21:9"], resolution: ["1K", "2K", "4K"], formats: ["png", "jpeg"], price: ["token", 0.00012] },
  { id: "openai/gpt-image-2", name: "OpenAI: GPT Image 2", references: 16, n: 10, ratios: ["1:1", "2:3", "3:2", "9:16", "16:9"], quality: ["auto", "low", "medium", "high"], formats: ["png", "jpeg", "webp"], price: ["image", 0.19] },
  { id: "bytedance-seed/seedream-4.5", name: "Seedream 4.5", references: 10, n: 4, ratios: RATIOS, resolution: ["1K", "2K"], formats: ["png", "jpeg"], price: ["image", 0.04] },
  { id: "black-forest-labs/flux.2-pro", name: "FLUX.2 Pro", references: 8, n: 1, ratios: [...RATIOS, "21:9"], formats: ["png", "jpeg"], price: ["megapixel", 0.03] },
  { id: "recraft/recraft-v3", name: "Recraft V3", references: 0, n: 6, ratios: RATIOS, formats: ["png", "webp"], price: ["image", 0.04] },
];

const params = (m: ImageModel) => ({
  ...(m.references ? { input_references: { type: "array", max: m.references } } : {}), n: { type: "integer", min: 1, max: m.n }, aspect_ratio: { type: "enum", values: m.ratios },
  ...(m.quality ? { quality: { type: "enum", values: m.quality } } : {}), ...(m.resolution ? { resolution: { type: "enum", values: m.resolution } } : {}), output_format: { type: "enum", values: m.formats },
});
export const imageModels = () => ({ data: IMAGE_MODELS.map((m) => ({ id: m.id, name: m.name, created: 1_756_000_000, architecture: { input_modalities: m.references ? ["text", "image"] : ["text"], output_modalities: ["image"] }, supported_parameters: params(m) })) });
export const imageEndpoints = (id: string) => {
  const m = IMAGE_MODELS.find((x) => x.id === id);
  return m ? { id, endpoints: [{ provider_name: "Sample", supported_parameters: params(m), pricing: [{ billable: "output_image", unit: m.price[0], cost_usd: m.price[1] }] }] } : null;
};
export const imagePrice = (id: string): number => { const m = IMAGE_MODELS.find((x) => x.id === id); return !m ? 0.04 : m.price[0] === "token" ? m.price[1] * 1290 : m.price[1]; };
