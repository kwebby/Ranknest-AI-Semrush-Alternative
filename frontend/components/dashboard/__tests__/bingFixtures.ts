// Made-up answers shaped exactly like the API's (lib/bing/types, lib/search/types), small
// enough to read: GET /api/bing/metrics for example.com, GET /api/search/metrics for engine=both and
// engine=bing, the states a Bing route answers instead of data, and imported AI Performance. Only
// example.com and its pages.
import type { AiPerformance, BingCrawlDay, BingMetricsResponse, BingStateAnswer } from "@/lib/bing/types";
import type { EngineDay, EngineSummary, MergedPageRow, MergedQueryRow, SearchMetricsResponse } from "@/lib/search/types";

export const SITE = "sc-domain:example.com";
export const BING_SITE = "https://example.com/";
const PROPERTY = { siteUrl: SITE, displayName: "example.com", baseUrl: "https://example.com/" };
const CUR = { startDate: "2026-11-05", endDate: "2026-12-02" };
const PREV = { startDate: "2026-10-08", endDate: "2026-11-04" };

const day = (i: number) => new Date(Date.UTC(2026, 10, 5 + i)).toISOString().slice(0, 10);

export function crawlDay(date: string, over: Partial<BingCrawlDay> = {}): BingCrawlDay {
  return {
    date,
    crawled: 150,
    inIndex: 370,
    inLinks: 1900,
    errors: 4,
    blockedByRobots: 2,
    code2xx: 140,
    code301: 2,
    code302: 0,
    code4xx: 3,
    code5xx: 1,
    timeouts: 0,
    dnsFailures: 0,
    malware: 0,
    otherCodes: 0,
    ...over,
  };
}

export const AI: AiPerformance = {
  siteUrl: SITE,
  overview: {
    kind: "overview",
    importedAt: "2026-12-04T10:00:00.000Z",
    fileName: "ai-overview.csv",
    range: { startDate: "2026-11-30", endDate: "2026-12-02" },
    rowCount: 3,
    rows: [
      { date: "2026-11-30", citations: 50, citedPages: 10 },
      { date: "2026-12-01", citations: 60, citedPages: 12 },
      { date: "2026-12-02", citations: 70, citedPages: 11 },
    ],
  },
  pages: {
    kind: "pages",
    importedAt: "2026-12-04T10:00:00.000Z",
    fileName: "ai-pages.csv",
    range: null,
    rowCount: 2,
    rows: [
      { page: "https://example.com/guides/trail-running-shoes", citations: 120 },
      { page: "https://example.com/blog/waterproof-a-tent", citations: 60 },
    ],
  },
  queries: {
    kind: "queries",
    importedAt: "2026-12-04T10:00:00.000Z",
    fileName: "ai-queries.csv",
    range: { startDate: "2026-09-05", endDate: "2026-12-03" },
    rowCount: 2,
    rows: [
      { query: "how to waterproof a tent before camping", intent: "Learn and Solve", topic: "Tents", citations: 330, share: 0.12 },
      { query: "best trail running shoes for rocky terrain", intent: "Commercial", topic: "Footwear", citations: 207, share: null },
    ],
  },
  summary: {
    citations: 180,
    avgCitedPages: 11,
    days: 3,
    pages: 2,
    queries: 2,
    intents: [
      { name: "Learn and Solve", citations: 330, queries: 1 },
      { name: "Commercial", citations: 207, queries: 1 },
    ],
    topics: [
      { name: "Tents", citations: 330, queries: 1 },
      { name: "Footwear", citations: 207, queries: 1 },
    ],
  },
};

export function bingMetrics(over: Partial<BingMetricsResponse> = {}): BingMetricsResponse {
  const daily = Array.from({ length: 28 }, (_, i) => ({ date: day(i), clicks: 40 + (i % 7), impressions: 2000 + i * 10 }));
  return {
    state: "ok",
    property: PROPERTY,
    bingSite: BING_SITE,
    generatedAt: "2026-12-05T07:00:00.000Z",
    rev: 3,
    window: { cur: CUR, prev: PREV, weeks: { cur: ["2026-11-06", "2026-11-13", "2026-11-20", "2026-11-27"], prev: ["2026-10-09", "2026-10-16", "2026-10-23", "2026-10-30"] }, days: { cur: 28, prev: 28 }, label: "Bing: 4 weeks to 27 Nov" },
    totals: { clicks: 1320, impressions: 64782, ctr: 1320 / 64782, position: 10.6, clickPosition: 4.1 },
    previous: { clicks: 1173, impressions: 58942, ctr: 1173 / 58942, position: 10.5, clickPosition: 4.4 },
    delta: { clicks: 12.5, impressions: 9.9, ctr: 2.4, position: -1.1 },
    daily: [{ date: "2025-08-04", clicks: 30, impressions: 1492 }, ...daily],
    weekly: [],
    topQueries: [
      {
        query: "best trail running shoes",
        clicks: 75,
        impressions: 2550,
        ctr: 75 / 2550,
        position: 3,
        clickPosition: 2,
        previous: { clicks: 63, impressions: 2400, position: 4 },
        pages: [{ page: "https://example.com/guides/trail-running-shoes", clicks: 75, impressions: 2550, position: 3 }],
      },
      { query: "waterproof tent", clicks: 20, impressions: 900, ctr: 20 / 900, position: 12, clickPosition: 8, previous: { clicks: 25, impressions: 950, position: 11 }, pages: null },
      { query: "bing only query", clicks: 5, impressions: 300, ctr: 5 / 300, position: 7, clickPosition: null, previous: { clicks: 0, impressions: 0, position: null }, pages: null },
    ],
    topPages: [
      { page: "https://example.com/guides/trail-running-shoes", clicks: 92, impressions: 3141, ctr: 92 / 3141, position: 5.2, clickPosition: 4.2, previous: { clicks: 81, impressions: 2898, position: 7 } },
      { page: "https://example.com/", clicks: 80, impressions: 636, ctr: 80 / 636, position: 4, clickPosition: 1, previous: { clicks: 80, impressions: 600, position: 4 } },
    ],
    positionBuckets: [
      { label: "1–3", count: 1 },
      { label: "4–10", count: 1 },
      { label: "11–20", count: 1 },
      { label: "21+", count: 0 },
    ],
    crawl: { days: [crawlDay("2026-12-02", { crawled: 140, inIndex: 360 }), crawlDay("2026-12-03", { crawled: 157, inIndex: 379, inLinks: 1903 })], latest: crawlDay("2026-12-03", { crawled: 157, inIndex: 379, inLinks: 1903 }) },
    crawlIssues: [
      { url: "https://example.com/gear/parts/camping-tent", httpCode: 500, inLinks: 34, flags: 8, issues: ["Server error (5xx)"] },
      { url: "https://example.com/shop/bivy-sack", httpCode: 301, inLinks: 29, flags: 1, issues: ["Moved permanently (301)"] },
    ],
    links: { totalPages: 16, pages: [{ url: "https://example.com/", count: 640 }] },
    sitemaps: [{ url: "https://example.com/sitemap-pages.xml", type: "Sitemap", status: "Success", urlCount: 135, fileSize: 20700, compressed: false, lastCrawled: "2026-12-02", submitted: "2026-08-07" }],
    quota: { daily: 100, monthly: 1300 },
    aiPerformance: AI,
    queryPages: "ready",
    notes: [
      { id: "weekly", text: "Bing's query and page rows are weekly (Bing: 4 weeks to 27 Nov); clicks and impressions are its daily totals for the same 28 days." },
      { id: "chat", text: "Bing's site totals include every kind of result, Copilot chat too." },
      { id: "position_scale", text: "Bing sends positions as whole numbers." },
    ],
    failed: [],
    ...over,
  };
}

const part = (clicks: number, impressions: number, position: number | null) => ({ clicks, impressions, ctr: impressions ? clicks / impressions : 0, position });

function summary(engine: "google" | "bing", clicks: number, impressions: number, position: number, delta: number): EngineSummary {
  return {
    engine,
    totals: part(clicks, impressions, position),
    previous: part(Math.round(clicks / 1.12), Math.round(impressions / 1.08), position + 1),
    delta: { clicks: delta, impressions: 8.1, ctr: 4, position: engine === "google" ? 8.4 : -1.1 },
    daily: [],
    positionBuckets: [],
    window: { cur: CUR, prev: PREV },
    label: engine === "google" ? "Google: 28 days to 2 Dec" : "Bing: 4 weeks to 27 Nov",
    generatedAt: "2026-12-05T07:00:00.000Z",
  };
}

const QUERIES: MergedQueryRow[] = [
  {
    query: "best trail running shoes",
    key: "best trail running shoes",
    clicks: 1359,
    impressions: 34450,
    ctr: 1359 / 34450,
    position: 4.14,
    page: "https://example.com/guides/trail-running-shoes",
    parts: { google: part(1284, 31900, 4.19), bing: part(75, 2550, 3) },
    previous: { clicks: 1129, impressions: 30654, google: 1066, bing: 63 },
  },
  {
    query: "ultralight backpack",
    key: "ultralight backpack",
    clicks: 748,
    impressions: 27610,
    ctr: 748 / 27610,
    position: 6.8,
    page: "https://example.com/gear/ultralight-backpacks",
    parts: { google: part(748, 27610, 6.8), bing: null },
    previous: { clicks: 700, impressions: 26000, google: 700, bing: 0 },
  },
  {
    query: "waterproof tent",
    key: "waterproof tent",
    clicks: 220,
    impressions: 9900,
    ctr: 220 / 9900,
    position: 13.1,
    page: "https://example.com/blog/waterproof-a-tent",
    parts: { google: part(200, 9000, 14.5), bing: part(20, 900, 12) },
    previous: { clicks: 230, impressions: 9950, google: 205, bing: 25 },
  },
];

const PAGES: MergedPageRow[] = [
  { page: "https://example.com/", key: "example.com", clicks: 1769, impressions: 5716, ctr: 1769 / 5716, position: 3.5, parts: { google: part(1689, 5080, 3.46), bing: part(80, 636, 4) } },
  { page: "https://example.com/gear/ultralight-backpacks", key: "example.com/gear/ultralight-backpacks", clicks: 748, impressions: 27610, ctr: 0.027, position: 6.8, parts: { google: part(748, 27610, 6.8), bing: null } },
  { page: "https://example.com/blog/down-vs-synthetic", key: "example.com/blog/down-vs-synthetic", clicks: 540, impressions: 16920, ctr: 0.032, position: 5.4, parts: { google: part(540, 16920, 5.4), bing: null } },
  { page: "https://shop.example.com/tents", key: "shop.example.com/tents", clicks: 10, impressions: 400, ctr: 0.025, position: 9, parts: { google: part(10, 400, 9), bing: null } },
];

const DAYS: EngineDay[] = Array.from({ length: 28 }, (_, i) => {
  const g = { clicks: 600 + i, impressions: 21000 + i * 10 };
  const b = { clicks: 40 + (i % 7), impressions: 2000 + i * 10 };
  return { date: day(i), clicks: g.clicks + b.clicks, impressions: g.impressions + b.impressions, google: g, bing: b };
});

export function searchBoth(over: Partial<SearchMetricsResponse> = {}): SearchMetricsResponse {
  return {
    engine: "both",
    metrics: {
      clicks: 19740,
      impressions: 707682,
      ctr: 19740 / 707682,
      position: 13.87,
      delta: { clicks: 12.4, impressions: 8.3, ctr: 3.8, position: 7.8 },
      daily: DAYS.map((d) => ({ date: d.date, clicks: d.clicks, impressions: d.impressions })),
      positionBuckets: [
        { label: "1–3", count: 215 },
        { label: "4–10", count: 488 },
        { label: "11–20", count: 652 },
        { label: "21+", count: 1128 },
      ],
      topQueries: [],
      devices: [],
    },
    generatedAt: "2026-12-05T07:00:00.000Z",
    demo: false,
    property: PROPERTY,
    parts: { google: summary("google", 18420, 642900, 14.2, 12.4), bing: summary("bing", 1320, 64782, 10.6, 12.5) },
    daily: DAYS,
    queries: QUERIES,
    pages: PAGES,
    bing: { state: "ok", message: null, site: BING_SITE, window: null, generatedAt: "2026-12-05T07:00:00.000Z" },
    notes: [{ id: "both_totals", text: "Both adds Google's property totals to Bing's daily totals for the same 28 days." }],
    ...over,
  };
}

/** engine=both when Bing isn't there: Google's numbers, Bing's state beside them. */
export function searchBothWithoutBing(state: "not_connected" | "no_site", message: string): SearchMetricsResponse {
  const both = searchBoth();
  return {
    ...both,
    metrics: { ...both.metrics, clicks: 18420, impressions: 642900, ctr: 18420 / 642900, position: 14.2 },
    parts: { google: both.parts.google, bing: null },
    daily: DAYS.map((d) => ({ ...d, clicks: d.google!.clicks, impressions: d.google!.impressions, bing: null })),
    queries: QUERIES.map((q) => ({ ...q, parts: { google: q.parts.google, bing: null } })),
    bing: { state, message, site: null, window: null, generatedAt: null },
    notes: [{ id: "bing_missing", text: `Only Google is shown. ${message}` }],
  };
}

export function searchBing(): SearchMetricsResponse {
  const both = searchBoth();
  return {
    ...both,
    engine: "bing",
    metrics: { ...both.metrics, clicks: 1320, impressions: 64782, ctr: 1320 / 64782, position: 10.63, delta: { clicks: 12.5, impressions: 9.9, ctr: 2.4, position: -1.1 } },
    parts: { google: null, bing: both.parts.bing },
    daily: DAYS.map((d) => ({ ...d, clicks: d.bing!.clicks, impressions: d.bing!.impressions, google: null })),
    queries: QUERIES.filter((q) => q.parts.bing).map((q) => ({ ...q, clicks: q.parts.bing!.clicks, impressions: q.parts.bing!.impressions, position: q.parts.bing!.position, parts: { google: null, bing: q.parts.bing } })),
    notes: [{ id: "weekly", text: "Bing's query and page rows are weekly." }],
  };
}

export const NOT_CONNECTED: BingStateAnswer = { state: "not_connected", error: "not_connected", message: "Bing isn't connected. Add your Bing Webmaster Tools API key in Settings → API keys." };
export const NO_SITE: BingStateAnswer = {
  state: "no_site",
  error: "no_site",
  message: "blog.example.com isn't one of the sites in your Bing Webmaster Tools account. Add it there (you can import your sites from Search Console).",
  sites: [
    { url: "https://example.com/", verified: true },
    { url: "https://shop.example.com/", verified: true },
  ],
  match: { site: null, reason: "not_in_bing", message: "blog.example.com isn't one of the sites in your Bing Webmaster Tools account." },
};
export const THROTTLED: BingStateAnswer = { state: "throttled", error: "throttled", message: "Bing is limiting requests from this key. Try again in an hour." };
export const BAD_KEY: BingStateAnswer = { state: "bad_key", error: "bad_key", message: "Bing didn't accept the API key." };
export const FAILED: BingStateAnswer = { state: "failed", error: "failed", message: "Bing couldn't be reached, or didn't answer as expected. Try again later." };
