/**
 * What the audit's AI Visibility module will ask DataForSEO's LLM Mentions database, and the most that
 * can cost. Pure and client-safe, so the panel's live estimate, the Run confirmation and the server that
 * spends all read the SAME plan: the job route re-prices the config it was sent and refuses an approval
 * that doesn't match, and the runner (./run) never lets the calls it makes pass the approved total.
 *
 * Every scope is priced before the crawl, from the user's own caps (rows, folders, pages, prompts):
 * the crawl can only find fewer things to check, never more, so the quote is a ceiling. Prices come from
 * LLM_MENTIONS_PRICE ($0.10 a call + $0.001 a row); DataForSEO's own `cost` is stored after the run.
 *
 * Request shapes are from DataForSEO's documentation (read 2026-12-05), not yet checked against live replies.
 */

import { LLM_MENTIONS_PRICE, llmMentionsCallCeiling, roundUsd, usd } from "@/lib/dataforseo/prices";
import { normalizeAiScopes, type AuditAiScopesConfig } from "../config";
import type { AiScopeId } from "../types";

const BASE = "/ai_optimization/llm_mentions";
export const MENTIONS_PATH = {
  search: `${BASE}/search_mentions/live`,
  targetMetrics: `${BASE}/target_metrics/live`,
  multiTargetMetrics: `${BASE}/multi_target_metrics/live`,
  topPages: `${BASE}/top_mentioned_pages/live`,
} as const;

/** Rows the prompt list asks for (the tab's list). */
export const PROMPT_LIST_ROWS = 50;
/** multi_target_metrics takes 2 to 10 target sets. */
export const SETS_PER_CALL = 10;
/** ChatGPT's only market in the database (docs: "United States and English only"). */
export const CHATGPT_MARKET = { locationName: "United States", languageCode: "en" } as const;

/** The scopes in the order the panel, the plan and the report list them. */
export const AI_SCOPE_ORDER: readonly AiScopeId[] = ["summary", "fullSite", "sections", "exactPages", "pagePrompts", "promptList"];

export const AI_SCOPE_LABEL: Record<AiScopeId, string> = {
  summary: "Site summary",
  fullSite: "Full site",
  sections: "Sections",
  exactPages: "Indexed pages (exact)",
  pagePrompts: "Prompts behind pages",
  promptList: "Top prompts citing the site",
};

/** What each scope answers, for the panel and the confirmation. */
export const AI_SCOPE_HELP: Record<AiScopeId, string> = {
  summary: "How often AI answers cite this site, split by AI Overviews and ChatGPT, with their AI search volume.",
  fullSite: "Which of the site's pages AI answers cite, ranked. Other sites' pages in the same answers are billed too, then left out.",
  sections: "A score per folder, such as /blog/ or /guides/, counting every page below it.",
  exactPages: "Mentions for each indexed page, checked one by one (10 pages per call).",
  pagePrompts: "The questions whose AI answers cite your most-cited pages, with AI search volume and the answer.",
  promptList: "The prompts that cite the site, highest AI search volume first.",
};

/** Said wherever folders or pages are checked by address: DataForSEO doesn't say how it matches www and http. */
export const URL_MATCH_NOTE =
  "DataForSEO doesn't document whether an address with or without www, or on http, matches the other, so folders and pages are checked at the address the crawl found the site on.";

/** Is ChatGPT in this market? */
export const hasChatGpt = (m: { locationName: string; languageCode: string }): boolean =>
  m.locationName === CHATGPT_MARKET.locationName && m.languageCode === CHATGPT_MARKET.languageCode;

/** One group of a multi_target_metrics batch: a call with 2–10 sets, or target_metrics for a single one. */
export interface Batch<T> {
  items: T[];
  /** true: multi_target_metrics; false: one item, target_metrics. */
  multi: boolean;
}

/**
 * Tens, as multi_target_metrics takes them. A single item left over goes to target_metrics (the endpoint
 * takes no fewer than 2 sets): 11 → [10] + [1], 21 → [10, 10] + [1], 2 → [2].
 */
export function batchesOf<T>(items: readonly T[]): Batch<T>[] {
  const out: Batch<T>[] = [];
  for (let i = 0; i < items.length; i += SETS_PER_CALL) {
    const chunk = items.slice(i, i + SETS_PER_CALL);
    out.push({ items: chunk, multi: chunk.length > 1 });
  }
  return out;
}

/** The most a set of batches can cost: each call $0.10, plus a row per set (target_metrics counts one). */
export function batchesCeiling(count: number): number {
  const sizes = batchesOf(Array.from({ length: Math.max(0, Math.floor(count)) }, (_, i) => i)).map((b) => b.items.length);
  return roundUsd(sizes.reduce((sum, n) => sum + llmMentionsCallCeiling(n), 0));
}

/** How many calls those batches make. */
export const batchCalls = (count: number): number => Math.ceil(Math.max(0, Math.floor(count)) / SETS_PER_CALL);

export interface AiScopeLine {
  scope: AiScopeId;
  label: string;
  detail: string;
  calls: number;
  /** The scope's ceiling, its add-on calls included. */
  price: number;
  /** The part of `price` that is the "read but not cited" add-on. */
  read: number;
}

export interface AiScopePlan {
  /** The module is on and at least one scope is picked. */
  on: boolean;
  market: { locationName: string; languageCode: string; chatGpt: boolean };
  /** "AI Overviews and ChatGPT", or why ChatGPT is left out. */
  platformsNote: string;
  /** The add-on will run. */
  read: boolean;
  /** Why the add-on won't run although it is ticked; "" otherwise. */
  readNote: string;
  /** Sections or Indexed pages is on: how their addresses are sent (URL_MATCH_NOTE); "" otherwise. */
  urlNote: string;
  lines: AiScopeLine[];
  /** The most the run can cost at list price (USD). */
  total: number;
  calls: number;
}

const n = (v: number) => v.toLocaleString("en-US");
const plural = (v: number, one: string, many: string) => `${n(v)} ${v === 1 ? one : many}`;

/** How many folders the Sections scope checks: the ticked ones, or the biggest `sectionCount` of the crawl. */
export const sectionsAsked = (cfg: AuditAiScopesConfig): number => (cfg.sectionPaths.length ? cfg.sectionPaths.length : cfg.sectionCount);

/** The plan for a config. `moduleOn` is `config.modules.aiVisibility`. */
export function planAiScopes(raw: Partial<AuditAiScopesConfig> | null | undefined, moduleOn = true): AiScopePlan {
  const cfg = normalizeAiScopes(raw);
  const market = { locationName: cfg.locationName, languageCode: cfg.languageCode, chatGpt: hasChatGpt(cfg) };
  const read = cfg.readNotCited && market.chatGpt;
  const readNote = cfg.readNotCited && !market.chatGpt ? `"Read but not cited" needs ChatGPT, which DataForSEO only has for United States / English, so it won't run for ${market.locationName} · ${market.languageCode}.` : "";
  const platformsNote = market.chatGpt
    ? "Google AI Overviews and ChatGPT, United States · English."
    : `Google AI Overviews only, ${market.locationName} · ${market.languageCode}: DataForSEO has ChatGPT for United States / English only.`;
  const { perRequest, perRow } = LLM_MENTIONS_PRICE;
  const lines: AiScopeLine[] = [];
  const add = (scope: AiScopeId, detail: string, calls: number, price: number, readPrice = 0) =>
    lines.push({ scope, label: AI_SCOPE_LABEL[scope], detail, calls, price: roundUsd(price + readPrice), read: roundUsd(readPrice) });
  const readText = (calls: number) => (read ? `, plus ${plural(calls, "call", "calls")} for what ChatGPT read` : "");

  if (moduleOn) {
    if (cfg.summary) {
      const one = llmMentionsCallCeiling(1);
      add("summary", `1 call (${usd(perRequest)} + ${usd(perRow)})${readText(1)}`, read ? 2 : 1, one, read ? one : 0);
    }
    if (cfg.fullSite) {
      const one = llmMentionsCallCeiling(cfg.fullSiteLimit);
      add("fullSite", `1 call, up to ${n(cfg.fullSiteLimit)} rows at ${usd(perRow)}${readText(1)}`, read ? 2 : 1, one, read ? one : 0);
    }
    if (cfg.sections) {
      const count = sectionsAsked(cfg);
      const price = batchesCeiling(count), calls = batchCalls(count);
      const which = cfg.sectionPaths.length ? "ticked" : "biggest";
      add("sections", `up to ${plural(count, `${which} folder`, `${which} folders`)} in ${plural(calls, "call", "calls")}${readText(calls)}`, read ? calls * 2 : calls, price, read ? price : 0);
    }
    if (cfg.exactPages) {
      const price = batchesCeiling(cfg.exactLimit), calls = batchCalls(cfg.exactLimit);
      add("exactPages", `up to ${plural(cfg.exactLimit, "indexed page", "indexed pages")} in ${plural(calls, "call", "calls")}, about ${usd(price / cfg.exactLimit)} a page${readText(calls)}`, read ? calls * 2 : calls, price, read ? price : 0);
    }
    if (cfg.pagePrompts) {
      const each = llmMentionsCallCeiling(cfg.pagePromptLimit);
      add("pagePrompts", `${plural(cfg.pagePromptPages, "page", "pages")}, up to ${n(cfg.pagePromptLimit)} prompts each (${usd(each)} a page). Pages with no citation are skipped`, cfg.pagePromptPages, each * cfg.pagePromptPages);
    }
    if (cfg.promptList) {
      add("promptList", `1 call, up to ${n(PROMPT_LIST_ROWS)} prompts`, 1, llmMentionsCallCeiling(PROMPT_LIST_ROWS));
    }
  }

  return {
    on: lines.length > 0,
    market,
    platformsNote,
    read: read && lines.some((l) => l.read > 0),
    readNote,
    urlNote: lines.some((l) => l.scope === "sections" || l.scope === "exactPages") ? URL_MATCH_NOTE : "",
    lines,
    total: roundUsd(lines.reduce((sum, l) => sum + l.price, 0)),
    calls: lines.reduce((sum, l) => sum + l.calls, 0),
  };
}

/** What ticking the add-on would add to this config's plan (for its own price beside the switch). */
export function readAddOnPrice(raw: Partial<AuditAiScopesConfig> | null | undefined, moduleOn = true): number {
  const cfg = normalizeAiScopes(raw);
  return roundUsd(planAiScopes({ ...cfg, readNotCited: true }, moduleOn).total - planAiScopes({ ...cfg, readNotCited: false }, moduleOn).total);
}

/**
 * Calls that ended with no cost reported (timed out, cut off) are shown as this, never as $0:
 * "cost unknown, up to $0.20" (their ceilings added up).
 */
export const unknownCostText = (upTo: number): string => `cost unknown, up to ${usd(upTo)}`;

/** The approval sent with a run matches this plan (to the cent's thousandth, as DataForSEO bills). */
export const approvalMatches = (approved: unknown, plan: AiScopePlan): boolean =>
  typeof approved === "number" && Number.isFinite(approved) && Math.abs(approved - plan.total) < 1e-6;

/**
 * Keeps a run inside the approved total. Before a call is sent, both of these must leave room for its
 * ceiling, or it is refused (and not sent):
 *   - `reserved`: every call's ceiling, reserved as it's let through (the plan priced each at its cap)
 *   - what's known so far: `spent` (the real costs DataForSEO reported, which may be more than a ceiling
 *     if its prices changed), plus `unknown` (the ceilings of calls that ended without a cost: timed
 *     out, cut off, or answered with none, which may still have been billed), plus the ceilings of the
 *     calls still out
 * `spent` is what DataForSEO reported; `unknown` and `unknownCalls` are what the report shows as "cost
 * unknown, up to $x".
 */
export class SpendGuard {
  reserved = 0;
  spent = 0;
  /** Ceilings of the calls that ended with no cost reported, counted as spent for every later check. */
  unknown = 0;
  unknownCalls = 0;
  /** Ceilings of the calls let through and not answered yet. */
  out = 0;
  constructor(readonly approved: number) {}
  /** May a call with this ceiling be sent? If so, its ceiling is reserved until it's settled. */
  take(ceiling: number): boolean {
    if (!(ceiling >= 0)) return false;
    if (this.reserved + ceiling > this.approved + 1e-9) return false;
    if (this.spent + this.unknown + this.out + ceiling > this.approved + 1e-9) return false;
    this.reserved = roundUsd(this.reserved + ceiling);
    this.out = roundUsd(this.out + ceiling);
    return true;
  }
  /** A call let through by take() has ended: with the cost DataForSEO reported, or null when it gave none. */
  settle(ceiling: number, cost: number | null): void {
    this.out = Math.max(0, roundUsd(this.out - ceiling));
    if (cost === null || !Number.isFinite(cost)) {
      this.unknown = roundUsd(this.unknown + ceiling);
      this.unknownCalls += 1;
    } else this.paid(cost);
  }
  paid(cost: number): void {
    if (Number.isFinite(cost) && cost > 0) this.spent = roundUsd(this.spent + cost);
  }
}
