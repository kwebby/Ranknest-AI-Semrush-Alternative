/**
 * The audit rule engine and scorer: crawl facts in, `AuditReport` out.
 *
 * Two independent scores come out of one rule pass:
 *   • Site Health — classic technical SEO, penalty-based (100 minus weighted damage).
 *   • GEO Score   — AI answer-engine readiness, a weighted average of per-category
 *                   scores, because "can ChatGPT even fetch you" (weight 25) must
 *                   dominate "no llms-full.txt" (weight 8).
 *
 * A rule dents the score in proportion to its COVERAGE (share of applicable pages
 * that fail), never its raw count — otherwise a 2,000-page site would always score 0.
 * Site-level rules count as full coverage.
 *
 * Pure and synchronous: no network, no DB, no node: imports — deliberately isomorphic,
 * because the Audit screen imports it client-side to render the demo report.
 */

import type {
  AiVisibilitySummary,
  AuditCategoryScore,
  AuditGrade,
  AuditHint,
  AuditPage,
  AuditReport,
  CrawlMeta,
  CrawlTier,
  CwvRow,
  GeoCategory,
  GeoCategoryScore,
  GscCoverage,
  GscCoverageBuckets,
  GscCoverageRow,
  GscPageRow,
  IssueCategory,
  LinkGraph,
  LinkGraphEdge,
  PageBucket,
  PageSnapshot,
  RuleGroup,
  SeoCategory,
  Severity,
  SiteSnapshot,
  AnchorRow,
  AnchorSummary,
  ImagesSummary,
  ImageRow,
  LinkPosition,
  SecuritySummary,
  SitemapSummary,
} from "./types";
import { DEFAULT_AUDIT_CONFIG, type AuditConfig } from "./config";
import { readNothing, withoutScore } from "./outcome";

/** Everything a rule may look at: the page itself plus site-wide derived indexes. */
export interface RuleContext {
  pages: PageSnapshot[];
  site: SiteSnapshot;
  /** normalised URL → status code, so link/canonical rules can resolve targets. */
  statusByUrl: Map<string, number>;
  titleCounts: Map<string, number>;
  descCounts: Map<string, number>;
  contentCounts: Map<string, number>;
  inbound: Map<string, number>;
  outbound: Map<string, number>;
  linkScore: Map<string, number>;
  multiLang: boolean;
}

interface Rule {
  id: string;
  label: string;
  severity: Severity;
  category: IssueCategory;
  group: RuleGroup;
  why: string;
  how: string;
  /** Which pages the rule is even meaningful for. Defaults to any HTML 2xx page. */
  applies?: (page: PageSnapshot, ctx: RuleContext) => boolean;
  test?: (page: PageSnapshot, ctx: RuleContext) => boolean;
  /** Evaluated once for the whole site instead of per page. */
  siteTest?: (ctx: RuleContext) => boolean;
}

const isQuestion = (heading: string): boolean =>
  /^(how|what|why|which|who|when|where|can|does|is|are|should|will)\b/i.test(heading.trim());

const RULES: Rule[] = [
  {
    id: "5xx",
    label: "Pages return 5XX",
    severity: "error",
    category: "crawlability",
    group: "seo",
    why: "Server errors stop both users and search engines from accessing the page, and repeated 5XXs waste crawl budget.",
    how: "Investigate server logs for the failing routes and fix the application or infrastructure error returning 5XX.",
    applies: () => true,
    test: (page) => page.statusCode >= 500,
  },
  {
    id: "4xx",
    label: "Pages return 4XX",
    severity: "error",
    category: "crawlability",
    group: "seo",
    why: "4XX pages are dead ends — they can't rank and any internal links or backlinks pointing to them leak equity.",
    how: "Restore the page or 301-redirect it to the most relevant live URL, then fix the links pointing at it.",
    applies: () => true,
    test: (page) => page.statusCode >= 400 && page.statusCode < 500,
  },
  {
    id: "redirect-chain",
    label: "Redirect chains",
    severity: "warning",
    category: "crawlability",
    group: "seo",
    why: "Each hop in a redirect chain dilutes link equity and slows the crawler before it reaches real content.",
    how: "Point the first URL directly at the final destination so every redirect is a single hop.",
    applies: () => true,
    // redirectChain is [origin, ...destinations], so a single 301 is length 2 and fine.
    // More than one hop — length 3+ — is the actual finding.
    test: (page) => page.redirectChain.length > 2,
  },
  {
    id: "redirect-loop",
    label: "Redirect loops",
    severity: "error",
    category: "crawlability",
    group: "seo",
    why: "A redirect loop never resolves, so the page can never be crawled or indexed.",
    how: "Break the cycle — make the URL resolve to a single final 200 destination.",
    applies: () => true,
    // A repeated hop in the chain means we came back to a URL we already visited.
    test: (page) => {
      const unique = new Set(page.redirectChain.map(normalizeUrl));
      return page.redirectChain.length > 0 && unique.size < page.redirectChain.length;
    },
  },
  {
    id: "meta-refresh",
    label: "Meta-refresh redirect",
    severity: "warning",
    category: "crawlability",
    group: "seo",
    why: "Meta-refresh redirects are slow and not reliably followed or equity-passing like a server 301.",
    how: "Replace the meta-refresh with a server-side 301 redirect.",
    test: (page) =>
      /refresh/.test(page.metaRobots) || page.redirectChain.some((hop) => /meta-refresh/i.test(hop)),
  },
  {
    id: "deep-crawl-depth",
    label: "Pages more than 3 clicks deep",
    severity: "notice",
    category: "crawlability",
    group: "seo",
    why: "Pages buried deep in the architecture are crawled less often and seen as less important.",
    how: "Add internal links from higher-authority pages so key content sits within 3 clicks of the homepage.",
    test: (page) => page.crawlDepth > 3,
  },
  {
    id: "noindex",
    label: "Pages blocked by noindex",
    severity: "notice",
    category: "indexability",
    group: "seo",
    why: "A noindex directive removes the page from search results — intentional for some pages, a silent killer for others.",
    how: "Confirm the noindex is intended; remove it from any page that should rank.",
    applies: (page) => isHtmlPage(page),
    test: (page) => /noindex/.test(`${page.metaRobots} ${page.xRobotsTag ?? ""}`.toLowerCase()),
  },
  {
    id: "canonical-missing",
    label: "Missing canonical tag",
    severity: "notice",
    category: "indexability",
    group: "seo",
    why: "Without a canonical, search engines guess which URL to index, risking duplicate-URL dilution.",
    how: 'Add a self-referencing <link rel="canonical"> to each indexable page.',
    applies: (page) => isIndexable(page),
    test: (page) => !page.canonical.trim(),
  },
  {
    id: "canonical-broken",
    label: "Canonical points to non-200",
    severity: "error",
    category: "indexability",
    group: "seo",
    why: "A canonical pointing at a redirect or error tells Google to consolidate signals into a dead URL.",
    how: "Update the canonical to reference a live, indexable 200 URL.",
    applies: (page) => isHtmlPage(page) && !!page.canonical.trim(),
    test: (page, ctx) => {
      const status = ctx.statusByUrl.get(normalizeUrl(page.canonical));
      return status != null && status >= 300;
    },
  },
  {
    id: "title-missing",
    label: "Missing title tag",
    severity: "error",
    category: "onpage",
    group: "seo",
    why: "The title is the single strongest on-page ranking and click-through signal; a missing one is a major miss.",
    how: "Write a unique, descriptive 30–60 character title for every indexable page.",
    applies: (page) => isIndexable(page),
    test: (page) => !page.title.trim(),
  },
  {
    id: "title-duplicate",
    label: "Duplicate title tags",
    severity: "error",
    category: "onpage",
    group: "seo",
    why: "Duplicate titles make pages compete with each other and look like near-duplicates to search engines.",
    how: "Give each page a distinct title that reflects its specific content.",
    applies: (page) => isIndexable(page) && !!page.title.trim(),
    test: (page, ctx) => (ctx.titleCounts.get(page.title.trim().toLowerCase()) ?? 0) > 1,
  },
  {
    id: "title-long",
    label: "Title too long (>60 chars)",
    severity: "warning",
    category: "onpage",
    group: "seo",
    why: "Titles over ~60 characters get truncated in the SERP, hiding the message and hurting CTR.",
    how: "Trim the title to keep the key terms within ~60 characters.",
    applies: (page) => isIndexable(page) && !!page.title.trim(),
    test: (page) => page.title.length > 60,
  },
  {
    id: "title-short",
    label: "Title too short (<15 chars)",
    severity: "warning",
    category: "onpage",
    group: "seo",
    why: "Very short titles waste valuable SERP real estate and rarely describe the page well.",
    how: "Expand the title with relevant, descriptive keywords.",
    applies: (page) => isIndexable(page) && !!page.title.trim(),
    test: (page) => page.title.length < 15,
  },
  {
    id: "desc-missing",
    label: "Missing meta description",
    severity: "warning",
    category: "onpage",
    group: "seo",
    why: "Without a meta description Google writes its own snippet, which is often off-message and lowers CTR.",
    how: "Add a compelling 120–160 character meta description summarizing the page.",
    applies: (page) => isIndexable(page),
    test: (page) => !page.metaDescription.trim(),
  },
  {
    id: "desc-duplicate",
    label: "Duplicate meta descriptions",
    severity: "warning",
    category: "onpage",
    group: "seo",
    why: "Reused descriptions signal templated, thin pages and waste a per-page messaging opportunity.",
    how: "Write a unique meta description per page.",
    applies: (page) => isIndexable(page) && !!page.metaDescription.trim(),
    test: (page, ctx) => (ctx.descCounts.get(page.metaDescription.trim().toLowerCase()) ?? 0) > 1,
  },
  {
    id: "h1-missing",
    label: "Missing H1",
    severity: "warning",
    category: "onpage",
    group: "seo",
    why: "The H1 is a primary topical signal and structures the page for users and assistive tech.",
    how: "Add a single, descriptive H1 to each page.",
    applies: (page) => isIndexable(page),
    test: (page) => page.h1.length === 0,
  },
  {
    id: "h1-multiple",
    label: "Multiple H1 tags",
    severity: "notice",
    category: "onpage",
    group: "seo",
    why: "Multiple H1s blur the page's main topic and weaken the heading hierarchy.",
    how: "Keep one H1 and demote the rest to H2/H3.",
    applies: (page) => isIndexable(page),
    test: (page) => page.h1.length > 1,
  },
  {
    id: "title-eq-h1",
    label: "Title same as H1",
    severity: "notice",
    category: "onpage",
    group: "seo",
    why: "Identical title and H1 is a missed chance to target complementary phrasing and intents.",
    how: "Vary the title and H1 so each captures slightly different query angles.",
    applies: (page) => isIndexable(page) && !!page.title.trim() && page.h1.length === 1,
    test: (page) => page.title.trim().toLowerCase() === page.h1[0].trim().toLowerCase(),
  },
  {
    id: "thin-content",
    label: "Low word count (<200)",
    severity: "warning",
    category: "content",
    group: "seo",
    why: "Thin pages rarely satisfy intent and can drag down overall site quality signals.",
    how: "Expand the content to comprehensively answer the query, or consolidate it into a stronger page.",
    applies: (page) => isIndexable(page),
    test: (page) => page.wordCount > 0 && page.wordCount < 200,
  },
  {
    id: "duplicate-content",
    label: "Duplicate / near-duplicate content",
    severity: "error",
    category: "content",
    group: "seo",
    why: "Duplicate bodies split ranking signals and force Google to pick one URL, often not the one you want.",
    how: "Differentiate the content, consolidate the pages, or canonicalize duplicates to the primary version.",
    applies: (page) => isIndexable(page),
    test: (page, ctx) => (ctx.contentCounts.get(contentKey(page)) ?? 0) > 1,
  },
  {
    id: "low-text-ratio",
    label: "Low text-to-HTML ratio",
    severity: "notice",
    category: "content",
    group: "seo",
    why: "A very low text ratio suggests heavy markup with little real content for crawlers to index.",
    how: "Reduce bloated markup/inline scripts and increase substantive on-page text.",
    applies: (page) => isIndexable(page),
    test: (page) => page.textRatio > 0 && page.textRatio < 0.1,
  },
  {
    id: "broken-internal-link",
    label: "Pages link to broken URLs",
    severity: "error",
    category: "links",
    group: "seo",
    why: "Linking to 4XX/5XX URLs frustrates users and wastes crawl budget and internal link equity.",
    how: "Update or remove internal links that point to broken destinations.",
    applies: (page) => isHtmlPage(page),
    test: (page, ctx) =>
      page.internalLinks.some((link) => {
        const status = ctx.statusByUrl.get(normalizeUrl(link.href));
        return status != null && status >= 400;
      }),
  },
  {
    id: "orphan-page",
    label: "Orphan pages (no internal links in)",
    severity: "notice",
    category: "links",
    group: "seo",
    why: "Pages with no internal links in are hard to discover and receive almost no link equity.",
    how: "Add contextual internal links from relevant hub pages to surface these URLs.",
    applies: (page) => isHtmlPage(page) && page.crawlDepth > 0,
    test: (page, ctx) => (ctx.inbound.get(normalizeUrl(page.url)) ?? 0) === 0,
  },
  {
    id: "internal-nofollow",
    label: "Internal links use nofollow",
    severity: "notice",
    category: "links",
    group: "seo",
    why: "Nofollowing internal links blocks equity flow within your own site for no benefit.",
    how: "Remove rel=nofollow from internal links you want crawled and counted.",
    applies: (page) => isHtmlPage(page),
    test: (page) => page.internalLinks.some((link) => link.nofollow),
  },
  {
    id: "too-many-links",
    label: "Too many on-page links (>300)",
    severity: "notice",
    category: "links",
    group: "seo",
    why: "A flood of links dilutes the equity passed by each and can read as low-quality to search engines.",
    how: "Prune to the most useful links and rely on clear, prioritized navigation.",
    applies: (page) => isHtmlPage(page),
    test: (page) => page.internalLinks.length + page.externalLinks.length > 300,
  },
  {
    id: "slow-load",
    label: "Slow HTML load (>1.5s)",
    severity: "warning",
    category: "performance",
    group: "seo",
    why: "Slow responses hurt user experience, conversions, and crawl efficiency.",
    how: "Optimize server response time, enable caching/compression, and reduce payload.",
    applies: (page) => isHtmlPage(page),
    test: (page) => page.loadMs > 1500,
  },
  {
    id: "large-html",
    label: "Large HTML size (>2MB)",
    severity: "warning",
    category: "performance",
    group: "seo",
    why: "Oversized HTML slows rendering and can exceed what crawlers fully process.",
    how: "Trim inline scripts/styles and paginate or lazy-load heavy content.",
    applies: (page) => isHtmlPage(page),
    test: (page) => page.htmlSize > 2_000_000,
  },
  {
    id: "uncompressed",
    label: "Uncompressed pages",
    severity: "warning",
    category: "performance",
    group: "seo",
    why: "Serving without gzip/brotli inflates transfer size and load time.",
    how: "Enable gzip or brotli compression at the server/CDN.",
    applies: (page) => isHtmlPage(page),
    test: (page) => !page.contentEncoding,
  },
  {
    id: "poor-lcp",
    label: "Poor LCP (>2.5s)",
    severity: "warning",
    category: "performance",
    group: "seo",
    why: "Largest Contentful Paint over 2.5s fails the Core Web Vitals threshold and degrades UX rankings.",
    how: "Optimize the hero image/render path, preload key assets, and cut render-blocking resources.",
    applies: (page) => isHtmlPage(page) && page.lcp != null,
    test: (page) => (page.lcp ?? 0) > 2.5,
  },
  {
    id: "no-cache",
    label: "No cache headers",
    severity: "notice",
    category: "performance",
    group: "seo",
    why: "Missing cache-control means repeat visits and crawls re-download unchanged resources.",
    how: "Set sensible Cache-Control headers for static and semi-static responses.",
    applies: (page) => isHtmlPage(page),
    test: (page) => !page.cacheControl,
  },
  {
    id: "no-https",
    label: "Page not served over HTTPS",
    severity: "error",
    category: "https",
    group: "seo",
    why: "HTTP pages are marked 'Not secure', erode trust, and are a negative ranking signal.",
    how: "Serve every page over HTTPS and 301-redirect HTTP to HTTPS.",
    applies: (page) => isHtmlPage(page),
    test: (page) => !page.https,
  },
  {
    id: "mixed-content",
    label: "Mixed content on HTTPS pages",
    severity: "error",
    category: "https",
    group: "seo",
    why: "HTTP sub-resources on an HTTPS page break the security padlock and may be blocked by browsers.",
    how: "Update all asset URLs (images, scripts, styles) to HTTPS.",
    applies: (page) => isHtmlPage(page) && page.https,
    test: (page) => page.mixedContent,
  },
  {
    id: "no-hsts",
    label: "Missing HSTS header",
    severity: "notice",
    category: "https",
    group: "seo",
    why: "Without HSTS, browsers can still attempt insecure connections to your site.",
    how: "Add a Strict-Transport-Security response header.",
    applies: (page) => isHtmlPage(page) && page.https,
    test: (page) => !page.hsts,
  },
  {
    id: "no-structured-data",
    label: "No structured data",
    severity: "notice",
    category: "markup",
    group: "seo",
    why: "Pages without schema can't earn rich results and are harder for engines to interpret.",
    how: "Add relevant Schema.org JSON-LD (Article, Product, FAQ, etc.).",
    applies: (page) => isIndexable(page),
    test: (page) => page.schemaTypes.length === 0,
  },
  {
    id: "no-open-graph",
    label: "Missing Open Graph tags",
    severity: "notice",
    category: "markup",
    group: "seo",
    why: "Without Open Graph, shared links render with poor titles/images, hurting social CTR.",
    how: "Add og:title, og:description, and og:image meta tags.",
    applies: (page) => isIndexable(page),
    test: (page) => !page.hasOpenGraph,
  },
  {
    id: "no-hreflang",
    label: "Multilingual site missing hreflang",
    severity: "notice",
    category: "international",
    group: "seo",
    why: "Without hreflang, search engines may serve the wrong language/region version to users.",
    how: "Add reciprocal hreflang annotations (including a self-reference and x-default).",
    applies: (page) => isIndexable(page),
    test: (page, ctx) => ctx.multiLang && page.hreflang.length === 0,
  },
  // ── Checks over fields the crawler already extracted but nothing ever read ──
  {
    id: "img-alt-missing",
    label: "Images missing alt text",
    severity: "warning",
    category: "onpage",
    group: "seo",
    why: "Alt text is how screen readers and image search understand a picture; without it the image is invisible to both.",
    how: "Describe what the image shows in its alt attribute. Leave alt empty only for purely decorative images.",
    applies: (page) => isHtmlPage(page) && page.images.length > 0,
    test: (page) => page.images.some((img) => img.alt === null || !img.alt.trim()),
  },
  {
    id: "no-viewport",
    label: "Missing viewport meta tag",
    severity: "error",
    category: "markup",
    group: "seo",
    why: "Without a viewport tag mobile browsers render the desktop layout zoomed out, which fails mobile usability.",
    how: 'Add <meta name="viewport" content="width=device-width, initial-scale=1"> to the document head.',
    test: (page) => !page.viewport,
  },
  {
    id: "no-lang",
    label: "Missing html lang attribute",
    severity: "warning",
    category: "international",
    group: "seo",
    why: "The lang attribute tells search engines and screen readers which language the page is in.",
    how: 'Set it on the root element, e.g. <html lang="en">.',
    test: (page) => !page.lang.trim(),
  },
  {
    id: "no-doctype",
    label: "Missing doctype",
    severity: "warning",
    category: "markup",
    group: "seo",
    why: "Without a doctype browsers fall back to quirks mode, which changes layout and can break rendering.",
    how: "Start the document with <!DOCTYPE html>.",
    test: (page) => !page.doctype,
  },
  {
    id: "no-charset",
    label: "Missing character encoding",
    severity: "warning",
    category: "markup",
    group: "seo",
    why: "An undeclared encoding leaves the browser guessing, which mangles non-ASCII characters.",
    how: 'Declare it as the first thing in the head: <meta charset="utf-8">.',
    test: (page) => !page.charset,
  },
  {
    id: "no-twitter-card",
    label: "Missing Twitter card tags",
    severity: "notice",
    category: "markup",
    group: "seo",
    why: "Without card tags, links shared on X render as a bare URL instead of a titled preview.",
    how: "Add twitter:card, twitter:title, twitter:description and twitter:image meta tags.",
    applies: (page) => isIndexable(page),
    test: (page) => !page.hasTwitterCard,
  },
  {
    id: "poor-cls",
    label: "Poor Cumulative Layout Shift",
    severity: "warning",
    category: "performance",
    group: "seo",
    why: "Content that moves while loading makes users mis-tap, and CLS above 0.1 fails Core Web Vitals.",
    how: "Reserve space for images, ads and embeds by setting explicit width/height or aspect-ratio.",
    // Only pages Lighthouse actually measured have a cls value.
    applies: (page) => isHtmlPage(page) && page.cls !== null,
    test: (page) => (page.cls ?? 0) > 0.1,
  },
  {
    id: "robots-missing",
    label: "No robots.txt",
    severity: "warning",
    category: "crawlability",
    group: "seo",
    why: "Without robots.txt you cannot point crawlers at your sitemap or steer them away from low-value paths, and every request for it returns a 404.",
    how: "Publish a robots.txt at the domain root, including a Sitemap: line.",
    siteTest: (ctx) => !ctx.site.robotsFound,
  },
  {
    id: "geo-block-oai-search",
    label: "Blocks OAI-SearchBot (ChatGPT Search)",
    severity: "error",
    category: "geo-access",
    group: "geo",
    why: "Blocking OAI-SearchBot makes your pages invisible to ChatGPT's search index and citations.",
    how: "Allow OAI-SearchBot in robots.txt (and ensure no firewall/Cloudflare rule blocks it).",
    siteTest: (ctx) => blocksBot(ctx, "OAI-SearchBot"),
  },
  {
    id: "geo-block-perplexity",
    label: "Blocks PerplexityBot",
    severity: "error",
    category: "geo-access",
    group: "geo",
    why: "Blocking PerplexityBot removes your site from Perplexity's answers and citations.",
    how: "Allow PerplexityBot (and Perplexity-User) in robots.txt and your CDN.",
    siteTest: (ctx) => blocksBot(ctx, "PerplexityBot"),
  },
  {
    id: "geo-block-googlebot",
    label: "Blocks Googlebot (AI Overviews)",
    severity: "error",
    category: "geo-access",
    group: "geo",
    why: "Googlebot feeds Google AI Overviews and AI Mode — blocking it removes you from Google's AI answers.",
    how: "Ensure Googlebot is fully allowed in robots.txt.",
    siteTest: (ctx) => blocksBot(ctx, "Googlebot"),
  },
  {
    id: "geo-block-claude-search",
    label: "Blocks Claude-SearchBot",
    severity: "warning",
    category: "geo-access",
    group: "geo",
    why: "Claude-SearchBot retrieves pages for Claude's answers; blocking it removes you from Claude citations.",
    how: "Allow Claude-SearchBot (and Claude-User) in robots.txt.",
    siteTest: (ctx) => blocksBot(ctx, "Claude-SearchBot"),
  },
  {
    id: "geo-block-gptbot",
    label: "Blocks GPTBot (training)",
    severity: "warning",
    category: "geo-access",
    group: "geo",
    why: "GPTBot governs whether your content can inform future OpenAI models — a softer but real visibility lever.",
    how: "Decide intentionally; allow GPTBot if you want your content represented in model training.",
    siteTest: (ctx) => blocksBot(ctx, "GPTBot"),
  },
  {
    id: "geo-no-llms",
    label: "No llms.txt file",
    severity: "warning",
    category: "geo-llms",
    group: "geo",
    why: "An llms.txt gives AI assistants a curated map of your most important content in clean markdown.",
    how: "Publish /llms.txt following the llmstxt.org spec (H1 name, summary blockquote, curated link sections).",
    siteTest: (ctx) => !ctx.site.llmsTxt.found,
  },
  {
    id: "geo-llms-invalid",
    label: "llms.txt has formatting issues",
    severity: "notice",
    category: "geo-llms",
    group: "geo",
    why: "A malformed llms.txt may be ignored by the assistants that consume it.",
    how: "Fix the structure: a single H1, a summary blockquote, then H2 sections of markdown links.",
    siteTest: (ctx) => ctx.site.llmsTxt.found && !ctx.site.llmsTxt.valid,
  },
  {
    id: "geo-no-llms-full",
    label: "No llms-full.txt",
    severity: "notice",
    category: "geo-llms",
    group: "geo",
    why: "llms-full.txt provides the full concatenated content for assistants that ingest a single document.",
    how: "Generate /llms-full.txt with your key documentation/content inlined as markdown.",
    siteTest: (ctx) => ctx.site.llmsTxt.found && !ctx.site.llmsTxt.fullFound,
  },
  {
    id: "geo-no-org-schema",
    label: "No Organization schema with sameAs",
    severity: "warning",
    category: "geo-schema",
    group: "geo",
    why: "Organization schema with sameAs to Wikipedia/Wikidata/LinkedIn anchors your brand as an entity LLMs trust.",
    how: "Add Organization JSON-LD on the homepage with name, logo, and sameAs links to authoritative profiles.",
    siteTest: (ctx) => !ctx.site.orgSchema || !ctx.site.orgSameAs,
  },
  {
    id: "geo-page-no-schema",
    label: "Content pages lack schema",
    severity: "warning",
    category: "geo-schema",
    group: "geo",
    why: "Article/FAQ/HowTo schema lets assistants parse your facts and Q&A unambiguously.",
    how: "Add Article (with author + dates) and FAQPage schema to relevant content pages.",
    applies: (page) => isIndexable(page) && page.wordCount > 200,
    test: (page) => page.schemaTypes.length === 0,
  },
  {
    id: "geo-content-in-js",
    label: "Content only visible after JavaScript",
    severity: "error",
    category: "geo-extract",
    group: "geo",
    why: "Most AI crawlers don't execute JavaScript, so JS-only content is invisible to them.",
    how: "Server-render or statically include the main content so it exists in the raw HTML.",
    applies: (page) => isIndexable(page),
    test: (page) => page.contentOnlyInJs,
  },
  {
    id: "geo-no-semantic-main",
    label: "No semantic <main>/<article>",
    severity: "notice",
    category: "geo-extract",
    group: "geo",
    why: "Semantic landmarks help assistants separate primary content from nav/boilerplate.",
    how: "Wrap the main content in <main>/<article> and keep nav/sidebars outside it.",
    applies: (page) => isIndexable(page) && page.wordCount > 100,
    test: (page) => !page.hasSemanticMain,
  },
  {
    id: "geo-no-question-headings",
    label: "No question-style headings",
    severity: "notice",
    category: "geo-extract",
    group: "geo",
    why: "Question headings match how people prompt assistants and make passages easy to lift as answers.",
    how: "Add 'What is…', 'How to…' style H2/H3 headings with direct answers beneath them.",
    applies: (page) => isIndexable(page) && page.wordCount > 300,
    test: (page) =>
      page.questionHeadings === 0 && !page.h2.some(isQuestion) && !page.h3.some(isQuestion),
  },
  {
    id: "geo-no-lists-tables",
    label: "No lists or tables",
    severity: "notice",
    category: "geo-extract",
    group: "geo",
    why: "Assistants frequently quote lists and tables verbatim — pages without them are less quotable.",
    how: "Structure multi-point data as proper <ul>/<ol> lists and <table> elements.",
    applies: (page) => isIndexable(page) && page.wordCount > 300,
    test: (page) => !page.hasTables && !page.hasLists,
  },
  {
    id: "geo-no-summary",
    label: "No TL;DR / summary block",
    severity: "notice",
    category: "geo-answer",
    group: "geo",
    why: "A concise summary near the top is the chunk assistants most often extract as the answer.",
    how: "Add a short TL;DR / key-takeaways block at the start of long content.",
    applies: (page) => isIndexable(page) && page.wordCount > 500,
    test: (page) => !page.hasSummaryBlock,
  },
  {
    id: "geo-no-stats",
    label: "No statistics or citations",
    severity: "notice",
    category: "geo-answer",
    group: "geo",
    why: "Original stats and cited sources measurably increase the odds of being cited by generative engines.",
    how: "Add concrete figures with sourced, outbound citations.",
    applies: (page) => isIndexable(page) && page.wordCount > 500,
    test: (page) => page.statsCount === 0,
  },
  {
    id: "geo-no-author",
    label: "No author byline",
    severity: "notice",
    category: "geo-eeat",
    group: "geo",
    why: "Assistants weigh author credibility; missing or 'Admin' bylines weaken trust signals.",
    how: "Add a named author with a bio and link, plus author schema.",
    applies: (page) => isIndexable(page) && page.wordCount > 400,
    test: (page) => !page.author,
  },
  {
    id: "geo-no-dates",
    label: "No published / modified date",
    severity: "warning",
    category: "geo-eeat",
    group: "geo",
    why: "LLMs favor fresh, dated content; undated pages are hard to assess for recency.",
    how: "Show visible published and last-updated dates and set dateModified in schema.",
    applies: (page) => isIndexable(page) && page.wordCount > 300,
    test: (page) => !page.publishedDate && !page.modifiedDate,
  },
  {
    id: "geo-no-about-contact",
    label: "Missing About or Contact page",
    severity: "notice",
    category: "geo-eeat",
    group: "geo",
    why: "About/Contact pages are core trust signals assistants and reviewers look for.",
    how: "Publish clear About and Contact pages and link them site-wide.",
    siteTest: (ctx) => !ctx.site.hasAbout || !ctx.site.hasContact,
  },
  {
    id: "geo-entity-sameas",
    label: "Brand entity not linked to knowledge graph",
    severity: "warning",
    category: "geo-entity",
    group: "geo",
    why: "Without sameAs to Wikipedia/Wikidata, assistants struggle to disambiguate and trust your brand entity.",
    how: "Add Organization sameAs links to Wikipedia, Wikidata, and authoritative profiles.",
    siteTest: (ctx) => !ctx.site.orgSameAs,
  },
];

/** A bot counts as blocked only if robots.txt named it and denied it. */
function blocksBot(ctx: RuleContext, bot: string): boolean {
  const entry = ctx.site.aiBots.find((b) => b.bot.toLowerCase() === bot.toLowerCase());
  return !!entry && !entry.allowed;
}

/** Severity weights for the GEO per-category score (share of the category's max). */
const GEO_SEVERITY_WEIGHT: Record<Severity, number> = { error: 5, warning: 2, notice: 0.5 };

/** Severity weights for the flat Site Health penalty. */
const HEALTH_SEVERITY_WEIGHT: Record<Severity, number> = { error: 8, warning: 3, notice: 0.8 };

const CATEGORY_LABEL: Record<IssueCategory, string> = {
  indexability: "Indexability",
  crawlability: "Crawlability",
  onpage: "On-Page",
  content: "Content",
  links: "Internal Linking",
  performance: "Performance",
  https: "HTTPS",
  markup: "Markup",
  international: "International",
  "geo-access": "AI Crawl Access",
  "geo-llms": "llms.txt",
  "geo-schema": "Structured Data",
  "geo-extract": "Extractability",
  "geo-answer": "Answerability",
  "geo-eeat": "E-E-A-T",
  "geo-entity": "Entity Clarity",
};

/** Relative importance of each GEO category — they sum to 100. */
const GEO_CATEGORY_WEIGHT: Record<GeoCategory, number> = {
  "geo-access": 25,
  "geo-llms": 8,
  "geo-schema": 18,
  "geo-extract": 20,
  "geo-answer": 10,
  "geo-eeat": 12,
  "geo-entity": 7,
};

const SEO_CATEGORIES: SeoCategory[] = [
  "crawlability",
  "indexability",
  "onpage",
  "content",
  "links",
  "performance",
  "https",
  "markup",
  "international",
];

const GEO_CATEGORIES: GeoCategory[] = [
  "geo-access",
  "geo-llms",
  "geo-schema",
  "geo-extract",
  "geo-answer",
  "geo-eeat",
  "geo-entity",
];

/**
 * Canonical map key for a URL: origin + path, no query/hash, no trailing slash,
 * lowercased. Everything that joins crawl data to link data goes through this.
 */
export const normalizeUrl = (url: string): string => {
  try {
    const parsed = new URL(url);
    return (parsed.origin + parsed.pathname).replace(/\/$/, "").toLowerCase();
  } catch {
    return (url || "")
      .replace(/[#?].*$/, "")
      .replace(/\/$/, "")
      .toLowerCase();
  }
};

/** A real, fetchable HTML page (2xx + text/html). Missing content-type counts as HTML. */
export const isHtmlPage = (page: PageSnapshot): boolean =>
  page.statusCode >= 200 &&
  page.statusCode < 300 &&
  /text\/html/i.test(page.contentType || "text/html");

/** An HTML page that isn't excluded by meta robots or X-Robots-Tag. */
export const isIndexable = (page: PageSnapshot): boolean => {
  if (!isHtmlPage(page)) return false;
  const directives = `${page.metaRobots} ${page.xRobotsTag ?? ""}`.toLowerCase();
  return !/noindex/.test(directives);
};

/** Cheap near-duplicate fingerprint — title + H1s + length, capped at 160 chars. */
const contentKey = (page: PageSnapshot): string =>
  (page.title + "|" + page.h1.join(" ") + "|" + page.wordCount)
    .toLowerCase()
    .replace(/\s+/g, " ")
    .slice(0, 160);

const DEFAULT_APPLIES = (page: PageSnapshot): boolean => isHtmlPage(page);

const clamp100 = (n: number): number => Math.max(0, Math.min(100, Math.round(n)));

const is2xx = (page: { statusCode: number }): boolean =>
  page.statusCode >= 200 && page.statusCode < 300;

/** Recover the crawled URL behind a normalised key (for display). */
const originalUrl = (pages: PageSnapshot[], key: string): string =>
  pages.find((p) => normalizeUrl(p.url) === key)?.url ?? key;

/**
 * Penalty-based score: start at 100 and subtract each matching hint's weight,
 * scaled 0.5–1.0 by coverage so a rule that hits every page hurts twice as much
 * as one that hits a single page.
 */
function penaltyScore(hints: AuditHint[], match: (hint: AuditHint) => boolean): number {
  let penalty = 0;
  for (const hint of hints) {
    if (!match(hint)) continue;
    const coverage = hint.siteLevel ? 1 : Math.min(1, hint.coverage / 100);
    penalty += HEALTH_SEVERITY_WEIGHT[hint.severity] * (0.5 + 0.5 * coverage);
  }
  return clamp100(100 - penalty);
}

/** GEO categories score as "how much of the category's possible damage you avoided". */
function geoCategoryScore(
  hints: AuditHint[],
  category: GeoCategory,
): { score: number; failed: number } {
  const rules = RULES.filter((r) => r.category === category);
  const failed = hints.filter((h) => h.category === category).length;
  if (!rules.length) return { score: 100, failed };
  const max = rules.reduce((sum, r) => sum + GEO_SEVERITY_WEIGHT[r.severity], 0);
  let lost = 0;
  for (const hint of hints) {
    if (hint.category !== category) continue;
    const coverage = hint.siteLevel ? 1 : Math.min(1, hint.coverage / 100);
    lost += coverage * GEO_SEVERITY_WEIGHT[hint.severity];
  }
  return { score: clamp100(100 * (1 - lost / max)), failed };
}

/**
 * Internal PageRank over the crawled graph, then log-normalised to 0–100.
 * Log scale because raw PageRank is extremely skewed — linear scaling would show
 * the homepage at 100 and literally everything else at 0.
 */
function computeLinkScores(pages: PageSnapshot[]): Map<string, number> {
  const DAMPING = 0.85;
  const ITERATIONS = 20;

  const keys = pages.map((p) => normalizeUrl(p.url));
  const n = keys.length;
  const outLinks = new Map<string, string[]>();
  const known = new Set(keys);

  for (const page of pages) {
    const from = normalizeUrl(page.url);
    const targets = new Set<string>();
    for (const link of page.internalLinks) {
      const to = normalizeUrl(link.href);
      if (to && to !== from && known.has(to)) targets.add(to);
    }
    outLinks.set(from, [...targets]);
  }
  if (!n) return new Map();

  let rank = new Map(keys.map((k) => [k, 1 / n]));
  for (let i = 0; i < ITERATIONS; i++) {
    const next = new Map(keys.map((k) => [k, (1 - DAMPING) / n]));
    let dangling = 0;
    for (const key of keys) {
      const targets = outLinks.get(key) ?? [];
      if (!targets.length) {
        // Dead-end pages leak rank; redistribute it evenly instead of losing it.
        dangling += rank.get(key) ?? 0;
        continue;
      }
      const share = (DAMPING * (rank.get(key) ?? 0)) / targets.length;
      for (const target of targets) next.set(target, (next.get(target) ?? 0) + share);
    }
    if (dangling) {
      const share = (DAMPING * dangling) / n;
      for (const key of keys) next.set(key, (next.get(key) ?? 0) + share);
    }
    rank = next;
  }

  const values = [...rank.values()];
  const max = Math.max(...values, 1e-12);
  const min = Math.min(...values, max / 1000);
  const logMax = Math.log(max);
  const logMin = Math.log(min);
  const scores = new Map<string, number>();
  for (const [key, value] of rank) {
    const scaled =
      logMax === logMin ? 100 : ((Math.log(Math.max(value, min)) - logMin) / (logMax - logMin)) * 100;
    scores.set(key, Math.max(0, Math.min(100, Math.round(scaled))));
  }
  return scores;
}

function buildContext(pages: PageSnapshot[], site: SiteSnapshot): RuleContext {
  const statusByUrl = new Map<string, number>();
  const titleCounts = new Map<string, number>();
  const descCounts = new Map<string, number>();
  const contentCounts = new Map<string, number>();
  const inbound = new Map<string, number>();
  const outbound = new Map<string, number>();

  for (const page of pages) statusByUrl.set(normalizeUrl(page.url), page.statusCode);

  const bump = (map: Map<string, number>, key: string) => {
    if (key) map.set(key, (map.get(key) ?? 0) + 1);
  };

  for (const page of pages) {
    if (isHtmlPage(page)) {
      if (page.title.trim()) bump(titleCounts, page.title.trim().toLowerCase());
      if (page.metaDescription.trim()) bump(descCounts, page.metaDescription.trim().toLowerCase());
      bump(contentCounts, contentKey(page));
    }
    // Distinct destinations only — 40 nav links to /pricing is still one inbound link.
    const targets = new Set<string>();
    for (const link of page.internalLinks) {
      const to = normalizeUrl(link.href);
      if (to && to !== normalizeUrl(page.url) && statusByUrl.has(to)) targets.add(to);
    }
    outbound.set(normalizeUrl(page.url), targets.size);
    for (const to of targets) inbound.set(to, (inbound.get(to) ?? 0) + 1);
  }

  return {
    pages,
    site,
    statusByUrl,
    titleCounts,
    descCounts,
    contentCounts,
    inbound,
    outbound,
    linkScore: computeLinkScores(pages),
    multiLang: site.multiLang || pages.some((p) => p.hreflang.length > 0),
  };
}

/**
 * Runs every rule over the crawl.
 *
 * `hints` carries a truncated `sample` for display, but `ruleIdsByUrl` is the COMPLETE
 * url → failed-rule-ids mapping. Bucketing must use the latter: sampling there used to
 * mark every page past a rule's 60th failure as "healthy".
 */
function runRules(
  ctx: RuleContext,
  config: AuditConfig = DEFAULT_AUDIT_CONFIG,
): { hints: AuditHint[]; ruleIdsByUrl: Map<string, string[]> } {
  const hints: AuditHint[] = [];
  const ruleIdsByUrl = new Map<string, string[]>();
  const silenced = new Set(config.disabledRules);

  for (const rule of RULES) {
    // A switched-off category costs nothing: its rules never run and never score.
    if (config.categories[rule.category] === false) continue;
    if (silenced.has(rule.id)) continue;
    const severity = config.severityOverrides[rule.id] ?? rule.severity;
    if (rule.siteTest) {
      if (rule.siteTest(ctx)) {
        hints.push({
          id: rule.id,
          label: rule.label,
          severity,
          category: rule.category,
          group: rule.group,
          why: rule.why,
          how: rule.how,
          count: 1,
          coverage: 100,
          indexable: 0,
          nonIndexable: 0,
          siteLevel: true,
          sample: [],
        });
      }
      continue;
    }
    if (!rule.test) continue;

    const applies = rule.applies ?? DEFAULT_APPLIES;
    let applicable = 0;
    const failing: string[] = [];
    let indexable = 0;
    let nonIndexable = 0;

    for (const page of ctx.pages) {
      if (!applies(page, ctx)) continue;
      // The staging trap: a noindex/canonicalised page failing an on-page rule is usually
      // noise, so this drops it from the findings entirely rather than just labelling it.
      if (config.ignoreNonIndexable && !isIndexable(page)) continue;
      applicable++;
      if (rule.test(page, ctx)) {
        failing.push(page.url);
        const ids = ruleIdsByUrl.get(page.url);
        if (ids) ids.push(rule.id);
        else ruleIdsByUrl.set(page.url, [rule.id]);
        if (isIndexable(page)) indexable++;
        else nonIndexable++;
      }
    }

    if (!failing.length) continue;
    hints.push({
      id: rule.id,
      label: rule.label,
      severity,
      category: rule.category,
      group: rule.group,
      why: rule.why,
      how: rule.how,
      count: failing.length,
      coverage: applicable ? Math.round((failing.length / applicable) * 1000) / 10 : 0,
      indexable,
      nonIndexable,
      siteLevel: false,
      sample: failing.slice(0, 60),
    });
  }

  const order: Record<Severity, number> = { error: 0, warning: 1, notice: 2 };
  hints.sort(
    (a, b) =>
      order[a.severity] - order[b.severity] || b.coverage - a.coverage || b.count - a.count,
  );
  return { hints, ruleIdsByUrl };
}

/** Per-page GEO readiness — a flat deduction list, weighted by extraction impact. */
function pageGeoScore(page: PageSnapshot): number {
  if (!isHtmlPage(page)) return 0;
  let score = 100;
  if (page.contentOnlyInJs) score -= 30;
  if (!page.hasSemanticMain) score -= 8;
  if (page.h1.length !== 1) score -= 8;
  if (page.questionHeadings === 0) score -= 6;
  if (!page.hasSummaryBlock) score -= 6;
  if (!page.hasTables && !page.hasLists) score -= 6;
  if (page.schemaTypes.length === 0) score -= 14;
  if (page.wordCount < 200) score -= 10;
  if (!page.author) score -= 6;
  if (!page.modifiedDate && !page.publishedDate) score -= 6;
  return clamp100(score);
}

/** Top-260 subgraph with index-based edges, capped at 1,400 edges for the UI. */
function buildLinkGraph(pages: PageSnapshot[], rows: AuditPage[]): LinkGraph {
  const top = [...rows].sort((a, b) => b.linkScore - a.linkScore).slice(0, 260);
  const included = new Set(top.map((r) => normalizeUrl(r.url)));
  const indexByKey = new Map(top.map((r) => normalizeUrl(r.url)).map((key, i) => [key, i]));
  const nodes = top.map((r) => ({
    id: r.url,
    depth: r.depth,
    score: r.linkScore,
    bucket: r.bucket,
  }));
  const edges: LinkGraphEdge[] = [];
  const seen = new Set<string>();

  for (const page of pages) {
    const from = normalizeUrl(page.url);
    if (!included.has(from)) continue;
    const source = indexByKey.get(from)!;
    for (const link of page.internalLinks) {
      const to = normalizeUrl(link.href);
      if (!included.has(to) || to === from) continue;
      const id = source + "-" + indexByKey.get(to);
      if (seen.has(id)) continue;
      seen.add(id);
      edges.push({ s: source, t: indexByKey.get(to)! });
      if (edges.length > 1400) break;
    }
    if (edges.length > 1400) break;
  }
  return { nodes, edges };
}

/**
 * Cross-reference the crawl with GSC pages: what Google sees but we don't (orphan-gsc),
 * what we crawled but Google never shows (zero-impression), and pages burning
 * impressions with zero clicks — the highest-leverage rewrite targets.
 */
function buildGscCoverage(pages: PageSnapshot[], gscRows: GscPageRow[] | undefined): GscCoverage {
  if (!gscRows || !gscRows.length) {
    return {
      connected: false,
      buckets: { both: 0, orphanCrawl: 0, orphanGsc: 0, zeroImpression: 0, highImpZeroClick: 0 },
      rows: [],
    };
  }

  const crawled = new Set(pages.filter((p) => isHtmlPage(p)).map((p) => normalizeUrl(p.url)));
  const byKey = new Map(gscRows.map((row) => [normalizeUrl(row.url), row]));
  const rows: GscCoverageRow[] = [];
  const buckets: GscCoverageBuckets = {
    both: 0,
    orphanCrawl: 0,
    orphanGsc: 0,
    zeroImpression: 0,
    highImpZeroClick: 0,
  };

  for (const key of crawled) {
    const row = byKey.get(key);
    if (row) {
      let bucket: GscCoverageRow["bucket"] = "both";
      if (row.impressions >= 100 && row.clicks === 0) {
        bucket = "high-imp-zero-click";
        buckets.highImpZeroClick++;
      } else {
        buckets.both++;
      }
      rows.push({
        url: row.url,
        inCrawl: true,
        inGsc: true,
        clicks: row.clicks,
        impressions: row.impressions,
        position: row.position,
        bucket,
      });
    } else {
      buckets.zeroImpression++;
      rows.push({
        url: originalUrl(pages, key),
        inCrawl: true,
        inGsc: false,
        clicks: 0,
        impressions: 0,
        position: null,
        bucket: "zero-impression",
      });
    }
  }

  for (const [key, row] of byKey) {
    if (crawled.has(key)) continue;
    buckets.orphanGsc++;
    rows.push({
      url: row.url,
      inCrawl: false,
      inGsc: true,
      clicks: row.clicks,
      impressions: row.impressions,
      position: row.position,
      bucket: "orphan-gsc",
    });
  }

  rows.sort((a, b) => b.impressions - a.impressions);
  return { connected: true, buckets, rows: rows.slice(0, 2000) };
}

/** Anchors that describe nothing — the classic internal-linking smell. AI chat's anchors section lists them too. */
export const GENERIC_ANCHORS = new Set([
  "click here",
  "here",
  "read more",
  "more",
  "learn more",
  "this",
  "link",
  "download",
  "continue",
  "see more",
]);

/** How each custom snippet fared across the crawl — successes, failures, first error. */
function buildSnippetRuns(pages: PageSnapshot[], config: AuditConfig) {
  return config.crawl.snippets
    .filter((snippet) => snippet.enabled)
    .map((snippet) => {
      let ok = 0;
      let failed = 0;
      let sampleError: string | null = null;
      for (const page of pages) {
        const result = page.snippets?.[snippet.id];
        if (!result) continue;
        if (result.ok) ok++;
        else {
          failed++;
          if (!sampleError) sampleError = result.error ?? "unknown error";
        }
      }
      // The snippet's own column titles travel with the run, so the results table and the export
      // label a multi-value snippet's columns the way its author named them.
      return {
        id: snippet.id,
        name: snippet.name,
        ok,
        failed,
        sampleError,
        ...(snippet.columns?.length ? { columns: snippet.columns } : {}),
      };
    });
}

/** Every image the crawl saw, deduped by src, with alt coverage. */
function buildImages(pages: PageSnapshot[]): ImagesSummary {
  const byS = new Map<string, ImageRow>();
  let emptyAlt = 0;
  for (const page of pages) {
    if (!isHtmlPage(page)) continue;
    for (const img of page.images) {
      if (!img.src) continue;
      const existing = byS.get(img.src);
      if (existing) {
        existing.uses++;
        continue;
      }
      const missing = img.alt === null;
      if (img.alt !== null && !img.alt.trim()) emptyAlt++;
      byS.set(img.src, {
        src: img.src,
        alt: img.alt,
        missingAlt: missing || !(img.alt ?? "").trim(),
        uses: 1,
        firstSeenOn: page.url,
      });
    }
  }
  const rows = [...byS.values()].sort((a, b) => b.uses - a.uses);
  return {
    total: rows.length,
    missingAlt: rows.filter((r) => r.missingAlt).length,
    emptyAlt,
    rows: rows.slice(0, 2000),
  };
}

/**
 * Anchor text aggregated by (anchor, target). Link position only varies on the
 * crawl4ai path — the fallback crawler reports everything as "content".
 */
function buildAnchors(pages: PageSnapshot[]): AnchorSummary {
  const byKey = new Map<string, AnchorRow>();
  const byPosition: Partial<Record<LinkPosition, number>> = {};
  let totalLinks = 0;
  let emptyAnchors = 0;
  let genericAnchors = 0;

  for (const page of pages) {
    for (const link of page.internalLinks) {
      totalLinks++;
      const anchor = link.anchor.trim();
      if (!anchor) emptyAnchors++;
      else if (GENERIC_ANCHORS.has(anchor.toLowerCase())) genericAnchors++;
      byPosition[link.position] = (byPosition[link.position] ?? 0) + 1;

      const key = `${anchor}\u0000${link.href}`;
      const row = byKey.get(key);
      if (row) {
        row.count++;
        if (link.nofollow) row.nofollow++;
        row.positions[link.position] = (row.positions[link.position] ?? 0) + 1;
      } else {
        byKey.set(key, {
          anchor,
          target: link.href,
          count: 1,
          nofollow: link.nofollow ? 1 : 0,
          positions: { [link.position]: 1 },
        });
      }
    }
  }

  return {
    totalLinks,
    emptyAnchors,
    genericAnchors,
    byPosition,
    rows: [...byKey.values()].sort((a, b) => b.count - a.count).slice(0, 2000),
  };
}

function buildSecurity(pages: PageSnapshot[]): SecuritySummary {
  const rows = pages
    .filter((page) => isHtmlPage(page))
    .map((page) => ({
      url: page.url,
      https: page.https,
      hsts: page.hsts,
      mixedContent: page.mixedContent,
    }));
  return {
    httpsPages: rows.filter((r) => r.https).length,
    noHsts: rows.filter((r) => r.https && !r.hsts).length,
    mixedContent: rows.filter((r) => r.mixedContent).length,
    rows: rows.slice(0, 2000),
  };
}

/**
 * Reconciles what we crawled against what the sitemap declared. `sitemapUrls` is the
 * full declared set — pages we never reached are the interesting half, and they don't
 * appear in `pages` at all.
 */
function buildSitemap(pages: PageSnapshot[], sitemapUrls?: Set<string>): SitemapSummary {
  const crawled = new Map(pages.map((p) => [normalizeUrl(p.url), p]));
  const declared = new Set([...(sitemapUrls ?? [])].map(normalizeUrl));
  const rows: SitemapSummary["rows"] = [];

  let inBoth = 0;
  let crawledNotInSitemap = 0;
  let nonIndexableInSitemap = 0;

  for (const page of pages) {
    if (!isHtmlPage(page)) continue;
    const key = normalizeUrl(page.url);
    const inSitemap = page.inSitemap || declared.has(key);
    const indexable = isIndexable(page);
    if (inSitemap) {
      inBoth++;
      if (!indexable) nonIndexableInSitemap++;
    } else {
      crawledNotInSitemap++;
    }
    rows.push({ url: page.url, inSitemap, inCrawl: true, indexable });
  }

  let inSitemapNotCrawled = 0;
  for (const url of declared) {
    if (crawled.has(url)) continue;
    inSitemapNotCrawled++;
    rows.push({ url, inSitemap: true, inCrawl: false, indexable: true });
  }

  return {
    inBoth,
    crawledNotInSitemap,
    inSitemapNotCrawled,
    nonIndexableInSitemap,
    rows: rows.slice(0, 2000),
  };
}

export interface BuildReportInput {
  target: string;
  siteUrl: string | null;
  pages: PageSnapshot[];
  site: SiteSnapshot;
  gscRows?: GscPageRow[];
  aiVisibility?: AiVisibilitySummary;
  cwv?: CwvRow[];
  tier: CrawlTier;
  crawl?: CrawlMeta;
  generatedAt?: string;
  /** Which checks run, and how they're graded. Defaults to "everything on". */
  config?: AuditConfig;
  /** Everything the sitemap declared — including URLs the crawl never reached. */
  sitemapUrls?: Set<string>;
}

/** Runs every rule, scores both axes, and assembles the wire-format report. */
export function buildAuditReport(input: BuildReportInput): AuditReport {
  const { pages, site } = input;
  const config = input.config ?? DEFAULT_AUDIT_CONFIG;
  const ctx = buildContext(pages, site);
  const { hints, ruleIdsByUrl } = runRules(ctx, config);
  // Site-level hints flag the whole site, not any one page, so they stay out of per-page counts.
  const perPageIds = new Set(hints.filter((h) => !h.siteLevel).map((h) => h.id));

  const buckets: Record<PageBucket, number> = {
    healthy: 0,
    broken: 0,
    issues: 0,
    redirects: 0,
    blocked: 0,
  };

  const rows: AuditPage[] = pages.map((page) => {
    const issueIds = (ruleIdsByUrl.get(page.url) ?? []).filter((id) => perPageIds.has(id));
    const issues = issueIds.length;
    const bucket: PageBucket =
      page.statusCode >= 400 || page.statusCode === 0
        ? "broken"
        : page.statusCode >= 300
          ? "redirects"
          : isIndexable(page)
            ? issues > 0
              ? "issues"
              : "healthy"
            : "blocked";
    buckets[bucket]++;
    const key = normalizeUrl(page.url);
    return {
      url: page.url,
      statusCode: page.statusCode,
      bucket,
      depth: page.crawlDepth,
      title: page.title,
      titleLen: page.title.length,
      metaDescription: page.metaDescription,
      h1Count: page.h1.length,
      wordCount: page.wordCount,
      indexable: isIndexable(page),
      canonical: page.canonical,
      inSitemap: page.inSitemap,
      linkScore: ctx.linkScore.get(key) ?? 0,
      inbound: ctx.inbound.get(key) ?? 0,
      outbound: ctx.outbound.get(key) ?? 0,
      issues,
      issueIds,
      loadMs: page.loadMs,
      lcp: page.lcp,
      cls: page.cls,
      schemaTypes: page.schemaTypes,
      contentOnlyInJs: page.contentOnlyInJs,
      geoScore: pageGeoScore(page),
      snippets: page.snippets,
    };
  });

  const counts = { errors: 0, warnings: 0, notices: 0 };
  for (const hint of hints) {
    if (hint.severity === "error") counts.errors += hint.count;
    else if (hint.severity === "warning") counts.warnings += hint.count;
    else counts.notices += hint.count;
  }

  const categories: AuditCategoryScore[] = SEO_CATEGORIES.filter((key) =>
    RULES.some((rule) => rule.category === key),
  ).map((key) => {
    const inCategory = hints.filter((h) => h.category === key);
    return {
      key,
      label: CATEGORY_LABEL[key],
      score: penaltyScore(hints, (h) => h.category === key),
      group: "seo" as const,
      errors: inCategory.filter((h) => h.severity === "error").length,
      warnings: inCategory.filter((h) => h.severity === "warning").length,
      notices: inCategory.filter((h) => h.severity === "notice").length,
    };
  });

  const geoCategories: GeoCategoryScore[] = GEO_CATEGORIES.map((key) => {
    const { score, failed } = geoCategoryScore(hints, key);
    return { key, label: CATEGORY_LABEL[key], score, weight: GEO_CATEGORY_WEIGHT[key] ?? 0, failed };
  });

  const totalWeight = geoCategories.reduce((sum, c) => sum + c.weight, 0) || 1;
  const geoScore = Math.round(
    geoCategories.reduce((sum, c) => sum + c.score * c.weight, 0) / totalWeight,
  );
  const siteHealth = penaltyScore(hints, (h) => h.group === "seo");

  const maxDepth = pages.reduce((max, p) => Math.max(max, p.crawlDepth), 0);
  const orphans = rows.filter((r) => r.inbound === 0 && r.depth > 0 && is2xx(r)).length;
  const deadEnds = rows.filter((r) => r.outbound === 0 && is2xx(r)).length;
  const linkScores = rows.map((r) => r.linkScore);
  const avgLinkScore = linkScores.length
    ? Math.round(linkScores.reduce((a, b) => a + b, 0) / linkScores.length)
    : 0;
  const topPages = [...rows]
    .sort((a, b) => b.linkScore - a.linkScore)
    .slice(0, 12)
    .map((r) => ({ url: r.url, linkScore: r.linkScore, inbound: r.inbound }));

  const jsDiffPages = pages
    .filter(
      (p) => p.contentOnlyInJs || p.renderedTitleDiff || p.renderedH1Diff || p.renderedCanonicalDiff,
    )
    .map((p) => ({
      url: p.url,
      titleDiff: p.renderedTitleDiff,
      h1Diff: p.renderedH1Diff,
      canonicalDiff: p.renderedCanonicalDiff,
      contentOnlyInJs: p.contentOnlyInJs,
    }));

  const grade: AuditGrade =
    siteHealth >= 90
      ? "Excellent"
      : siteHealth >= 75
        ? "Good"
        : siteHealth >= 50
          ? "Fair"
          : siteHealth >= 30
            ? "Poor"
            : "Critical";

  const report: AuditReport = {
    target: input.target,
    siteUrl: input.siteUrl,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    demo: input.tier === "demo",
    tier: input.tier,
    pagesCrawled: pages.length,
    buckets,
    siteHealth,
    geoScore,
    grade,
    counts,
    categories,
    geoCategories,
    hints,
    pages: rows,
    internalLinks: {
      orphans,
      deadEnds,
      maxDepth,
      avgLinkScore,
      topPages,
      graph: buildLinkGraph(pages, rows),
    },
    jsDiff: { affected: jsDiffPages.length, pages: jsDiffPages.slice(0, 200) },
    gscCoverage: buildGscCoverage(pages, input.gscRows),
    aiBots: site.aiBots,
    llmsTxt: site.llmsTxt,
    aiVisibility: input.aiVisibility ?? {
      available: false,
      total: 0,
      totalVolume: 0,
      mentions: [],
    },
    cwv: input.cwv ?? [],
    snippetRuns: buildSnippetRuns(pages, config),
    images: buildImages(pages),
    anchors: buildAnchors(pages),
    security: buildSecurity(pages),
    sitemap: buildSitemap(pages, input.sitemapUrls),
    crawl: input.crawl ?? {
      // Never assert a render we can't confirm. Callers that actually rendered pass `crawl`
      // themselves; demo data is synthetic and says so.
      jsRendered: input.tier === "demo",
      durationMs: 0,
      source: input.tier === "demo" ? "demo" : "unknown",
    },
  };
  return readNothing(report) ? withoutScore(report) : report;
}

/**
 * Reports are persisted to history, so an old one can be missing fields a newer build
 * renders. Fill every optional branch in once, here, rather than `?? []`-ing at each
 * of the ~200 read sites.
 */
export function normalizeReport(report: AuditReport): AuditReport {
  const ai = report.aiVisibility;
  const full = {
    ...report,
    cwv: report.cwv ?? [],
    aiVisibility:
      ai && typeof ai.total === "number"
        ? ai
        : { available: false, total: 0, totalVolume: 0, mentions: [] },
    gscCoverage: report.gscCoverage ?? {
      connected: false,
      buckets: { both: 0, orphanCrawl: 0, orphanGsc: 0, zeroImpression: 0, highImpZeroClick: 0 },
      rows: [],
    },
    jsDiff: report.jsDiff ?? { affected: 0, pages: [] },
    // Saved reports from before these sections existed must still open.
    snippetRuns: report.snippetRuns ?? [],
    images: report.images ?? { total: 0, missingAlt: 0, emptyAlt: 0, rows: [] },
    anchors: report.anchors ?? {
      totalLinks: 0, emptyAnchors: 0, genericAnchors: 0, byPosition: {}, rows: [],
    },
    security: report.security ?? { httpsPages: 0, noHsts: 0, mixedContent: 0, rows: [] },
    sitemap: report.sitemap ?? {
      inBoth: 0, crawledNotInSitemap: 0, inSitemapNotCrawled: 0, nonIndexableInSitemap: 0, rows: [],
    },
    internalLinks: report.internalLinks ?? {
      orphans: 0,
      deadEnds: 0,
      maxDepth: 0,
      avgLinkScore: 0,
      topPages: [],
      graph: { nodes: [], edges: [] },
    },
    aiBots: report.aiBots ?? [],
    llmsTxt: report.llmsTxt ?? { found: false, valid: false, fullFound: false },
    categories: report.categories ?? [],
    geoCategories: report.geoCategories ?? [],
    hints: report.hints ?? [],
    pages: report.pages ?? [],
    counts: report.counts ?? { errors: 0, warnings: 0, notices: 0 },
    buckets: report.buckets ?? { healthy: 0, broken: 0, issues: 0, redirects: 0, blocked: 0 },
    // "unknown" marks a saved report that predates `crawl` being recorded, so the meta row
    // reads "unknown · demo tier" rather than lying.
    crawl: report.crawl ?? { jsRendered: false, durationMs: 0, source: "unknown" },
  } as AuditReport;
  // Saved with a score before an audit that read nothing stopped having one.
  return readNothing(report) ? withoutScore(full) : full;
}
