/**
 * The platforms a keyword is checked on: for each, how its DataForSEO task is posted, collected
 * and read, what it costs, and which languages it answers in. Server-only.
 *
 *  - Google AI Mode — serp/google/ai_mode (lib/serp/aimode.ts builds the payload and reads the answer).
 *  - Google AI Overviews — serp/google/organic with `load_async_ai_overview` (the AI Overview even
 *    when Google loads it asynchronously; "+1 base price") at depth 10: the same task gives your
 *    organic rank in the top 10, for the "you rank #3 but no AI cites you" overlay.
 *  - ChatGPT — ai_optimization/chat_gpt/llm_scraper: what the ChatGPT UI shows (sources,
 *    brand_entities, fan_out_queries).
 *  - Gemini — ai_optimization/gemini/llm_scraper (sources per paragraph).
 *  - Claude, Perplexity — optional, one LLM Responses answer each (lib/dataforseo/llm.ts), priced
 *    per answer by the model; not queued.
 */

import fs from "node:fs";
import path from "node:path";
import { dataDir } from "@/lib/backup/paths";
import { dfsGet, type DfsPayload } from "@/lib/dataforseo/client";
import {
  GOOGLE_AI_MODE_PRICE,
  GOOGLE_AI_OVERVIEW_CHECK_PRICE,
  LLM_SCRAPER_PRICE,
  type QueuePrices,
} from "@/lib/dataforseo/prices";
import { AI_MODE_LANGUAGES_FALLBACK, AI_MODE_PATHS, aiModeLanguages, aiModeTaskPayload, aiModeWords, normalizeAiModeLanguage, parseAiMode } from "@/lib/serp/aimode";
import { factsOf, noAnswer, parseAiOverview, parseChatGpt, parseGemini, type Who } from "./parse";
import type { CheckFacts, VisPlatform, VisQueue } from "./types";

/** What one task is asked. */
export interface CheckQuery {
  keyword: string;
  locationName: string;
  languageCode: string;
  queue: VisQueue;
  /** Echoed back by DataForSEO (≤ 255 chars): how a task posted just before a crash is found again. */
  tag: string;
}

export interface QueuedPlatform {
  key: VisPlatform;
  paths: { taskPost: string; tasksReady: string; taskGet: (id: string) => string };
  payload(q: CheckQuery): DfsPayload;
  parse(raw: unknown, who: Who): CheckFacts;
  price: QueuePrices;
  /** The language codes it answers in, or null when that cannot be known (nothing is skipped then). */
  languages(): Promise<Set<string> | null>;
}

/** DataForSEO decodes %## and turns + into a space in `keyword`: escape both (docs, every task_post). */
const keywordField = (text: string, max: number): string => {
  let t = String(text ?? "").replace(/\s+/g, " ").trim();
  const esc = (s: string) => s.replace(/%/g, "%25").replace(/\+/g, "%2B");
  while (esc(t).length > max && t.length) t = t.slice(0, -1).trimEnd();
  return esc(t);
};

const priorityOf = (queue: VisQueue): 1 | 2 => (queue === "priority" ? 2 : 1);

/** Google AI Mode's answer as facts: its references in order (the sources panel, then inline ones). */
export function parseAiModeFacts(raw: unknown, who: Who): CheckFacts {
  const answer = parseAiMode(raw);
  if (answer.empty) return noAnswer();
  // Its words, not its Markdown: every citation is a link there, and a cited domain is not a named brand.
  // Google's own links among the references (shopping cards, more searches) are not citations.
  return factsOf({ answered: true, text: aiModeWords(answer), sources: answer.references.map((r) => ({ url: r.url, domain: r.domain })), who, dropGoogle: true });
}

const lower = (codes: Iterable<string>): Set<string> => new Set([...codes].map((c) => c.toLowerCase()));

/** "pt-BR" answers "pt"; "zh-CN" answers "zh": a keyword's script tells only the base language. */
export function languageSupported(code: string, supported: Set<string> | null): boolean {
  if (!supported) return true;
  const c = code.toLowerCase();
  if (supported.has(c)) return true;
  const base = c.split("-")[0];
  return [...supported].some((s) => s === base || s.split("-")[0] === base);
}

/* LLM Scraper language lists: the free /languages endpoint, kept a week under SEOFY_DATA_DIR. */
const LANG_TTL_MS = 7 * 86_400_000;
const langMemo = new Map<string, { at: number; codes: Set<string> }>();
// The app's data folder (lib/backup/paths, the same resolution as the database), never the system temp dir.
const langFile = (se: string) => path.join(dataDir(), ".data", `aivis-${se}-languages.json`);

async function scraperLanguages(se: "chat_gpt" | "gemini"): Promise<Set<string> | null> {
  const memo = langMemo.get(se);
  if (memo && Date.now() - memo.at < LANG_TTL_MS) return memo.codes;
  try {
    const saved = JSON.parse(fs.readFileSync(langFile(se), "utf8")) as { at?: number; codes?: string[] };
    if (saved.at && Date.now() - saved.at < LANG_TTL_MS && saved.codes?.length) {
      const codes = lower(saved.codes);
      langMemo.set(se, { at: saved.at, codes });
      return codes;
    }
  } catch {
    // no saved list yet
  }
  try {
    const rows = await dfsGet<{ language_code?: string }>(`/ai_optimization/${se}/llm_scraper/languages`);
    const codes = rows.map((r) => String(r.language_code ?? "").trim()).filter(Boolean);
    if (!codes.length) throw new Error("empty");
    try {
      fs.mkdirSync(path.dirname(langFile(se)), { recursive: true });
      fs.writeFileSync(langFile(se), JSON.stringify({ at: Date.now(), codes }));
    } catch {
      // the memo still holds it for this process
    }
    const set = lower(codes);
    langMemo.set(se, { at: Date.now(), codes: set });
    return set;
  } catch {
    // The docs list 43 languages for each scraper, as for AI Mode; without the live list, AI Mode's
    // documented 43 stand in (an assumption, recorded in the plan's open issues).
    return lower(AI_MODE_LANGUAGES_FALLBACK.map((l) => l.code));
  }
}

const scraperPaths = (se: "chat_gpt" | "gemini") => ({
  taskPost: `/ai_optimization/${se}/llm_scraper/task_post`,
  tasksReady: `/ai_optimization/${se}/llm_scraper/tasks_ready`,
  taskGet: (id: string) => `/ai_optimization/${se}/llm_scraper/task_get/advanced/${encodeURIComponent(id)}`,
});

export const QUEUED: Record<"ai_mode" | "ai_overview" | "chatgpt" | "gemini", QueuedPlatform> = {
  ai_mode: {
    key: "ai_mode",
    paths: { taskPost: AI_MODE_PATHS.taskPost, tasksReady: AI_MODE_PATHS.tasksReady, taskGet: AI_MODE_PATHS.taskGet },
    payload: (q) =>
      aiModeTaskPayload({ keyword: q.keyword, locationName: q.locationName, languageCode: q.languageCode, tag: q.tag }, priorityOf(q.queue)),
    parse: parseAiModeFacts,
    price: GOOGLE_AI_MODE_PRICE,
    languages: async () => lower((await aiModeLanguages()).languages.map((l) => l.code)),
  },
  ai_overview: {
    key: "ai_overview",
    paths: {
      taskPost: "/serp/google/organic/task_post",
      tasksReady: "/serp/google/organic/tasks_ready",
      taskGet: (id) => `/serp/google/organic/task_get/advanced/${encodeURIComponent(id)}`,
    },
    payload: (q) => ({
      keyword: keywordField(q.keyword, 700),
      location_name: q.locationName,
      language_code: q.languageCode,
      priority: priorityOf(q.queue),
      // One page of 10: the AI Overview plus your top-10 rank. Deeper pages cost a base price each.
      depth: 10,
      load_async_ai_overview: true,
      tag: q.tag,
    }),
    parse: parseAiOverview,
    price: GOOGLE_AI_OVERVIEW_CHECK_PRICE,
    // Organic Google search takes every language Google does; nothing to skip.
    languages: async () => null,
  },
  chatgpt: {
    key: "chatgpt",
    paths: scraperPaths("chat_gpt"),
    payload: (q) => ({
      keyword: keywordField(q.keyword, 2000),
      location_name: q.locationName,
      language_code: q.languageCode,
      priority: priorityOf(q.queue),
      // Tracking is about citations, and ChatGPT cites only when it searches. DataForSEO: "doesn't
      // guarantee cited sources" — it asks for them.
      force_web_search: true,
      tag: q.tag,
    }),
    parse: parseChatGpt,
    price: LLM_SCRAPER_PRICE,
    languages: () => scraperLanguages("chat_gpt"),
  },
  gemini: {
    key: "gemini",
    paths: scraperPaths("gemini"),
    payload: (q) => ({
      keyword: keywordField(q.keyword, 2000),
      location_name: q.locationName,
      language_code: q.languageCode,
      priority: priorityOf(q.queue),
      tag: q.tag,
    }),
    parse: parseGemini,
    price: LLM_SCRAPER_PRICE,
    languages: () => scraperLanguages("gemini"),
  },
};

export const isQueued = (p: VisPlatform): p is keyof typeof QUEUED => p in QUEUED;

/** The DataForSEO LLM Responses provider behind an answer platform. */
export const ANSWER_PROVIDER: Record<"claude" | "perplexity", "claude" | "perplexity"> = { claude: "claude", perplexity: "perplexity" };

/** The language a keyword is checked in: its script's language when it has one, else the market's. */
export function keywordLanguage(lang: string | null, marketLanguage: string): string {
  return lang ? normalizeAiModeLanguage(lang) : marketLanguage;
}
