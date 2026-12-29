/**
 * Shapes for the Domain Research tool: the raw DataForSEO Labs payloads we read
 * (Raw*) and the normalised rows the UI renders (everything else).
 *
 * The Raw* types only declare the fields the mappers actually touch — DataForSEO
 * returns far more, and pinning it all down would rot on their next release.
 */

/** location_name / language_code pair used by every Labs endpoint. */
export type DomainLocale = {
  locationName: string;
  languageCode: string;
};

export type PositionDist = {
  p1: number;
  p2_3: number;
  p4_10: number;
  p11_20: number;
  p21_50: number;
  p51_100: number;
};

export type Movers = {
  neu: number;
  up: number;
  down: number;
  lost: number;
};

export type DomainHistoryPoint = {
  /** "YYYY-MM" — Labs history is monthly, there is no day component. */
  date: string;
  etv: number;
  count: number;
  paidEtv: number;
};

export type DomainOverview = {
  target: string;
  locationName: string;
  languageCode: string;
  generatedAt: string;
  demo: boolean;
  note?: string;
  authority: number | null;
  organicTraffic: number;
  organicKeywords: number;
  paidTraffic: number;
  paidKeywords: number;
  trafficCost: number;
  backlinks: number;
  referringDomains: number;
  dist: PositionDist;
  movers: Movers;
  history: DomainHistoryPoint[];
};

export type PositionChange = "new" | "up" | "down" | null;

export type DomainKeywordRow = {
  keyword: string;
  position: number;
  /** From `moved`, except "new". See ./change, which says how a change is shown. */
  posChange: PositionChange;
  /**
   * Places moved on the whole results page, features and ads included: above 0 is up. Null when there's
   * no earlier place to compare, and missing on rows loaded before this was worked out.
   */
  moved?: number | null;
  /**
   * Always null now. DataForSEO gives no earlier organic position, and its earlier place on the whole
   * page isn't the same kind of number as `position`. It's kept for AI chat's table, whose owner can
   * switch to `moved`.
   */
  prevPosition: number | null;
  volume: number;
  etv: number;
  trafficCost: number | null;
  kd: number | null;
  cpc: number | null;
  intent: string;
  serpFeatures: string[];
  url: string;
  isFeaturedSnippet: boolean;
  isLost: boolean;
  isNew: boolean;
  trendPct: number | null;
  history: number[];
};

export type DomainPageRow = {
  url: string;
  etv: number;
  keywords: number;
  trafficCost: number | null;
  dist: PositionDist;
  movers: Movers;
};

export type DomainSubdomainRow = {
  subdomain: string;
  etv: number;
  keywords: number;
};

export type DomainCompetitorRow = {
  domain: string;
  intersections: number;
  commonTraffic: number;
  yourCommonTraffic: number;
  totalTraffic: number;
  totalKeywords: number;
  avgPosition: number;
  /** Filled in from a second bulk_ranks call — null until then. */
  authority: number | null;
};

export type DomainCompareRow = {
  domain: string;
  authority: number | null;
  organicTraffic: number;
  organicKeywords: number;
  paidTraffic: number;
  paidKeywords: number;
  backlinks: number | null;
  referringDomains: number | null;
};

export type DomainTableView = "organic" | "pages" | "subdomains" | "competitors";

export type DomainTableResult =
  | { view: "organic"; rows: DomainKeywordRow[]; total: number; offset: number }
  | { view: "pages"; rows: DomainPageRow[] }
  | { view: "subdomains"; rows: DomainSubdomainRow[] }
  | { view: "competitors"; rows: DomainCompetitorRow[] };

export type GapQuadrant = "shared" | "missing" | "weak" | "strong" | "untapped";

export type GapKeywordRow = {
  keyword: string;
  volume: number;
  kd: number | null;
  intent: string;
  cpc: number | null;
  trendPct: number | null;
  /** Your rank for the keyword, null when you don't rank at all. */
  you: number | null;
  youUrl: string;
  /** competitor domain → their rank (null when they lost it). */
  positions: Record<string, number | null>;
  urls: Record<string, string>;
};

export type GapFootprint = {
  domain: string;
  keywords: number;
  you: boolean;
};

export type KeywordGapResult = {
  quadrant: GapQuadrant;
  rows: GapKeywordRow[];
  competitors: string[];
  footprint: GapFootprint[];
};

/* ------------------------------------------------------------------ */
/* Raw DataForSEO Labs payloads                                        */
/* ------------------------------------------------------------------ */

export type RawOrganicMetrics = {
  etv?: number;
  count?: number;
  estimated_paid_traffic_cost?: number;
  pos_1?: number;
  pos_2_3?: number;
  pos_4_10?: number;
  pos_11_20?: number;
  pos_21_30?: number;
  pos_31_40?: number;
  pos_41_50?: number;
  pos_51_60?: number;
  pos_61_70?: number;
  pos_71_80?: number;
  pos_81_90?: number;
  pos_91_100?: number;
  is_new?: number;
  is_up?: number;
  is_down?: number;
  is_lost?: number;
};

export type RawMetrics = {
  organic?: RawOrganicMetrics;
  paid?: RawOrganicMetrics;
};

export type RawRankOverviewItem = {
  metrics?: RawMetrics;
};

export type RawHistoricalRankItem = {
  year?: number;
  month?: number;
  metrics?: RawMetrics;
};

export type RawMonthlySearch = { year: number; month: number; search_volume?: number };

export type RawKeywordInfo = {
  search_volume?: number;
  cpc?: number;
  monthly_searches?: RawMonthlySearch[] | Record<string, number>;
  search_volume_trend?: { monthly?: number };
};

export type RawKeywordData = {
  keyword?: string;
  keyword_info?: RawKeywordInfo;
  keyword_properties?: { keyword_difficulty?: number };
  search_intent_info?: { main_intent?: string };
};

export type RawSerpItem = {
  rank_group?: number;
  rank_absolute?: number;
  etv?: number;
  estimated_paid_traffic_cost?: number;
  url?: string;
  is_featured_snippet?: boolean;
  rank_changes?: {
    is_new?: boolean;
    is_up?: boolean;
    is_down?: boolean;
    previous_rank_absolute?: number;
  };
};

export type RawRankedKeywordItem = {
  keyword_data?: RawKeywordData;
  ranked_serp_element?: {
    serp_item?: RawSerpItem;
    serp_item_types?: string[];
    keyword_difficulty?: number;
    is_lost?: boolean;
  };
};

export type RawRelevantPageItem = {
  page_address?: string;
  metrics?: RawMetrics;
};

export type RawSubdomainItem = {
  subdomain?: string;
  metrics?: RawMetrics;
};

export type RawCompetitorItem = {
  domain?: string;
  intersections?: number;
  avg_position?: number;
  metrics?: RawMetrics;
  competitor_metrics?: RawMetrics;
  full_domain_metrics?: RawMetrics;
};

export type RawBulkTrafficItem = {
  target?: string;
  metrics?: RawMetrics;
};

export type RawIntersectionSerpElement = {
  rank_group?: number;
  rank_absolute?: number;
  url?: string;
};

export type RawDomainIntersectionItem = {
  keyword_data?: RawKeywordData;
  first_domain_serp_element?: RawIntersectionSerpElement;
  second_domain_serp_element?: RawIntersectionSerpElement;
};
