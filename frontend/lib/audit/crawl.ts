/**
 * The audit crawler: fetch pages, extract every fact a rule might need, and probe
 * the domain-level files (robots.txt, llms.txt).
 *
 * Two crawlers, one shape. When CRAWL_SERVICE_URL points at a live crawl4ai service
 * we hand the whole job over — it executes JavaScript, so it can tell us which pages
 * only render content client-side (invisible to AI crawlers). Otherwise we do a
 * breadth-first raw-HTML crawl here: 6 URLs in flight, depth-capped at 3, each page
 * read tag by tag in one pass (lib/html — no DOM parser: an audit crawl must not pull
 * in a heavyweight parser for 2,000 pages, and the markup we care about is shallow).
 *
 * Every fetch failure degrades to a snapshot with statusCode 0 rather than throwing,
 * so one dead URL can never abort an audit.
 *
 * Every hop goes through lib/http/publicUrl: the seeds come from a sitemap and the redirects
 * from the site, so either could name this machine (the app's own API answers GETs on loopback)
 * or the user's network. Only public addresses are fetched, plus `trustHost`: the user's own
 * site when it runs on their dev box, that one host and no other.
 *
 * robots.txt (lib/http/robots) holds for the seeds and for every hop of a redirect as for every link, in both crawlers.
 *
 * Server-only.
 */

import type { IncomingHttpHeaders } from "node:http";
import { envValue } from "@/lib/env-file";
import { countWords, firstMeta, hasMetaPrefix, oneLine, pageReader } from "@/lib/html/page";
import { attr, scanHtml, type HtmlOpenTag } from "@/lib/html/scan";
import { OUR_AGENT } from "@/lib/http/agent";
import { fetchPublic } from "@/lib/http/publicUrl";
import { keepsUsOut, robotsOf } from "@/lib/http/robots";
import { sidecarHeaders } from "@/lib/http/sidecar";
import { compilePatterns, DEFAULT_AUDIT_CONFIG, type AuditCrawlConfig } from "./config";
import type { AiBotStatus, LeftOut, PageLink, PageSnapshot, SiteSnapshot } from "./types";

/**
 * The bots that decide whether you exist inside an AI answer. `critical` marks the
 * ones that gate live retrieval/citation (as opposed to model training, which is a
 * legitimate opt-out rather than a mistake).
 */
const AI_BOTS: Omit<AiBotStatus, "allowed">[] = [
  { bot: "OAI-SearchBot", vendor: "OpenAI", kind: "search", critical: true },
  { bot: "ChatGPT-User", vendor: "OpenAI", kind: "user", critical: true },
  { bot: "GPTBot", vendor: "OpenAI", kind: "training", critical: false },
  { bot: "PerplexityBot", vendor: "Perplexity", kind: "search", critical: true },
  { bot: "Perplexity-User", vendor: "Perplexity", kind: "user", critical: true },
  { bot: "Claude-SearchBot", vendor: "Anthropic", kind: "search", critical: true },
  { bot: "Claude-User", vendor: "Anthropic", kind: "user", critical: true },
  { bot: "ClaudeBot", vendor: "Anthropic", kind: "training", critical: false },
  { bot: "Googlebot", vendor: "Google", kind: "search", critical: true },
  { bot: "Google-Extended", vendor: "Google", kind: "training", critical: false },
  { bot: "CCBot", vendor: "Common Crawl", kind: "training", critical: false },
  { bot: "Bytespider", vendor: "ByteDance", kind: "training", critical: false },
  { bot: "Amazonbot", vendor: "Amazon", kind: "search", critical: false },
  { bot: "Applebot-Extended", vendor: "Apple", kind: "training", critical: false },
];

/** How many redirect hops we follow before calling a chain unresolved. */
const MAX_REDIRECT_HOPS = 5;
/** HTML past this is cut: every fact a rule reads sits long before it. */
const MAX_PAGE_BYTES = 8 * 1024 * 1024;

/** Node's header object as the Headers the extractors read. */
function toHeaders(raw: IncomingHttpHeaders): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(raw)) {
    if (Array.isArray(value)) for (const v of value) headers.append(name, v);
    else if (value != null) headers.set(name, String(value));
  }
  return headers;
}

interface FetchedPage {
  ok: boolean;
  status: number;
  text: string;
  headers: Headers;
  /** [] when the URL resolved directly; `[origin, ...destinations]` when it redirected. */
  chain: string[];
  /** Where the chain actually landed — equals the requested url when there was no redirect. */
  finalUrl: string;
}

/**
 * Never throws — a null result just means "treat this URL as unreachable".
 *
 * Redirects are followed MANUALLY so the hops are observable. With `redirect: "follow"`
 * the platform swallows the chain, `redirectChain` stayed permanently empty and the
 * redirect-chain / redirect-loop / meta-refresh rules could never fire.
 *
 * `status` is the FIRST response's status, so a redirecting URL is still bucketed as a
 * redirect rather than reported as the 200 of its destination. `chain` is empty for a
 * direct hit, and `[origin, ...destinations]` otherwise — the loop rule needs the origin
 * present to notice a URL that redirects back to itself.
 *
 * Each hop is its own fetchPublic, so each is checked before a byte is sent to it. The first
 * address refused (or unreachable) is an unreachable page; a later one ends the chain there,
 * as an unparseable Location does: the redirect is reported, nothing is read from where it led.
 * `mayRead` is asked before every address (robots.txt), and a no is such a refusal.
 */
async function fetchPage(
  url: string,
  timeoutMs = 10_000,
  maxHops = MAX_REDIRECT_HOPS,
  userAgent = OUR_AGENT,
  trustHost?: string,
  mayRead?: (url: string) => Promise<boolean>,
): Promise<FetchedPage | null> {
  const chain: string[] = [];
  let current = url;
  let firstStatus = 0;
  for (let hop = 0; hop <= maxHops; hop++) {
    const res = await fetchPublic(current, { maxBytes: MAX_PAGE_BYTES, timeoutMs, truncate: true, manualRedirects: true, userAgent, trustHost, mayOpen: mayRead });
    if (!res) return hop === 0 ? null : { ok: false, status: firstStatus, text: "", headers: new Headers(), chain, finalUrl: current };
    if (hop === 0) firstStatus = res.status;
    const headers = toHeaders(res.headers);

    const location = res.status >= 300 && res.status < 400 ? headers.get("location") : null;
    if (!location) {
      return {
        ok: res.status >= 200 && res.status < 300,
        status: firstStatus,
        text: res.buf.toString("utf8"),
        headers,
        chain,
        finalUrl: current,
      };
    }

    let next: string;
    try {
      next = new URL(location, current).toString(); // Location may be relative
    } catch {
      break; // unparseable target — treat as the end of the road
    }
    if (!chain.length) chain.push(url);
    chain.push(next);
    // Already visited: a loop. Stop here and let the redirect-loop rule report it.
    if (chain.slice(0, -1).includes(next)) {
      return { ok: false, status: firstStatus, text: "", headers, chain, finalUrl: next };
    }
    current = next;
  }
  // Ran past maxHops without settling — still a redirect finding, just an unresolved one.
  return { ok: false, status: firstStatus, text: "", headers: new Headers(), chain, finalUrl: current };
}

/**
 * Minimal robots.txt group parser. A bot is "blocked" only by a blanket
 * `Disallow: /` (or `/*`) — path-level disallows are normal and not an audit finding.
 */
function parseRobots(text: string): AiBotStatus[] {
  const groups = new Map<string, string[]>();
  let disallows: string[] = [];
  let agents: string[] = [];

  const flush = () => {
    for (const agent of agents) {
      groups.set(agent.toLowerCase(), [...(groups.get(agent.toLowerCase()) ?? []), ...disallows]);
    }
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const match = line.match(/^(user-agent|disallow|allow)\s*:\s*(.*)$/i);
    if (!match) continue;
    const directive = match[1].toLowerCase();
    const value = match[2].trim();
    if (directive === "user-agent") {
      // A User-agent line after rules ends the previous group.
      if (disallows.length) {
        flush();
        disallows = [];
        agents = [];
      }
      agents.push(value);
    } else if (directive === "disallow" && value) {
      disallows.push(value);
    }
  }
  if (agents.length) flush();

  return AI_BOTS.map((bot) => {
    const rules = groups.get(bot.bot.toLowerCase()) ?? groups.get("*");
    return { ...bot, allowed: !(rules && rules.some((p) => p === "/" || p === "/*")) };
  });
}

/**
 * Domain-level probe: robots.txt, llms.txt, and entity/trust signals from the crawl.
 * `trustHost` as for crawlSite.
 */
export async function inspectSite(domain: string, pages: PageSnapshot[], trustHost?: string): Promise<SiteSnapshot> {
  const base = `https://${domain}`;
  // One page or file at a time, so only what the site keeps from us by name is left out.
  const get = (path: string) => fetchPage(`${base}${path}`, undefined, undefined, undefined, trustHost, async (url) => !(await keepsUsOut(url, trustHost)));
  const robots = await get("/robots.txt");
  const aiBots = robots?.ok
    ? parseRobots(robots.text)
    : AI_BOTS.map((bot) => ({ ...bot, allowed: true }));

  const llms = await get("/llms.txt");
  const llmsFull = await get("/llms-full.txt");
  // llmstxt.org shape: an H1 name (BOM-tolerant) plus at least one blockquote.
  const llmsValid = !!llms?.ok && /^﻿?#\s+\S/m.test(llms.text) && />/.test(llms.text);

  const urls = pages.map((p) => p.url.toLowerCase());

  return {
    domain,
    robotsFound: !!robots?.ok,
    aiBots,
    llmsTxt: { found: !!llms?.ok, valid: llmsValid, fullFound: !!llmsFull?.ok },
    hasAbout: urls.some((u) => /\/(about|about-us|company)\b/.test(u)),
    hasContact: urls.some((u) => /\/(contact|contact-us)\b/.test(u)),
    orgSchema: pages.some((p) => p.schemaTypes.some((t) => /organization/i.test(t))),
    orgSameAs: pages.some((p) => p.jsonLd.some((ld) => /sameAs/i.test(JSON.stringify(ld)))),
    multiLang: pages.some((p) => p.hreflang.length > 0),
  };
}

/** A fully-defaulted snapshot — the single source of truth for a page's shape. */
export function emptyPage(url: string, overrides: Partial<PageSnapshot> = {}): PageSnapshot {
  return {
    url,
    finalUrl: url,
    statusCode: 200,
    redirectChain: [],
    contentType: "text/html",
    contentEncoding: null,
    cacheControl: null,
    xRobotsTag: null,
    lastModified: null,
    hsts: false,
    https: url.startsWith("https://"),
    mixedContent: false,
    title: "",
    metaDescription: "",
    metaRobots: "",
    canonical: "",
    hreflang: [],
    lang: "",
    h1: [],
    h2: [],
    h3: [],
    wordCount: 0,
    textRatio: 0,
    htmlSize: 0,
    loadMs: 0,
    lcp: null,
    cls: null,
    images: [],
    internalLinks: [],
    externalLinks: [],
    jsonLd: [],
    schemaTypes: [],
    hasOpenGraph: false,
    hasTwitterCard: false,
    viewport: false,
    doctype: false,
    charset: null,
    contentOnlyInJs: false,
    renderedTitleDiff: false,
    renderedH1Diff: false,
    renderedCanonicalDiff: false,
    hasSemanticMain: false,
    questionHeadings: 0,
    hasSummaryBlock: false,
    hasTables: false,
    hasLists: false,
    statsCount: 0,
    author: null,
    publishedDate: null,
    modifiedDate: null,
    crawlDepth: 0,
    inSitemap: false,
    ...overrides,
  };
}

/** The optional crawl4ai sidecar. Empty string means "not configured". */
async function crawlServiceUrl(): Promise<string> {
  return (process.env.CRAWL_SERVICE_URL || (await envValue("CRAWL_SERVICE_URL")) || "").replace(
    /\/$/,
    "",
  );
}

/** Fast liveness probe — 2.5s, because the fallback crawler is always available. */
export async function crawlServiceUp(): Promise<boolean> {
  const base = await crawlServiceUrl();
  if (!base) return false;
  try {
    return (await fetch(`${base}/health`, { signal: AbortSignal.timeout(2500) })).ok;
  } catch {
    return false;
  }
}

export interface RemoteCrawlInput {
  domain: string;
  seeds: string[];
  maxPages: number;
  /** Same knobs as the built-in crawler, so both paths honour one config. */
  config?: Partial<AuditCrawlConfig>;
  /** As for crawlSite: the user's own dev-box host, the one private host the sidecar may open (allow_host). */
  trustHost?: string;
}

export interface RemoteCrawlStatus {
  status: string;
  done: number;
  total: number;
  pages?: PageSnapshot[];
  site?: SiteSnapshot;
  error?: string | null;
  /** What robots.txt kept out. Empty until something was. */
  robots?: Partial<LeftOut>;
}

/** Hands the crawl to crawl4ai; null means "fall back to the built-in crawler". */
export async function startRemoteCrawl(input: RemoteCrawlInput): Promise<string | null> {
  const base = await crawlServiceUrl();
  if (!base) return null;
  try {
    const res = await fetch(`${base}/audit/crawl`, {
      method: "POST",
      headers: sidecarHeaders(base),
      body: JSON.stringify({
        domain: input.domain,
        seeds: input.seeds,
        max_pages: input.maxPages,
        ...(input.trustHost ? { allow_host: input.trustHost } : {}),
        ...(input.config
          ? {
              max_depth: input.config.maxDepth,
              concurrency: input.config.concurrency,
              timeout_ms: input.config.timeoutMs,
              delay_ms: input.config.delayMs,
              user_agent: input.config.userAgent,
              include_subdomains: input.config.includeSubdomains,
              include_patterns: input.config.includePatterns,
              exclude_patterns: input.config.excludePatterns,
              snippets: input.config.snippets,
              respect_robots: input.config.respectRobots,
            }
          : {}),
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    return ((await res.json()) as { job_id?: string }).job_id ?? null;
  } catch {
    return null;
  }
}

export async function remoteCrawlStatus(jobId: string): Promise<RemoteCrawlStatus | null> {
  const base = await crawlServiceUrl();
  if (!base) return null;
  try {
    const res = await fetch(`${base}/audit/crawl/${jobId}`, { headers: sidecarHeaders(base, {}), signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return null;
    return (await res.json()) as RemoteCrawlStatus;
  } catch {
    return null;
  }
}

/** Tags whose src/href makes an https page mixed content when it is plain http. */
const MIXED_TAGS = new Set(["img", "script", "link"]);

/** An http:// address in the tag's src or href, or one like them (data-src), as the crawler checks. */
function loadsOverHttp(tag: HtmlOpenTag): boolean {
  for (const name of tag.attrs.keys()) {
    if ((name.endsWith("src") || name.endsWith("href")) && /^\s*http:\/\//i.test(attr(tag, name) ?? "")) return true;
  }
  return false;
}

/**
 * The date a tag states in its `content`, under whichever attribute names it: Open Graph's
 * property="article:published_time", microdata's itemprop="datePublished" (on any tag), RDFa's
 * property="schema:datePublished". `names` in lower case.
 */
function statedDate(tag: HtmlOpenTag, names: string[]): string {
  if (!tag.attrs.has("content")) return "";
  for (const key of ["property", "name", "itemprop"]) {
    const value = attr(tag, key)?.toLowerCase();
    if (value && names.some((name) => value.endsWith(name))) return (attr(tag, "content") ?? "").trim();
  }
  return "";
}

/**
 * Every fact the rules need from one HTML response, read in one pass over its tags and text
 * (lib/html), as crawler/extract.py reads them for the crawl4ai crawl. Exported for its tests.
 */
export function parsePage(
  url: string,
  statusCode: number,
  headers: Headers,
  html: string,
  depth: number,
  inSitemap: boolean,
  loadMs: number,
  domain: string,
  redirectChain: string[] = [],
  finalUrl: string = url,
): PageSnapshot {
  const { page, see } = pageReader(html);
  const images: PageSnapshot["images"] = [];
  const internalLinks: PageLink[] = [];
  const externalLinks: PageLink[] = [];
  const jsonLd: unknown[] = [];
  const schemaTypes: string[] = [];
  const pageText: string[] = [];
  const https = url.startsWith("https://");
  let mixedContent = false;
  let hasSemanticMain = false;
  let hasTables = false;
  let hasLists = false;
  let publishedDate = "";
  let modifiedDate = "";

  let link: { href: string; nofollow: boolean; text: string[] } | null = null;
  // At </a>, or the next <a>: links don't nest.
  const endLink = () => {
    if (!link) return;
    const { href, nofollow, text } = link;
    (href.includes(domain) ? internalLinks : externalLinks).push({
      href,
      anchor: oneLine(text.join(" ")).slice(0, 120),
      nofollow,
      position: "content",
    });
    link = null;
  };
  let isJsonLd = false;

  for (const token of scanHtml(html)) {
    see(token);
    if (token.type === "text") {
      const text = html.slice(token.start, token.end);
      pageText.push(text);
      link?.text.push(text);
    } else if (token.type === "raw") {
      // Only a script that is closed: a cut-off block is not structured data.
      if (!isJsonLd || token.name !== "script" || !html.startsWith("</", token.end)) continue;
      try {
        const parsed: unknown = JSON.parse(html.slice(token.start, token.end));
        jsonLd.push(parsed);
        const types = (Array.isArray(parsed) ? parsed : [parsed]).flatMap(
          (node: { "@type"?: unknown } | null) =>
            node && node["@type"] ? [String(node["@type"])] : [],
        );
        schemaTypes.push(...types);
      } catch {
        // Malformed JSON-LD is common; it just doesn't count as structured data.
      }
    } else if (token.type === "close") {
      if (token.name === "a") endLink();
    } else {
      const { name } = token;
      if (https && !mixedContent && MIXED_TAGS.has(name)) mixedContent = loadsOverHttp(token);
      publishedDate ||= statedDate(token, ["article:published_time", "datepublished"]);
      modifiedDate ||= statedDate(token, ["article:modified_time", "datemodified"]);
      if (name === "a") {
        endLink();
        const raw = attr(token, "href");
        if (!raw || raw.includes("#") || /^\s*(mailto:|tel:|javascript:)/i.test(raw)) continue;
        const href = (() => {
          try {
            return new URL(raw, url).href;
          } catch {
            return raw;
          }
        })();
        link = { href, nofollow: /nofollow/i.test(attr(token, "rel") ?? ""), text: [] };
      } else if (name === "img") {
        images.push({ src: attr(token, "src") ?? "", alt: attr(token, "alt") });
      } else if (name === "script") {
        isJsonLd = (attr(token, "type") ?? "").trim().toLowerCase() === "application/ld+json";
      } else if (name === "main" || name === "article") hasSemanticMain = true;
      else if (name === "table") hasTables = true;
      else if (name === "ul" || name === "ol") hasLists = true;
    }
  }
  endLink();

  const { h1, h2, h3 } = page;
  const text = oneLine(pageText.join(" "));
  const lower = html.toLowerCase();

  return emptyPage(url, {
    finalUrl,
    redirectChain,
    statusCode,
    contentType: headers.get("content-type") ?? "text/html",
    contentEncoding: headers.get("content-encoding"),
    cacheControl: headers.get("cache-control"),
    xRobotsTag: headers.get("x-robots-tag"),
    lastModified: headers.get("last-modified"),
    hsts: !!headers.get("strict-transport-security"),
    https,
    mixedContent,
    title: page.title,
    metaDescription: firstMeta(page.names, "description"),
    metaRobots: firstMeta(page.names, "robots").toLowerCase(),
    canonical: page.canonical,
    hreflang: page.hreflang,
    lang: page.lang,
    h1,
    h2,
    h3,
    wordCount: countWords(text),
    textRatio: html.length ? Math.min(1, text.length / html.length) : 0,
    htmlSize: html.length,
    loadMs,
    images,
    internalLinks,
    externalLinks,
    jsonLd,
    schemaTypes: [...new Set(schemaTypes)],
    hasOpenGraph: hasMetaPrefix(page.properties, "og:"),
    hasTwitterCard: hasMetaPrefix(page.names, "twitter:"),
    viewport: page.names.has("viewport"),
    doctype: /<!doctype html/i.test(html),
    charset: page.charset,
    hasSemanticMain,
    questionHeadings: [...h2, ...h3].filter((h) =>
      /^(how|what|why|which|who|when|where|can|does|is|are|should|will)\b/i.test(h),
    ).length,
    hasSummaryBlock: /(tl;dr|key takeaways|in summary|summary:)/i.test(lower),
    hasTables,
    hasLists,
    statsCount: (text.match(/\b\d+(\.\d+)?\s?(%|percent|million|billion|x)\b/gi) ?? []).length,
    author:
      firstMeta(page.names, "author") || (/"@type"\s*:\s*"Person"/i.test(html) ? "author" : null),
    publishedDate:
      firstMeta(page.properties, "article:published_time") ||
      publishedDate ||
      (lower.match(/"datepublished"\s*:\s*"([^"]+)"/)?.[1] ?? null),
    modifiedDate:
      firstMeta(page.properties, "article:modified_time") ||
      modifiedDate ||
      (lower.match(/"datemodified"\s*:\s*"([^"]+)"/)?.[1] ?? null),
    crawlDepth: depth,
    inSitemap,
  });
}

export interface CrawlInput {
  domain: string;
  seeds: string[];
  maxPages: number;
  /** Normalised URLs found in the sitemap, for the `inSitemap` flag. */
  inSitemap: Set<string>;
  /** Tuning. Omitted fields fall back to DEFAULT_AUDIT_CONFIG.crawl. */
  config?: Partial<AuditCrawlConfig>;
  /**
   * The one host (host:port) that may be fetched although it is not public: the user's own site
   * on their dev box (lib/http/publicUrl privateHostOf). Every other address must be public.
   */
  trustHost?: string;
  /** Filled in as the crawl goes: what robots.txt kept out of it. */
  leftOut?: LeftOut;
}

/**
 * Is `href` on the site we're auditing?
 *
 * This used to be `href.includes(domain)`, which matched any URL merely *containing* the
 * domain as a substring — `https://evil.com/?ref=example.com` crawled as if it were ours. A site
 * typed with a port (localhost:3000) is that port only.
 */
function sameSite(href: string, domain: string, includeSubdomains: boolean): boolean {
  try {
    const u = new URL(href);
    const host = (/:\d+$/.test(domain) ? u.host : u.hostname).toLowerCase().replace(/^www\./, "");
    const base = domain.toLowerCase().replace(/^www\./, "");
    return includeSubdomains ? host === base || host.endsWith(`.${base}`) : host === base;
  } catch {
    return false;
  }
}

/** The dedupe key for "have we already queued this URL?". */
function seenKey(href: string, ignoreQueryStrings: boolean): string {
  if (!ignoreQueryStrings) return href;
  try {
    const u = new URL(href);
    u.search = "";
    u.hash = "";
    return u.toString();
  } catch {
    return href;
  }
}

/**
 * Built-in breadth-first crawl. Every limit — wave size, depth, timeout, politeness delay,
 * user-agent, URL filters — comes from the caller's config rather than a literal, so the
 * switches in the audit form actually change how the crawl behaves.
 */
export async function crawlSite(
  input: CrawlInput,
  onProgress?: (done: number, total: number) => void,
): Promise<PageSnapshot[]> {
  const cfg = { ...DEFAULT_AUDIT_CONFIG.crawl, ...(input.config ?? {}) };
  const { domain } = input;
  const maxPages = input.maxPages ?? cfg.maxPages;
  const include = compilePatterns(cfg.includePatterns);
  const exclude = compilePatterns(cfg.excludePatterns);

  const leftOut = Object.assign(input.leftOut ?? {}, { skipped: 0, home: false, named: false });
  const refused = new Set<string>();
  /** What robots.txt says of an address. Asked for the seeds, every link and every redirect. */
  const mayRead = async (url: string): Promise<boolean> => {
    if (refused.has(url)) return false;
    const why = (await robotsOf(url, input.trustHost)).refuses(url, { agent: cfg.userAgent, respect: cfg.respectRobots });
    if (!why) return true;
    refused.add(url);
    leftOut.skipped = refused.size;
    leftOut.home ||= new URL(url).pathname === "/";
    leftOut.named ||= why === "named";
    return false;
  };

  /** Every gate a candidate URL must pass before it enters the frontier. */
  const allowed = (href: string): boolean => {
    if (!/^https?:/.test(href)) return false;
    if (!sameSite(href, domain, cfg.includeSubdomains)) return false;
    if (include.length && !include.some((re) => re.test(href))) return false;
    if (exclude.some((re) => re.test(href))) return false;
    return true;
  };

  // Some at a time: a sitemap can name many hosts, each with a robots.txt of its own.
  const queue: { url: string; depth: number }[] = [];
  for (let i = 0; i < input.seeds.length; i += 20) {
    const some = input.seeds.slice(i, i + 20);
    const may = await Promise.all(some.map(mayRead));
    some.forEach((url, at) => may[at] && queue.push({ url, depth: 0 }));
  }
  const seen = new Set(queue.map((q) => seenKey(q.url, cfg.ignoreQueryStrings)));
  const pages: PageSnapshot[] = [];

  while (queue.length && pages.length < maxPages) {
    const wave = queue.splice(0, cfg.concurrency);
    const results = await Promise.all(
      wave.map(async ({ url, depth }) => {
        const started = Date.now();
        const res = await fetchPage(url, cfg.timeoutMs, cfg.maxRedirectHops, cfg.userAgent, input.trustHost, mayRead);
        const loadMs = Date.now() - started;
        return res
          ? parsePage(
              url,
              res.status,
              res.headers,
              res.text,
              depth,
              input.inSitemap.has(url),
              loadMs,
              domain,
              res.chain,
              res.finalUrl,
            )
          : emptyPage(url, { statusCode: 0, crawlDepth: depth, inSitemap: input.inSitemap.has(url) });
      }),
    );

    for (const page of results) {
      pages.push(page);
      if (pages.length >= maxPages) break;
      // A redirect row carries no content of its own — queue where it landed so the
      // destination is crawled and scored as its own page.
      const finalKey = seenKey(page.finalUrl, cfg.ignoreQueryStrings);
      if (page.finalUrl !== page.url && !seen.has(finalKey) && allowed(page.finalUrl) && (await mayRead(page.finalUrl))) {
        seen.add(finalKey);
        queue.push({ url: page.finalUrl, depth: page.crawlDepth });
      }
      if (page.crawlDepth >= cfg.maxDepth) continue;
      for (const link of page.internalLinks) {
        if (pages.length + queue.length >= 2 * maxPages) break;
        const key = seenKey(link.href, cfg.ignoreQueryStrings);
        if (seen.has(key) || !allowed(link.href) || !(await mayRead(link.href))) continue;
        seen.add(key);
        queue.push({ url: link.href, depth: page.crawlDepth + 1 });
      }
    }
    onProgress?.(pages.length, Math.min(maxPages, pages.length + queue.length));
    if (cfg.delayMs && queue.length) await new Promise((r) => setTimeout(r, cfg.delayMs));
  }
  return pages;
}
