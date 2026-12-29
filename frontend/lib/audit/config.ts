/**
 * Everything a user can tune about an audit.
 *
 * Before this existed, `maxPages` was the only knob and depth/concurrency/timeout/user-agent
 * were literals buried in `crawl.ts`. Every switch in the UI resolves to a field here, and
 * this module is the ONLY place defaults and clamps live — so a value can never mean one
 * thing in the form and another in the crawler.
 *
 * The defaults reproduce the previous hardcoded behaviour exactly, so an audit run without
 * a config behaves as it always did.
 */
import type { GeoCategory, IssueCategory, SeoCategory, Severity } from "./types";
import { OUR_AGENT, isOldAgent } from "@/lib/http/agent";

export interface AuditCrawlConfig {
  /** Hard cap on pages fetched. */
  maxPages: number;
  /** How many links deep to follow from the seeds. */
  maxDepth: number;
  /** Pages fetched in parallel per wave. */
  concurrency: number;
  /** Per-request timeout. */
  timeoutMs: number;
  /** Politeness pause between waves. 0 = as fast as possible. */
  delayMs: number;
  /** Redirect hops followed before a chain is called unresolved. */
  maxRedirectHops: number;
  userAgent: string;
  /** Obey what robots.txt says to `userAgent`, or to everybody. A site that names this app is obeyed either way (lib/http/robots). */
  respectRobots: boolean;
  /** Prefer the crawl4ai sidecar (JS rendering) when it is reachable. */
  renderJs: boolean;
  /** Follow links onto sub-domains of the target. */
  includeSubdomains: boolean;
  /** Regex sources. When `include` is non-empty a URL must match one of them. */
  includePatterns: string[];
  excludePatterns: string[];
  /** Drop ?query=strings when deciding whether a URL was already seen. */
  ignoreQueryStrings: boolean;
  /** User JavaScript executed on every rendered page. Requires renderJs. */
  snippets: CustomJsSnippet[];
}

/**
 * A user-authored JavaScript snippet run against every crawled page.
 *
 * This is not a new capability — `crawler/app.py` already injects JS into the crawl4ai
 * browser and reads results back out of an injected <meta> tag. A snippet is that same
 * mechanism, exposed.
 *
 * The snippet body runs inside an async function with a `seofy` helper in scope and MUST
 * return `seofy.data(...)` or `seofy.error(...)`. Each snippet runs as its own script in the
 * crawler (crawler/crawler.py), so one broken snippet can't take the others down with it.
 */
export interface CustomJsSnippet {
  id: string;
  name: string;
  code: string;
  enabled: boolean;
  /**
   * Column titles for a snippet that returns several values (`seofy.data([a, b])`), in order.
   * Optional: without them the results table numbers the columns after the name. The AI
   * generator fills these in; the editor lets the user change them.
   */
  columns?: string[];
}

/**
 * Hosts a snippet may `seofy.loadScript()` from (over https). Anything else is refused.
 * crawler/crawler.py keeps its own copy (SNIPPET_ALLOWED_SCRIPT_HOSTS): change both together.
 */
export const SNIPPET_SCRIPT_ALLOWLIST = [
  "cdn.jsdelivr.net",
  "unpkg.com",
  "cdnjs.cloudflare.com",
];

/**
 * Per-crawl ceilings. Deliberately lower than Screaming Frog's 100. `timeoutMs` is enforced in
 * the page by crawler/crawler.py (SNIPPET_TIMEOUT_MS): a snippet still running after it is
 * reported as too slow instead of holding up the page.
 */
export const SNIPPET_LIMITS = {
  maxSnippets: 10,
  maxCodeLength: 8000,
  timeoutMs: 5000,
  maxColumns: 6,
  maxColumnLength: 32,
};

/** Column titles as stored: strings only, trimmed, within SNIPPET_LIMITS. Undefined when none. */
export function normalizeSnippetColumns(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const columns = value
    .filter((c): c is string => typeof c === "string")
    .map((c) => c.trim().slice(0, SNIPPET_LIMITS.maxColumnLength))
    .filter(Boolean)
    .slice(0, SNIPPET_LIMITS.maxColumns);
  return columns.length ? columns : undefined;
}

/** Optional stages that cost time, quota, or an API key. */
export interface AuditModuleConfig {
  /** Join Search Console coverage + clicks. */
  gsc: boolean;
  /** Core Web Vitals via DataForSEO Lighthouse. */
  cwv: boolean;
  /** AI Visibility (LLM mentions) via DataForSEO. */
  aiVisibility: boolean;
  /**
   * Unused, kept so saved profiles and runs keep their shape. The AI analysis is never part of a
   * run: it is written on demand (the report's AI Analysis tab, or audit_analyze from chat, which
   * asks first), so the switch that set this did nothing and was taken out of the audit settings.
   */
  aiAnalysis: boolean;
}

/**
 * What the AI Visibility module asks DataForSEO's LLM Mentions database, scope by scope. Each scope is
 * priced on its own (lib/audit/mentions/plan), the page shows the total before a run, and the server
 * spends only what the user approved. Only `modules.aiVisibility` switches the whole module.
 */
export interface AuditAiScopesConfig {
  /** Where Google AI Overviews are read. ChatGPT data exists only for United States / English. */
  locationName: string;
  languageCode: string;
  /** The list of prompts that cite the site, which the tab has always shown (search_mentions). */
  promptList: boolean;
  /** How often AI answers cite the site, by platform (target_metrics). */
  summary: boolean;
  /** Which of the site's pages AI answers cite (top_mentioned_pages). */
  fullSite: boolean;
  /** Rows asked of top_mentioned_pages: one of AI_FULL_SITE_LIMITS. */
  fullSiteLimit: number;
  /** A score per folder (multi_target_metrics, url targets with their subpaths). */
  sections: boolean;
  /** Folders the user ticked or added ("/blog/"). Empty: the biggest folders this crawl finds. */
  sectionPaths: string[];
  /** How many of those biggest folders when none are ticked. */
  sectionCount: number;
  /** Mentions per exact page, for the pages the audit knows are indexed. */
  exactPages: boolean;
  /** The most pages checked one by one: one of AI_EXACT_LIMITS. */
  exactLimit: number;
  /** The questions whose answers cite a page, for the most-cited pages (search_mentions per page). */
  pagePrompts: boolean;
  /** How many pages get their prompts looked up. */
  pagePromptPages: number;
  /** Prompts asked per page: one of AI_PROMPT_LIMITS. */
  pagePromptLimit: number;
  /** ChatGPT only (United States / English): the pages it read but didn't cite. Doubles the scopes it applies to. */
  readNotCited: boolean;
}

/** Rows the user can ask "Full site" for. */
export const AI_FULL_SITE_LIMITS = [100, 500, 1000] as const;
/** How many indexed pages "Indexed pages (exact)" may check. */
export const AI_EXACT_LIMITS = [10, 50, 100, 250, 500] as const;
/** Prompts per page for "Prompts behind pages". */
export const AI_PROMPT_LIMITS = [10, 20, 50, 100] as const;
/** At most this many folders, and this many pages whose prompts are looked up. */
export const AI_MAX_SECTIONS = 20;
export const AI_MAX_PROMPT_PAGES = 20;

/** The markets the panel offers. Google AI Overviews answer in each; ChatGPT only in the first. */
export const AI_MARKETS: readonly { locationName: string; languageCode: string; label: string }[] = [
  { locationName: "United States", languageCode: "en", label: "United States · English" },
  { locationName: "United Kingdom", languageCode: "en", label: "United Kingdom · English" },
  { locationName: "Canada", languageCode: "en", label: "Canada · English" },
  { locationName: "Australia", languageCode: "en", label: "Australia · English" },
  { locationName: "India", languageCode: "en", label: "India · English" },
  { locationName: "Ireland", languageCode: "en", label: "Ireland · English" },
  { locationName: "Germany", languageCode: "de", label: "Germany · German" },
  { locationName: "France", languageCode: "fr", label: "France · French" },
  { locationName: "Spain", languageCode: "es", label: "Spain · Spanish" },
  { locationName: "Mexico", languageCode: "es", label: "Mexico · Spanish" },
  { locationName: "Italy", languageCode: "it", label: "Italy · Italian" },
  { locationName: "Brazil", languageCode: "pt", label: "Brazil · Portuguese" },
  { locationName: "Netherlands", languageCode: "nl", label: "Netherlands · Dutch" },
];

/**
 * A folder as the Sections scope keeps it: "/blog/". Takes "blog", "/blog", "/blog/" or a full address
 * of the site; "" for anything that isn't a folder below the home page.
 */
export function normalizeSectionPath(raw: unknown): string {
  let text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return "";
  if (/^https?:\/\//i.test(text)) {
    try {
      text = new URL(text).pathname;
    } catch {
      return "";
    }
  }
  text = text.replace(/[?#].*$/, "").replace(/\/{2,}/g, "/");
  if (!text.startsWith("/")) text = `/${text}`;
  if (!text.endsWith("/")) text = `${text}/`;
  // Control characters and spaces never make a real folder, and "/" is the whole site.
  if (text === "/" || /[\s\u0000-\u001f\u007f]/.test(text) || text.length > 200) return "";
  return text;
}

export interface AuditConfig {
  crawl: AuditCrawlConfig;
  modules: AuditModuleConfig;
  /** The AI Visibility module's scopes. Missing from configs saved before they existed: normalize fills it in. */
  aiScopes: AuditAiScopesConfig;
  /** Per-category on/off. A disabled category's rules never run and never score. */
  categories: Record<IssueCategory, boolean>;
  /** Individually silenced rules, by rule id. */
  disabledRules: string[];
  /** Re-grade a rule, e.g. demote a warning to a notice for this site. */
  severityOverrides: Record<string, Severity>;
  /** Skip issues on pages that are noindex/canonicalised away — the staging trap. */
  ignoreNonIndexable: boolean;
}

/**
 * What callers actually send: any subset, nested one level down. `Partial<AuditConfig>`
 * is not enough because it still demands every field of `crawl` once `crawl` is present.
 */
export interface AuditConfigPatch {
  crawl?: Partial<AuditCrawlConfig>;
  modules?: Partial<AuditModuleConfig>;
  aiScopes?: Partial<AuditAiScopesConfig>;
  categories?: Partial<Record<IssueCategory, boolean>>;
  disabledRules?: string[];
  severityOverrides?: Record<string, Severity>;
  ignoreNonIndexable?: boolean;
}

export const SEO_CATEGORY_KEYS: SeoCategory[] = [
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

export const GEO_CATEGORY_KEYS: GeoCategory[] = [
  "geo-access",
  "geo-llms",
  "geo-schema",
  "geo-extract",
  "geo-answer",
  "geo-eeat",
  "geo-entity",
];

export const ALL_CATEGORY_KEYS: IssueCategory[] = [...SEO_CATEGORY_KEYS, ...GEO_CATEGORY_KEYS];

/** Short "what this covers" copy for the switches, so a toggle isn't a mystery. */
export const CATEGORY_HELP: Record<IssueCategory, string> = {
  crawlability: "Robots blocks, redirect chains and loops, broken internal links, crawl depth.",
  indexability: "noindex, canonical conflicts, and pages excluded from the index.",
  onpage: "Titles, meta descriptions, and heading structure.",
  content: "Thin, duplicate, and low-text-ratio pages.",
  links: "Orphan pages, internal link equity, and anchor quality.",
  performance: "Load time, page weight, and Core Web Vitals thresholds.",
  https: "Certificate, mixed content, and HSTS.",
  markup: "Viewport, doctype, charset, Open Graph, and Twitter cards.",
  international: "hreflang correctness and language declarations.",
  "geo-access": "Whether ChatGPT, Claude, Perplexity and friends are allowed to fetch you.",
  "geo-llms": "llms.txt presence and validity.",
  "geo-schema": "Structured data an AI answer engine can consume.",
  "geo-extract": "Whether your content survives without JavaScript, and is cleanly extractable.",
  "geo-answer": "Question headings, summaries, lists and tables that answer directly.",
  "geo-eeat": "Author, dates, and the trust signals models weigh.",
  "geo-entity": "Organization identity and sameAs links that disambiguate you.",
};

/** Site summary and Full site on (100 rows), the rest off, in the United States / English. */
export const DEFAULT_AI_SCOPES: AuditAiScopesConfig = {
  locationName: "United States",
  languageCode: "en",
  promptList: true,
  summary: true,
  fullSite: true,
  fullSiteLimit: 100,
  sections: false,
  sectionPaths: [],
  sectionCount: 5,
  exactPages: false,
  exactLimit: 50,
  pagePrompts: false,
  pagePromptPages: 5,
  pagePromptLimit: 20,
  readNotCited: false,
};

const oneOf = (v: unknown, choices: readonly number[], fallback: number): number =>
  typeof v === "number" && choices.includes(v) ? v : fallback;

/** The scopes merged over their defaults, every value clamped. Old configs (no `aiScopes`) get the defaults. */
export function normalizeAiScopes(partial?: Partial<AuditAiScopesConfig> | null): AuditAiScopesConfig {
  const d = DEFAULT_AI_SCOPES;
  const a: Partial<AuditAiScopesConfig> = partial && typeof partial === "object" ? partial : {};
  const market = AI_MARKETS.find((m) => m.locationName === a.locationName && m.languageCode === a.languageCode);
  const paths: string[] = [];
  if (Array.isArray(a.sectionPaths)) {
    for (const raw of a.sectionPaths) {
      const path = normalizeSectionPath(raw);
      if (path && !paths.includes(path)) paths.push(path);
      if (paths.length >= AI_MAX_SECTIONS) break;
    }
  }
  return {
    locationName: market?.locationName ?? d.locationName,
    languageCode: market?.languageCode ?? d.languageCode,
    promptList: bool(a.promptList, d.promptList),
    summary: bool(a.summary, d.summary),
    fullSite: bool(a.fullSite, d.fullSite),
    fullSiteLimit: oneOf(a.fullSiteLimit, AI_FULL_SITE_LIMITS, d.fullSiteLimit),
    sections: bool(a.sections, d.sections),
    sectionPaths: paths,
    sectionCount: clamp(Math.round(num(a.sectionCount, d.sectionCount)), 1, AI_MAX_SECTIONS),
    exactPages: bool(a.exactPages, d.exactPages),
    exactLimit: oneOf(a.exactLimit, AI_EXACT_LIMITS, d.exactLimit),
    pagePrompts: bool(a.pagePrompts, d.pagePrompts),
    pagePromptPages: clamp(Math.round(num(a.pagePromptPages, d.pagePromptPages)), 1, AI_MAX_PROMPT_PAGES),
    pagePromptLimit: oneOf(a.pagePromptLimit, AI_PROMPT_LIMITS, d.pagePromptLimit),
    readNotCited: bool(a.readNotCited, d.readNotCited),
  };
}

export const DEFAULT_AUDIT_CONFIG: AuditConfig = {
  crawl: {
    maxPages: 150,
    maxDepth: 3,
    concurrency: 6,
    timeoutMs: 12_000,
    delayMs: 0,
    maxRedirectHops: 5,
    userAgent: OUR_AGENT,
    respectRobots: true,
    renderJs: true,
    includeSubdomains: false,
    includePatterns: [],
    excludePatterns: [],
    ignoreQueryStrings: false,
    snippets: [],
  },
  modules: { gsc: true, cwv: true, aiVisibility: true, aiAnalysis: true },
  aiScopes: DEFAULT_AI_SCOPES,
  categories: Object.fromEntries(ALL_CATEGORY_KEYS.map((k) => [k, true])) as Record<
    IssueCategory,
    boolean
  >,
  disabledRules: [],
  severityOverrides: {},
  ignoreNonIndexable: false,
};

/** Presets the form offers, so nobody has to learn 14 knobs to get going. */
export const AUDIT_PRESETS: Record<string, { label: string; hint: string; patch: Partial<AuditCrawlConfig> }> = {
  quick: {
    label: "Quick scan",
    hint: "50 pages, shallow, no JS rendering — a look in under a minute.",
    patch: { maxPages: 50, maxDepth: 2, renderJs: false, concurrency: 8 },
  },
  standard: {
    label: "Standard",
    hint: "150 pages, 3 deep, JS rendered. The default.",
    patch: { maxPages: 150, maxDepth: 3, renderJs: true, concurrency: 6 },
  },
  deep: {
    label: "Deep crawl",
    hint: "1000 pages, 6 deep, polite. For a full site inventory.",
    patch: { maxPages: 1000, maxDepth: 6, renderJs: true, concurrency: 4, delayMs: 200 },
  },
};

const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), hi);
const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);

/** Regexes come from user input — a bad one must not take the crawl down. */
export function compilePatterns(sources: string[]): RegExp[] {
  const out: RegExp[] = [];
  for (const src of sources) {
    if (!src.trim()) continue;
    try {
      out.push(new RegExp(src));
    } catch {
      // An invalid pattern is ignored rather than throwing mid-crawl.
    }
  }
  return out;
}

/**
 * Merges a partial config over the defaults and clamps every number into a range the
 * crawler can actually honour. Anything unknown or malformed falls back to the default.
 */
export function normalizeAuditConfig(partial?: AuditConfigPatch | null): AuditConfig {
  const d = DEFAULT_AUDIT_CONFIG;
  const c: Partial<AuditCrawlConfig> = partial?.crawl ?? {};
  const m: Partial<AuditModuleConfig> = partial?.modules ?? {};

  const categories = { ...d.categories };
  if (partial?.categories) {
    for (const key of ALL_CATEGORY_KEYS) {
      if (typeof partial.categories[key] === "boolean") categories[key] = partial.categories[key];
    }
  }

  return {
    crawl: {
      maxPages: clamp(Math.round(num(c.maxPages, d.crawl.maxPages)), 1, 5000),
      maxDepth: clamp(Math.round(num(c.maxDepth, d.crawl.maxDepth)), 0, 20),
      concurrency: clamp(Math.round(num(c.concurrency, d.crawl.concurrency)), 1, 20),
      timeoutMs: clamp(Math.round(num(c.timeoutMs, d.crawl.timeoutMs)), 1000, 120_000),
      delayMs: clamp(Math.round(num(c.delayMs, d.crawl.delayMs)), 0, 10_000),
      maxRedirectHops: clamp(Math.round(num(c.maxRedirectHops, d.crawl.maxRedirectHops)), 0, 20),
      userAgent: typeof c.userAgent === "string" && c.userAgent.trim() && !isOldAgent(c.userAgent.trim()) ? c.userAgent.trim() : d.crawl.userAgent,
      respectRobots: bool(c.respectRobots, d.crawl.respectRobots),
      renderJs: bool(c.renderJs, d.crawl.renderJs),
      includeSubdomains: bool(c.includeSubdomains, d.crawl.includeSubdomains),
      includePatterns: Array.isArray(c.includePatterns) ? c.includePatterns.filter((s) => typeof s === "string") : [],
      excludePatterns: Array.isArray(c.excludePatterns) ? c.excludePatterns.filter((s) => typeof s === "string") : [],
      ignoreQueryStrings: bool(c.ignoreQueryStrings, d.crawl.ignoreQueryStrings),
      snippets: Array.isArray(c.snippets)
        ? c.snippets
            .filter(
              (s): s is CustomJsSnippet =>
                !!s && typeof s.id === "string" && typeof s.code === "string",
            )
            .slice(0, SNIPPET_LIMITS.maxSnippets)
            .map((s) => {
              const columns = normalizeSnippetColumns(s.columns);
              return {
                id: s.id,
                name: typeof s.name === "string" && s.name.trim() ? s.name.trim() : s.id,
                code: s.code.slice(0, SNIPPET_LIMITS.maxCodeLength),
                enabled: s.enabled !== false,
                // Kept only when set, so a snippet without titles stays four keys long.
                ...(columns ? { columns } : {}),
              };
            })
        : [],
    },
    modules: {
      gsc: bool(m.gsc, d.modules.gsc),
      cwv: bool(m.cwv, d.modules.cwv),
      aiVisibility: bool(m.aiVisibility, d.modules.aiVisibility),
      aiAnalysis: bool(m.aiAnalysis, d.modules.aiAnalysis),
    },
    aiScopes: normalizeAiScopes(partial?.aiScopes),
    categories,
    disabledRules: Array.isArray(partial?.disabledRules)
      ? partial.disabledRules.filter((s) => typeof s === "string")
      : [],
    severityOverrides:
      partial?.severityOverrides && typeof partial.severityOverrides === "object"
        ? Object.fromEntries(
            Object.entries(partial.severityOverrides).filter(([, v]) =>
              v === "error" || v === "warning" || v === "notice",
            ),
          )
        : {},
    ignoreNonIndexable: bool(partial?.ignoreNonIndexable, d.ignoreNonIndexable),
  };
}
