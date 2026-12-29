/**
 * The two DataForSEO Labs calls a keyword gap check makes, and how their answers become GapRows.
 * Server-only.
 *
 * The payloads are Competitor Analysis's (lib/domain/api.ts domainIntersection / rankedKeywords),
 * sent with dfsLiveTask instead of dfsPost so the cost DataForSEO reports comes back with the result.
 * Items are read with Competitor Analysis's mappers (lib/domain/mappers.ts).
 */

import { dfsLiveTask, type DfsPayload } from "@/lib/dataforseo/client";
import { LABS_PRICE, roundUsd } from "@/lib/dataforseo/prices";
import { numOrNull, rankOf, str, toGapKeyword, toKeywordRow, urlOf } from "@/lib/domain/mappers";
import type { RawDomainIntersectionItem, RawRankedKeywordItem } from "@/lib/domain/types";
import { GAP_LIMIT, OWN_LIMIT, type GapRow } from "./types";

export const LABS_PATHS = {
  intersection: "/dataforseo_labs/google/domain_intersection/live",
  ranked: "/dataforseo_labs/google/ranked_keywords/live",
} as const;

/** Under 10 searches a month is noise for a gap (Competitor Analysis drops them too). */
const VOLUME_FILTER = ["keyword_data.keyword_info.search_volume", ">", 10];

/** Keywords `competitor` ranks for in the organic top 100 and `you` don't (target1 is the competitor). */
export function intersectionPayload(competitor: string, you: string, locationName: string, languageCode: string): DfsPayload {
  return {
    target1: competitor,
    target2: you,
    intersections: false,
    location_name: locationName,
    language_code: languageCode,
    item_types: ["organic"],
    limit: GAP_LIMIT,
    offset: 0,
    order_by: ["keyword_data.keyword_info.search_volume,desc"],
    filters: [VOLUME_FILTER],
  };
}

/** Keywords where `you` rank 11–100 in organic results: "lacking". */
export function rankedPayload(you: string, locationName: string, languageCode: string): DfsPayload {
  return {
    target: you,
    location_name: locationName,
    language_code: languageCode,
    item_types: ["organic"],
    limit: OWN_LIMIT,
    offset: 0,
    order_by: ["keyword_data.keyword_info.search_volume,desc"],
    filters: [["ranked_serp_element.serp_item.rank_group", ">", 10], "and", VOLUME_FILTER],
  };
}

/** The most one call can cost: the task and every item it may return. */
export const intersectionCeiling = (): number => roundUsd(LABS_PRICE.perTask + GAP_LIMIT * LABS_PRICE.perItem);
export const rankedCeiling = (): number => roundUsd(LABS_PRICE.perTask + OWN_LIMIT * LABS_PRICE.perItem);

const items = (result: unknown): unknown[] => {
  const r = result && typeof result === "object" ? (result as { items?: unknown }) : {};
  return Array.isArray(r.items) ? r.items : [];
};
const totalOf = (result: unknown): number | null => numOrNull((result as { total_count?: unknown } | null)?.total_count);

/** domain_intersection items → rows of the competitor (target1). */
export function intersectionRows(result: unknown): GapRow[] {
  return items(result)
    .filter((i): i is RawDomainIntersectionItem => !!i && typeof i === "object")
    .map((item) => {
      const facts = toGapKeyword(item);
      return { keyword: facts.keyword, volume: facts.volume, kd: facts.kd, intent: facts.intent, cpc: facts.cpc, position: rankOf(item.first_domain_serp_element), url: urlOf(item.first_domain_serp_element) };
    })
    .filter((r) => r.keyword);
}

/** ranked_keywords items → your rows. */
export function rankedRows(result: unknown): GapRow[] {
  return items(result)
    .filter((i): i is RawRankedKeywordItem => !!i && typeof i === "object")
    .map((item) => {
      const k = toKeywordRow(item);
      return { keyword: k.keyword, volume: k.volume, kd: k.kd, intent: str(k.intent), cpc: k.cpc, position: k.position || null, url: k.url };
    })
    .filter((r) => r.keyword);
}

export interface LabsAnswer {
  rows: GapRow[];
  total: number | null;
  cost: number | null;
}

/** One Labs call. A task error throws, carrying the cost DataForSEO reported (a failed task can be charged). */
export async function askLabs(path: string, payload: DfsPayload, read: (result: unknown) => GapRow[]): Promise<LabsAnswer> {
  const task = await dfsLiveTask<unknown>(path, payload, { timeoutMs: 90_000 });
  // 40102 "No Search Results": Labs knows no keyword for it. An empty list, not a failure.
  if (task.statusCode === 40102) return { rows: [], total: 0, cost: task.cost };
  if (task.statusCode >= 40000) throw Object.assign(new Error(`DataForSEO: ${task.statusMessage || `error ${task.statusCode}`}`), { cost: task.cost });
  const result = task.result[0] ?? null;
  return { rows: read(result), total: totalOf(result), cost: task.cost };
}
