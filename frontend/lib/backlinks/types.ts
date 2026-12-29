/**
 * Shapes for the Backlinks tool: raw DataForSEO Backlinks API payloads (Raw*) and
 * the normalised rows the UI renders.
 */

/** How the target is interpreted upstream: a whole domain, one subdomain, or one URL. */
export type BacklinkMode = "domain" | "subdomain" | "url";

export type BacklinkTableView = "backlinks" | "referring-domains" | "networks" | "anchors" | "pages";

export type BacklinkGapLevel = "domain" | "page";

export type LabelCount = { label: string; count: number };

export type BacklinkHistoryPoint = {
  date: string;
  rank: number;
  backlinks: number;
  backlinksNofollow: number;
  referringDomains: number;
  referringMainDomains: number;
};

export type BacklinkNewLostPoint = {
  date: string;
  newBacklinks: number;
  lostBacklinks: number;
  newReferringDomains: number;
  lostReferringDomains: number;
};

export type AuthorityBucket = { range: string; count: number };

export type BacklinkCompetitorRow = {
  domain: string;
  rank: number;
  intersections: number;
  /** intersections normalised against the strongest competitor (0…1). */
  competition: number;
  backlinks: number | null;
  referringDomains: number | null;
  spamScore: number | null;
};

export type BacklinkPageRow = {
  url: string;
  referringDomains: number;
  backlinks: number;
  rank: number;
  spamScore: number | null;
  title: string;
  wordsCount: number | null;
};

export type BacklinkAnchorRow = {
  anchor: string;
  backlinks: number;
  referringDomains: number;
  spamScore: number | null;
  dofollowDomains: number;
};

export type BacklinkHealth = {
  score: number;
  grade: "Excellent" | "Strong" | "Fair" | "Weak" | "Toxic";
  editorialPct: number;
};

export type BacklinkRadar = {
  linkPower: number;
  trust: number;
  dofollow: number;
  editorial: number;
  diversity: number;
};

export type BacklinkNetworkNode = {
  domain: string;
  /** 0–100 authority (DFS rank / 10). */
  rank: number;
  spam: number;
};

export type BacklinkOverview = {
  target: string;
  mode: BacklinkMode;
  generatedAt: string;
  demo: boolean;
  note?: string;
  rank: number | null;
  spamScore: number | null;
  backlinks: number;
  referringDomains: number;
  referringMainDomains: number;
  referringIps: number;
  referringSubnets: number;
  referringPages: number;
  brokenBacklinks: number;
  brokenPages: number;
  externalLinks: number;
  dofollow: number;
  nofollow: number;
  firstSeen: string | null;
  info: { server: string | null; ip: string | null; country: string | null };
  newBacklinks: number;
  lostBacklinks: number;
  newReferringDomains: number;
  lostReferringDomains: number;
  linkTypes: LabelCount[];
  linkAttributes: LabelCount[];
  tld: LabelCount[];
  countries: LabelCount[];
  platformTypes: LabelCount[];
  semanticLocations: LabelCount[];
  history: BacklinkHistoryPoint[];
  newLost: BacklinkNewLostPoint[];
  authorityBuckets: AuthorityBucket[];
  competitors: BacklinkCompetitorRow[];
  topPages: BacklinkPageRow[];
  topAnchors: BacklinkAnchorRow[];
  health: BacklinkHealth;
  radar: BacklinkRadar;
  networkNodes: BacklinkNetworkNode[];
};

export type BacklinkRow = {
  domainFrom: string;
  urlFrom: string;
  urlTo: string;
  anchor: string;
  itemType: string;
  dofollow: boolean;
  rank: number;
  domainFromRank: number;
  spamScore: number | null;
  firstSeen: string | null;
  lastSeen: string | null;
  isNew: boolean;
  isLost: boolean;
  isBroken: boolean;
  urlToStatus: number | null;
  country: string;
  platformTypes: string[];
  textPre: string;
  textPost: string;
  semanticLocation: string;
};

export type ReferringDomainRow = {
  domain: string;
  rank: number;
  backlinks: number;
  referringPages: number;
  spamScore: number | null;
  firstSeen: string | null;
  lostDate: string | null;
  dofollow: number;
  nofollow: number;
  brokenBacklinks: number;
  country: string;
  platformTypes: string[];
};

export type ReferringNetworkRow = {
  network: string;
  rank: number;
  backlinks: number;
  referringDomains: number;
  referringMainDomains: number;
  brokenBacklinks: number;
  topCountry: string;
  topTld: string;
  topPlatform: string;
  /** 0–100 heuristic: concentration of one TLD/platform on a small subnet. */
  risk: number;
};

export type AnchorTableRow = BacklinkAnchorRow & {
  /** This anchor holds >15% of dofollow domains and isn't branded/navigational. */
  overOptimized: boolean;
  /** Many links from very few domains — a footprint, not editorial coverage. */
  spammy: boolean;
};

export type DomainPageTableRow = BacklinkPageRow & {
  internalLinks: number | null;
  externalLinks: number | null;
};

export type BacklinkTableResult =
  | { view: "backlinks"; rows: BacklinkRow[]; total: number }
  | { view: "referring-domains"; rows: ReferringDomainRow[] }
  | { view: "networks"; rows: ReferringNetworkRow[] }
  | { view: "anchors"; rows: AnchorTableRow[] }
  | { view: "pages"; rows: DomainPageTableRow[] };

export type GapDomainRow = {
  domain: string;
  rank: number;
  backlinks: number;
  spamScore: number | null;
  firstSeen: string | null;
  dofollow: number;
  country: string;
  platformTypes: string[];
  /** Which of the competitors this prospect already links to. */
  linksTo: string[];
};

export type GapPageRow = {
  url: string;
  domain: string;
  anchor: string;
  itemType: string;
  dofollow: boolean;
  domainRank: number;
  pageRank: number;
  spamScore: number | null;
  firstSeen: string | null;
  linksTo: string[];
};

export type BacklinkGapResult = {
  level: BacklinkGapLevel;
  rows: GapDomainRow[];
  pageRows: GapPageRow[];
  competitors: string[];
};

/* ------------------------------------------------------------------ */
/* Raw DataForSEO Backlinks payloads                                   */
/* ------------------------------------------------------------------ */

/** DFS returns these breakdowns as { key: count } maps. */
export type RawCountMap = Record<string, number>;

export type RawLinkAttributes = {
  nofollow?: number;
  sponsored?: number;
  ugc?: number;
};

export type RawBacklinksSummary = {
  rank?: number;
  backlinks?: number;
  backlinks_spam_score?: number;
  referring_domains?: number;
  referring_main_domains?: number;
  referring_ips?: number;
  referring_subnets?: number;
  referring_pages?: number;
  broken_backlinks?: number;
  broken_pages?: number;
  external_links_count?: number;
  first_seen?: string;
  info?: { server?: string | null; ip_address?: string | null; country?: string | null };
  referring_links_types?: RawCountMap;
  referring_links_attributes?: RawLinkAttributes;
  referring_links_tld?: RawCountMap;
  referring_links_countries?: RawCountMap;
  referring_links_platform_types?: RawCountMap;
  referring_links_semantic_locations?: RawCountMap;
};

export type RawTimeseriesItem = {
  date?: string;
  rank?: number;
  backlinks?: number;
  backlinks_nofollow?: number;
  referring_domains?: number;
  referring_main_domains?: number;
};

export type RawNewLostItem = {
  date?: string;
  new_backlinks?: number;
  lost_backlinks?: number;
  new_referring_domains?: number;
  lost_referring_domains?: number;
};

export type RawBulkItem = {
  target?: string;
  rank?: number;
  spam_score?: number;
  backlinks?: number;
  referring_domains?: number;
  new_backlinks?: number;
  lost_backlinks?: number;
  new_referring_domains?: number;
  lost_referring_domains?: number;
};

export type RawBacklinkItem = {
  domain_from?: string;
  url_from?: string;
  url_to?: string;
  anchor?: string;
  item_type?: string;
  dofollow?: boolean;
  rank?: number;
  domain_from_rank?: number;
  page_from_rank?: number;
  backlink_spam_score?: number;
  first_seen?: string;
  last_seen?: string;
  is_new?: boolean;
  is_lost?: boolean;
  is_broken?: boolean;
  url_to_status_code?: number;
  domain_from_country?: string;
  domain_from_platform_type?: string[];
  text_pre?: string;
  text_post?: string;
  semantic_location?: string;
};

export type RawReferringDomainItem = {
  domain?: string;
  target?: string;
  rank?: number;
  backlinks?: number;
  referring_pages?: number;
  backlinks_spam_score?: number;
  first_seen?: string;
  lost_date?: string;
  broken_backlinks?: number;
  referring_links_attributes?: RawLinkAttributes;
  referring_links_countries?: RawCountMap;
  referring_links_platform_types?: RawCountMap;
};

export type RawReferringNetworkItem = {
  network_address?: string;
  rank?: number;
  backlinks?: number;
  referring_domains?: number;
  referring_main_domains?: number;
  broken_backlinks?: number;
  referring_links_tld?: RawCountMap;
  referring_links_countries?: RawCountMap;
  referring_links_platform_types?: RawCountMap;
};

export type RawAnchorItem = {
  anchor?: string;
  backlinks?: number;
  referring_domains?: number;
  referring_domains_nofollow?: number;
  backlinks_spam_score?: number;
};

export type RawDomainPageItem = {
  page?: string;
  url?: string;
  page_summary?: {
    referring_domains?: number;
    backlinks?: number;
    rank?: number;
    backlinks_spam_score?: number;
  };
  meta?: {
    title?: string;
    words_count?: number;
    internal_links_count?: number;
    external_links_count?: number;
  };
};

export type RawBacklinkCompetitorItem = {
  target?: string;
  rank?: number;
  intersections?: number;
  backlinks?: number;
  referring_domains?: number;
  spam_score?: number;
};

export type RawDomainIntersectionItem = {
  domain_intersection?: Record<string, RawReferringDomainItem | undefined>;
};

export type RawPageIntersectionItem = {
  url_from?: string;
  page_intersection?: Record<string, RawBacklinkItem[] | undefined>;
};
