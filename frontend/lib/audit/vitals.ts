/**
 * The two DataForSEO-backed enrichments the audit layers on top of its own crawl:
 * Lighthouse (Core Web Vitals) for a handful of shallow pages, and LLM-mentions
 * (how often the domain surfaces in AI answers) for the domain as a whole.
 *
 * Both are optional — the audit only calls them when DataForSEO credentials exist,
 * and every call site catches, because a missing credit balance must never fail an
 * otherwise-complete audit.
 *
 * Server-only.
 */

import { dataForSeoPost, dfsLiveTask } from "@/lib/dataforseo/client";
import type { AiVisibilityResult, LighthouseResult } from "./types";

interface LighthouseAudit {
  numericValue?: number;
}

interface LighthousePayload {
  lighthouse_result?: LighthousePayload;
  categories?: Record<string, { score?: number } | undefined>;
  audits?: Record<string, LighthouseAudit | undefined>;
}

/** Lighthouse for one URL. Mobile by default — that's what Google scores on. */
export async function lighthouse(url: string, forMobile = true): Promise<LighthouseResult> {
  const raw = await dataForSeoPost<LighthousePayload>("/on_page/lighthouse/live/json", {
    url,
    for_mobile: forMobile,
  });
  // The payload is sometimes wrapped, sometimes not, depending on the endpoint version.
  const result = raw.lighthouse_result ?? raw;
  const categories = result.categories ?? {};
  const audits = result.audits ?? {};

  const asPercent = (score: number | undefined): number | null =>
    typeof score === "number" ? Math.round(score * 100) : null;
  /** ms → seconds, 2dp (LCP/FCP read as seconds everywhere in the UI). */
  const asSeconds = (id: string): number | null => {
    const value = audits[id]?.numericValue;
    return typeof value === "number" ? Math.round((value / 1000) * 100) / 100 : null;
  };
  /** Unitless/ms metrics keep their own scale at 3dp (CLS is a tiny fraction). */
  const asNumber = (id: string): number | null => {
    const value = audits[id]?.numericValue;
    return typeof value === "number" ? Math.round(value * 1000) / 1000 : null;
  };

  return {
    url,
    performance: asPercent(categories.performance?.score),
    accessibility: asPercent(categories.accessibility?.score),
    bestPractices: asPercent(categories["best-practices"]?.score),
    seo: asPercent(categories.seo?.score),
    lcp: asSeconds("largest-contentful-paint"),
    cls: asNumber("cumulative-layout-shift"),
    tbt: asNumber("total-blocking-time"),
    fcp: asSeconds("first-contentful-paint"),
  };
}

export interface AiVisibilityOptions {
  /** "google" or "chat_gpt". Left out: both, in the United States / English (the only market ChatGPT has), else Google. */
  platform?: string;
  locationName?: string;
  languageCode?: string;
  limit?: number;
}

interface LlmMentionSource {
  domain?: string;
  url?: string;
  /** search_mentions calls it `rank`; the legacy search sent `position`. */
  rank?: number;
  position?: number;
}

interface LlmMentionItem {
  question?: string;
  keyword?: string;
  model_name?: string;
  platform?: string;
  sources?: LlmMentionSource[];
  ai_search_volume?: number;
}

interface LlmMentionsPayload {
  items?: LlmMentionItem[] | null;
  total_count?: number;
}

/** Normalise the many model/platform spellings into the two surfaces the UI shows. */
function platformLabel(modelName: string, platform: string): string {
  const key = (modelName || platform || "").toLowerCase();
  if (key.includes("ai_overview") || key.includes("google")) return "AI Overview";
  if (key.includes("gpt") || key.includes("chat")) return "ChatGPT";
  return modelName || platform || "AI";
}

/** The prompt list as the tab shows it, from one search_mentions result. Pure. */
export function readPromptList(raw: unknown, domain: string): AiVisibilityResult {
  const payload = (raw && typeof raw === "object" ? raw : {}) as LlmMentionsPayload;
  const items = Array.isArray(payload.items) ? payload.items : [];
  const needle = domain.toLowerCase();
  const mentions = items.map((item) => {
    // Only the citation that points at *our* domain matters for position/url.
    const source = (item.sources ?? []).find((s) =>
      String(s.domain ?? s.url ?? "")
        .toLowerCase()
        .includes(needle),
    );
    const rank = source ? (typeof source.rank === "number" ? source.rank : typeof source.position === "number" ? source.position : null) : null;
    return {
      query: String(item.question ?? item.keyword ?? ""),
      platform: platformLabel(String(item.model_name ?? ""), String(item.platform ?? "")),
      position: rank,
      url: source ? String(source.url ?? "") : "",
      volume: Number(item.ai_search_volume) || 0,
    };
  });

  return {
    mentions,
    total: typeof payload.total_count === "number" ? payload.total_count : items.length,
    totalVolume: mentions.reduce((sum, m) => sum + m.volume, 0),
  };
}

/** "No Search Results": an empty answer, not a failure. */
const NO_RESULTS = 40102;

/**
 * Which AI-answer prompts cite this domain, and how much search volume they carry: search_mentions
 * (the legacy `search` path until 2026-12; same output). Throws when DataForSEO refuses, so the audit can
 * say what failed; `cost` is what it charged.
 */
export async function aiVisibility(
  domain: string,
  options: AiVisibilityOptions = {},
): Promise<AiVisibilityResult> {
  const locationName = options.locationName ?? "United States";
  const languageCode = options.languageCode ?? "en";
  const usEnglish = locationName === "United States" && languageCode === "en";
  const platform = options.platform ?? (usEnglish ? null : "google");
  const task = await dfsLiveTask<LlmMentionsPayload>("/ai_optimization/llm_mentions/search_mentions/live", {
    target: [{ domain, search_filter: "include", search_scope: ["sources"], include_subdomains: true }],
    ...(platform ? { platform } : {}),
    location_name: locationName,
    language_code: languageCode,
    limit: options.limit ?? 50,
    order_by: ["ai_search_volume,desc"],
  });
  if (task.statusCode === NO_RESULTS) return { mentions: [], total: 0, totalVolume: 0, cost: task.cost };
  if (task.statusCode >= 40000) throw new Error(`dataforseo task ${task.statusCode}: ${task.statusMessage || "error"}`);
  return { ...readPromptList(task.result[0] ?? null, domain), cost: task.cost };
}
