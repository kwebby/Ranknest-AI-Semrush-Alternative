/**
 * Thin wrappers over the DataForSEO Labs "google" endpoints the Domain Research
 * tool uses. Each one only translates our camelCase options into DFS's snake_case
 * body and unwraps `items` — no mapping, no defaults beyond DFS's own.
 *
 * Server-only.
 */

import { clampLimit, dfsPost, type DfsFilter } from "@/lib/dataforseo/client";
import type {
  DomainLocale,
  RawBulkTrafficItem,
  RawCompetitorItem,
  RawDomainIntersectionItem,
  RawHistoricalRankItem,
  RawRankOverviewItem,
  RawRankedKeywordItem,
  RawRelevantPageItem,
  RawSubdomainItem,
} from "./types";

/** Every Labs call is scoped by location + language. */
const locale = (opts: DomainLocale) => ({
  location_name: opts.locationName,
  language_code: opts.languageCode,
});

export async function domainRankOverview(target: string, opts: DomainLocale): Promise<RawRankOverviewItem> {
  const result = await dfsPost<{ items?: RawRankOverviewItem[] }>("/dataforseo_labs/google/domain_rank_overview/live", {
    target,
    ...locale(opts),
  });
  return result.items?.[0] ?? {};
}

export async function historicalRankOverview(target: string, opts: DomainLocale): Promise<RawHistoricalRankItem[]> {
  const result = await dfsPost<{ items?: RawHistoricalRankItem[] }>(
    "/dataforseo_labs/google/historical_rank_overview/live",
    { target, ...locale(opts) },
  );
  return result.items ?? [];
}

export type RankedKeywordsOpts = DomainLocale & {
  limit?: number;
  offset?: number;
  itemTypes?: string[];
  includeSubdomains?: boolean;
  /** "lost" | "all" — asks DFS for keywords the target no longer ranks for. */
  historicalSerpMode?: string;
  orderBy?: string[];
  filters?: DfsFilter;
};

export async function rankedKeywords(
  target: string,
  opts: RankedKeywordsOpts,
): Promise<{ items: RawRankedKeywordItem[]; total: number }> {
  const result = await dfsPost<{ items?: RawRankedKeywordItem[]; total_count?: number }>(
    "/dataforseo_labs/google/ranked_keywords/live",
    {
      target,
      ...locale(opts),
      limit: clampLimit(opts.limit),
      offset: opts.offset ?? 0,
      ...(opts.itemTypes ? { item_types: opts.itemTypes } : {}),
      ...(opts.includeSubdomains !== undefined ? { include_subdomains: opts.includeSubdomains } : {}),
      ...(opts.historicalSerpMode ? { historical_serp_mode: opts.historicalSerpMode } : {}),
      order_by: opts.orderBy ?? ["ranked_serp_element.serp_item.etv,desc"],
      ...(opts.filters ? { filters: opts.filters } : {}),
    },
  );
  return { items: result.items ?? [], total: result.total_count ?? result.items?.length ?? 0 };
}

export async function relevantPages(
  target: string,
  opts: DomainLocale & { limit?: number; orderBy?: string[]; filters?: DfsFilter },
): Promise<RawRelevantPageItem[]> {
  const result = await dfsPost<{ items?: RawRelevantPageItem[] }>("/dataforseo_labs/google/relevant_pages/live", {
    target,
    ...locale(opts),
    limit: clampLimit(opts.limit),
    order_by: opts.orderBy ?? ["metrics.organic.etv,desc"],
    ...(opts.filters ? { filters: opts.filters } : {}),
  });
  return result.items ?? [];
}

export async function subdomains(
  target: string,
  opts: DomainLocale & { limit?: number },
): Promise<RawSubdomainItem[]> {
  const result = await dfsPost<{ items?: RawSubdomainItem[] }>("/dataforseo_labs/google/subdomains/live", {
    target,
    ...locale(opts),
    limit: clampLimit(opts.limit ?? 20),
    order_by: ["metrics.organic.etv,desc"],
  });
  return result.items ?? [];
}

export async function competitorsDomain(
  target: string,
  opts: DomainLocale & { limit?: number },
): Promise<RawCompetitorItem[]> {
  const result = await dfsPost<{ items?: RawCompetitorItem[] }>("/dataforseo_labs/google/competitors_domain/live", {
    target,
    ...locale(opts),
    limit: clampLimit(opts.limit ?? 20),
    exclude_top_domains: true,
    order_by: ["intersections,desc"],
  });
  return result.items ?? [];
}

export async function bulkTrafficEstimation(
  targets: string[],
  opts: DomainLocale & { itemTypes?: string[] },
): Promise<RawBulkTrafficItem[]> {
  const result = await dfsPost<{ items?: RawBulkTrafficItem[] }>(
    "/dataforseo_labs/google/bulk_traffic_estimation/live",
    {
      targets: targets.slice(0, 1000),
      ...locale(opts),
      item_types: opts.itemTypes ?? ["organic", "paid"],
    },
  );
  return result.items ?? [];
}

export type DomainIntersectionOpts = DomainLocale & {
  target1: string;
  target2: string;
  /** true → keywords BOTH rank for; false → keywords target1 has and target2 doesn't. */
  intersections: boolean;
  limit?: number;
  offset?: number;
  orderBy?: string[];
  filters?: DfsFilter;
};

export async function domainIntersection(opts: DomainIntersectionOpts): Promise<RawDomainIntersectionItem[]> {
  const result = await dfsPost<{ items?: RawDomainIntersectionItem[] }>(
    "/dataforseo_labs/google/domain_intersection/live",
    {
      target1: opts.target1,
      target2: opts.target2,
      intersections: opts.intersections,
      ...locale(opts),
      limit: clampLimit(opts.limit),
      offset: opts.offset ?? 0,
      order_by: opts.orderBy ?? ["keyword_data.keyword_info.search_volume,desc"],
      ...(opts.filters ? { filters: opts.filters } : {}),
    },
  );
  return result.items ?? [];
}
