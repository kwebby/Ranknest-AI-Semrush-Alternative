/**
 * The request bodies each AI Visibility scope sends to DataForSEO's LLM Mentions endpoints, with the
 * most each call may cost (its ceiling, checked against the approved total before it is sent). Pure.
 *
 * Shapes from DataForSEO's documentation (read 2026-12-05), not yet checked against live replies:
 *  - `platform` is left out in the United States / English market, where the docs say both platforms
 *    answer; elsewhere it is "google", as ChatGPT has no other market.
 *  - url targets: an absolute address, `include_subpaths` true for a folder (no query then), false for
 *    one page. How the database treats a trailing slash, www or http is not documented, so folders are
 *    built on the origin the crawl found the site on (crawlOrigin), and pages are sent as found.
 *  - multi_target_metrics keys are "s1".."s10" (the docs allow 250 characters, but a long address
 *    shouldn't decide whether a call works): the parser maps them back.
 */

import { llmMentionsCallCeiling } from "@/lib/dataforseo/prices";
import type { AiScopeId } from "../types";
import { CHATGPT_MARKET, MENTIONS_PATH, PROMPT_LIST_ROWS, batchesOf } from "./plan";

export interface AiMarket {
  locationName: string;
  languageCode: string;
  chatGpt: boolean;
}

/** One call a scope will make. */
export interface AiCall {
  scope: AiScopeId;
  /** The "read but not cited" add-on's call (ChatGPT, search_results). */
  read: boolean;
  path: string;
  payload: Record<string, unknown>;
  /** The most it can cost. */
  ceiling: number;
  /** For a batch: the address or folder each key ("s1"…) stands for, in order. */
  keys?: { key: string; value: string }[];
}

type Scope = "sources" | "search_results";

/** The market fields of a cited-answers call. */
export const marketFields = (m: AiMarket): Record<string, unknown> => ({
  location_name: m.locationName,
  language_code: m.languageCode,
  ...(m.chatGpt ? {} : { platform: "google" }),
});

/** The add-on's calls: what ChatGPT read, which it only has for the United States / English. */
const READ_FIELDS = { platform: "chat_gpt", location_name: CHATGPT_MARKET.locationName, language_code: CHATGPT_MARKET.languageCode };

const fieldsFor = (m: AiMarket, read: boolean) => (read ? READ_FIELDS : marketFields(m));
const scopeOf = (read: boolean): Scope => (read ? "search_results" : "sources");

const domainEntity = (domain: string, scope: Scope) => ({ domain, search_filter: "include", search_scope: [scope], include_subdomains: true });

/**
 * A folder's address: its absolute URL with the folder's trailing slash, never a query. `site` is the
 * origin the crawl found the site on ("https://www.example.com", see crawlOrigin in ./pages), or a bare
 * domain (then https://domain).
 */
export const sectionUrl = (site: string, path: string): string => `${/^https?:\/\//i.test(site) ? site.replace(/\/+$/, "") : `https://${site}`}${path}`;

const urlEntity = (url: string, scope: Scope, subpaths: boolean) => ({ url, search_filter: "include", search_scope: [scope], include_subpaths: subpaths });

/** The prompt list: the answers citing the site, highest AI search volume first. */
export function promptListCall(domain: string, market: AiMarket, limit = PROMPT_LIST_ROWS): AiCall {
  return {
    scope: "promptList",
    read: false,
    path: MENTIONS_PATH.search,
    payload: { target: [domainEntity(domain, "sources")], ...marketFields(market), order_by: ["ai_search_volume,desc"], limit },
    ceiling: llmMentionsCallCeiling(limit),
  };
}

/** Site summary: every answer citing the site (or, `read`, every answer ChatGPT read it for), merged. */
export function summaryCall(domain: string, market: AiMarket, read: boolean): AiCall {
  return {
    scope: "summary",
    read,
    path: MENTIONS_PATH.targetMetrics,
    payload: { target: [domainEntity(domain, scopeOf(read))], ...fieldsFor(market, read) },
    ceiling: llmMentionsCallCeiling(1),
  };
}

/** Full site: the pages cited (or read) in the answers that cite (or read) the site. Other sites' rows come too. */
export function fullSiteCall(domain: string, market: AiMarket, limit: number, read: boolean): AiCall {
  return {
    scope: "fullSite",
    read,
    path: MENTIONS_PATH.topPages,
    payload: { target: [domainEntity(domain, scopeOf(read))], links_scope: scopeOf(read), ...fieldsFor(market, read), order_by: ["total.mentions,desc"], limit },
    ceiling: llmMentionsCallCeiling(limit),
  };
}

/**
 * Sets of url targets in batches of ten (a single leftover goes to target_metrics). `subpaths` true for
 * folders, false for exact pages.
 */
export function urlBatchCalls(scope: "sections" | "exactPages", urls: readonly string[], market: AiMarket, read: boolean): AiCall[] {
  const subpaths = scope === "sections";
  return batchesOf(urls).map((batch) => {
    const keys = batch.items.map((value, i) => ({ key: `s${i + 1}`, value }));
    if (!batch.multi) {
      return {
        scope,
        read,
        path: MENTIONS_PATH.targetMetrics,
        payload: { target: [urlEntity(keys[0].value, scopeOf(read), subpaths)], ...fieldsFor(market, read) },
        ceiling: llmMentionsCallCeiling(1),
        keys,
      };
    }
    return {
      scope,
      read,
      path: MENTIONS_PATH.multiTargetMetrics,
      payload: { targets: keys.map(({ key, value }) => ({ key, target: [urlEntity(value, scopeOf(read), subpaths)] })), ...fieldsFor(market, read), order_by: ["total.mentions,desc"] },
      ceiling: llmMentionsCallCeiling(keys.length),
      keys,
    };
  });
}

/** Prompts behind one page: the answers citing it, highest AI search volume first. */
export function pagePromptsCall(url: string, market: AiMarket, limit: number): AiCall {
  return {
    scope: "pagePrompts",
    read: false,
    path: MENTIONS_PATH.search,
    payload: { target: [urlEntity(url, "sources", false)], ...marketFields(market), order_by: ["ai_search_volume,desc"], limit },
    ceiling: llmMentionsCallCeiling(limit),
    keys: [{ key: "page", value: url }],
  };
}
