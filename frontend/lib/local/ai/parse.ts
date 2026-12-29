/**
 * DataForSEO's AI answers → AiAnswer: the words, the cited pages in order, and the businesses the engine
 * listed as cards. Server-only (Google AI Mode's reader lives in lib/serp/aimode.ts).
 *
 * The fields read are DataForSEO's documented ones, the same AI Visibility reads (lib/geo/visibility/
 * parse.ts): the LLM Scraper's `markdown`, `sources` (top level and per item), `brand_entities` and
 * ChatGPT's `chat_gpt_local_businesses` item (its `items` are chat_gpt_local_businesses_element: title,
 * domain, url, address, rating); AI Mode's ai_overview references; LLM Responses' sections and
 * annotations (lib/dataforseo/llm.ts toAnswer). Nothing throws: an answer that can't be read is an
 * answer with nothing in it.
 */

import { toAnswer, type RawLlmResult } from "@/lib/dataforseo/llm";
import { cleanUrl, firstResult, hostKey, isGoogleOwn, withEntityNames } from "@/lib/geo/visibility/parse";
import { parseAiMode } from "@/lib/serp/aimode";
import type { AiAnswer, ListedBusiness } from "./types";

type Obj = Record<string, unknown>;

const TEXT_MAX = 8000;
const SOURCES_MAX = 40;
const LISTED_MAX = 30;
const NAME_MAX = 120;

const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const objs = (v: unknown): Obj[] => arr(v).filter((x): x is Obj => !!x && typeof x === "object" && !Array.isArray(x));
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** Never half an emoji: Postgres refuses JSONB with one. */
const clip = (s: string, max: number): string => (s.length > max ? s.slice(0, max).replace(/[\ud800-\udbff]$/, "") : s);

const hostOfUrl = (url: string): string => {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
};

const HOST_LIKE = /^(https?:\/\/)?[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)+(\/\S*)?$/u;

export const emptyAnswer = (): AiAnswer => ({ answered: false, text: "", sources: [], listed: [], entities: [] });

/**
 * The answer's words as they read: citation marks ("([1](url))", "[[1]](url)", "[1]"), images and link
 * targets gone (a link keeps its text), ChatGPT's entity marks turned back into names. Bold, headings
 * and list marks stay: they're how the businesses in a list are found (./match).
 */
export function answerText(markdown: string): string {
  const text = withEntityNames(String(markdown ?? ""))
    .replace(/\\n/g, "\n")
    .replace(/\s*\(\s*\[\d+\]\([^)\s]*\)\s*\)/g, "")
    .replace(/\[\[\d+\]\]\([^)\s]*\)/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    // A link keeps its words, unless its words are just a site or an address: that's a citation (Gemini's
    // "[example.com](https://example.com/page)"), not the answer naming anyone.
    .replace(/\[([^\]]*)\]\([^)\s]*\)/g, (_, words: string) => (HOST_LIKE.test(words.trim()) ? "" : words))
    .replace(/\[\d+\](?!\()/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return clip(text, TEXT_MAX);
}

/** Cited pages: web addresses only, one per page (tracking parameters off), in order. */
export function sourcesOf(list: { url?: unknown; domain?: unknown }[], dropGoogle = false): AiAnswer["sources"] {
  const out: AiAnswer["sources"] = [];
  const seen = new Set<string>();
  for (const s of list) {
    const raw = str(s.url).trim();
    if (raw && !/^https?:\/\//i.test(raw)) continue;
    const url = clip(cleanUrl(raw), 300);
    const domain = clip(hostKey(str(s.domain) || hostOfUrl(raw)), 120);
    if (!domain.includes(".") || !/^[\p{L}\p{N}.-]+$/u.test(domain)) continue;
    if (dropGoogle && isGoogleOwn(domain)) continue;
    const id = url || domain;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ domain, url });
    if (out.length >= SOURCES_MAX) break;
  }
  return out;
}

/** ChatGPT's business cards, in order: name and website. */
function listedOf(items: Obj[]): ListedBusiness[] {
  const out: ListedBusiness[] = [];
  for (const item of items) {
    if (!/local_business/i.test(str(item.type))) continue;
    for (const e of objs(item.items)) {
      const name = clip(withEntityNames(str(e.title)).trim(), NAME_MAX);
      if (!name) continue;
      const domain = hostKey(str(e.domain) || hostOfUrl(str(e.url))) || null;
      out.push({ name, domain: domain && domain.includes(".") ? domain : null });
      if (out.length >= LISTED_MAX) return out;
    }
  }
  return out;
}

/** ai_optimization/{chat_gpt,gemini}/llm_scraper (task_get/advanced or live/advanced). */
export function scraperAnswer(raw: unknown): AiAnswer {
  const result = firstResult(raw);
  if (!result) return emptyAnswer();
  const items = objs(result.items);
  const markdown = str(result.markdown) || items.map((i) => str(i.markdown)).filter(Boolean).join("\n\n");
  const sources = sourcesOf([...objs(result.sources), ...items.flatMap((i) => objs(i.sources))]);
  const entities = [...new Set([...objs(result.brand_entities), ...items.flatMap((i) => objs(i.brand_entities))].map((b) => clip(str(b.title).trim(), NAME_MAX)).filter(Boolean))].slice(0, 30);
  const text = answerText(markdown);
  const listed = listedOf(items);
  const model = str(result.model);
  return { answered: !!(text || sources.length || listed.length), text, sources, listed, entities, ...(model ? { model } : {}) };
}

/** serp/google/ai_mode (task_get/advanced or live/advanced). Google's own links aren't citations. */
export function aiModeAnswer(raw: unknown): AiAnswer {
  const answer = parseAiMode(raw);
  if (answer.empty) return emptyAnswer();
  const text = answerText(answer.markdown);
  const sources = sourcesOf(answer.references.map((r) => ({ url: r.url, domain: r.domain })), true);
  return { answered: !!(text || sources.length), text, sources, listed: [], entities: [] };
}

/** ai_optimization/{perplexity,claude}/llm_responses/live: one task result. */
export function llmAnswer(provider: string, result: unknown): AiAnswer {
  if (!result || typeof result !== "object") return emptyAnswer();
  const a = toAnswer(provider, result as RawLlmResult);
  const text = answerText(a.answer);
  const sources = sourcesOf(a.sources.map((s) => ({ url: s.url })));
  return { answered: !!(text || sources.length), text, sources, listed: [], entities: [], ...(a.model ? { model: a.model } : {}) };
}
