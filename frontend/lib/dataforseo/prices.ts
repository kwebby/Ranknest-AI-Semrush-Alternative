/**
 * DataForSEO list prices — the ONE place the app keeps them (every cost card reads
 * from here, and after a run the app shows the `cost` DataForSEO actually returned, which wins
 * over anything below).
 *
 * Read from dataforseo.com/pricing on PRICES_CHECKED. They are list prices in USD: an account on
 * a custom plan pays something else, which is exactly why a finished run reports the real cost
 * from the API's own `cost` fields instead of re-multiplying these.
 *
 * Client-safe (no server imports): cost cards on pages import it too.
 */

/** When the numbers below were read off DataForSEO's pricing pages. */
export const PRICES_CHECKED = "2026-10-28";

/** Where each number came from. */
export const PRICE_SOURCES = {
  googleOrganic: "https://dataforseo.com/pricing/google-serp/google-organic-serp-api",
  googleAiMode: "https://dataforseo.com/pricing/google-serp/google-ai-mode-serp-api",
  llmScraper: "https://dataforseo.com/pricing/ai-optimization/llm-scraper",
  llmResponses: "https://dataforseo.com/pricing/ai-optimization/llm-responses",
  llmMentions: "https://dataforseo.com/pricing/ai-optimization/llm-mentions",
  labs: "https://dataforseo.com/pricing/dataforseo-labs",
  googleNews: "https://dataforseo.com/pricing/google-serp/google-news-serp-api",
  lighthouse: "https://dataforseo.com/pricing/on-page/lighthouse-api",
} as const;

/**
 * How a task is run. Standard (≤ 45 min) and Priority (≤ 5 min) are task_post → tasks_ready →
 * task_get; Live is one POST that answers in seconds. DataForSEO: "Retrieving the results of a
 * queued task is also free; you only pay when the task is set."
 */
export type DfsQueue = "standard" | "priority" | "live";

export type QueuePrices = Record<DfsQueue, number>;

/** Google Organic SERP, per SERP of 10 results (depth rounds up to the next ten, +1 base price each). */
export const GOOGLE_ORGANIC_PRICE: QueuePrices = { standard: 0.0006, priority: 0.0012, live: 0.002 };

/**
 * Google Organic with `load_async_ai_overview: true` — "+1 base price (total 2x base price)" — at
 * depth 10. This is the AI Overviews check: one task gives the AI Overview and the top-10 rank.
 *
 * Kept at this conservative reading, so an estimate is never too low: the task_post docs page
 * (docs.dataforseo.com/v3/serp/google/organic/task_post/) says instead "you will be
 * charged extra $0.0006 for using this parameter" — a FLAT surcharge, which at Priority ($0.0012 +
 * $0.0006 = $0.0018) and Live ($0.0026) is cheaper than 2x. Standard is $0.0012 either way.
 */
export const GOOGLE_AI_OVERVIEW_CHECK_PRICE: QueuePrices = {
  standard: 2 * GOOGLE_ORGANIC_PRICE.standard,
  priority: 2 * GOOGLE_ORGANIC_PRICE.priority,
  live: 2 * GOOGLE_ORGANIC_PRICE.live,
};

/** Google News, per SERP of 10 results (read 2026-12-28). */
export const GOOGLE_NEWS_PRICE: QueuePrices = { standard: 0.0006, priority: 0.0012, live: 0.002 };

/** One live news search. A deeper one is billed for all of its results again, the first ones too. */
export const newsSearchCost = (depth: number): number => roundUsd(Math.ceil(Math.max(1, depth) / 10) * GOOGLE_NEWS_PRICE.live);

/** Lighthouse, per page, live or queued (read 2026-12-28). */
export const LIGHTHOUSE_PRICE = 0.005;

/** Google AI Mode, per task (1 SERP). `calculate_rectangles` doubles it; nothing here sends it. */
export const GOOGLE_AI_MODE_PRICE: QueuePrices = { standard: 0.0012, priority: 0.0024, live: 0.004 };

/**
 * LLM Scraper (ChatGPT and Gemini, one price set for both), per task. The pricing table says
 * "per result" and its FAQ "each results page you retrieve" — one task is one answer either way.
 */
export const LLM_SCRAPER_PRICE: QueuePrices = { standard: 0.0012, priority: 0.0024, live: 0.004 };

/**
 * LLM Responses (Claude, Perplexity, …): a base fee plus whatever the model itself charges, which
 * DataForSEO passes through and does not list. Live: $0.0006 + the model's price. Standard:
 * $0.0002 + a $0.01 prepayment, refunded above the model's actual charge.
 */
export const LLM_RESPONSES_PRICE = { liveBase: 0.0006, standardBase: 0.0002, standardPrepay: 0.01 } as const;

/**
 * One web-searching LLM Responses answer, by model family: a RANGE (DataForSEO's model list carries
 * no prices, so these are estimates), base fee included. Worked from DataForSEO's own docs sample —
 * a claude-opus-5 web-search answer read 31,304 input + 1,514 output/reasoning tokens and cost
 * $0.54991 — scaled by each family's list price per million tokens (Opus-class billed like $15/$75,
 * Sonnet $3/$15, Haiku $1/$5), plus web-search fees; Perplexity's from its sample ($0.0067 for
 * sonar-reasoning-pro) and Sonar's request fees. Cards say "estimate", approve the HIGH end, and the
 * run's budget guard pauses before an answer could take the run past 1.25 × what was approved.
 */
/** The LLM Responses providers an answer can be priced for. */
export type LlmAnswerProvider = "claude" | "perplexity" | "chat_gpt" | "gemini";

/*
 * ChatGPT and Gemini (AI Responses and writing research): the same method — the docs sample's
 * ~31k input + ~1.5k output tokens of a web-searching answer at each family's list price per million
 * (gpt-4o-mini $0.15/$0.60, gpt-4o $2.50/$10, gpt-5 $1.25/$10, o1 $15/$60; Gemini 2.0 Flash
 * $0.10/$0.40, 2.5 Flash $0.30/$2.50, 2.5 Pro $1.25/$10) — with the HIGH end raised for web-search
 * fees (OpenAI's search tool, Google's grounding at up to $0.035 a request) and reasoning tokens.
 * Order within a provider: cheapest first (the no-model answer), the more specific pattern first.
 *
 * Gemini Flash-Lite and Flash: a gemini-2.5-flash-lite answer with web search costs about $0.036, nearly all
 * of it Google's grounding fee, hence the low end of 0.03. Gemini 3+ is billed per search query ($14 per
 * 1,000, Google's docs), so an answer with many searches costs more: hence 0.12 and 0.15 at the high end.
 */
export const LLM_ANSWER_RANGES: readonly { provider: LlmAnswerProvider; match: RegExp; tier: string; low: number; high: number }[] = [
  { provider: "claude", match: /haiku/i, tier: "Claude Haiku", low: 0.02, high: 0.1 },
  { provider: "claude", match: /sonnet/i, tier: "Claude Sonnet", low: 0.06, high: 0.3 },
  { provider: "claude", match: /opus/i, tier: "Claude Opus", low: 0.25, high: 1.0 },
  { provider: "perplexity", match: /^sonar$/i, tier: "Sonar", low: 0.006, high: 0.02 },
  { provider: "perplexity", match: /^sonar-pro$/i, tier: "Sonar Pro", low: 0.01, high: 0.05 },
  { provider: "perplexity", match: /reasoning/i, tier: "Sonar Reasoning", low: 0.01, high: 0.06 },
  { provider: "perplexity", match: /deep/i, tier: "Sonar Deep Research", low: 0.1, high: 1.0 },
  { provider: "chat_gpt", match: /nano/i, tier: "GPT nano", low: 0.002, high: 0.03 },
  { provider: "chat_gpt", match: /^gpt-[\d.]+o?-mini/i, tier: "GPT mini", low: 0.005, high: 0.05 },
  { provider: "chat_gpt", match: /^gpt-(4o|4\.1|5)/i, tier: "GPT-4o / GPT-4.1 / GPT-5", low: 0.03, high: 0.3 },
  { provider: "chat_gpt", match: /^o\d.*mini/i, tier: "OpenAI o-series mini", low: 0.02, high: 0.3 },
  { provider: "chat_gpt", match: /^o\d/i, tier: "OpenAI o-series", low: 0.05, high: 1.0 },
  { provider: "gemini", match: /flash-lite/i, tier: "Gemini Flash-Lite", low: 0.03, high: 0.12 },
  { provider: "gemini", match: /flash/i, tier: "Gemini Flash", low: 0.03, high: 0.15 },
  { provider: "gemini", match: /pro/i, tier: "Gemini Pro", low: 0.03, high: 0.3 },
];

/** A model this table does not know: the provider's most expensive family, so nothing is under-quoted. */
export const LLM_ANSWER_FALLBACK: Record<LlmAnswerProvider, { low: number; high: number }> = {
  claude: { low: 0.05, high: 1.0 },
  perplexity: { low: 0.01, high: 1.0 },
  chat_gpt: { low: 0.01, high: 1.0 },
  gemini: { low: 0.01, high: 1.0 },
};

/** The per-answer range for a provider's model (the cheapest family when no model is named yet). */
export function llmAnswerRange(provider: LlmAnswerProvider, model?: string | null): { low: number; high: number; tier: string } {
  const m = String(model ?? "").trim();
  if (!m) {
    const cheapest = LLM_ANSWER_RANGES.find((r) => r.provider === provider)!;
    return { low: cheapest.low, high: cheapest.high, tier: cheapest.tier };
  }
  const hit = LLM_ANSWER_RANGES.find((r) => r.provider === provider && r.match.test(m));
  return hit ? { low: hit.low, high: hit.high, tier: hit.tier } : { ...LLM_ANSWER_FALLBACK[provider], tier: m };
}

/** DataForSEO Labs (Google): per task plus per returned item. Ranked Keywords pages up to 1,000 items. */
export const LABS_PRICE = { perTask: 0.012, perItem: 0.00012 } as const;

/**
 * LLM Mentions: per request plus per returned row, read off PRICE_SOURCES.llmMentions on 2026-10-30
 * ("Per task + per row $0.1 + $0.001"; "billed for setting a task and for each row in the response").
 * Totals and top lists are one row in every sample answer of its docs ($0.101; read 2026-12-29).
 */
export const LLM_MENTIONS_PRICE = { perRequest: 0.1, perRow: 0.001 } as const;

/**
 * The most one LLM Mentions call can cost: the request plus up to `rows` rows. At least one row is
 * counted: target_metrics returns no items, yet its docs sample cost $0.101 (read 2026-12-05).
 */
export function llmMentionsCallCeiling(rows: number): number {
  const n = Math.max(1, Math.ceil(Number(rows) || 0));
  return roundUsd(LLM_MENTIONS_PRICE.perRequest + n * LLM_MENTIONS_PRICE.perRow);
}

/** One call that counts (aggregated metrics, one site or several) or lists the top (domains, pages): one row, whatever it returns. */
export const llmMentionsCountPrice = (): number => llmMentionsCallCeiling(1);

/** AI keyword volume, for the keywords of one call. */
export const aiVolumeCallPrice = (keywords: number): number => roundUsd(0.02 + 0.0002 * Math.max(1, Math.ceil(keywords)));

/** A site's history in Google, a row a month: Labs' older data has a price of its own, ten times the rest (read 2026-12-29). */
export const rankHistoryPrice = (months: number): number => roundUsd(0.12 + 0.0012 * Math.max(0, Math.ceil(months)));

/** Labs Ranked Keywords for `count` keywords, paged 1,000 at a time. */
export function labsRankedKeywordsCost(count: number, pageSize = 1000): number {
  const n = Math.max(0, Math.floor(count));
  if (!n) return 0;
  return roundUsd(Math.ceil(n / pageSize) * LABS_PRICE.perTask + n * LABS_PRICE.perItem);
}

/** Cents-safe rounding for sums of sub-cent prices (6 decimals, as DataForSEO reports them). */
export const roundUsd = (value: number): number => Math.round(value * 1e6) / 1e6;

/**
 * "$0.0012", "$0.24", "$0.504", "$24.00", "$1,240.00": under a dollar keeps three significant
 * digits (a per-task price must not read "$0.00", a $0.504 card must not read "$0.50"); from a
 * dollar up it is shown in cents.
 */
export function usd(value: number): string {
  const v = Number(value) || 0;
  if (v === 0) return "$0";
  if (Math.abs(v) >= 1) return `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const p3 = Number(v.toPrecision(3));
  // From a dime up, at least cents: 0.5 → "0.50", 0.48 → "0.48", 0.504 → "0.504".
  if (Math.abs(v) >= 0.1) return `$${p3.toFixed(3).replace(/(\.\d\d)0$/, "$1")}`;
  // Below, three significant digits, trailing zeros dropped: 0.0012 → "0.0012", 0.01212 → "0.0121", 0.06 → "0.06".
  return `$${p3.toString()}`;
}

// ── Local Business (read 2026-12-05 from the pages in LOCAL_PRICE_SOURCES) ──

export const LOCAL_PRICE_SOURCES = {
  googleMaps: "https://dataforseo.com/pricing/google-serp/google-maps-serp-api",
  businessData: "https://dataforseo.com/pricing/business-data",
  businessListings: "https://dataforseo.com/pricing/business-data/business-listings",
} as const;

/** Google Maps SERP, per task of up to 100 results (depth 20 costs the same as 100). */
export const GOOGLE_MAPS_PRICE: QueuePrices = { standard: 0.0006, priority: 0.0012, live: 0.002 };

/** Business Data: Google My Business Info, per profile. */
export const BUSINESS_INFO_PRICE: QueuePrices = { standard: 0.0015, priority: 0.003, live: 0.0054 };

/** Business Data: Google Reviews, per 10 reviews (depth rounds up to the next ten). Queued only: there's no Live. */
export const GOOGLE_REVIEWS_PRICE: Omit<QueuePrices, "live"> = { standard: 0.00075, priority: 0.0015 };

/** Business Listings search (Live only): per call, plus per business returned. */
export const BUSINESS_LISTINGS_PRICE = { perTask: 0.012, perItem: 0.00036 } as const;
