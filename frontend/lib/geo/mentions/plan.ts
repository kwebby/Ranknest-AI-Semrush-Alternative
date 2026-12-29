/**
 * "Get every mention": what one run asks DataForSEO for, and what that costs at most. Pure and
 * client-safe, so the card the user approves and the server that spends read the SAME plan: the
 * server re-prices with this and refuses a stale card.
 *
 * Why two searches per platform. Two `include` entities in one `target` mean BOTH. For a large
 * brand on ChatGPT the domain alone matched about 28,000 rows, the keyword alone 100,000, and the two as
 * include 23,000. One search would silently drop every answer that cites a site without naming it, and
 * every one that names it without citing it. So, as the existing report does, one search asks for the
 * domain and one for the brand name, the second excluding the domain (the docs' own example shape) so no
 * row is paid for twice.
 *
 * Why these scopes. With search_scope ["any"], a domain row may neither cite nor name the
 * domain: it can be only in search_results (what the model read), and it is still billed. So the domain
 * search asks for ["sources"], and every paid row is a real citation; the brand search's keyword asks for
 * ["answer"]; and its exclude entity for ["sources"], so a row where the domain was only read isn't wrongly
 * excluded. These are values the docs list, but only ["any"] has been tried on a real call.
 * A row matched only by read can still arrive from older data, and keeps its label.
 *
 * Row counts. search_mentions bills per returned row: the card's number is a ceiling that cannot be
 * passed. The pricing page doesn't say how top_mentioned_brands and historical count rows (their docs
 * samples cost $0.101 for 5 brands and for 12 months), so those are quoted at the high end and labelled
 * an estimate. Docs read 2026-10-30:
 * docs.dataforseo.com/v3/ai_optimization/llm_mentions/{search_mentions,top_mentioned_brands,historical}/live/
 */

import { LLM_MENTIONS_PRICE, roundUsd, usd } from "@/lib/dataforseo/prices";
import { brandFromDomain, normalizeDomain } from "@/lib/geo/aivis-demo";
import { wellFormed } from "./parse";
import { MENTION_PLATFORM_LABEL, type MentionPlatform } from "./types";

/** The row counts the user picks from. */
export const ROW_CHOICES = [100, 500, 1000] as const;
export type RowChoice = (typeof ROW_CHOICES)[number];

export const isRowChoice = (n: unknown): n is RowChoice => (ROW_CHOICES as readonly unknown[]).includes(n);

export const SEARCH_PATH = "/ai_optimization/llm_mentions/search_mentions/live";
export const BRANDS_PATH = "/ai_optimization/llm_mentions/top_mentioned_brands/live";
export const HISTORY_PATH = "/ai_optimization/llm_mentions/historical/live";

/** Brands asked for in "Who is named with you". */
export const BRANDS_ROWS = 50;

/** The card's reason for two searches: what DataForSEO does with both in one (see this file's header). */
export const TWO_SEARCHES_WHY = "Two searches, because one search for both your domain and your name only returns answers that have both: it would miss every answer that cites you without naming you, and every one that names you without citing you.";

/** brand_entities was empty on all 9 real search_mentions rows of 2026-10-30, so this add-on can say nothing. */
export const BRANDS_MAY_BE_EMPTY = "Who is named with you may come back empty: DataForSEO often has no brand list for these answers.";

/** The docs: "Historical data is available from 2025-08-01". */
const HISTORY_FROM = { year: 2025, month: 8 };

/** The months historical can return up to `now`: the high end of the rows it could bill. */
export function historyMonths(now: Date = new Date()): number {
  return Math.max(1, (now.getUTCFullYear() - HISTORY_FROM.year) * 12 + (now.getUTCMonth() + 1 - HISTORY_FROM.month) + 1);
}

/** DataForSEO only has ChatGPT for this market (docs: "chat_gpt data is available for the United States and English only"). */
export const CHATGPT_MARKET = { locationName: "United States", languageCode: "en" };

/** The market a run asks for. search_mentions has no "worldwide": an unset location is the United States. */
export function resolveMarket(locationName: unknown, languageCode: unknown): { locationName: string; languageCode: string; worldwide: boolean } {
  const location = String(locationName ?? "").trim();
  const language = String(languageCode ?? "").trim();
  const worldwide = !location || /^worldwide$/i.test(location);
  return {
    locationName: worldwide ? CHATGPT_MARKET.locationName : location.slice(0, 120),
    languageCode: worldwide || !language || /^all/i.test(language) ? CHATGPT_MARKET.languageCode : language.slice(0, 12),
    worldwide,
  };
}

const isChatGptMarket = (m: { locationName: string; languageCode: string }) =>
  m.locationName.toLowerCase() === CHATGPT_MARKET.locationName.toLowerCase() && m.languageCode.toLowerCase() === CHATGPT_MARKET.languageCode;

export type MentionSearch = "domain" | "brand";

export interface PlannedCall {
  kind: "search" | "brands" | "history";
  platform: MentionPlatform;
  search?: MentionSearch;
  path: string;
  /** The request body. A brand search's `limit` is its minimum: it takes the rows the domain search left. */
  payload: Record<string, unknown>;
}

export interface PlanLine {
  label: string;
  detail: string;
  price: number;
  estimate: boolean;
}

export interface MentionPlan {
  domain: string;
  brand: string;
  rows: number;
  locationName: string;
  languageCode: string;
  worldwide: boolean;
  /** The platforms that will run (ChatGPT left out of another market). */
  platforms: MentionPlatform[];
  /** Why a platform asked for will not run; "" when none was left out. */
  leftOut: string;
  brandsIncluded: boolean;
  historyIncluded: boolean;
  calls: PlannedCall[];
  lines: PlanLine[];
  /** The most the run can cost at list price. */
  total: number;
  /** Calls at $0.10 each. */
  requests: number;
}

export interface PlanInput {
  domain: string;
  brand?: string;
  rows: RowChoice;
  platforms: MentionPlatform[];
  locationName?: string;
  languageCode?: string;
  brands?: boolean;
  history?: boolean;
  now?: Date;
}

/** The rows the domain search takes of a platform's rows: most, and the rest are always left for the brand. */
export const domainRows = (rows: number): number => rows - Math.floor(rows / 4);

export function planMentions(input: PlanInput): MentionPlan {
  const domain = normalizeDomain(input.domain);
  // Control characters out before pricing or sending: DataForSEO charges for a call a NUL then fails.
  const brand = wellFormed(String(input.brand ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 250)) || brandFromDomain(domain);
  const market = resolveMarket(input.locationName, input.languageCode);
  const asked = (["google", "chat_gpt"] as const).filter((p) => input.platforms.includes(p));
  const chatGptOk = isChatGptMarket(market);
  const platforms = asked.filter((p) => p === "google" || chatGptOk);
  const leftOut = asked.includes("chat_gpt") && !chatGptOk ? `ChatGPT is left out: DataForSEO only has it for United States / English, and this asks ${market.locationName} / ${market.languageCode}.` : "";
  const scope = { location_name: market.locationName, language_code: market.languageCode };
  const citing = { domain, search_scope: ["sources"], include_subdomains: true };
  const naming = { keyword: brand, search_scope: ["answer"] };
  // The add-ons keep the docs' default: neither has been checked on a real call, and they are off until ticked.
  const brandEntity = { keyword: brand, search_scope: ["any"] };
  const calls: PlannedCall[] = [];
  const lines: PlanLine[] = [];
  const { perRequest, perRow } = LLM_MENTIONS_PRICE;

  for (const platform of platforms) {
    const order = { order_by: ["ai_search_volume,desc"] };
    calls.push({
      kind: "search",
      platform,
      search: "domain",
      path: SEARCH_PATH,
      payload: { target: [{ ...citing, search_filter: "include" }], platform, ...scope, ...order, limit: domainRows(input.rows) },
    });
    calls.push({
      kind: "search",
      platform,
      search: "brand",
      path: SEARCH_PATH,
      payload: { target: [{ ...naming, search_filter: "include" }, { ...citing, search_filter: "exclude" }], platform, ...scope, ...order, limit: input.rows - domainRows(input.rows) },
    });
    lines.push({
      label: MENTION_PLATFORM_LABEL[platform],
      detail: `2 searches (answers citing your domain, then answers naming your brand) at ${usd(perRequest)} each, up to ${input.rows.toLocaleString("en-US")} rows at ${usd(perRow)} each`,
      price: roundUsd(2 * perRequest + input.rows * perRow),
      estimate: false,
    });
  }

  const brandsIncluded = !!input.brands && platforms.includes("chat_gpt");
  if (brandsIncluded) {
    calls.push({ kind: "brands", platform: "chat_gpt", path: BRANDS_PATH, payload: { target: [{ ...brandEntity, search_filter: "include" }], platform: "chat_gpt", ...scope, limit: BRANDS_ROWS, internal_list_limit: 1 } });
    lines.push({
      label: "Who is named with you",
      detail: `ChatGPT only (DataForSEO has no brand data for Google). 1 call, up to ${BRANDS_ROWS} brands. It may come back empty`,
      price: roundUsd(perRequest + BRANDS_ROWS * perRow),
      estimate: true,
    });
  }

  const historyIncluded = !!input.history && platforms.length > 0;
  if (historyIncluded) {
    const months = historyMonths(input.now);
    for (const platform of platforms) calls.push({ kind: "history", platform, path: HISTORY_PATH, payload: { target: [{ ...brandEntity, search_filter: "include" }], platform, ...scope } });
    lines.push({
      label: "Mentions per month",
      detail: `1 call per platform, up to ${months} months`,
      price: roundUsd(platforms.length * (perRequest + months * perRow)),
      estimate: true,
    });
  }

  return {
    domain,
    brand,
    rows: input.rows,
    locationName: market.locationName,
    languageCode: market.languageCode,
    worldwide: market.worldwide,
    platforms,
    leftOut,
    brandsIncluded,
    historyIncluded,
    calls,
    lines,
    total: roundUsd(lines.reduce((sum, l) => sum + l.price, 0)),
    requests: calls.length,
  };
}
