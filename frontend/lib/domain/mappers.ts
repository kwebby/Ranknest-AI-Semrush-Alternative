/**
 * DataForSEO Labs payload → the rows the Domain Research UI renders.
 *
 * Everything here is defensive: DFS omits fields freely and sends nulls for
 * "unknown", so num()/numOrNull()/str() decide once whether a missing value is a
 * zero (charts) or a null (a dash in the table).
 */

import { changeFrom, placesMoved } from "./change";
import type {
  DomainCompareRow,
  DomainCompetitorRow,
  DomainHistoryPoint,
  DomainKeywordRow,
  DomainOverview,
  DomainPageRow,
  DomainSubdomainRow,
  GapKeywordRow,
  Movers,
  PositionDist,
  RawBulkTrafficItem,
  RawCompetitorItem,
  RawDomainIntersectionItem,
  RawHistoricalRankItem,
  RawIntersectionSerpElement,
  RawKeywordInfo,
  RawMonthlySearch,
  RawOrganicMetrics,
  RawRankOverviewItem,
  RawRankedKeywordItem,
  RawRelevantPageItem,
  RawSubdomainItem,
} from "./types";

export const num = (v: unknown): number => (typeof v === "number" && isFinite(v) ? v : 0);
export const numOrNull = (v: unknown): number | null => (typeof v === "number" && isFinite(v) ? v : null);
export const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** DFS ranks are 0–1000; the UI shows a 0–100 "authority" like every other tool. */
export const authorityFromRank = (rank: unknown): number | null =>
  typeof rank === "number" ? Math.round(rank / 10) : null;

/** "https://www.example.com/pricing" → "example.com". Accepts whatever the user pastes. */
export function normalizeDomain(input: string): string {
  return input
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "")
    .replace(/^www\./i, "");
}

/**
 * Index bulk-endpoint items by their normalised domain so we can join them back
 * onto our own target list — DFS echoes targets back with inconsistent www/scheme.
 */
export function byDomain<T extends { target?: string; domain?: string }>(items: T[]): Map<string, T> {
  return new Map(items.map((item) => [normalizeDomain(String(item.target ?? item.domain ?? "")), item]));
}

/** DFS reports 21-50 and 51-100 in ten-position buckets; the UI wants them merged. */
export function positionDist(metrics: RawOrganicMetrics | undefined): PositionDist {
  const m = metrics ?? {};
  return {
    p1: num(m.pos_1),
    p2_3: num(m.pos_2_3),
    p4_10: num(m.pos_4_10),
    p11_20: num(m.pos_11_20),
    p21_50: num(m.pos_21_30) + num(m.pos_31_40) + num(m.pos_41_50),
    p51_100:
      num(m.pos_51_60) + num(m.pos_61_70) + num(m.pos_71_80) + num(m.pos_81_90) + num(m.pos_91_100),
  };
}

export const movers = (metrics: RawOrganicMetrics | undefined): Movers => ({
  neu: num(metrics?.is_new),
  up: num(metrics?.is_up),
  down: num(metrics?.is_down),
  lost: num(metrics?.is_lost),
});

/**
 * monthly_searches arrives either as an array of {year, month, search_volume} or
 * as a keyed object; both must come out chronologically ordered for the sparkline.
 */
function monthlySeries(raw: RawKeywordInfo["monthly_searches"]): number[] {
  if (Array.isArray(raw)) {
    return [...(raw as RawMonthlySearch[])]
      .sort((a, b) => a.year - b.year || a.month - b.month)
      .map((m) => num(m.search_volume));
  }
  if (raw && typeof raw === "object") {
    return Object.entries(raw)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([, v]) => num(v));
  }
  return [];
}

export function toKeywordRow(item: RawRankedKeywordItem): DomainKeywordRow {
  const kd = item.keyword_data ?? {};
  const info = kd.keyword_info ?? {};
  const props = kd.keyword_properties ?? {};
  const ranked = item.ranked_serp_element ?? {};
  const serp = ranked.serp_item ?? {};
  const changes = serp.rank_changes ?? {};
  const history = monthlySeries(info.monthly_searches);
  const trend = info.search_volume_trend ?? {};

  // `position` counts organic results. The earlier place counts everything on the page, so it's only
  // ever compared with the current place of that kind (./change).
  const { posChange, moved } = changeFrom(!!changes.is_new, placesMoved(serp.rank_absolute, changes.previous_rank_absolute));

  return {
    keyword: str(kd.keyword),
    position: num(serp.rank_group) || num(serp.rank_absolute),
    posChange,
    moved,
    prevPosition: null,
    volume: num(info.search_volume),
    etv: num(serp.etv),
    trafficCost: numOrNull(serp.estimated_paid_traffic_cost),
    kd: numOrNull(props.keyword_difficulty) ?? numOrNull(ranked.keyword_difficulty),
    cpc: numOrNull(info.cpc),
    intent: str(kd.search_intent_info?.main_intent),
    serpFeatures: (Array.isArray(ranked.serp_item_types) ? ranked.serp_item_types : []).map(String),
    url: str(serp.url),
    isFeaturedSnippet: !!serp.is_featured_snippet,
    isLost: !!ranked.is_lost,
    isNew: !!changes.is_new,
    trendPct: numOrNull(trend.monthly),
    history,
  };
}

export function toPageRow(item: RawRelevantPageItem): DomainPageRow {
  const organic = (item.metrics ?? {}).organic ?? {};
  return {
    url: str(item.page_address),
    etv: num(organic.etv),
    keywords: num(organic.count),
    trafficCost: numOrNull(organic.estimated_paid_traffic_cost),
    dist: positionDist(organic),
    movers: movers(organic),
  };
}

export function toSubdomainRow(item: RawSubdomainItem): DomainSubdomainRow {
  const organic = (item.metrics ?? {}).organic ?? {};
  return {
    subdomain: str(item.subdomain),
    etv: num(organic.etv),
    keywords: num(organic.count),
  };
}

export function toCompetitorRow(item: RawCompetitorItem): DomainCompetitorRow {
  const full = (item.full_domain_metrics ?? {}).organic ?? {};
  // `metrics` = traffic on the SHARED keywords for them, `competitor_metrics` = yours.
  const shared = (item.metrics ?? {}).organic ?? {};
  const yours = (item.competitor_metrics ?? {}).organic ?? {};
  return {
    domain: str(item.domain),
    intersections: num(item.intersections),
    commonTraffic: num(shared.etv),
    yourCommonTraffic: num(yours.etv),
    totalTraffic: num(full.etv),
    totalKeywords: num(full.count),
    avgPosition: num(item.avg_position),
    authority: null,
  };
}

export const rankOf = (el: RawIntersectionSerpElement | undefined): number | null =>
  numOrNull(el?.rank_group) ?? numOrNull(el?.rank_absolute);

export const urlOf = (el: RawIntersectionSerpElement | undefined): string => str(el?.url);

export function toCompareRow(
  domain: string,
  traffic: RawBulkTrafficItem | undefined,
  authority: number | null,
  backlinks: number | null,
  referringDomains: number | null,
): DomainCompareRow {
  const metrics = traffic?.metrics ?? {};
  return {
    domain,
    authority,
    organicTraffic: num(metrics.organic?.etv),
    organicKeywords: num(metrics.organic?.count),
    paidTraffic: num(metrics.paid?.etv),
    paidKeywords: num(metrics.paid?.count),
    backlinks,
    referringDomains,
  };
}

/** The keyword-level facts of a domain_intersection item, before we merge competitors in. */
export function toGapKeyword(
  item: RawDomainIntersectionItem,
): Pick<GapKeywordRow, "keyword" | "volume" | "kd" | "intent" | "cpc" | "trendPct"> {
  const kd = item.keyword_data ?? {};
  const info = kd.keyword_info ?? {};
  const props = kd.keyword_properties ?? {};
  const trend = info.search_volume_trend ?? {};
  return {
    keyword: str(kd.keyword),
    volume: num(info.search_volume),
    kd: numOrNull(props.keyword_difficulty),
    intent: str(kd.search_intent_info?.main_intent),
    cpc: numOrNull(info.cpc),
    trendPct: numOrNull(trend.monthly),
  };
}

export type OverviewInput = {
  target: string;
  locationName: string;
  languageCode: string;
  generatedAt: string;
  rankOverview: RawRankOverviewItem;
  history: RawHistoricalRankItem[];
  authority: number | null;
  backlinks: number;
  referringDomains: number;
  demo?: boolean;
  note?: string;
};

export function toDomainOverview(input: OverviewInput): DomainOverview {
  const metrics = input.rankOverview.metrics ?? {};
  const organic = metrics.organic ?? {};
  const paid = metrics.paid ?? {};

  const history: DomainHistoryPoint[] = input.history
    .map((point) => {
      const m = point.metrics ?? {};
      return {
        date: `${num(point.year)}-${String(num(point.month)).padStart(2, "0")}`,
        etv: num(m.organic?.etv),
        count: num(m.organic?.count),
        paidEtv: num(m.paid?.etv),
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date));

  return {
    target: input.target,
    locationName: input.locationName,
    languageCode: input.languageCode,
    generatedAt: input.generatedAt,
    demo: !!input.demo,
    note: input.note,
    authority: input.authority,
    organicTraffic: num(organic.etv),
    organicKeywords: num(organic.count),
    paidTraffic: num(paid.etv),
    paidKeywords: num(paid.count),
    trafficCost: num(organic.estimated_paid_traffic_cost),
    backlinks: input.backlinks,
    referringDomains: input.referringDomains,
    dist: positionDist(organic),
    movers: movers(organic),
    history,
  };
}
