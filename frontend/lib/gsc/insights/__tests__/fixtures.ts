// Shared fixtures for the insights tests. Not a test file: run.mjs only runs *.test.ts.
//
// A small but realistic Search Console property (example.com): query×page rows for two 28-day
// windows with every kind of mover (a 79 → 6 ranking loss, a 3 → 0 query that vanished, demand and
// CTR drops, ties), new keywords, a page fed only by anonymized queries, a sitemap with <lastmod>,
// and a stubbed Google (fetch) that answers the calls the engine makes and records them.
import { setPlanTestOverrides } from "@/lib/ai/plans/index";
import { setPublicUrlTestHooks } from "@/lib/http/publicUrl";
import { forgetRobots } from "@/lib/http/robots";
import { PLAN_CAPABILITIES, type PlanProvider, type PlanRequest } from "@/lib/ai/plans/types";
import { addDays, expectedDataThrough, windowsEndingOn, type InsightWindows } from "../compute";
import type { QueryPageRow, SearchAnalyticsRow } from "@/lib/gsc/types";

export const SITE = "sc-domain:example.com";
export const BASE = "https://example.com";
export const APP = "android-app://com.example.app";

export const row = (query: string, page: string, clicks: number, impressions: number, position: number): QueryPageRow => ({
  query,
  page: page.startsWith("http") ? page : `${BASE}${page}`,
  clicks,
  impressions,
  ctr: impressions ? clicks / impressions : 0,
  position,
});

/** The previous window: sorted by clicks like Google sends it. */
export function previousRows(): QueryPageRow[] {
  return [
    row("best seo tools", "/blog/seo-tools", 79, 2400, 3.1),
    row("keyword research guide", "/blog/keyword-research", 49, 1500, 5.0),
    row("meta description length", "/blog/meta-description", 33, 2000, 4.2),
    row("tie alpha", "/blog/tie-alpha", 20, 400, 6.0),
    row("tie beta", "/blog/tie-beta", 15, 300, 6.0),
    row("tie gamma", "/blog/tie-gamma", 15, 300, 6.0),
    row("ai seo tools", "/blog/ai-seo", 5, 400, 12.0),
    row("seo audit free", "/tools/audit", 5, 200, 6.0),
    row("seo checklist", "/blog/checklist", 3, 90, 8.0),
    row("steady keyword", "/blog/steady", 12, 600, 3.0),
    row("long tail one", "/blog/seo-tools", 0, 25, 18.0),
  ];
}

export function currentRows(): QueryPageRow[] {
  return [
    row("ai seo tools", "/blog/ai-seo", 40, 900, 4.0),
    row("seo audit free", "/tools/audit", 22, 440, 5.8),
    row("llms txt generator", "/blog/llms-txt", 17, 500, 3.0),
    row("steady keyword", "/blog/steady", 12, 610, 3.1),
    row("tie alpha", "/blog/tie-alpha", 10, 390, 6.2),
    row("meta description length", "/blog/meta-description", 10, 1900, 4.5),
    row("ai seo tools", "/tools/ai", 8, 200, 6.0),
    row("best seo tools", "/blog/seo-tools", 6, 2100, 7.4),
    row("keyword research guide", "/blog/keyword-research", 5, 600, 5.4),
    row("tie beta", "/blog/tie-beta", 5, 300, 6.1),
    row("tie gamma", "/blog/tie-gamma", 5, 300, 6.1),
    row("new topic alpha", "/blog/alpha", 2, 120, 8.2),
    row("new topic beta", "/blog/beta", 0, 40, 14.5),
    row("tiny new", "/blog/tiny", 0, 5, 30.0),
    row("long tail one", "/blog/seo-tools", 0, 30, 17.0),
  ];
}

/** ['page'] rows: the query×page rows folded per page, plus pages earning impressions only from anonymized queries. */
export function pageRows(rows: QueryPageRow[], anonymized: { page: string; clicks: number; impressions: number; position: number }[] = []): SearchAnalyticsRow[] {
  const byPage = new Map<string, { clicks: number; impressions: number; w: number }>();
  for (const r of rows) {
    const p = byPage.get(r.page) ?? { clicks: 0, impressions: 0, w: 0 };
    p.clicks += r.clicks;
    p.impressions += r.impressions;
    p.w += r.position * r.impressions;
    byPage.set(r.page, p);
  }
  for (const a of anonymized) {
    const url = a.page.startsWith("http") ? a.page : `${BASE}${a.page}`;
    const p = byPage.get(url) ?? { clicks: 0, impressions: 0, w: 0 };
    p.clicks += a.clicks;
    p.impressions += a.impressions;
    p.w += a.position * a.impressions;
    byPage.set(url, p);
  }
  return [...byPage]
    .map(([page, p]) => ({ keys: [page], clicks: p.clicks, impressions: p.impressions, ctr: p.impressions ? p.clicks / p.impressions : 0, position: p.impressions ? p.w / p.impressions : 0 }))
    .sort((a, b) => b.clicks - a.clicks);
}

export const ANONYMIZED_CUR = [{ page: "/landing/only-anon", clicks: 1, impressions: 60, position: 11 }];

/* ───────────────────────────── a stubbed Google ───────────────────────────── */

export interface SitemapUrl {
  loc: string;
  lastmod?: string;
}

export interface GoogleFixture {
  sites: { siteUrl: string; permissionLevel: string }[];
  /** Query×page rows per window. */
  current: QueryPageRow[];
  previous: QueryPageRow[];
  anonymizedCurrent?: typeof ANONYMIZED_CUR;
  /** Registered sitemaps (sitemaps.list) per property, and the XML served per URL. */
  sitemaps?: Record<string, string[]>;
  sitemapXml?: Record<string, string>;
  /** coverageState per inspected URL; anything missing reads as "URL is unknown to Google". */
  coverage?: Record<string, string>;
  /** Make the regex series call answer 400 (Google rejecting the expression). */
  rejectRegex?: boolean;
  /** Make every searchAnalytics call answer this status. */
  failSearchAnalytics?: number;
  /** Make only the ['page'] calls fail. */
  failPageCalls?: boolean;
  /** Daily values for a term at day i of the 56-day window, or null for no row that day. */
  daily?: (term: string, i: number) => { clicks: number; impressions: number; position: number } | null;
}

export interface GoogleCalls {
  searchAnalytics: { site: string; body: Record<string, any> }[];
  inspected: string[];
  sitemapsList: number;
  sitesList: number;
  fetched: string[];
  other: string[];
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** The default daily shape: a term has impressions every other day, keywords new this month only from day 40. */
export function defaultDaily(term: string, i: number): { clicks: number; impressions: number; position: number } | null {
  if (/new topic|llms txt/.test(term) && i < 40) return null;
  if (i % 2) return null;
  return { clicks: (term.length + i) % 5, impressions: 10 + ((term.length * 7 + i) % 30), position: 5 + (i % 3) };
}

export function windowsNow(now = Date.now()): InsightWindows {
  return windowsEndingOn(expectedDataThrough(now));
}

export function googleStub(fx: GoogleFixture): { calls: GoogleCalls; install(): void; restore(): void } {
  const calls: GoogleCalls = { searchAnalytics: [], inspected: [], sitemapsList: 0, sitesList: 0, fetched: [], other: [] };
  const original = globalThis.fetch;
  const stub = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (url === "https://searchconsole.googleapis.com/webmasters/v3/sites" && method === "GET") {
      calls.sitesList++;
      return json({ siteEntry: fx.sites });
    }
    let m = /^https:\/\/searchconsole\.googleapis\.com\/webmasters\/v3\/sites\/([^/]+)\/searchAnalytics\/query$/.exec(url);
    if (m) {
      const site = decodeURIComponent(m[1]);
      calls.searchAnalytics.push({ site, body });
      if (fx.failSearchAnalytics) return json({ error: { code: fx.failSearchAnalytics, message: "boom" } }, fx.failSearchAnalytics);
      const w = windowsNow();
      const cur = body.endDate === w.curEnd;
      const dims: string[] = body.dimensions ?? [];
      const key = dims.join(",");
      if (key === "query,page") {
        const rows = cur ? fx.current : fx.previous;
        return json({ rows: rows.map((r) => ({ keys: [r.query, r.page], clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position })) });
      }
      if (key === "date") {
        return json({ rows: [{ keys: [w.curEnd], clicks: 10, impressions: 100, ctr: 0.1, position: 5 }] });
      }
      if (key === "page") {
        if (fx.failPageCalls) return json({ error: { code: 500 } }, 500);
        return json({ rows: cur ? pageRows(fx.current, fx.anonymizedCurrent ?? []) : pageRows(fx.previous) });
      }
      if (dims.length === 2 && dims[1] === "date") {
        const filter = body.dimensionFilterGroups?.[0]?.filters?.[0] ?? {};
        if (filter.operator === "includingRegex" && fx.rejectRegex) {
          return json({ error: { code: 400, message: "Invalid regex", status: "INVALID_ARGUMENT" } }, 400);
        }
        const all = new Set([...fx.current, ...fx.previous].map((r) => (dims[0] === "query" ? r.query : r.page)));
        for (const a of fx.anonymizedCurrent ?? []) all.add(`${BASE}${a.page}`);
        const match =
          filter.operator === "includingRegex"
            ? (t: string) => new RegExp(filter.expression).test(t)
            : (t: string) => t === filter.expression;
        const rows: SearchAnalyticsRow[] = [];
        const daily = fx.daily ?? defaultDaily;
        for (const term of all) {
          if (!match(term)) continue;
          for (let i = 0; i < 56; i++) {
            const v = daily(term, i);
            if (v) rows.push({ keys: [term, addDays(body.startDate, i)], ...v, ctr: v.impressions ? v.clicks / v.impressions : 0 });
          }
        }
        return json({ rows });
      }
      return json({ rows: [] });
    }
    m = /^https:\/\/searchconsole\.googleapis\.com\/webmasters\/v3\/sites\/([^/]+)\/sitemaps$/.exec(url);
    if (m) {
      calls.sitemapsList++;
      const list = fx.sitemaps?.[decodeURIComponent(m[1])] ?? [];
      return json({ sitemap: list.map((path) => ({ path, contents: [{ type: "web", submitted: "3", indexed: "1" }] })) });
    }
    if (url === "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect") {
      calls.inspected.push(body.inspectionUrl);
      const coverageState = fx.coverage?.[body.inspectionUrl] ?? "URL is unknown to Google";
      return json({ inspectionResult: { indexStatusResult: { coverageState, verdict: /indexed/i.test(coverageState) && !/not indexed/i.test(coverageState) ? "PASS" : "NEUTRAL" } } });
    }
    if (fx.sitemapXml && url in fx.sitemapXml) {
      calls.fetched.push(url);
      return new Response(fx.sitemapXml[url], { status: 200, headers: { "Content-Type": "application/xml" } });
    }
    calls.other.push(`${method} ${url}`);
    return new Response("not found", { status: 404 });
  };
  return {
    calls,
    install() {
      globalThis.fetch = stub as typeof fetch;
      // A sitemap is read only from a public address (lib/gsc/google checks each one, by name):
      // every fixture host "resolves" to a public one, with no DNS.
      setPublicUrlTestHooks({ resolve: async () => [{ address: "93.184.215.14", family: 4 }] });
      forgetRobots("");
    },
    restore() {
      globalThis.fetch = original;
      setPublicUrlTestHooks(null);
    },
  };
}

export function sitemapXml(urls: SitemapUrl[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
    .map((u) => `  <url><loc>${u.loc}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ""}</url>`)
    .join("\n")}\n</urlset>`;
}

/** A calendar day `n` days before now, as the sitemap would write it. */
export const daysAgo = (n: number): string => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

/* ───────────────────────────── a fake Claude plan ───────────────────────────── */

export type Reply = string | Error | ((req: PlanRequest) => Promise<string>);

export function fakePlan(replies: Reply[]): PlanProvider & { calls: PlanRequest[] } {
  const calls: PlanRequest[] = [];
  return {
    id: "claude",
    capabilities: PLAN_CAPABILITIES.claude,
    readiness: async () => ({ ready: true }),
    models: async () => [{ id: "default", name: "Default", live: true, isDefault: true }],
    complete: async (req) => {
      calls.push(req);
      const next = replies.shift();
      if (next instanceof Error) throw next;
      if (typeof next === "function") return next(req);
      return next ?? "";
    },
    stream: async () => {
      throw new Error("not used");
    },
    calls,
  };
}

export function usePlan(plan: PlanProvider): void {
  process.env.AI_PROVIDER = "claude";
  process.env.AI_MODEL = "default";
  setPlanTestOverrides({ providers: { claude: plan } });
}

export function noPlan(): void {
  setPlanTestOverrides(null);
  delete process.env.AI_PROVIDER;
  delete process.env.AI_MODEL;
}
