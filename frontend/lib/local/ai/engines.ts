/**
 * How each AI engine is asked a local question, and what it costs. Server-only.
 *
 *  - ChatGPT and Gemini: ai_optimization/{chat_gpt,gemini}/llm_scraper, what people see in the apps.
 *    They answer per country (the LLM Scraper takes no coordinates), so the town is in the prompt.
 *    ChatGPT is asked to search the web (force_web_search), as AI Visibility does: local answers need it.
 *  - Google AI Mode: serp/google/ai_mode from the business's own point, `location_coordinate`
 *    "lat,lng,12z" (AI Mode takes lat,lng,zoom).
 *  - Perplexity and Claude (optional): ai_optimization/{perplexity,claude}/llm_responses, web search on,
 *    from the business's country and town (`web_search_country_iso_code`, `web_search_city`). Always Live,
 *    one answer each, billed at the model's own price: quoted at the high end of that model family's
 *    range (lib/dataforseo/prices.ts llmAnswerRange), the cheapest web-searching model (as AI Visibility,
 *    lib/geo/visibility/models.ts).
 *
 * Standard posts ChatGPT, Gemini and AI Mode to DataForSEO's queue (≤ 45 min, a third of Live's price).
 */

import type { DfsPayload } from "@/lib/dataforseo/client";
import { GOOGLE_AI_MODE_PRICE, LLM_SCRAPER_PRICE, PRICES_CHECKED, llmAnswerRange, roundUsd } from "@/lib/dataforseo/prices";
import { answerModels } from "@/lib/geo/visibility/models";
import { AI_MODE_PATHS, aiModePayload } from "@/lib/serp/aimode";
import { quoteOf, usd } from "../paid";
import type { PriceQuote } from "../types";
import { ANSWER_ENGINES, ENGINE_LABEL, type AiEngine, type AiMode, type AiRunData } from "./types";

export type QueuedEngine = "chatgpt" | "gemini" | "ai_mode";
export const isQueuedEngine = (e: AiEngine): e is QueuedEngine => e === "chatgpt" || e === "gemini" || e === "ai_mode";

const scraper = (se: "chat_gpt" | "gemini") => ({
  taskPost: `/ai_optimization/${se}/llm_scraper/task_post`,
  tasksReady: `/ai_optimization/${se}/llm_scraper/tasks_ready`,
  taskGet: (id: string) => `/ai_optimization/${se}/llm_scraper/task_get/advanced/${encodeURIComponent(id)}`,
  live: `/ai_optimization/${se}/llm_scraper/live/advanced`,
});

export const ENGINE_PATHS: Record<QueuedEngine, { taskPost: string; tasksReady: string; taskGet: (id: string) => string; live: string }> = {
  chatgpt: scraper("chat_gpt"),
  gemini: scraper("gemini"),
  ai_mode: { taskPost: AI_MODE_PATHS.taskPost, tasksReady: AI_MODE_PATHS.tasksReady, taskGet: AI_MODE_PATHS.taskGet, live: AI_MODE_PATHS.live },
};

export const answerPath = (engine: "perplexity" | "claude"): string => `/ai_optimization/${engine}/llm_responses/live`;

/** DataForSEO decodes %## and turns + into a space in `keyword`: escape both (as every task_post in the app does). */
function keywordField(text: string, max: number): string {
  let t = String(text ?? "").replace(/\s+/g, " ").trim();
  const esc = (s: string) => s.replace(/%/g, "%25").replace(/\+/g, "%2B");
  while (esc(t).length > max && t.length) t = t.slice(0, -1).trimEnd();
  return esc(t);
}

/** One task's payload. `queued`: for task_post (Standard), which also takes the queue's priority. */
export function enginePayload(engine: AiEngine, prompt: string, where: AiRunData["where"], opts: { queued: boolean; tag: string; model?: string }): DfsPayload {
  const priority = opts.queued ? { priority: 1 } : {};
  if (engine === "chatgpt" || engine === "gemini") {
    return {
      keyword: keywordField(prompt, 2000),
      location_name: where.country,
      language_code: where.language,
      ...(engine === "chatgpt" ? { force_web_search: true } : {}),
      ...priority,
      tag: opts.tag,
    };
  }
  if (engine === "ai_mode") {
    const p = aiModePayload({ keyword: prompt, locationName: where.country, languageCode: where.language, tag: opts.tag });
    if (where.coordinate) {
      delete p.location_name;
      p.location_coordinate = where.coordinate;
    }
    return { ...p, ...priority };
  }
  return {
    user_prompt: prompt.slice(0, 500),
    model_name: opts.model ?? "",
    web_search: true,
    ...(where.countryCode ? { web_search_country_iso_code: where.countryCode } : {}),
    ...(where.city ? { web_search_city: where.city } : {}),
  };
}

/** The models Perplexity and Claude are asked with (the cheapest that search the web). A free GET at most. */
export async function modelsFor(engines: AiEngine[]): Promise<Partial<Record<AiEngine, string>>> {
  const answer = engines.filter((e): e is "perplexity" | "claude" => (ANSWER_ENGINES as readonly string[]).includes(e));
  if (!answer.length) return {};
  const found = await answerModels(answer);
  const out: Partial<Record<AiEngine, string>> = {};
  for (const e of answer) if (found[e]) out[e] = found[e];
  return out;
}

/** What one answer costs on an engine: the list price, or (Perplexity, Claude) the model family's range, high end quoted. */
export function unitPrice(engine: AiEngine, mode: AiMode, model?: string): { price: number; low: number; estimate: boolean } {
  if (engine === "chatgpt" || engine === "gemini") return { price: LLM_SCRAPER_PRICE[mode], low: LLM_SCRAPER_PRICE[mode], estimate: false };
  if (engine === "ai_mode") return { price: GOOGLE_AI_MODE_PRICE[mode], low: GOOGLE_AI_MODE_PRICE[mode], estimate: false };
  const r = llmAnswerRange(engine, model);
  return { price: r.high, low: r.low, estimate: true };
}

/** The price card: one line per engine, prompts × the answer's price. Perplexity and Claude are always Live. */
export function aiQuote(prompts: number, engines: AiEngine[], mode: AiMode, models: Partial<Record<AiEngine, string>>): PriceQuote {
  const lines = engines.map((e) => {
    const u = unitPrice(e, mode, models[e]);
    const answers = `${prompts} ${ENGINE_LABEL[e]} answer${prompts === 1 ? "" : "s"}`;
    const text = u.estimate
      ? `${answers} (${models[e] ?? "cheapest model"}, Live, ${usd(u.low)}–${usd(u.price)} each, estimate: the high end is approved)`
      : `${answers}, ${mode === "live" ? "Live" : "Standard"} (${usd(u.price)} each)`;
    return { text, price: roundUsd(prompts * u.price) };
  });
  return quoteOf(lines, PRICES_CHECKED);
}
