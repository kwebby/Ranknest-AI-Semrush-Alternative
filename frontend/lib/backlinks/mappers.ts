/**
 * DataForSEO Backlinks payloads → the rows and scores the Backlinks UI renders.
 *
 * The interesting parts are the derived numbers, which are ours, not DFS's:
 *   - health score / grade  — a weighted blend of spam, dofollow ratio, broken
 *     links, subnet diversity and editorial placement
 *   - authority buckets     — referring domains histogrammed by score (rank/10, rounded)
 *   - network risk          — how concentrated one subnet is on a single TLD/platform
 */

import type {
  AuthorityBucket,
  BacklinkAnchorRow,
  BacklinkCompetitorRow,
  BacklinkHealth,
  BacklinkHistoryPoint,
  BacklinkMode,
  BacklinkNetworkNode,
  BacklinkNewLostPoint,
  BacklinkOverview,
  BacklinkPageRow,
  BacklinkRadar,
  BacklinkRow,
  LabelCount,
  RawAnchorItem,
  RawBacklinkCompetitorItem,
  RawBacklinkItem,
  RawBacklinksSummary,
  RawCountMap,
  RawDomainPageItem,
  RawLinkAttributes,
  RawNewLostItem,
  RawReferringDomainItem,
  RawReferringNetworkItem,
  RawTimeseriesItem,
  ReferringDomainRow,
  ReferringNetworkRow,
} from "./types";

export const num = (v: unknown): number => (typeof v === "number" && isFinite(v) ? v : 0);
export const numOrNull = (v: unknown): number | null => (typeof v === "number" && isFinite(v) ? v : null);
export const str = (v: unknown): string => (typeof v === "string" ? v : "");

type BucketOpts = {
  /** Keep only the N biggest. */
  top?: number;
  /** Drop the "" and "unknown" keys DFS uses for unclassified links. */
  dropEmpty?: boolean;
  relabel?: (key: string) => string;
};

/** Turn a DFS { key: count } breakdown into a sorted, labelled list for charts. */
export function toBuckets(map: RawCountMap | undefined, opts: BucketOpts = {}): LabelCount[] {
  if (!map || typeof map !== "object") return [];
  const out = Object.entries(map)
    .filter(([key]) => !(opts.dropEmpty && (key === "" || key.toLowerCase() === "unknown")))
    .map(([key, value]) => ({ label: opts.relabel ? opts.relabel(key) : key, count: num(value) }))
    .filter((b) => b.count > 0)
    .sort((a, b) => b.count - a.count);
  return opts.top ? out.slice(0, opts.top) : out;
}

const LINK_TYPE_LABELS: Record<string, string> = {
  anchor: "Text",
  image: "Image",
  canonical: "Canonical",
  redirect: "Redirect",
  form: "Form",
};

/** "mass_media" → "Mass Media". */
export function titleCase(value: string): string {
  return value.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

const COUNTRY_NAMES: Record<string, string> = {
  WW: "Worldwide",
  US: "United States",
  GB: "United Kingdom",
  DE: "Germany",
  FR: "France",
  ES: "Spain",
  IT: "Italy",
  CA: "Canada",
  AU: "Australia",
  IN: "India",
  NL: "Netherlands",
  BR: "Brazil",
  RU: "Russia",
  IR: "Iran",
  ID: "Indonesia",
  JP: "Japan",
  CN: "China",
  PT: "Portugal",
  PL: "Poland",
  SE: "Sweden",
  TR: "Turkey",
  MX: "Mexico",
};

export const countryName = (code: string): string => COUNTRY_NAMES[code] ?? code;

export const topLabel = (map: RawCountMap | undefined): string => toBuckets(map, { dropEmpty: true })[0]?.label ?? "";

export const topLabels = (map: RawCountMap | undefined, n: number): string[] =>
  toBuckets(map, { dropEmpty: true, relabel: titleCase })
    .slice(0, n)
    .map((b) => b.label);

/**
 * Normalise whatever the user pasted. In "url" mode we keep the full URL (and add
 * a scheme when missing); otherwise we reduce to a bare host.
 */
export function normalizeTarget(input: string, mode: BacklinkMode): string {
  const value = input.trim();
  if (mode === "url") return /^https?:\/\//i.test(value) ? value : `https://${value}`;
  return value
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "")
    .replace(/^www\./i, "");
}

/**
 * DFS reports nofollow but not follow. referring_pages is the better denominator
 * than backlinks (it excludes duplicate links from one page), falling back to
 * backlinks when the endpoint omits it.
 */
function splitFollow(
  attributes: RawLinkAttributes | undefined,
  backlinksTotal: number,
  referringPages: number,
): { follow: number; nofollow: number } {
  const total = referringPages || backlinksTotal;
  const nofollow = num(attributes?.nofollow);
  return { follow: Math.max(0, total - nofollow), nofollow };
}

export function toBacklinkRow(item: RawBacklinkItem): BacklinkRow {
  return {
    domainFrom: str(item.domain_from),
    urlFrom: str(item.url_from),
    urlTo: str(item.url_to),
    anchor: str(item.anchor),
    itemType: str(item.item_type) || "anchor",
    dofollow: !!item.dofollow,
    rank: num(item.rank),
    domainFromRank: num(item.domain_from_rank),
    spamScore: numOrNull(item.backlink_spam_score),
    firstSeen: str(item.first_seen).slice(0, 10) || null,
    lastSeen: str(item.last_seen).slice(0, 10) || null,
    isNew: !!item.is_new,
    isLost: !!item.is_lost,
    isBroken: !!item.is_broken,
    urlToStatus: numOrNull(item.url_to_status_code),
    country: str(item.domain_from_country),
    platformTypes: (Array.isArray(item.domain_from_platform_type) ? item.domain_from_platform_type : []).map(String),
    textPre: str(item.text_pre),
    textPost: str(item.text_post),
    semanticLocation: str(item.semantic_location),
  };
}

export function toReferringDomainRow(item: RawReferringDomainItem): ReferringDomainRow {
  const nofollow = num(item.referring_links_attributes?.nofollow);
  const backlinksTotal = num(item.backlinks);
  return {
    domain: str(item.domain),
    rank: num(item.rank),
    backlinks: backlinksTotal,
    referringPages: num(item.referring_pages),
    spamScore: numOrNull(item.backlinks_spam_score),
    firstSeen: str(item.first_seen).slice(0, 10) || null,
    lostDate: str(item.lost_date).slice(0, 10) || null,
    dofollow: Math.max(0, backlinksTotal - nofollow),
    nofollow,
    brokenBacklinks: num(item.broken_backlinks),
    country: topLabel(item.referring_links_countries),
    platformTypes: topLabels(item.referring_links_platform_types, 2),
  };
}

export function toNetworkRow(item: RawReferringNetworkItem): ReferringNetworkRow {
  const referringDomains = num(item.referring_domains);
  const tlds = toBuckets(item.referring_links_tld);
  const countries = toBuckets(item.referring_links_countries, { dropEmpty: true });
  const platforms = toBuckets(item.referring_links_platform_types, { dropEmpty: true });

  // Size (40) + TLD concentration (30) + platform concentration (30). A big subnet
  // where nearly every link is one TLD on one platform is a link network.
  const tldTotal = tlds.reduce((sum, b) => sum + b.count, 0) || 1;
  const platformTotal = platforms.reduce((sum, b) => sum + b.count, 0) || 1;
  const risk = Math.round(
    Math.min(
      100,
      40 * Math.min(1, referringDomains / 50) +
        30 * (tlds.length ? tlds[0].count / tldTotal : 0) +
        30 * (platforms.length ? platforms[0].count / platformTotal : 0),
    ),
  );

  return {
    network: str(item.network_address),
    rank: num(item.rank),
    backlinks: num(item.backlinks),
    referringDomains,
    referringMainDomains: num(item.referring_main_domains),
    brokenBacklinks: num(item.broken_backlinks),
    topCountry: countries[0]?.label ?? "",
    topTld: tlds[0]?.label ?? "",
    topPlatform: platforms[0] ? titleCase(platforms[0].label) : "",
    risk,
  };
}

export function toPageRow(item: RawDomainPageItem): BacklinkPageRow {
  const summary = item.page_summary ?? {};
  const meta = item.meta ?? {};
  return {
    url: str(item.page) || str(item.url),
    referringDomains: num(summary.referring_domains),
    backlinks: num(summary.backlinks),
    rank: num(summary.rank),
    spamScore: numOrNull(summary.backlinks_spam_score),
    title: str(meta.title),
    wordsCount: numOrNull(meta.words_count),
  };
}

export function toAnchorRow(item: RawAnchorItem): BacklinkAnchorRow {
  const referringDomains = num(item.referring_domains);
  return {
    anchor: str(item.anchor),
    backlinks: num(item.backlinks),
    referringDomains,
    spamScore: numOrNull(item.backlinks_spam_score),
    dofollowDomains: Math.max(0, referringDomains - num(item.referring_domains_nofollow)),
  };
}

const AUTHORITY_RANGES = [
  "0 - 10",
  "11 - 20",
  "21 - 30",
  "31 - 40",
  "41 - 50",
  "51 - 60",
  "61 - 70",
  "71 - 80",
  "81 - 90",
  "91 - 100",
];

/**
 * Histogram a referring-domain sample by the 0–100 score shown everywhere else. DataForSEO's rank is
 * 0–1000 (the app never asks for its 0–100 scale), so the score is rank / 10, rounded the same way. It
 * used to group the rank itself, so almost every domain landed in 91–100. A score on a boundary (10,
 * 20, …) belongs to the LOWER bucket.
 */
function authorityBuckets(sample: RawReferringDomainItem[]): AuthorityBucket[] {
  const counts = new Array<number>(AUTHORITY_RANGES.length).fill(0);
  for (const item of sample) {
    const score = Math.max(0, Math.min(100, Math.round(num(item.rank) / 10)));
    counts[score ? Math.ceil(score / 10) - 1 : 0]++;
  }
  return AUTHORITY_RANGES.map((range, i) => ({ range, count: counts[i] })).reverse();
}

/** Share of links sitting inside real content rather than nav/footer/sidebar. */
function editorialPct(semanticLocations: RawCountMap | undefined): number {
  const buckets = toBuckets(semanticLocations);
  const total = buckets.reduce((sum, b) => sum + b.count, 0);
  if (!total) return 0;
  const editorial = buckets.filter((b) => /article|main|section/i.test(b.label)).reduce((sum, b) => sum + b.count, 0);
  return Math.round((editorial / total) * 100);
}

type HealthInput = {
  spamScore: number | null;
  dofollow: number;
  total: number;
  broken: number;
  backlinks: number;
  referringDomains: number;
  referringSubnets: number;
  editorialPct: number;
};

function healthScore(input: HealthInput): BacklinkHealth {
  const score = Math.max(
    0,
    Math.min(
      100,
      Math.round(
        // 40% clean, 20% dofollow ratio (+30 head start: nofollow isn't fatal),
        // 15% broken links (4x penalty), 15% subnet diversity, 10% editorial.
        0.4 * (100 - (input.spamScore ?? 0)) +
          0.2 * Math.min(100, (input.total ? (input.dofollow / input.total) * 100 : 50) + 30) +
          0.15 * Math.max(0, 100 - 4 * (input.backlinks ? (input.broken / input.backlinks) * 100 : 0)) +
          0.15 *
            (input.referringSubnets ? Math.min(1, input.referringDomains / (4 * input.referringSubnets)) : 0.5) *
            100 +
          0.1 * input.editorialPct,
      ),
    ),
  );
  const grade: BacklinkHealth["grade"] =
    score >= 80 ? "Excellent" : score >= 65 ? "Strong" : score >= 45 ? "Fair" : score >= 25 ? "Weak" : "Toxic";
  return { score, grade, editorialPct: input.editorialPct };
}

export type BacklinkOverviewInput = {
  target: string;
  mode: BacklinkMode;
  generatedAt: string;
  summary: RawBacklinksSummary;
  timeseries: RawTimeseriesItem[];
  newLost: RawNewLostItem[];
  newLostTotals: {
    newBacklinks: number;
    lostBacklinks: number;
    newReferringDomains: number;
    lostReferringDomains: number;
  };
  refDomainsSample: RawReferringDomainItem[];
  competitors: RawBacklinkCompetitorItem[];
  topPages: RawDomainPageItem[];
  anchors: RawAnchorItem[];
  demo?: boolean;
  note?: string;
};

export function toBacklinkOverview(input: BacklinkOverviewInput): BacklinkOverview {
  const s = input.summary;
  const backlinksTotal = num(s.backlinks);
  const { follow, nofollow } = splitFollow(s.referring_links_attributes, backlinksTotal, num(s.referring_pages));

  const history: BacklinkHistoryPoint[] = input.timeseries.map((p) => ({
    date: str(p.date).slice(0, 10),
    rank: num(p.rank),
    backlinks: num(p.backlinks),
    backlinksNofollow: num(p.backlinks_nofollow),
    referringDomains: num(p.referring_domains),
    referringMainDomains: num(p.referring_main_domains),
  }));

  const newLost: BacklinkNewLostPoint[] = input.newLost.map((p) => ({
    date: str(p.date).slice(0, 10),
    newBacklinks: num(p.new_backlinks),
    lostBacklinks: num(p.lost_backlinks),
    newReferringDomains: num(p.new_referring_domains),
    lostReferringDomains: num(p.lost_referring_domains),
  }));

  const strongest = Math.max(1, ...input.competitors.map((c) => num(c.intersections)));
  const competitors: BacklinkCompetitorRow[] = input.competitors
    .map((c) => ({
      domain: str(c.target),
      rank: num(c.rank),
      intersections: num(c.intersections),
      competition: num(c.intersections) / strongest,
      backlinks: numOrNull(c.backlinks),
      referringDomains: numOrNull(c.referring_domains),
      spamScore: numOrNull(c.spam_score),
    }))
    .filter((c) => c.domain && c.domain.toLowerCase() !== input.target.toLowerCase());

  const editorial = editorialPct(s.referring_links_semantic_locations);
  const health = healthScore({
    spamScore: numOrNull(s.backlinks_spam_score),
    dofollow: follow,
    total: follow + nofollow,
    broken: num(s.broken_backlinks),
    backlinks: backlinksTotal,
    referringDomains: num(s.referring_domains),
    referringSubnets: num(s.referring_subnets),
    editorialPct: editorial,
  });

  const spam = numOrNull(s.backlinks_spam_score) ?? 0;
  const subnets = num(s.referring_subnets);
  const refDomains = num(s.referring_domains);
  const radar: BacklinkRadar = {
    linkPower: Math.round(Math.min(100, num(s.rank) / 10)),
    trust: Math.round(Math.max(0, 100 - spam)),
    dofollow: follow + nofollow ? Math.round((follow / (follow + nofollow)) * 100) : 0,
    editorial,
    // 4 domains per subnet ≈ healthy; more than that reads as one host farm
    diversity: subnets ? Math.round(Math.min(100, (refDomains / (4 * subnets)) * 100)) : 0,
  };

  const networkNodes: BacklinkNetworkNode[] = [...input.refDomainsSample]
    .sort((a, b) => num(b.rank) - num(a.rank))
    .slice(0, 30)
    .map((d) => ({ domain: str(d.domain), rank: Math.round(num(d.rank) / 10), spam: num(d.backlinks_spam_score) }))
    .filter((n) => n.domain);

  const attributes = s.referring_links_attributes ?? {};

  return {
    target: input.target,
    mode: input.mode,
    generatedAt: input.generatedAt,
    demo: !!input.demo,
    note: input.note,
    rank: numOrNull(s.rank),
    spamScore: numOrNull(s.backlinks_spam_score),
    backlinks: backlinksTotal,
    referringDomains: refDomains,
    referringMainDomains: num(s.referring_main_domains),
    referringIps: num(s.referring_ips),
    referringSubnets: subnets,
    referringPages: num(s.referring_pages),
    brokenBacklinks: num(s.broken_backlinks),
    brokenPages: num(s.broken_pages),
    externalLinks: num(s.external_links_count),
    dofollow: follow,
    nofollow,
    firstSeen: str(s.first_seen).slice(0, 10) || null,
    info: {
      server: s.info?.server ?? null,
      ip: s.info?.ip_address ?? null,
      country: s.info?.country ?? null,
    },
    newBacklinks: input.newLostTotals.newBacklinks,
    lostBacklinks: input.newLostTotals.lostBacklinks,
    newReferringDomains: input.newLostTotals.newReferringDomains,
    lostReferringDomains: input.newLostTotals.lostReferringDomains,
    linkTypes: toBuckets(s.referring_links_types, { relabel: (k) => LINK_TYPE_LABELS[k] ?? k }),
    linkAttributes: [
      { label: "Follow", count: follow },
      { label: "Nofollow", count: num(attributes.nofollow) },
      { label: "Sponsored", count: num(attributes.sponsored) },
      { label: "UGC", count: num(attributes.ugc) },
    ].filter((a) => a.count > 0),
    tld: toBuckets(s.referring_links_tld, { top: 8 }),
    countries: toBuckets(s.referring_links_countries, { top: 8, dropEmpty: true, relabel: countryName }),
    platformTypes: toBuckets(s.referring_links_platform_types, { top: 8, dropEmpty: true, relabel: titleCase }),
    semanticLocations: toBuckets(s.referring_links_semantic_locations, { dropEmpty: true, relabel: titleCase }),
    history,
    newLost,
    authorityBuckets: authorityBuckets(input.refDomainsSample),
    competitors,
    topPages: input.topPages.map(toPageRow),
    topAnchors: input.anchors.filter((a) => str(a.anchor)).map(toAnchorRow),
    health,
    radar,
    networkNodes,
  };
}
