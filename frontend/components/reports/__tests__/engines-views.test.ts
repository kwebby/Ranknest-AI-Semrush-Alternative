// The search reports with the Google / Bing / Both switch, run through the dashboard's hook runner with a
// stubbed fetch and drawn with react-dom/server: Google asks for exactly what it always did and shows no
// engine parts; Both shows each row's Google and Bing parts (table, tooltips, inspector, CSV); Bing says
// how its data differs; and Bing's problems are a clear state with the steps and a link to Settings.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import * as React from "react";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { mount, peek } from "@/components/dashboard/__tests__/hookRunner";
import { buildReport, summarizeReport } from "@/lib/gsc/reports";
import type { GscDataset, QueryPageRow, ReportType, StoredReport } from "@/lib/gsc/types";
import { mergeDatasets } from "@/lib/search/merge";
import type { EngineReport } from "@/lib/search/types";

(globalThis as { React?: typeof React }).React = React;

const { PropertyProvider } = await import("@/components/providers/PropertyProvider");
const PropertyContext = (peek(PropertyProvider, { children: null }) as { type: React.Context<unknown> }).type;
const { ReportScreen } = await import("../ReportView");
const { useReport, useReportsIndex } = await import("@/lib/hooks/useReports");
const { TipMore, useTip } = await import("../kit");
const { BingStateNotice, engineColumns, engineTipRows, splitLookup, bingStateOf } = await import("../engines/parts");

const SITE = "sc-domain:example.com";
const property = { properties: [{ siteUrl: SITE, displayName: "example.com" }], selected: { siteUrl: SITE, displayName: "example.com" }, connected: true, loading: false, select() {}, refresh: async () => {} };

/* ── made-up data, shaped by the app's own report builders ── */

const row = (query: string, page: string, clicks: number, impressions: number, position: number): QueryPageRow => ({ query, page, clicks, impressions, ctr: impressions ? clicks / impressions : 0, position });
const totals = (rows: QueryPageRow[]) => {
  const clicks = rows.reduce((s, r) => s + r.clicks, 0);
  const impressions = rows.reduce((s, r) => s + r.impressions, 0);
  return { clicks, impressions, ctr: impressions ? clicks / impressions : 0, position: 8 };
};
const dataset = (current: QueryPageRow[], previous: QueryPageRow[]): GscDataset => ({ current, previous, daily: [], windowDays: 28, totals: { current: totals(current), previous: totals(previous) } });

const GOOGLE = dataset(
  [
    row("best tents", "https://example.com/tents", 120, 4000, 3.2),
    row("trail shoes", "https://example.com/shoes", 40, 3000, 7.5),
    row("camp stoves", "https://example.com/stoves", 5, 6000, 14),
    row("rain jackets", "https://example.com/jackets", 50, 800, 4),
    row("rain jackets", "https://example.com/blog/jackets", 10, 300, 9),
  ],
  [row("best tents", "https://example.com/tents", 60, 3800, 3.5), row("trail shoes", "https://example.com/shoes", 120, 3100, 6)],
);
const BING = dataset(
  [row("best tents", "", 20, 600, 2), row("camp stoves", "https://example.com/stoves", 8, 500, 6), row("kayak racks", "", 4, 120, 3)],
  [row("best tents", "", 10, 500, 3)],
);
const bingOk = { state: "ok" as const, message: null, site: "https://example.com/", window: { cur: { startDate: "2026-11-05", endDate: "2026-12-02" }, prev: { startDate: "2026-10-08", endDate: "2026-11-04" }, weeks: { cur: [], prev: [] }, days: { cur: 28, prev: 28 }, label: "Bing: 4 weeks to 27 Nov" }, generatedAt: "2026-12-05T07:00:00.000Z" };
const NOTES = [{ id: "weekly", text: "Bing's query and page rows are weekly." }];

function googleReport(type: ReportType): StoredReport {
  const data = buildReport(type, GOOGLE);
  return { siteUrl: SITE, type, rev: 1, generatedAt: "2026-12-05T07:00:00.000Z", demo: false, data, summary: summarizeReport(data) };
}
function bothReport(type: ReportType): EngineReport {
  const merged = mergeDatasets(GOOGLE, BING);
  const data = buildReport(type, merged.dataset);
  return { siteUrl: SITE, type, rev: 1, generatedAt: "2026-12-05T07:00:00.000Z", demo: false, data, summary: summarizeReport(data), engine: "both", split: merged.split, bing: bingOk, notes: NOTES };
}
function bingReport(type: ReportType): EngineReport {
  const data = buildReport(type, BING);
  return { siteUrl: SITE, type, rev: 1, generatedAt: "2026-12-05T07:00:00.000Z", demo: false, data, summary: summarizeReport(data), engine: "bing", split: { queries: {}, pages: {} }, bing: bingOk, notes: NOTES };
}

/* ── a browser, just enough of one ── */

const g = globalThis as unknown as { fetch: typeof fetch; window?: unknown; document?: unknown; requestAnimationFrame?: unknown };
const saved = { fetch: g.fetch, window: g.window, document: g.document, raf: g.requestAnimationFrame };
afterEach(() => {
  g.fetch = saved.fetch;
  g.window = saved.window;
  g.document = saved.document;
  g.requestAnimationFrame = saved.raf;
});

function browser(search: string) {
  const store = new Map<string, string>();
  const href = `http://localhost:7171/reports/strikers${search}`;
  const win = {
    location: { href, search, pathname: "/reports/strikers", hash: "" },
    history: { state: null, replaceState() {} },
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) },
    matchMedia: (q: string) => ({ matches: q.includes("min-width"), media: q, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => true,
  };
  g.window = win;
  g.document = { querySelector: () => null, addEventListener() {}, removeEventListener() {}, hidden: false };
  g.requestAnimationFrame = (f: () => void) => setTimeout(f, 0);
  return win;
}

/** A fetch that answers from `answer(url)`, and remembers every URL it was asked. */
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

const reportUrl = (type: ReportType, engine?: string) => `/api/gsc/reports?property=${encodeURIComponent(SITE)}&type=${type}${engine ? `&engine=${engine}` : ""}`;
const contexts = (search: string) =>
  new Map<unknown, unknown>([
    [PropertyContext, property],
    [SearchParamsContext, new URLSearchParams(search)],
  ]);
const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
const html = (el: ReactElement) =>
  renderToStaticMarkup(
    createElement(
      AppRouterContext,
      { value: router as never },
      createElement(PropertyContext, { value: property }, createElement(SearchParamsContext, { value: new URLSearchParams() }, el)),
    ),
  );
const words = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");

async function screen(type: ReportType, engine: "google" | "bing" | "both", answer?: (url: string) => { status?: number; body: unknown }) {
  const search = engine === "google" ? "" : `?engine=${engine}`;
  browser(search);
  const urls = stub(
    answer ??
      ((url) => {
        if (url.includes("engine=both")) return { body: bothReport(type) };
        if (url.includes("engine=bing")) return { body: bingReport(type) };
        return { body: googleReport(type) };
      }),
  );
  const h = mount(ReportScreen, { type }, contexts(search.slice(1)));
  await h.settle();
  const out = html(h.result as ReactElement);
  h.unmount();
  return { urls, out };
}

const TYPES: ReportType[] = ["strikers", "get-more-clicks", "search-trends", "cannibalization", "rank-higher"];

describe("useReport and useReportsIndex", () => {
  it("Google asks exactly as before; Bing and Both add the engine", async () => {
    for (const engine of ["google", "bing", "both"] as const) {
      browser("");
      const urls = stub(() => ({ body: engine === "google" ? googleReport("strikers") : engine === "both" ? bothReport("strikers") : bingReport("strikers") }));
      const h = mount(() => useReport("strikers", engine), {}, contexts(""));
      await h.settle();
      assert.deepEqual(urls, [reportUrl("strikers", engine === "google" ? undefined : engine)]);
      assert.equal(!!h.result.record, true);
      assert.equal(h.result.engineRecord === null, engine === "google", "only Bing and Both have engine parts");
      h.unmount();
    }
    browser("");
    const urls = stub(() => ({ body: { generatedAt: null, demo: false, reports: [] } }));
    const h = mount(() => useReportsIndex("both"), {}, contexts(""));
    await h.settle();
    assert.deepEqual(urls, [`/api/gsc/reports?property=${encodeURIComponent(SITE)}&engine=both`]);
    h.unmount();
  });
});

describe("each search report", () => {
  for (const type of TYPES) {
    it(`${type}: Google has the switch and no engine parts`, async () => {
      const { urls, out } = await screen(type, "google");
      assert.deepEqual(urls, [reportUrl(type)], "the same request as before the switch");
      assert.match(out, /role="radiogroup" aria-label="Search engine"/);
      assert.match(out, /aria-checked="true" aria-label="Google"/);
      assert.doesNotMatch(out, /by engine|data-engine-note|data-bing-state|Only Google is shown/);
      assert.doesNotMatch(out, /NaN|undefined/);
    });

    it(`${type}: Both shows each row's Google and Bing parts and how Bing's data differs`, async () => {
      const { urls, out } = await screen(type, "both");
      assert.deepEqual(urls, [reportUrl(type, "both")]);
      assert.match(out, /aria-checked="true" aria-label="Both"/);
      assert.match(out, /data-engine-note/);
      assert.match(words(out), /Bing: 4 weeks to 27 Nov · Bing lists its top searches by week, and its positions are whole numbers/);
      const measure = type === "rank-higher" ? "Impressions" : "Clicks";
      assert.match(out, new RegExp(`${measure} by engine`));
      assert.match(out, new RegExp(`class="sr-only">${measure}: Google \\d[\\d,]*, Bing (\\d[\\d,]*|none)<`), "each part named in words, not colour alone");
      assert.match(out, /src="\/brand-icons\/google\.svg"[\s\S]*src="\/brand-icons\/bing\.svg"/);
      assert.doesNotMatch(out, /NaN|undefined/);
    });
  }

  it("Both: the inspector has the picked keyword's parts", async () => {
    const { out } = await screen("strikers", "both");
    assert.match(out, /<h2 class="text-xs font-bold">Google and Bing<\/h2>/);
    assert.match(words(out), /Clicks Clicks: Google 120, Bing 20 Google 120 · Bing 20/);
    assert.match(words(out), /Position Position: Google #3\.2, Bing #2\.0 Google #3\.2 · Bing #2\.0/);
  });

  it("Bing: its own numbers with the note, and no Google parts", async () => {
    const { urls, out } = await screen("strikers", "bing");
    assert.deepEqual(urls, [reportUrl("strikers", "bing")]);
    assert.match(out, /aria-checked="true" aria-label="Bing"/);
    assert.match(out, /data-engine-note/);
    assert.doesNotMatch(out, /by engine/);
  });

  it("Bing not connected: the steps and a link to Settings → API keys, and the switch can still go back", async () => {
    const { out } = await screen("strikers", "bing", () => ({ status: 409, body: { state: "not_connected", error: "not_connected", message: "Bing isn't connected." } }));
    assert.match(out, /data-bing-state="not_connected"/);
    assert.match(out, /Bing isn&#x27;t connected/);
    assert.match(out, /href="\/settings\/keys#keys-bing"/);
    assert.match(words(out), /open Settings → API Access and generate an API key/);
    assert.match(out, /Show Google instead/);
    const bingChoice = /<button[^>]*aria-label="Bing"[^>]*>/.exec(out)?.[0] ?? "";
    assert.ok(bingChoice && !/ disabled=""/.test(bingChoice), "the choice stays clickable");
    assert.doesNotMatch(out, /Couldn&#x27;t load this report/);
  });

  it("Bing with no matching site says so, with what to do", async () => {
    const { out } = await screen("rank-higher", "bing", () => ({ status: 200, body: { state: "no_site", error: "no_site", message: "No Bing site." } }));
    assert.match(out, /data-bing-state="no_site"/);
    assert.match(words(out), /No Bing site matches this property/);
  });

  it("Both without Bing: Google's report with one line saying only Google is shown", async () => {
    const { out } = await screen("strikers", "both", () => ({
      body: { ...googleReport("strikers"), engine: "both", split: { queries: {}, pages: {} }, bing: { state: "not_connected", message: "x", site: null, window: null, generatedAt: null }, notes: [] },
    }));
    assert.match(out, /data-bing-state="not_connected"/);
    assert.match(words(out), /Only Google is shown\./);
    assert.doesNotMatch(out, /by engine/, "no Bing parts to show");
  });
});

describe("engine parts", () => {
  const merged = mergeDatasets(GOOGLE, BING);
  const lookup = splitLookup(merged.split);

  it("a query's, a query and page's, and a page's parts", () => {
    assert.equal(lookup.query("Best Tents")?.bing?.clicks, 20, "matched on the query key");
    assert.equal(lookup.queryPage("camp stoves", "https://example.com/stoves")?.bing?.clicks, 8);
    const page = lookup.page("https://www.example.com/tents/");
    assert.equal(page?.google?.clicks, 120);
    assert.equal(page?.bing?.clicks, 20, "Bing's pageless row goes to Google's page for the query");
    assert.equal(lookup.query("nothing"), null);
  });

  it("tooltip rows name each engine with its logo, colour and words", () => {
    const rows = engineTipRows(lookup)({ query: "kayak racks" });
    assert.equal(rows.length, 2);
    const [gRow, bRow] = rows as { label: string; value: string; color: string }[];
    assert.deepEqual([gRow.label, gRow.value, gRow.color], ["Google", "not in its data", "var(--s1)"]);
    assert.deepEqual([bRow.label, bRow.value, bRow.color], ["Bing", "#3.0 · 4 clicks", "var(--s2)"]);
    assert.deepEqual(engineTipRows(lookup)({}), []);
  });

  it("useTip adds the page's rows to a chart's tooltip, and nothing without a provider", () => {
    browser("");
    const box = { current: { getBoundingClientRect: () => ({ left: 0, top: 300, right: 400, bottom: 500, width: 400, height: 200 }) } };
    for (const withRows of [true, false]) {
      const h = mount(() => useTip(), {}, withRows ? new Map<unknown, unknown>([[TipMore, engineTipRows(lookup)]]) : new Map());
      (h.result.box as { current: unknown }).current = box.current;
      const target = { currentTarget: { getBoundingClientRect: () => ({ left: 10, top: 320, width: 20, bottom: 340, height: 20 }) } };
      h.result.on({ title: "best tents", rows: [["Clicks", "140"]], about: { query: "best tents" } }).onFocus(target as never);
      h.rerender({});
      const card = words(renderToStaticMarkup(h.result.card as ReactElement));
      assert.match(card, /best tents Clicks 140/);
      if (withRows) assert.match(card, /Google #3\.2 · 120 clicks Bing #2\.0 · 20 clicks/);
      else assert.doesNotMatch(card, /Google|Bing/);
      h.unmount();
    }
  });

  it("the CSV carries both engines' numbers; the table shows the split", () => {
    const cols = engineColumns<{ keyword: string }>((r) => lookup.query(r.keyword), "clicks");
    assert.deepEqual(cols.table.map((c) => c.label), ["Clicks by engine", "Position by engine"]);
    assert.deepEqual(cols.csv.map((c) => c.label), ["Google clicks", "Bing clicks", "Google impressions", "Bing impressions", "Google position", "Bing position"]);
    assert.deepEqual(cols.csv.map((c) => c.value!({ keyword: "best tents" })), [120, 20, 4000, 600, 3.2, 2]);
    assert.deepEqual(cols.csv.map((c) => c.value!({ keyword: "kayak racks" })), ["", 4, "", 120, "", 3]);
    assert.equal(engineColumns<{ keyword: string }>(() => null, "impressions", false).table.length, 1);
  });

  it("Bing's states, from a route's answer, and every one in words", () => {
    assert.equal(bingStateOf({ text: "x", code: "throttled", again: true }), "throttled");
    assert.equal(bingStateOf({ text: "x", code: "fetch_failed", again: true }), null);
    assert.equal(bingStateOf(null), null);
    for (const state of ["not_connected", "bad_key", "no_site", "no_permission", "throttled", "failed"] as const) {
      const out = renderToStaticMarkup(createElement(BingStateNotice, { state }));
      assert.match(out, new RegExp(`data-bing-state="${state}"`));
      assert.match(out, /bing\.svg/);
      const compact = words(renderToStaticMarkup(createElement(BingStateNotice, { state, compact: true })));
      assert.match(compact, /^ ?Only Google is shown\./);
    }
  });
});
