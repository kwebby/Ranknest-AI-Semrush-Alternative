/**
 * Thin wrappers over the DataForSEO Backlinks API.
 *
 * The Domain Research tool borrows the bulk_* helpers from here too (authority,
 * backlink counts) — this is the only module that speaks /backlinks/*.
 *
 * Server-only.
 */

import { clampLimit, dfsPost, type DfsFilter } from "@/lib/dataforseo/client";
import type {
  RawAnchorItem,
  RawBacklinkCompetitorItem,
  RawBacklinkItem,
  RawBacklinksSummary,
  RawBulkItem,
  RawDomainIntersectionItem,
  RawDomainPageItem,
  RawNewLostItem,
  RawPageIntersectionItem,
  RawReferringDomainItem,
  RawReferringNetworkItem,
  RawTimeseriesItem,
} from "./types";

export type TargetOpts = {
  /** Roll subdomains into the profile. Defaults to true upstream AND here. */
  includeSubdomains?: boolean;
  /** Drop self-links (only sent when explicitly set). */
  excludeInternal?: boolean;
};

const targetBody = (target: string, opts?: TargetOpts) => ({
  target,
  include_subdomains: opts?.includeSubdomains ?? true,
  ...(opts?.excludeInternal !== undefined ? { exclude_internal_backlinks: opts.excludeInternal } : {}),
});

export function backlinksSummary(target: string, opts?: TargetOpts): Promise<RawBacklinksSummary> {
  return dfsPost<RawBacklinksSummary>("/backlinks/summary/live", {
    ...targetBody(target, opts),
    internal_list_limit: 10,
  });
}

export async function timeseriesSummary(target: string, opts?: TargetOpts): Promise<RawTimeseriesItem[]> {
  const result = await dfsPost<{ items?: RawTimeseriesItem[] }>(
    "/backlinks/timeseries_summary/live",
    targetBody(target, opts),
  );
  return result.items ?? [];
}

export async function timeseriesNewLostSummary(target: string, opts?: TargetOpts): Promise<RawNewLostItem[]> {
  const result = await dfsPost<{ items?: RawNewLostItem[] }>(
    "/backlinks/timeseries_new_lost_summary/live",
    targetBody(target, opts),
  );
  return result.items ?? [];
}

async function bulk(path: string, targets: string[]): Promise<RawBulkItem[]> {
  const result = await dfsPost<{ items?: RawBulkItem[] }>(path, { targets: targets.slice(0, 1000) });
  return result.items ?? [];
}

export const bulkRanks = (targets: string[]) => bulk("/backlinks/bulk_ranks/live", targets);
export const bulkSpamScore = (targets: string[]) => bulk("/backlinks/bulk_spam_score/live", targets);
export const bulkBacklinks = (targets: string[]) => bulk("/backlinks/bulk_backlinks/live", targets);
export const bulkReferringDomains = (targets: string[]) => bulk("/backlinks/bulk_referring_domains/live", targets);
export const bulkNewLostBacklinks = (targets: string[]) => bulk("/backlinks/bulk_new_lost_backlinks/live", targets);
export const bulkNewLostReferringDomains = (targets: string[]) =>
  bulk("/backlinks/bulk_new_lost_referring_domains/live", targets);

export type BacklinksListOpts = TargetOpts & {
  limit?: number;
  offset?: number;
  /** "live" (default), "new" or "lost". */
  backlinksStatusType?: string;
  orderBy?: string[];
  filters?: DfsFilter;
};

export async function backlinks(
  target: string,
  opts: BacklinksListOpts = {},
): Promise<{ items: RawBacklinkItem[]; total: number }> {
  const result = await dfsPost<{ items?: RawBacklinkItem[]; total_count?: number }>("/backlinks/backlinks/live", {
    ...targetBody(target, opts),
    mode: "as_is",
    limit: clampLimit(opts.limit),
    offset: opts.offset ?? 0,
    backlinks_status_type: opts.backlinksStatusType ?? "live",
    order_by: opts.orderBy ?? ["rank,desc"],
    ...(opts.filters ? { filters: opts.filters } : {}),
  });
  return { items: result.items ?? [], total: result.total_count ?? result.items?.length ?? 0 };
}

export async function anchors(
  target: string,
  opts: TargetOpts & { limit?: number; orderBy?: string[]; filters?: DfsFilter } = {},
): Promise<RawAnchorItem[]> {
  const result = await dfsPost<{ items?: RawAnchorItem[] }>("/backlinks/anchors/live", {
    ...targetBody(target, opts),
    limit: clampLimit(opts.limit),
    order_by: opts.orderBy ?? ["referring_domains,desc"],
    ...(opts.filters ? { filters: opts.filters } : {}),
  });
  return result.items ?? [];
}

export async function referringDomains(
  target: string,
  opts: TargetOpts & { limit?: number; orderBy?: string[]; filters?: DfsFilter } = {},
): Promise<RawReferringDomainItem[]> {
  const result = await dfsPost<{ items?: RawReferringDomainItem[] }>("/backlinks/referring_domains/live", {
    ...targetBody(target, opts),
    limit: clampLimit(opts.limit),
    order_by: opts.orderBy ?? ["rank,desc"],
    ...(opts.filters ? { filters: opts.filters } : {}),
  });
  return result.items ?? [];
}

export async function referringNetworks(
  target: string,
  opts: TargetOpts & { limit?: number; networkAddressType?: string; orderBy?: string[] } = {},
): Promise<RawReferringNetworkItem[]> {
  const result = await dfsPost<{ items?: RawReferringNetworkItem[] }>("/backlinks/referring_networks/live", {
    ...targetBody(target, opts),
    limit: clampLimit(opts.limit),
    network_address_type: opts.networkAddressType ?? "subnet",
    order_by: opts.orderBy ?? ["referring_domains,desc"],
  });
  return result.items ?? [];
}

export async function domainPages(
  target: string,
  opts: TargetOpts & { limit?: number; orderBy?: string[]; filters?: DfsFilter } = {},
): Promise<RawDomainPageItem[]> {
  const result = await dfsPost<{ items?: RawDomainPageItem[] }>("/backlinks/domain_pages/live", {
    ...targetBody(target, opts),
    limit: clampLimit(opts.limit),
    order_by: opts.orderBy ?? ["page_summary.referring_domains,desc"],
    ...(opts.filters ? { filters: opts.filters } : {}),
  });
  return result.items ?? [];
}

export async function backlinkCompetitors(
  target: string,
  opts: { limit?: number; orderBy?: string[] } = {},
): Promise<RawBacklinkCompetitorItem[]> {
  const result = await dfsPost<{ items?: RawBacklinkCompetitorItem[] }>("/backlinks/competitors/live", {
    target,
    limit: clampLimit(opts.limit ?? 20),
    exclude_large_domains: true,
    order_by: opts.orderBy ?? ["intersections,desc"],
  });
  return result.items ?? [];
}

/** `targets` is a 1-based map ("1" → domain) — DFS keys the intersection by it. */
export type IntersectionOpts = {
  targets: Record<string, string>;
  excludeTargets?: string[];
  limit?: number;
  offset?: number;
  orderBy?: string[];
};

export async function domainIntersection(opts: IntersectionOpts): Promise<RawDomainIntersectionItem[]> {
  const result = await dfsPost<{ items?: RawDomainIntersectionItem[] }>("/backlinks/domain_intersection/live", {
    targets: opts.targets,
    ...(opts.excludeTargets?.length ? { exclude_targets: opts.excludeTargets } : {}),
    limit: clampLimit(opts.limit),
    offset: opts.offset ?? 0,
    order_by: opts.orderBy ?? ["1.rank,desc"],
  });
  return result.items ?? [];
}

export async function pageIntersection(opts: IntersectionOpts): Promise<RawPageIntersectionItem[]> {
  const result = await dfsPost<{ items?: RawPageIntersectionItem[] }>("/backlinks/page_intersection/live", {
    targets: opts.targets,
    ...(opts.excludeTargets?.length ? { exclude_targets: opts.excludeTargets } : {}),
    limit: clampLimit(opts.limit),
    offset: opts.offset ?? 0,
    order_by: opts.orderBy ?? ["1.rank,desc"],
  });
  return result.items ?? [];
}
