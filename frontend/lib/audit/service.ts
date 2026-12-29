/**
 * Orchestrates one full site audit: discover URLs → crawl → enrich → score.
 *
 * Everything past the crawl is best-effort. Sitemaps need a connected GSC property,
 * Core Web Vitals and AI visibility need DataForSEO credentials, and the JS-rendering
 * crawler needs CRAWL_SERVICE_URL — when any of those are missing the audit still
 * completes, just with fewer signals. That's why almost every await here is wrapped
 * in a catch that yields null instead of propagating.
 *
 * Progress is pushed through a callback rather than returned, because the caller
 * (lib/audit/jobs.ts) polls it from a separate HTTP request.
 *
 * Server-only.
 */

import { spendHeld } from "@/lib/ai/no-spend";
import { dataForSeoConfigured } from "@/lib/dataforseo/client";
import { usd } from "@/lib/dataforseo/prices";
import { dfsBalance } from "@/lib/dataforseo/tasks";
import { fetchSitemapUrls, getAccessToken, listSitemaps, searchAnalytics } from "@/lib/gsc/google";
import { privateHostOf } from "@/lib/http/publicUrl";
import {
  crawlServiceUp,
  crawlSite,
  emptyPage,
  inspectSite,
  remoteCrawlStatus,
  startRemoteCrawl,
} from "./crawl";
import { normalizeAuditConfig } from "./config";
import { demoAuditReport } from "./demo";
import { normalizeDomain } from "./domain";
import { readAny } from "./outcome";
import { buildAuditReport, normalizeUrl } from "./report";
import { approvalMatches, planAiScopes } from "./mentions/plan";
import { sendLive } from "./mentions/live";
import { cleanError, notRun, runAiScopes } from "./mentions/run";
import { aiVisibility, lighthouse, readPromptList } from "./vitals";
import type { AuditConfig } from "./config";
import type {
  AiScopesResult,
  AiVisibilitySummary,
  AuditInput,
  AuditProgress,
  AuditReport,
  CrawlSource,
  CrawlTier,
  CwvRow,
  GscPageRow,
  LeftOut,
  LighthouseResult,
  PageSnapshot,
  SiteSnapshot,
} from "./types";

const DEFAULT_MAX_PAGES = 150;
/**
 * crawl4ai is polled for as long as it keeps making progress: a 1,000-page rendered (deep) crawl
 * legitimately runs 10–30 minutes. A fixed 20-minute budget threw a nearly finished rendered crawl
 * away and started over on the built-in crawler. We give up only when the job stops advancing or
 * the crawler stops answering.
 */
const REMOTE_POLL_INTERVAL_MS = 2000;
const REMOTE_STALL_MS = 5 * 60_000;
const REMOTE_MAX_FAILED_POLLS = 5;
/** Lighthouse is slow and metered — only the shallowest handful of pages get it. */
const CWV_PAGE_LIMIT = 8;

// It lives in ./domain so the page can share it; re-exported so routes and jobs.ts keep
// importing it from here.
export { normalizeDomain };

/**
 * Seed URLs for the crawl: always the homepage, plus everything in the sitemaps we
 * can reach — via GSC's submitted sitemaps if the property is connected, otherwise a
 * blind /sitemap.xml probe. A <loc> on this machine or a private network is dropped
 * (fetchSitemapUrls), unless it is on `trustHost`.
 */
async function discoverSeeds(
  domain: string,
  siteUrl: string | null,
  accessToken: string | null,
  trustHost?: string,
): Promise<{ seeds: string[]; inSitemap: Set<string> }> {
  const home = `https://${domain}/`;
  const urls = new Set<string>([home]);
  try {
    if (siteUrl && accessToken) {
      for (const sitemap of (await listSitemaps(accessToken, siteUrl)).slice(0, 10)) {
        (await fetchSitemapUrls(sitemap.path, { maxUrls: 2000, trustHost })).forEach((u) => urls.add(u));
      }
    }
    // Nothing came back from GSC (or it isn't connected) — try the conventional path.
    if (urls.size <= 1) {
      (await fetchSitemapUrls(`https://${domain}/sitemap.xml`, { maxUrls: 2000, trustHost })).forEach((u) =>
        urls.add(u),
      );
    }
  } catch {
    // A broken/absent sitemap just means we crawl from the homepage.
  }
  return { seeds: [...urls], inSitemap: new Set([...urls].map(normalizeUrl)) };
}

/** Last 28 days of GSC page data, ending 3 days back (GSC data lags ~2-3 days). */
async function gscPages(
  siteUrl: string | null,
  accessToken: string | null,
): Promise<GscPageRow[] | undefined> {
  if (!siteUrl || !accessToken) return undefined;
  try {
    const day = (d: Date) => d.toISOString().slice(0, 10);
    const end = new Date();
    end.setUTCDate(end.getUTCDate() - 3);
    const start = new Date(end);
    start.setUTCDate(end.getUTCDate() - 27);

    const rows = await searchAnalytics(accessToken, siteUrl, {
      startDate: day(start),
      endDate: day(end),
      dimensions: ["page"],
      rowLimit: 25000,
    });
    return rows
      .map((row) => ({
        url: row.keys?.[0] ?? "",
        clicks: row.clicks ?? 0,
        impressions: row.impressions ?? 0,
        position: row.position ?? 0,
      }))
      .filter((row) => row.url);
  } catch {
    return undefined;
  }
}

/**
 * Runs the whole pipeline. Never throws for missing integrations — only for bugs. Nothing is paid for before a page of the
 * site was read: a typing mistake costs nothing.
 */
export async function runAudit(
  input: AuditInput,
  onProgress?: (progress: AuditProgress) => void,
): Promise<AuditReport> {
  const domain = normalizeDomain(input.target || input.siteUrl || "");
  if (!domain) return demoAuditReport("acme.com");

  // `maxPages` on the input is the legacy knob; when present it wins so old callers
  // keep their behaviour, otherwise the config decides.
  const config = normalizeAuditConfig({
    ...input.config,
    crawl: { ...input.config?.crawl, ...(input.maxPages ? { maxPages: input.maxPages } : {}) },
  });
  const maxPages = config.crawl.maxPages;
  const accessToken =
    input.siteUrl && config.modules.gsc ? await getAccessToken().catch(() => null) : null;
  const hasDataForSeo =
    (config.modules.cwv || config.modules.aiVisibility) && (await dataForSeoConfigured());
  const startedAt = Date.now();
  // The user's own site may live on their dev box: that one host is crawled wherever it is, but
  // only for a target the user chose (trustTarget). Everything else must be on the public web.
  const trustHost = input.trustTarget ? await privateHostOf(domain) : undefined;

  onProgress?.({ phase: "Discovering URLs", done: 0, total: 0 });
  const { seeds, inSitemap } = await discoverSeeds(domain, input.siteUrl, accessToken, trustHost);

  let pages: PageSnapshot[] = [];
  let siteFromRemote: SiteSnapshot | undefined;
  let tier: CrawlTier = "dfs";
  let source: CrawlSource = "builtin";
  let leftOut: LeftOut = { skipped: 0, home: false, named: false };

  if (config.crawl.renderJs && (await crawlServiceUp())) {
    const jobId = await startRemoteCrawl({ domain, seeds, maxPages, config: config.crawl, trustHost });
    if (jobId) {
      onProgress?.({ phase: "Crawling and rendering JavaScript", done: 0, total: maxPages });
      let lastDone = -1;
      let lastProgressAt = Date.now();
      let failedPolls = 0;
      for (;;) {
        const status = await remoteCrawlStatus(jobId);
        if (!status) {
          // One slow answer while it renders is not a dead crawler.
          if (++failedPolls >= REMOTE_MAX_FAILED_POLLS) {
            console.warn("[audit] crawl4ai stopped answering → built-in crawler");
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, REMOTE_POLL_INTERVAL_MS));
          continue;
        }
        failedPolls = 0;
        if (status.done !== lastDone) {
          lastDone = status.done;
          lastProgressAt = Date.now();
        }
        onProgress?.({
          phase: "Crawling and rendering JavaScript",
          done: status.done,
          total: status.total || maxPages,
        });
        if (status.status === "done") {
          pages = status.pages ?? [];
          siteFromRemote = status.site;
          leftOut = { skipped: Number(status.robots?.skipped) || 0, home: status.robots?.home === true, named: status.robots?.named === true };
          // Claim the JS-rendered tier only once it actually delivered pages. Setting it
          // when the job merely *started* made a fallback crawl report itself as rendered,
          // so the JS tab described pages that were never rendered.
          if (pages.length) {
            tier = "full";
            source = "crawl4ai";
          }
          break;
        }
        if (status.status === "error") {
          console.warn(`[audit] crawl4ai job failed (${String(status.error ?? "").slice(0, 160)}) → built-in crawler`);
          break;
        }
        if (Date.now() - lastProgressAt > REMOTE_STALL_MS) {
          console.warn(`[audit] crawl4ai made no progress for ${REMOTE_STALL_MS / 60_000} min at ${status.done} pages → built-in crawler`);
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, REMOTE_POLL_INTERVAL_MS));
      }
    }
  }

  // A site whose robots.txt kept the crawler out isn't tried again: the built-in one goes by the same rules.
  if (!pages.length && !leftOut.home) {
    onProgress?.({ phase: "Crawling", done: 0, total: maxPages });
    pages = await crawlSite({ domain, seeds, maxPages, inSitemap, config: config.crawl, trustHost, leftOut }, (done, total) =>
      onProgress?.({ phase: "Crawling", done, total }),
    );
  }
  const read = readAny(pages);
  // Even a totally unreachable host produces a report — one page with status 0. One that robots.txt closed has none:
  // nobody asked for its pages, so nothing failed.
  if (!pages.length && leftOut.home) source = "unknown";
  else if (!pages.length) pages = [emptyPage(`https://${domain}/`, { statusCode: 0 })];

  onProgress?.({ phase: "Checking robots & llms.txt", done: pages.length, total: pages.length });
  const site = siteFromRemote ?? (await inspectSite(domain, pages, trustHost));

  let cwv: CwvRow[] = [];

  if (hasDataForSeo && config.modules.cwv) {
    onProgress?.({ phase: "Core Web Vitals", done: pages.length, total: pages.length });
    const targets = [...pages]
      .filter((p) => p.statusCode >= 200 && p.statusCode < 300)
      .sort((a, b) => a.crawlDepth - b.crawlDepth)
      .slice(0, CWV_PAGE_LIMIT);

    const lighthouseResults = await Promise.all(targets.map((p) => lighthouse(p.url).catch(() => null)));

    const measured = lighthouseResults.filter((r): r is LighthouseResult => !!r);
    cwv = measured.map((r) => ({
      url: r.url,
      performance: r.performance,
      accessibility: r.accessibility,
      bestPractices: r.bestPractices,
      seo: r.seo,
      lcp: r.lcp,
      cls: r.cls,
      tbt: r.tbt,
    }));

    // Feed the real LCP/CLS back into the snapshots so the poor-lcp rule can fire.
    const byUrl = new Map(pages.map((p) => [normalizeUrl(p.url), p]));
    for (const result of measured) {
      const page = byUrl.get(normalizeUrl(result.url));
      if (!page) continue;
      page.lcp = result.lcp;
      page.cls = result.cls;
    }
  }

  const gscRows = config.modules.gsc ? await gscPages(input.siteUrl, accessToken) : [];

  onProgress?.({ phase: "Scoring", done: pages.length, total: pages.length });
  const report = buildAuditReport({
    target: domain,
    siteUrl: input.siteUrl,
    pages,
    site,
    gscRows,
    cwv,
    tier,
    config,
    // The full declared set, so sitemap reconciliation can report URLs the crawl
    // never reached — which don't appear in `pages` at all.
    sitemapUrls: inSitemap,
    crawl: {
      jsRendered: source === "crawl4ai",
      durationMs: Date.now() - startedAt,
      source,
      ...(leftOut.skipped ? { robots: leftOut } : {}),
    },
  });

  // AI visibility reads the scored pages (which are indexable) and the Search Console join, so it runs
  // last. Nothing in the scores depends on it.
  report.aiVisibility = await aiVisibilityOf({
    domain,
    config,
    approved: input.aiApproved,
    dataForSeo: hasDataForSeo,
    unread: !read,
    pages: report.pages,
    gsc: gscRows && gscRows.length ? gscRows : null,
    onPhase: (phase) => onProgress?.({ phase, done: pages.length, total: pages.length }),
  });
  report.crawl = { ...report.crawl, durationMs: Date.now() - startedAt };
  return report;
}

const NOTHING = { mentions: [], total: 0, totalVolume: 0 };
const UNREAD_NOTE = "Not run: no page of the site could be read, so nothing was spent on it.";

/** A scopes result where nothing ran, each picked scope saying why. */
function nothingRan(config: AuditConfig, note: string, spent = 0, approved = 0): AiScopesResult {
  const plan = planAiScopes(config.aiScopes, true);
  return {
    market: plan.market,
    approved,
    spent,
    scopes: notRun(config.aiScopes, note),
    summary: null,
    pages: [],
    fullSiteOther: 0,
    exactList: null,
    exactListSize: 0,
    sections: [],
    readNotCited: null,
    prompts: [],
  };
}

/**
 * The AI Visibility module. With an approval from the Site Audits page that matches the plan priced
 * from this config, every picked scope runs inside it. Without one (AI chat, which asked the user on
 * its own card, and older callers) only the prompt list runs, as it always did, and the scopes say they
 * need the page. Unattended runs (withoutSpend) spend nothing.
 */
async function aiVisibilityOf(args: {
  domain: string;
  config: AuditConfig;
  approved: number | undefined;
  dataForSeo: boolean;
  /** No page of the site could be read. */
  unread: boolean;
  pages: { url: string; statusCode: number; indexable: boolean }[];
  gsc: GscPageRow[] | null;
  onPhase: (phase: string) => void;
}): Promise<AiVisibilitySummary> {
  const { domain, config } = args;
  if (!config.modules.aiVisibility) return { available: false, reason: "off", ...NOTHING };
  if (!args.dataForSeo) return { available: false, reason: "not_configured", ...NOTHING };
  if (spendHeld()) return { available: false, reason: "held", ...NOTHING };
  if (args.unread) return { available: true, ...NOTHING, error: null, scopes: nothingRan(config, UNREAD_NOTE, 0, args.approved ?? 0) };
  const plan = planAiScopes(config.aiScopes, true);
  const market = { locationName: plan.market.locationName, languageCode: plan.market.languageCode };

  if (args.approved === undefined) {
    let list: Awaited<ReturnType<typeof aiVisibility>> | null = null;
    let error: string | null = null;
    if (config.aiScopes.promptList) {
      args.onPhase("AI visibility");
      try {
        list = await aiVisibility(domain, market);
      } catch (err) {
        error = cleanError(String((err as Error)?.message ?? err));
      }
    }
    const scopes = nothingRan({ ...config, aiScopes: { ...config.aiScopes, promptList: false } }, "Not run: these scopes run only from the Site Audits page, after you see their price.", list?.cost ?? 0);
    if (config.aiScopes.promptList) scopes.scopes.promptList = { state: list ? "ran" : "failed", cost: list?.cost ?? 0, calls: 1, ...(error ? { error } : {}) };
    return { available: true, ...(list ?? NOTHING), error, scopes };
  }

  if (!approvalMatches(args.approved, plan)) {
    return { available: true, ...NOTHING, error: null, scopes: nothingRan(config, "Not run: the approved amount didn't match this run's price, so nothing was spent.") };
  }
  if (!plan.on) return { available: true, ...NOTHING, error: null, scopes: nothingRan(config, "") };

  // Free. A balance it cannot read is no reason to stop: DataForSEO refuses for itself.
  const balance = await dfsBalance().catch(() => null);
  if (balance != null && balance < plan.total) {
    return { available: true, ...NOTHING, error: null, scopes: nothingRan(config, `Not run: your DataForSEO balance is ${usd(balance)}, and this could cost up to ${usd(plan.total)}. Nothing was spent.`, 0, args.approved) };
  }

  args.onPhase("AI visibility");
  const out = await runAiScopes({
    domain,
    config: config.aiScopes,
    approved: args.approved,
    pages: args.pages,
    gsc: args.gsc,
    send: sendLive,
    readPromptList,
    onPhase: args.onPhase,
  });
  const list = out.promptList;
  return {
    available: true,
    mentions: list?.mentions ?? [],
    total: list?.total ?? 0,
    totalVolume: list?.totalVolume ?? 0,
    cost: list?.cost ?? null,
    error: out.promptListError,
    scopes: out.result,
  };
}
