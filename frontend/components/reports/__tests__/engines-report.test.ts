// Google vs Bing (/reports/search-engines), All Reports' search sections in Bing and Both, and the Bing
// panel on Indexation, run through the dashboard's hook runner with a stubbed fetch and drawn with
// react-dom/server: every section with its chart and its table, site icons on the pages, the CSV in the
// toolbar, and the loading, error and not-connected states.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import * as React from "react";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { mount, peek } from "@/components/dashboard/__tests__/hookRunner";
import type { BingCrawlDay, BingMetricsResponse } from "@/lib/bing/types";
import type { EngineReport, SearchMetricsResponse } from "@/lib/search/types";
import { metricsOf, pageRow, part, splitOf } from "./engineFixtures";

(globalThis as { React?: typeof React }).React = React;

const { PropertyProvider } = await import("@/components/providers/PropertyProvider");
const PropertyContext = (peek(PropertyProvider, { children: null }) as { type: React.Context<unknown> }).type;
const { EnginesReport } = await import("../engines/EnginesReport");
const { EngineSearchData } = await import("../engines/EngineSearchData");
const { BingIndexPanel, crawlErrorsByType, issuesByWord } = await import("../engines/BingIndexPanel");
const { REPORT_META } = await import("@/lib/reports/meta");

const SITE = "sc-domain:example.com";
const property = { properties: [{ siteUrl: SITE, displayName: "example.com" }], selected: { siteUrl: SITE, displayName: "example.com" }, connected: true, loading: false, select() {}, refresh: async () => {} };

const g = globalThis as unknown as { fetch: typeof fetch; window?: unknown; document?: unknown; requestAnimationFrame?: unknown };
const saved = { fetch: g.fetch, window: g.window, document: g.document, raf: g.requestAnimationFrame };
afterEach(() => {
  g.fetch = saved.fetch;
  g.window = saved.window;
  g.document = saved.document;
  g.requestAnimationFrame = saved.raf;
});

function browser() {
  g.window = {
    location: { href: "http://localhost:7171/reports/search-engines", search: "", pathname: "/reports/search-engines", hash: "" },
    history: { state: null, replaceState() {} },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    matchMedia: (q: string) => ({ matches: q.includes("min-width"), media: q, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => true,
  };
  g.document = { querySelector: () => null, addEventListener() {}, removeEventListener() {}, hidden: false };
  g.requestAnimationFrame = (f: () => void) => setTimeout(f, 0);
}
function stub(answer: (url: string) => { status?: number; body: unknown }): string[] {
  const urls: string[] = [];
  g.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    const { status = 200, body } = answer(url);
    return Response.json(body, { status });
  }) as typeof fetch;
  return urls;
}
const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
const html = (el: ReactElement) =>
  renderToStaticMarkup(createElement(AppRouterContext, { value: router as never }, createElement(PropertyContext, { value: property }, createElement(SearchParamsContext, { value: new URLSearchParams() }, el))));
const words = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");
const contexts = () => new Map<unknown, unknown>([[PropertyContext, property]]);

/* ── an engine answer with a little of everything ── */

function metrics(): SearchMetricsResponse {
  const m = metricsOf({
    pages: [
      pageRow("https://example.com/", "example.com", part(1689, 5080, 3.4), part(80, 636, 4)),
      pageRow("https://example.com/guides/tents", "example.com/guides/tents", part(60, 900, 5), part(40, 300, 3)),
      pageRow("https://example.com/only-google", "example.com/only-google", part(30, 400, 6), null),
    ],
    queries: [
      { query: "best tents", key: "best tents", clicks: 120, impressions: 4600, ctr: 0, position: 11, page: "https://example.com/guides/tents", parts: { google: part(100, 4000, 12.3), bing: part(20, 600, 2) }, previous: { clicks: 0, impressions: 0, google: 0, bing: 0 } },
    ],
  });
  m.bing = { ...m.bing!, window: { cur: { startDate: "2026-11-05", endDate: "2026-12-02" }, prev: { startDate: "2026-10-08", endDate: "2026-11-04" }, weeks: { cur: [], prev: [] }, days: { cur: 28, prev: 28 }, label: "Bing: 4 weeks to 27 Nov" } };
  m.notes = [{ id: "weekly", text: "Bing's rows are weekly." }];
  return m;
}
const split = splitOf({
  "best tents": [part(100, 4000, 12.3), part(20, 600, 2)],
  "boots": [part(300, 5000, 2.4), part(1, 300, 14)],
  "both good": [part(50, 1000, 4), part(5, 100, 6)],
  "kayak racks": [null, part(4, 120, 3)],
  "google only": [part(7, 2000, 8), null],
});
const report = (): EngineReport => ({
  siteUrl: SITE,
  type: "strikers",
  rev: 1,
  generatedAt: "2026-12-05T07:00:00.000Z",
  demo: false,
  data: { type: "strikers", items: [], totals: { current: 0, potential: 0, uplift: 0 }, takeaways: [], guide: { title: "", bullets: [] } },
  summary: "",
  engine: "both",
  split,
  bing: metrics().bing!,
  notes: [],
});

async function draw(answer: (url: string) => { status?: number; body: unknown }, settle = true) {
  browser();
  const urls = stub(answer);
  const h = mount(EnginesReport, {}, contexts());
  if (settle) await h.settle();
  const out = html(h.result as ReactElement);
  h.unmount();
  return { urls, out };
}
const ok = (url: string) => ({ body: url.startsWith("/api/search/metrics") ? metrics() : report() });

describe("Google vs Bing", () => {
  it("asks for both engines' metrics and the report split, nothing else", async () => {
    const { urls } = await draw(ok);
    assert.deepEqual(urls.sort(), [`/api/gsc/reports?property=${encodeURIComponent(SITE)}&type=strikers&engine=both`, `/api/search/metrics?property=${encodeURIComponent(SITE)}&engine=both`]);
    assert.equal(REPORT_META["search-engines"].title, "Google vs Bing");
  });

  it("has every section, each chart beside its table", async () => {
    const { out } = await draw(ok);
    const text = words(out);
    for (const id of ["standouts", "totals", "share", "positions", "quadrants", "only", "pages"]) assert.match(out, new RegExp(`data-section="${id}"`), id);
    for (const chart of ["waffle", "share-line", "dumbbell", "quadrant", "pages-butterfly"]) assert.match(out, new RegExp(`data-chart="${chart}"`), chart);
    assert.ok((out.match(/<table class="rn-tbl"/g) ?? []).length >= 7, "a table in every section");
    assert.match(text, /What stands out/);
    assert.match(text, /Bing brought 1,320 of 19,740 search clicks \(6\.7%\)/);
    assert.match(text, /1 query ranks in Bing's top 3 but below 10 on Google/);
    assert.match(text, /Strong on both 1/);
    assert.match(text, /Better on Bing 1/);
    assert.match(text, /Better on Google 1/);
    assert.match(text, /Bing: 4 weeks to 27 Nov · Bing lists its top searches by week/);
    assert.doesNotMatch(out, /NaN|Infinity|undefined/);
  });

  it("names engines with their logos and words, and shows every page's own icon", async () => {
    const { out } = await draw(ok);
    assert.match(out, /google\.svg[\s\S]*bing\.svg/);
    const pagesSection = /data-section="pages"[\s\S]*$/.exec(out)?.[0] ?? "";
    assert.ok((pagesSection.match(/data-site-icon="any"/g) ?? []).length >= 3, "pages carry their site's icon");
    assert.match(words(out), /Only on Google|only: /);
  });

  it("opens on the query with the biggest gap in the inspector, with both engines' parts", async () => {
    const { out } = await draw(ok);
    const inspector = words(out);
    assert.match(inspector, /Query boots Google and Bing Clicks Clicks: Google 300, Bing 1/);
    assert.match(inspector, /Gap Google 11\.6 places better Where Better on Google/);
  });

  it("loading, an error and Bing not connected each say so", async () => {
    const loading = await draw(ok, false);
    assert.match(loading.out, /role="status" aria-label="Loading Google and Bing"/);

    const failed = await draw(() => ({ status: 502, body: { error: "fetch_failed" } }));
    assert.match(words(failed.out), /Couldn't load this report/);

    const noBing = await draw((url) => ({ body: url.startsWith("/api/search/metrics") ? metricsOf({ bing: null }) : { ...report(), bing: { state: "not_connected", message: "x", site: null, window: null, generatedAt: null } } }));
    assert.match(noBing.out, /data-bing-state="not_connected"/);
    assert.match(noBing.out, /href="\/settings\/keys#keys-bing"/);
    assert.doesNotMatch(noBing.out, /data-section="totals"/);

    const noSite = await draw((url) => ({ body: url.startsWith("/api/search/metrics") ? metricsOf({ state: "no_site" }) : report() }));
    assert.match(noSite.out, /data-bing-state="no_site"/);
  });
});

describe("All Reports in Bing and Both", () => {
  const state = (data: SearchMetricsResponse | null, problem: { text: string; code: string | null; again: boolean } | null = null) => ({
    data,
    problem,
    loading: false,
    refreshing: false,
    refresh() {},
    retry() {},
    property: null,
    connected: true,
  });

  it("Both: the totals with each engine's part, a lane per engine each day, top queries and pages, and Google's sections named as Google's", () => {
    browser();
    const out = html(createElement(EngineSearchData, { engine: "both", state: state(metrics()), picked: () => null, onPick() {}, onGoogle() {} }));
    const text = words(out);
    assert.match(out, /data-section="engineTraffic"[\s\S]*data-section="engineQueries"[\s\S]*data-section="enginePages"/);
    assert.match(text, /Clicks: Google 18,420, Bing 1,320/);
    assert.match(text, /Daily clicks & impressions, each engine on its own scale/);
    assert.equal((out.match(/data-chart="engine-lanes"/g) ?? []).length, 2, "clicks and impressions, a lane per engine");
    assert.doesNotMatch(out, /data-chart="share-area"/, "never Google and Bing stacked on one scale");
    assert.match(text, /Clicks by engine/);
    assert.match(text, /Countries, devices and search appearance come from Google Search Console only/);
    assert.doesNotMatch(out, /NaN|undefined/);
  });

  it("Bing alone: Bing's numbers with no Google part; not connected: the steps", () => {
    browser();
    const bingOnly = { ...metrics(), engine: "bing" as const, parts: { google: null, bing: metrics().parts.bing } };
    const out = html(createElement(EngineSearchData, { engine: "bing", state: state(bingOnly), picked: () => null, onPick() {}, onGoogle() {} }));
    assert.doesNotMatch(out, /by engine/);
    assert.match(words(out), /Bing's daily clicks & impressions/);
    const missing = html(createElement(EngineSearchData, { engine: "bing", state: state(null, { text: "x", code: "not_connected", again: true }), picked: () => null, onPick() {}, onGoogle() {} }));
    assert.match(missing, /data-bing-state="not_connected"/);
    assert.match(missing, /Show Google instead/);
    const shownAbove = html(createElement(EngineSearchData, { engine: "bing", state: state(null, { text: "x", code: "not_connected", again: true }), picked: () => null, onPick() {}, onGoogle() {}, stateShown: true }));
    assert.doesNotMatch(words(shownAbove), /Only Google is shown/);
    assert.doesNotMatch(shownAbove, /<ol/, "one line when the full steps are already on the page");
  });

  it("the hub keeps Traffic & Sources as Google Analytics and says so, and links reports with the engine", async () => {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const src = readFileSync(fileURLToPath(new URL("../../../app/(app)/reports/page.tsx", import.meta.url)), "utf8");
    assert.match(src, /Traffic &amp; Sources comes from Google Analytics/);
    assert.match(src, /useReportsIndex\(engine\)/);
    assert.match(src, /href: withEngine\(REPORT_HREFS\[type\], engine\)/);
    assert.match(src, /href: "\/reports\/search-engines"/);
  });
});

describe("Indexation's Bing panel", () => {
  const day = (date: string, inIndex: number, over: Partial<BingCrawlDay> = {}): BingCrawlDay => ({
    date, crawled: 10, inIndex, inLinks: 0, errors: 0, blockedByRobots: 0, code2xx: 10, code301: 0, code302: 0, code4xx: 0, code5xx: 0, timeouts: 0, dnsFailures: 0, malware: 0, otherCodes: 0, ...over,
  });
  const days = [day("2026-06-01", 0), day("2026-06-02", 120, { code4xx: 3, blockedByRobots: 1 }), day("2026-12-01", 150, { code4xx: 2, code5xx: 1 })];
  const bing = { state: "ok", bingSite: "https://example.com/", crawl: { days, latest: days[2] }, crawlIssues: [
    { url: "https://example.com/old", httpCode: 404, inLinks: 6, flags: 4, issues: ["Not found (4xx)"] },
    { url: "https://example.com/x", httpCode: 0, inLinks: 3, flags: 16 | 256, issues: ["Blocked by robots.txt", "Timed out"] },
  ] } as unknown as BingMetricsResponse;
  const google = { indexed: 80, universe: 100, notIndexed: 20, coveragePct: 80 };

  it("adds up the crawl errors by type and the issues by kind", () => {
    assert.deepEqual(crawlErrorsByType(days).map((e) => [e.label, e.count]), [["Not found and other 4xx", 5], ["Server errors (5xx)", 1], ["Blocked by robots.txt", 1]]);
    assert.deepEqual(issuesByWord(bing.crawlIssues), [{ word: "Blocked by robots.txt", urls: 1 }, { word: "Not found (4xx)", urls: 1 }, { word: "Timed out", urls: 1 }]);
    assert.deepEqual(crawlErrorsByType([]), []);
  });

  it("Bing's index over six months beside Google's coverage, each named with its logo", async () => {
    browser();
    stub(() => ({ body: bing }));
    const h = mount(BingIndexPanel, { google }, contexts());
    await h.settle();
    const out = html(h.result as ReactElement);
    h.unmount();
    const text = words(out);
    assert.match(out, /aria-label="Google&#x27;s coverage"[\s\S]*google\.svg/);
    assert.match(out, /data-bing-index[\s\S]*bing\.svg/);
    assert.match(text, /Indexed 80 Not indexed 20 Coverage 80%/);
    assert.match(text, /In Bing's index 150 6-month change \+30 Crawl issues 2/);
    assert.match(out, /data-chart="share-area"/);
    assert.match(text, /Not found and other 4xx 5/);
    assert.match(text, /2 URLs with crawl issues now/);
  });

  it("without Bing, one line on how to connect it", async () => {
    browser();
    stub(() => ({ status: 409, body: { state: "not_connected", error: "not_connected", message: "x" } }));
    const h = mount(BingIndexPanel, { google }, contexts());
    await h.settle();
    const out = html(h.result as ReactElement);
    h.unmount();
    assert.match(out, /data-bing-state="not_connected"/);
    assert.match(out, /href="\/settings\/keys#keys-bing"/);
    assert.doesNotMatch(out, /<ol/);
  });
});
