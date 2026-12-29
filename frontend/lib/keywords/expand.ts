/**
 * LLM seed expansion — turns one seed keyword into ~30 related queries that we
 * then price with AI search volume.
 *
 * This is the only keyword source that doesn't come from DataForSEO, so it has to
 * fail soft: no model, a dead model or unparseable output all return just the
 * seed plus a `note` explaining why, never an exception.
 *
 * Server-only.
 */

import { activeConfig, complete, type ChatMessage } from "@/lib/ai/provider";
import { withBrandPrompt } from "@/lib/brand/prompt";

export type SeedExpansion = {
  /** Always starts with the seed itself. */
  keywords: string[];
  /** How many the model added on top of the seed. */
  generated: number;
  note?: string;
};

const SYSTEM_PROMPT =
  "You are an expert SEO keyword researcher. Given one seed keyword, return a diverse set of real, high-intent related search queries people actually type: close variants, long-tail, questions, comparisons, and adjacent subtopics. Use natural lowercase phrasing, no duplicates, no hashtags, no numbering. Respond with ONLY a JSON array of strings, nothing else.";

/**
 * Pull the first complete JSON array of strings out of a model answer — models
 * wrap it in prose or ``` fences, so scan for a balanced [...] respecting strings.
 */
function parseJsonStringArray(raw: string): string[] | null {
  let text = raw.trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) text = fenced[1].trim();

  const start = text.indexOf("[");
  if (start === -1) return null;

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
    else if (ch === "[") depth++;
    else if (ch === "]" && --depth === 0) {
      try {
        return (JSON.parse(text.slice(start, i + 1)) as unknown[]).map((v) => String(v)).filter(Boolean);
      } catch {
        break;
      }
    }
  }
  return null;
}

/** Seed first, deduped, whitespace-collapsed, sane lengths, hard-capped at 60. */
function dedupe(seed: string, keywords: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const candidate of [seed, ...keywords]) {
    const value = String(candidate).trim().toLowerCase().replace(/\s+/g, " ");
    if (value.length < 2 || value.length > 120 || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
    if (out.length >= 60) break;
  }
  return out;
}

/** `brandSite`: the exact property whose Brand Voice goes to the model. Without one, no brand does. */
export async function expandSeedKeywords(seed: string, count = 30, brandSite: string | null = null): Promise<SeedExpansion> {
  const trimmed = seed.trim();
  if (!trimmed) return { keywords: [], generated: 0, note: "empty seed" };

  const model = await activeConfig();
  if (!model) {
    return {
      keywords: [trimmed],
      generated: 0,
      note: "No AI model configured in Settings — using the seed only.",
    };
  }

  const messages: ChatMessage[] = [
    { role: "system", content: await withBrandPrompt(SYSTEM_PROMPT, brandSite) },
    {
      role: "user",
      content: `Seed keyword: "${trimmed}"\nReturn at least ${count} related keywords as a JSON array of strings.`,
    },
  ];

  try {
    const answer = await complete(messages, { maxTokens: 2000, temperature: 0.7 });
    if (!answer || !answer.trim()) throw new Error("empty model response");

    const parsed = parseJsonStringArray(answer);
    if (!parsed || parsed.length === 0) throw new Error(`could not parse model output (${answer.length} chars)`);

    const keywords = dedupe(trimmed, parsed);
    return { keywords, generated: keywords.length - 1 };
  } catch (err) {
    return {
      keywords: [trimmed],
      generated: 0,
      note: `AI expansion via ${model.provider}:${model.model} failed (${(err as Error).message}) — using the seed only.`,
    };
  }
}
