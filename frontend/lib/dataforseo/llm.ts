/**
 * DataForSEO "LLM responses" product — ask a hosted LLM (Perplexity, ChatGPT, …)
 * a question through DataForSEO instead of the provider's own API.
 *
 * Used by carousel research to pull web-grounded facts: DFS runs the model WITH
 * web search enabled and hands back the answer plus the citations it used, which
 * is why this lives here rather than in lib/ai/provider (that one talks to the
 * user's own OpenAI/OpenRouter key and cannot search).
 *
 * The provider is a path segment (`/ai_optimization/{provider}/llm_responses/…`),
 * so the same two functions serve every model family DFS supports.
 *
 * Server-only.
 */

import { dfsGet, dfsLiveTask, type DfsPayload } from "./client";

export type LlmModel = {
  name: string;
  reasoning: boolean;
  webSearch: boolean;
  taskPost: boolean;
};

export type LlmSource = {
  title: string;
  url: string;
};

/**
 * One citation as the answer placed it: `start`/`end` index into `LlmAnswer.answer` (UTF-16, as
 * String#slice counts), null when the API gave no place for it. What the span covers depends on the
 * model: OpenAI points at the "([site](url))" marker after the sentence it backs, Gemini at the
 * supported text itself, Claude cites a whole section (lib/geo/grounding/sentences reads all three).
 */
export type LlmAnnotation = {
  url: string;
  title: string;
  start: number | null;
  end: number | null;
};

export type LlmAnswer = {
  provider: string;
  model: string;
  answer: string;
  /** Chain-of-thought summary, when the model is a reasoning model. */
  reasoning: string | null;
  sources: LlmSource[];
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  webSearch: boolean;
  /** USD spent on this call, as reported by DataForSEO. */
  cost: number | null;
  datetime: string | null;
  /** Sub-queries the model fanned out to while searching. */
  fanOut: string[];
  /** Every citation with its place in `answer` (sources is the same URLs, deduplicated). */
  annotations: LlmAnnotation[];
};

export type LlmResponseOpts = {
  model: string;
  prompt: string;
  webSearch?: boolean;
  temperature?: number;
  systemMessage?: string;
  maxOutputTokens?: number;
};

type RawModelItem = {
  model_name?: string;
  reasoning?: boolean;
  web_search_supported?: boolean;
  task_post_supported?: boolean;
};

/** Gemini's `url` is a vertexaisearch redirect; `direct_url` is the page. Indexes are into the section's text. */
type RawAnnotation = { url?: string; title?: string; direct_url?: string | null; start_index?: number | null; end_index?: number | null; text?: string | null };

type RawSection = {
  type?: string;
  text?: string | null;
  annotations?: RawAnnotation[] | null;
};

type RawItem = {
  type?: string;
  sections?: RawSection[];
};

export type RawLlmResult = {
  items?: RawItem[];
  model_name?: string;
  input_tokens?: number | null;
  output_tokens?: number | null;
  reasoning_tokens?: number | null;
  web_search?: boolean;
  money_spent?: number | null;
  datetime?: string | null;
  fan_out_queries?: string[] | null;
};

/** Models the provider offers, with the capability flags we pick a model by. */
export async function llmModels(provider: string): Promise<LlmModel[]> {
  const items = await dfsGet<RawModelItem>(`/ai_optimization/${provider}/llm_responses/models`);
  return items
    .filter((item) => item?.model_name)
    .map((item) => ({
      name: item.model_name as string,
      reasoning: !!item.reasoning,
      webSearch: !!item.web_search_supported,
      taskPost: !!item.task_post_supported,
    }));
}

/** Domain of a citation, used as its label when the annotation has no title. */
function hostLabel(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Where an annotation's [start, end) falls in its section's text, or null when the API gave no usable place. */
function spanIn(text: string, a: RawAnnotation): { start: number; end: number } | null {
  const s = a.start_index;
  const e = a.end_index;
  const quoted = typeof a.text === "string" && a.text ? a.text : null;
  if (typeof s === "number" && typeof e === "number" && Number.isFinite(s) && Number.isFinite(e) && s >= 0 && e > s && e <= text.length) {
    // The docs give character offsets; a payload that counts UTF-8 bytes (Gemini's own API does)
    // drifts after the first non-ASCII letter. The quoted text, when present, settles it.
    if (!quoted || text.slice(s, e) === quoted) return { start: s, end: e };
  }
  if (quoted) {
    const at = text.indexOf(quoted, typeof s === "number" && s > 0 ? Math.max(0, Math.min(s, text.length) - quoted.length - 64) : 0);
    const found = at >= 0 ? at : text.indexOf(quoted);
    if (found >= 0) return { start: found, end: found + quoted.length };
  }
  return null;
}

/**
 * Flatten the sectioned response into plain text + de-duplicated citations.
 * "reasoning" items carry the thinking summary and are kept out of the answer.
 */
export function toAnswer(provider: string, result: RawLlmResult): LlmAnswer {
  const items = result.items ?? [];
  let answer = "";
  let reasoning: string | null = null;
  const sources: LlmSource[] = [];
  const seen = new Set<string>();
  const annotations: LlmAnnotation[] = [];

  for (const item of items) {
    const sections = item.sections ?? [];

    if (item.type === "reasoning") {
      const summary = sections
        .filter((section) => section.type === "summary_text")
        .map((section) => section.text ?? "")
        .join("\n\n")
        .trim();
      if (summary) reasoning = summary;
      continue;
    }

    // Claude answers in one section per cited claim, its annotations carrying no indexes: the
    // section IS the cited span. A single-section answer with unindexed annotations (Perplexity's
    // sources list) cites for the whole answer, so no sentence is claimed for it.
    const textSections = sections.filter((section) => section.type === "text" && section.text).length;
    for (const section of sections) {
      let offset: number | null = null;
      if (section.type === "text" && section.text) {
        answer += answer ? "\n\n" : "";
        offset = answer.length;
        answer += section.text;
      }
      for (const annotation of section.annotations ?? []) {
        const url = (annotation?.direct_url?.trim() || annotation?.url?.trim()) ?? "";
        if (!url) continue;
        const title = annotation.title?.trim() || hostLabel(url);
        if (!seen.has(url)) {
          seen.add(url);
          sources.push({ title, url });
        }
        let span = offset != null && section.text ? spanIn(section.text, annotation) : null;
        if (!span && offset != null && section.text && textSections > 1 && annotation.start_index == null) span = { start: 0, end: section.text.length };
        const start = span && offset != null ? offset + span.start : null;
        const end = span && offset != null ? offset + span.end : null;
        if (!annotations.some((x) => x.url === url && x.start === start && x.end === end)) annotations.push({ url, title, start, end });
      }
    }
  }

  // The answer is trimmed; every index moves with its leading whitespace, and none may point past the end.
  const lead = answer.length - answer.trimStart().length;
  const text = answer.trim();
  const placed = annotations.map((a) => {
    if (a.start == null || a.end == null) return a;
    const start = Math.max(0, a.start - lead);
    const end = Math.min(text.length, a.end - lead);
    return end > start ? { ...a, start, end } : { ...a, start: null, end: null };
  });

  return {
    provider,
    model: result.model_name ?? "",
    answer: text,
    reasoning,
    sources,
    inputTokens: result.input_tokens ?? null,
    outputTokens: result.output_tokens ?? null,
    reasoningTokens: result.reasoning_tokens ?? null,
    webSearch: !!result.web_search,
    cost: result.money_spent ?? null,
    datetime: result.datetime ?? null,
    fanOut: (result.fan_out_queries ?? []).filter(Boolean),
    annotations: placed,
  };
}

/**
 * Run one prompt. Prompt and system message are capped at 500 chars because
 * that is the DFS limit. Web-search runs are slow, hence the 120s timeout.
 */
export async function llmResponse(provider: string, opts: LlmResponseOpts): Promise<LlmAnswer> {
  const payload: DfsPayload = {
    user_prompt: opts.prompt.slice(0, 500),
    model_name: opts.model,
  };
  if (opts.webSearch != null) payload.web_search = opts.webSearch;
  if (opts.temperature != null) payload.temperature = opts.temperature;
  if (opts.systemMessage) payload.system_message = opts.systemMessage.slice(0, 500);
  if (opts.maxOutputTokens != null) payload.max_output_tokens = opts.maxOutputTokens;

  const task = await dfsLiveTask<RawLlmResult>(`/ai_optimization/${provider}/llm_responses/live`, payload, {
    timeoutMs: 120_000,
  });
  // A failed task can still have been charged. Its reported cost goes with the error, so it isn't lost.
  const failed = (message: string) => Object.assign(new Error(message), { cost: task.cost ?? 0 });
  if (task.statusCode >= 40000) throw failed(`dataforseo task ${task.statusCode}: ${task.statusMessage || "error"}`);
  const result = task.result[0];
  if (result == null) throw failed("dataforseo: empty result");
  const answer = toAnswer(provider, result);
  // The task's `cost` is what DataForSEO bills; `money_spent` leaves out its base fee (a real
  // Perplexity answer, 2026-10-30: money_spent $0.005544, billed $0.006144).
  return task.cost != null ? { ...answer, cost: task.cost } : answer;
}
