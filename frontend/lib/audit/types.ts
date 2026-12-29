/**
 * Shared shapes for the site audit pipeline: crawl → score → report → AI analysis.
 *
 * The crawler emits `PageSnapshot`s (raw facts, one per URL) and one `SiteSnapshot`
 * (domain-wide facts: robots.txt, llms.txt, entity signals). `buildAuditReport` turns
 * those into an `AuditReport`, which is the ONLY thing that crosses the wire to the UI
 * and the only thing persisted into history — so it must stay serialisable (no Maps,
 * no Dates, no functions).
 *
 * Server-only.
 */

export type Severity = "error" | "warning" | "notice";

/** Which score a rule feeds: classic SEO health, or GEO (AI answer-engine) readiness. */
export type RuleGroup = "seo" | "geo";

export type SeoCategory =
  | "crawlability"
  | "indexability"
  | "onpage"
  | "content"
  | "links"
  | "performance"
  | "https"
  | "markup"
  | "international";

export type GeoCategory =
  | "geo-access"
  | "geo-llms"
  | "geo-schema"
  | "geo-extract"
  | "geo-answer"
  | "geo-eeat"
  | "geo-entity";

export type IssueCategory = SeoCategory | GeoCategory;

/**
 * Where on the page a link sits. The crawl4ai path classifies all five; the built-in
 * fallback crawler can only say "content". `header`/`footer`/`sidebar` were missing here
 * even though extract.py already emitted them.
 */
export type LinkPosition = "content" | "navigation" | "header" | "footer" | "sidebar";

export interface PageLink {
  href: string;
  anchor: string;
  nofollow: boolean;
  position: LinkPosition;
}

export interface PageImage {
  src: string;
  alt: string | null;
}

export interface HreflangEntry {
  lang: string;
  href: string;
}

/** Everything the crawler extracts from a single URL. One rule input row. */
export interface PageSnapshot {
  url: string;
  finalUrl: string;
  statusCode: number;
  redirectChain: string[];
  contentType: string;
  contentEncoding: string | null;
  cacheControl: string | null;
  xRobotsTag: string | null;
  lastModified: string | null;
  hsts: boolean;
  https: boolean;
  mixedContent: boolean;
  title: string;
  metaDescription: string;
  metaRobots: string;
  canonical: string;
  hreflang: HreflangEntry[];
  lang: string;
  h1: string[];
  h2: string[];
  h3: string[];
  wordCount: number;
  textRatio: number;
  htmlSize: number;
  loadMs: number;
  /** Filled in later from Lighthouse, not from the crawl itself. */
  lcp: number | null;
  cls: number | null;
  images: PageImage[];
  internalLinks: PageLink[];
  externalLinks: PageLink[];
  jsonLd: unknown[];
  schemaTypes: string[];
  hasOpenGraph: boolean;
  hasTwitterCard: boolean;
  viewport: boolean;
  doctype: boolean;
  charset: string | null;
  /** Only a JS-rendering crawler (crawl4ai) can tell raw HTML from rendered DOM. */
  contentOnlyInJs: boolean;
  renderedTitleDiff: boolean;
  renderedH1Diff: boolean;
  renderedCanonicalDiff: boolean;
  hasSemanticMain: boolean;
  questionHeadings: number;
  hasSummaryBlock: boolean;
  hasTables: boolean;
  hasLists: boolean;
  statsCount: number;
  author: string | null;
  publishedDate: string | null;
  modifiedDate: string | null;
  crawlDepth: number;
  inSitemap: boolean;
  /** Custom JavaScript results, keyed by snippet id. Only set when snippets ran. */
  snippets?: Record<string, { ok: boolean; values?: (string | number)[]; error?: string }>;
}

export type AiBotKind = "search" | "user" | "training";

export interface AiBotStatus {
  bot: string;
  vendor: string;
  kind: AiBotKind;
  /** Blocking a critical bot removes the site from an AI answer surface entirely. */
  critical: boolean;
  allowed: boolean;
}

export interface LlmsTxtStatus {
  found: boolean;
  valid: boolean;
  fullFound: boolean;
}

/** Domain-wide facts gathered once per audit (robots.txt, llms.txt, entity signals). */
export interface SiteSnapshot {
  domain: string;
  robotsFound: boolean;
  aiBots: AiBotStatus[];
  llmsTxt: LlmsTxtStatus;
  hasAbout: boolean;
  hasContact: boolean;
  orgSchema: boolean;
  orgSameAs: boolean;
  multiLang: boolean;
}

export interface GscPageRow {
  url: string;
  clicks: number;
  impressions: number;
  position: number;
}

export interface CwvRow {
  url: string;
  performance: number | null;
  accessibility: number | null;
  bestPractices: number | null;
  seo: number | null;
  lcp: number | null;
  cls: number | null;
  tbt: number | null;
}

export interface LighthouseResult extends CwvRow {
  fcp: number | null;
}

export interface AiVisibilityMention {
  query: string;
  platform: string;
  position: number | null;
  url: string;
  volume: number;
}

export interface AiVisibilityResult {
  mentions: AiVisibilityMention[];
  total: number;
  totalVolume: number;
  /** What DataForSEO charged for the prompt list, when it said. Absent in reports saved before. */
  cost?: number | null;
}

/** The AI Visibility scopes (lib/audit/mentions). "promptList" is the list the tab always had. */
export type AiScopeId = "promptList" | "summary" | "fullSite" | "sections" | "exactPages" | "pagePrompts";

/**
 * How a scope went. "off": not picked. "skipped": picked but not run (`note` says why: not approved,
 * nothing to check, over the approved amount). "partial": some of its calls failed.
 */
export type AiScopeState = "ran" | "partial" | "failed" | "skipped" | "off";

export interface AiScopeRun {
  state: AiScopeState;
  /** Why it was skipped, or what to know about what it found. */
  note?: string;
  /** What failed, in a sentence. */
  error?: string;
  /** What DataForSEO charged for this scope's calls (its add-on calls included). */
  cost: number;
  calls: number;
  /** Calls that ended with no cost (timed out, cut off): the most they could have cost, at their ceilings. */
  unknownCost?: number;
  unknownCalls?: number;
}

/** "google" (AI Overviews) or "chat_gpt"; anything else DataForSEO adds stays as it came. */
export interface AiPlatformCount {
  platform: string;
  mentions: number;
  volume: number;
}

/** One page of the site that AI answers cite: Full site and Indexed pages merged, one row per page. */
export interface AiPageRow {
  url: string;
  /** Answers citing the page. */
  mentions: number;
  /** AI search volume of those answers' questions. */
  volume: number;
  platforms: AiPlatformCount[];
  /** Answers where ChatGPT read the page (the add-on); null when that wasn't checked. */
  read: number | null;
  /** ChatGPT read it and never cited it. */
  readNotCited: boolean;
  /** Which scopes found it. */
  from: ("fullSite" | "exactPages")[];
}

/** One folder of the site, with everything below it. */
export interface AiSectionRow {
  path: string;
  url: string;
  /** Crawled pages in the folder (0 for a folder the user added that the crawl didn't reach). */
  pages: number;
  mentions: number;
  volume: number;
  platforms: AiPlatformCount[];
  read: number | null;
}

/** One question whose AI answer cites a page. The answer is AI-written: untrusted text. */
export interface AiPagePrompt {
  question: string;
  platform: string;
  volume: number;
  /** The start of the answer, plain text. */
  answer: string;
  /** Where the page sits in the answer's sources (1 = first), when it does. */
  rank: number | null;
  sources: number;
}

export interface AiPagePrompts {
  url: string;
  /** Matching answers in the database (more than were asked for, sometimes). */
  total: number;
  prompts: AiPagePrompt[];
  error?: string;
}

/** What the AI Visibility scopes found, what they cost, and how each went. */
export interface AiScopesResult {
  market: { locationName: string; languageCode: string; chatGpt: boolean };
  /** The most the user approved (USD); 0 when nothing was approved. */
  approved: number;
  /** What DataForSEO charged, from each response's `tasks[0].cost`. */
  spent: number;
  /** Calls that ended with no cost reported (timed out, cut off): "cost unknown, up to $x", their ceilings added up. */
  unknownCost?: number;
  unknownCalls?: number;
  scopes: Partial<Record<AiScopeId, AiScopeRun>>;
  /** Site summary. */
  summary: { mentions: number; volume: number; platforms: AiPlatformCount[]; read: { mentions: number; volume: number } | null } | null;
  /** Full site and Indexed pages merged, most-cited first. */
  pages: AiPageRow[];
  /** Full site: rows from other sites in the answers, billed and left out. */
  fullSiteOther: number;
  /** Which list Indexed pages used: Search Console pages with impressions, or the crawl's indexable 200 pages. */
  exactList: "gsc" | "crawl" | null;
  /** How many pages that list had, before the user's cap. */
  exactListSize: number;
  sections: AiSectionRow[];
  /** Pages ChatGPT read but didn't cite; null when the add-on didn't run. */
  readNotCited: { url: string; read: number; volume: number }[] | null;
  prompts: AiPagePrompts[];
}

export interface AiVisibilitySummary extends AiVisibilityResult {
  available: boolean;
  /** Why it isn't available: switched off, no DataForSEO key, or a run nobody was there to approve. */
  reason?: "off" | "not_configured" | "held";
  /** What failed in the prompt list, in a sentence; null when it worked. */
  error?: string | null;
  /** The scopes. Absent in reports saved before they existed, and when the module didn't run. */
  scopes?: AiScopesResult;
}

/** "demo" = synthetic, "dfs" = plain-HTML BFS crawl, "full" = JS-rendered crawl4ai. */
export type CrawlTier = "demo" | "dfs" | "full";
/** "unknown" covers saved reports predating `crawl`, and any path that can't confirm how it crawled. */
export type CrawlSource = "demo" | "builtin" | "crawl4ai" | "unknown";

export interface CrawlMeta {
  jsRendered: boolean;
  durationMs: number;
  source: CrawlSource;
  /** What robots.txt kept out of the crawl. Absent when it kept out nothing. */
  robots?: LeftOut;
}

/** Addresses a crawl left out because of robots.txt. */
export interface LeftOut {
  skipped: number;
  /** The home page is one of them. */
  home: boolean;
  /** The site names this app, so it is obeyed whatever the audit's settings say. */
  named: boolean;
}

/** One triggered rule, aggregated across every page it applies to. */
export interface AuditHint {
  id: string;
  label: string;
  severity: Severity;
  category: IssueCategory;
  group: RuleGroup;
  why: string;
  how: string;
  count: number;
  /** % of applicable pages that failed — drives how hard the rule dents the score. */
  coverage: number;
  indexable: number;
  nonIndexable: number;
  siteLevel: boolean;
  sample: string[];
}

export type PageBucket = "healthy" | "broken" | "issues" | "redirects" | "blocked";

/** A crawled page as the UI table sees it: facts + derived scores, no raw HTML. */
export interface AuditPage {
  url: string;
  statusCode: number;
  bucket: PageBucket;
  depth: number;
  title: string;
  titleLen: number;
  metaDescription: string;
  h1Count: number;
  wordCount: number;
  indexable: boolean;
  canonical: string;
  inSitemap: boolean;
  linkScore: number;
  inbound: number;
  outbound: number;
  issues: number;
  /**
   * Every rule this page failed. `AuditHint.sample` is truncated for display, so this is
   * the only complete per-page record — bucketing and the Pages tab both read it.
   */
  issueIds: string[];
  loadMs: number;
  lcp: number | null;
  cls: number | null;
  schemaTypes: string[];
  contentOnlyInJs: boolean;
  geoScore: number;
  /** Custom JavaScript output for this page, keyed by snippet id. */
  snippets?: Record<string, { ok: boolean; values?: (string | number)[]; error?: string }>;
}

export interface AuditCategoryScore {
  key: SeoCategory;
  label: string;
  score: number;
  group: "seo";
  errors: number;
  warnings: number;
  notices: number;
}

export interface GeoCategoryScore {
  key: GeoCategory;
  label: string;
  score: number;
  weight: number;
  failed: number;
}

export interface LinkGraphNode {
  id: string;
  depth: number;
  score: number;
  bucket: PageBucket;
}

/** Index-based edge (`s`ource → `t`arget into `nodes`) — keeps the payload small. */
export interface LinkGraphEdge {
  s: number;
  t: number;
}

export interface LinkGraph {
  nodes: LinkGraphNode[];
  edges: LinkGraphEdge[];
}

export interface InternalLinkSummary {
  orphans: number;
  deadEnds: number;
  maxDepth: number;
  avgLinkScore: number;
  topPages: { url: string; linkScore: number; inbound: number }[];
  graph: LinkGraph;
}

/** One image seen during the crawl, with the pages that reference it. */
export interface ImageRow {
  src: string;
  alt: string | null;
  missingAlt: boolean;
  /** How many crawled pages embed this image. */
  uses: number;
  /** A page it appears on, so the row is clickable. */
  firstSeenOn: string;
}

export interface ImagesSummary {
  total: number;
  missingAlt: number;
  emptyAlt: number;
  rows: ImageRow[];
}

/** Anchor text aggregated across the crawl — the "how do we describe this page" view. */
export interface AnchorRow {
  anchor: string;
  target: string;
  count: number;
  nofollow: number;
  positions: Partial<Record<LinkPosition, number>>;
}

export interface AnchorSummary {
  totalLinks: number;
  emptyAnchors: number;
  genericAnchors: number;
  byPosition: Partial<Record<LinkPosition, number>>;
  rows: AnchorRow[];
}

/** Per-page security headers — all read from response headers we already capture. */
export interface SecurityRow {
  url: string;
  https: boolean;
  hsts: boolean;
  mixedContent: boolean;
}

export interface SecuritySummary {
  httpsPages: number;
  noHsts: number;
  mixedContent: number;
  rows: SecurityRow[];
}

/** Crawl ∩ sitemap: the four states a URL can be in. */
export interface SitemapSummary {
  inBoth: number;
  crawledNotInSitemap: number;
  inSitemapNotCrawled: number;
  nonIndexableInSitemap: number;
  rows: { url: string; inSitemap: boolean; inCrawl: boolean; indexable: boolean }[];
}

export interface JsDiffPage {
  url: string;
  titleDiff: boolean;
  h1Diff: boolean;
  canonicalDiff: boolean;
  contentOnlyInJs: boolean;
}

export interface JsDiffSummary {
  affected: number;
  pages: JsDiffPage[];
}

export type GscCoverageBucket = "both" | "high-imp-zero-click" | "zero-impression" | "orphan-gsc";

export interface GscCoverageRow {
  url: string;
  inCrawl: boolean;
  inGsc: boolean;
  clicks: number;
  impressions: number;
  position: number | null;
  bucket: GscCoverageBucket;
}

export interface GscCoverageBuckets {
  both: number;
  /** Reserved: crawl-side orphans are reported via internalLinks.orphans instead. */
  orphanCrawl: number;
  orphanGsc: number;
  zeroImpression: number;
  highImpZeroClick: number;
}

export interface GscCoverage {
  connected: boolean;
  buckets: GscCoverageBuckets;
  rows: GscCoverageRow[];
}

export type AuditGrade = "Excellent" | "Good" | "Fair" | "Poor" | "Critical";

export interface AuditReport {
  target: string;
  siteUrl: string | null;
  generatedAt: string;
  demo: boolean;
  tier: CrawlTier;
  pagesCrawled: number;
  buckets: Record<PageBucket, number>;
  /** Null, like geoScore and grade, when no page could be read (./outcome). */
  siteHealth: number | null;
  geoScore: number | null;
  grade: AuditGrade | null;
  counts: { errors: number; warnings: number; notices: number };
  categories: AuditCategoryScore[];
  geoCategories: GeoCategoryScore[];
  hints: AuditHint[];
  pages: AuditPage[];
  internalLinks: InternalLinkSummary;
  jsDiff: JsDiffSummary;
  gscCoverage: GscCoverage;
  aiBots: AiBotStatus[];
  llmsTxt: LlmsTxtStatus;
  aiVisibility: AiVisibilitySummary;
  cwv: CwvRow[];
  crawl: CrawlMeta;
  /** Sections derived from crawl data that was already collected but never surfaced. */
  /** Which custom snippets ran, and how they fared across the crawl. */
  /** `columns`: the snippet's own column labels for multi-value results (AI-written snippets declare them). */
  snippetRuns: { id: string; name: string; ok: number; failed: number; sampleError: string | null; columns?: string[] }[];
  images: ImagesSummary;
  anchors: AnchorSummary;
  security: SecuritySummary;
  sitemap: SitemapSummary;
}

export interface AuditInput {
  target: string;
  /** GSC property (`sc-domain:x` or a URL) — unlocks sitemaps + Search Analytics. */
  siteUrl: string | null;
  /** @deprecated prefer `config.crawl.maxPages`; kept so older callers keep working. */
  maxPages?: number;
  /** Which checks run and how the crawl behaves. Missing fields take defaults. */
  config?: import("./config").AuditConfigPatch;
  /**
   * The user chose this target themselves — typed it on the Site Audit page, or it is AI chat's
   * own property — so when it runs on their own machine or network (a dev box) that one host is
   * crawled anyway. Absent, only public addresses are fetched (lib/http/publicUrl).
   */
  trustTarget?: boolean;
  /**
   * The AI Visibility total the user approved on the Site Audits page (USD). The paid scopes run only
   * when it matches the plan the server prices from `config` (lib/audit/mentions/plan), and never past
   * it. Absent (AI chat, schedules): only the prompt list runs, as it always did.
   */
  aiApproved?: number;
}

export interface AuditProgress {
  phase: string;
  done: number;
  total: number;
}

export interface AuditJob {
  id: string;
  status: "running" | "done" | "error";
  phase: string;
  done: number;
  total: number;
  target: string;
  /**
   * `normalizeDomain(target || siteUrl)`. `target` is whatever the request sent (it can be an
   * `sc-domain:` property), so this is the key a reopened page reattaches by and a second run of
   * the same site is deduplicated on.
   */
  domain: string;
  /** The Brain the finished run is filed under ("" = General). Part of the dedupe key. */
  scope: string;
  siteUrl: string | null;
  startedAt: number;
  /** The last progress tick. A running job silent for long is treated as stuck (see jobs.ts). */
  updatedAt: number;
  finishedAt?: number;
  report?: AuditReport;
  /** A short code the page turns into a sentence ("audit_failed"), never raw exception text. */
  error?: string;
  /** The raw failure message, kept server-side for logs. Never sent to the page. */
  detail?: string;
}

export interface AuditPriority {
  title: string;
  impact: "high" | "medium" | "low";
  detail: string;
}

export interface AuditAnalysis {
  target: string;
  seoVerdict: string;
  geoVerdict: string;
  priorities: AuditPriority[];
  geoActions: string[];
  /** "heuristic" when no AI model is configured, else "<provider>:<model>". */
  model: string;
  note?: string;
}
