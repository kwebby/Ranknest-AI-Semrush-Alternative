/**
 * The LLM half of Prompt Research: turn a topic into the prompts people actually type
 * into AI assistants, already bucketed into categories.
 *
 * Real search queries pulled from DataForSEO are fed in as `realQueries` and act as
 * style anchors — without them models drift into long chatty sentences that match no
 * search data, which is why the system prompt insists on 3–8 word, search-style phrasing
 * with explicit good/bad examples.
 *
 * Every failure path degrades instead of throwing: no model configured, an unparseable
 * reply or an API error all fall back to categorising the real queries themselves, with
 * a `note` explaining what happened.
 *
 * Server-only.
 */

import { activeConfig, complete, type ChatMessage } from "@/lib/ai/provider";
import { withBrandPrompt } from "@/lib/brand/prompt";
import { PROMPT_CATEGORIES, normalizeCategory } from "./prompts-demo";

/** One generated prompt with the bucket it belongs to. */
export type GeneratedPrompt = {
  category: string;
  prompt: string;
};

export type GeneratePromptsOpts = {
  /** Roughly how many prompts to ask for per category. Default 8. */
  perCategory?: number;
  /** Real search queries to anchor the phrasing on. */
  realQueries?: string[];
  /** The exact property whose Brand Voice goes to the model. Without one, no brand does. */
  brandSite?: string | null;
};

export type GeneratePromptsResult = {
  items: GeneratedPrompt[];
  /** Set when the result is degraded, shown to the user on the report. */
  note?: string;
};

const CATEGORY_LIST = PROMPT_CATEGORIES.map((c) => c.name).join(", ");

/** Bucket a raw search query without a model. Everything unmatched is a Question. */
function categorize(query: string): string {
  const value = query.toLowerCase();
  if (/\b(vs|versus)\b/.test(value)) return "Comparisons";
  if (/\b(best|top|alternative|cheapest)\b/.test(value)) return "Best & Alternatives";
  if (/^(how to|how do|how can)\b/.test(value)) return "How-tos";
  if (/^(what is|what are|define)\b/.test(value)) return "Definitions";
  return "Questions";
}

/**
 * Tidy, de-duplicate and cap the model's output.
 * Prompts shorter than 4 or longer than 160 chars are noise, not queries.
 */
function clean(raw: { category?: string; prompt?: unknown }[]): GeneratedPrompt[] {
  const out: GeneratedPrompt[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const prompt = String(item?.prompt ?? "")
      .trim()
      .replace(/\s+/g, " ")
      .replace(/^["'\-•\d.)\s]+/, "");
    if (prompt.length < 4 || prompt.length > 160) continue;
    const key = prompt.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ category: normalizeCategory(item.category || "Questions"), prompt });
    if (out.length >= 80) break;
  }
  return out;
}

/** The first balanced `{…}` / `[…]` value in a string, tolerating ``` fences. */
function sliceBalanced(text: string, start: number): string | null {
  const open = text[start];
  const close = open === "{" ? "}" : "]";
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === open) depth++;
    else if (ch === close && --depth === 0) return text.slice(start, i + 1);
  }
  return null;
}

/**
 * Accept every shape a model reasonably answers with: a flat array of strings or
 * objects, an array of `{category, prompts: []}` groups, or an object keyed by category.
 */
function parsePrompts(reply: string): { category?: string; prompt?: unknown }[] | null {
  let body = reply.trim();
  const fenced = body.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) body = fenced[1].trim();

  const brace = body.indexOf("{");
  const bracket = body.indexOf("[");
  const starts = [brace, bracket].filter((i) => i !== -1);
  if (starts.length === 0) return null;
  const json = sliceBalanced(body, Math.min(...starts));
  if (!json) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }

  const out: { category?: string; prompt?: unknown }[] = [];
  const push = (category: string | undefined, prompt: unknown): void => {
    if (typeof prompt === "string" && prompt.trim()) out.push({ category: String(category ?? "Questions"), prompt });
  };
  const add = (category: string | undefined, entry: unknown): void => {
    if (typeof entry === "string") return push(category, entry);
    if (entry && typeof entry === "object") {
      const obj = entry as Record<string, unknown>;
      push(
        (obj.category as string | undefined) ?? category,
        obj.prompt ?? obj.keyword ?? obj.query ?? obj.text,
      );
    }
  };

  if (Array.isArray(parsed)) {
    for (const entry of parsed) {
      const group = entry as { category?: string; prompts?: unknown };
      if (entry && typeof entry === "object" && Array.isArray(group.prompts)) {
        for (const prompt of group.prompts) add(group.category, prompt);
      } else {
        add(undefined, entry);
      }
    }
  } else if (parsed && typeof parsed === "object") {
    for (const [category, entries] of Object.entries(parsed as Record<string, unknown>)) {
      if (Array.isArray(entries)) for (const entry of entries) add(category, entry);
    }
  }
  return out.length ? out : null;
}

/** Generate the prompt set for a topic. Never throws — degraded results carry a note. */
export async function generatePrompts(
  seedInput: string,
  opts: GeneratePromptsOpts = {},
): Promise<GeneratePromptsResult> {
  const seed = seedInput.trim();
  if (!seed) return { items: [], note: "empty seed" };

  const perCategory = opts.perCategory ?? 8;
  const config = await activeConfig();
  if (!config) {
    const fallback = (opts.realQueries ?? []).map((query) => ({ category: categorize(query), prompt: query }));
    return {
      items: clean(fallback),
      note: "No AI model configured in Settings — categorized prompts from real search queries only.",
    };
  }

  const realQueries = (opts.realQueries ?? []).slice(0, 60);
  const anchor = realQueries.length
    ? `\n\nHere are real search queries people use around this topic — use them as inspiration and reflect this phrasing:\n${realQueries
        .map((query) => `- ${query}`)
        .join("\n")}`
    : "";

  const messages: ChatMessage[] = [
    {
      role: "system",
      content: await withBrandPrompt(
        `You are a Generative Engine Optimization (GEO) researcher. People ask AI assistants (ChatGPT, Gemini, Perplexity, Claude) about topics. Given a topic, output the REAL queries people use, written the way they actually type them — CONCISE and search-style, typically 3 to 8 words. Do NOT write long chatty sentences. Lowercase, no numbering, no quotes, no trailing punctuation. Good examples: "best protein powder for women", "whey vs plant protein", "how to use protein powder for weight loss", "is protein powder safe during pregnancy". Bad (too long): "i want to tone up but protein shakes make me feel too full to eat real food". Group every prompt into a category. Prefer these categories: ${CATEGORY_LIST}. You may add an extra category if a distinct cluster clearly exists. Respond with ONLY a JSON array of objects like [{"category":"How-tos","prompt":"how to ..."}], nothing else.`,
        opts.brandSite,
      ),
    },
    {
      role: "user",
      content: `Topic: "${seed}"\nGenerate around ${perCategory} concise prompts (3–8 words each) for every category (aim for 45–60 prompts total), covering the full range of what people ask AI about this topic. Keep them short and search-like so they match real search data.${anchor}`,
    },
  ];

  try {
    const reply = await complete(messages, { maxTokens: 4000, temperature: 0.6 });
    if (!reply || !reply.trim()) throw new Error("empty model response");
    const parsed = parsePrompts(reply);
    if (!parsed || parsed.length === 0) throw new Error(`could not parse model output (${reply.length} chars)`);
    return { items: clean(parsed) };
  } catch (err) {
    const fallback = realQueries.map((query) => ({ category: categorize(query), prompt: query }));
    return {
      items: clean(fallback),
      note: `AI generation via ${config.provider}:${config.model} failed (${(err as Error).message})${
        fallback.length ? " — using real search queries only." : "."
      }`,
    };
  }
}
