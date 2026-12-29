// The Bing page (/dashboard/bing) and Performance's Google / Bing / Both switch, rendered to HTML with
// react-dom/server from answers shaped like the API's (./bingFixtures); flows that need
// effects or clicks run with the dashboard's hook runner and a stubbed fetch. Checks: each view's
// panels and charts (with each engine's logo and word), every state of the page (not connected, no
// Bing site, first load, throttled, bad key, failed), the details panel with both engines, Submit to
// Bing (nothing is sent without the confirmation's yes), the AI Performance import (empty state, what
// each file was read as, removing with a confirmation), and Performance: Google is the page and route
// it always was, Both shows each engine's part and the merged CTR and position.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import * as React from "react";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { mount, peek } from "./hookRunner";
import { AI, BAD_KEY, BING_SITE, FAILED, NOT_CONNECTED, NO_SITE, SITE, THROTTLED, bingMetrics, searchBing, searchBoth, searchBothWithoutBing } from "./bingFixtures";
import { BingOverview, type Comparison } from "../bing/BingOverview";
import { BingQueries } from "../bing/BingQueries";
import { BingCrawl } from "../bing/BingCrawl";
import { AiImportArea, BingAi, type AiUpload } from "../bing/BingAi";
import { BingDetails } from "../bing/BingDetails";
import { BingLoading, BingStatePanel, stateWords } from "../bing/BingStates";
import { SubmitToBing, useSubmitFlow, type SubmitOutcome } from "../bing/SubmitToBing";
import { useBingRoute } from "../bing/useBing";
import { EnginePerformanceBody, type EngineBodyProps } from "../EnginePerformance";
import type { BingMetricsResponse } from "@/lib/bing/types";
import type { SearchMetricsResponse } from "@/lib/search/types";

(globalThis as { React?: typeof React }).React = React;

const { PropertyProvider } = await import("@/components/providers/PropertyProvider");
const PropertyContext = (peek(PropertyProvider, { children: null }) as { type: unknown }).type;
const { PerformanceView, GooglePerformance } = await import("../PerformanceView");
const { EnginePerformance } = await import("../EnginePerformance");
const { ConfirmDialog } = await import("@/components/ui/ConfirmDialog");

const g = globalThis as unknown as { fetch: typeof fetch; window?: unknown };
const saved = { fetch: g.fetch, window: g.window };
afterEach(() => {
  g.fetch = saved.fetch;
  g.window = saved.window;
});

/** A router for the row actions (Ask AI opens the chat): never used to go anywhere here. */
const router = { push: () => {}, replace: () => {}, prefetch: () => {}, back: () => {}, forward: () => {}, refresh: () => {} };
const html = (el: ReactNode) => renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router as never }, el as ReactElement));
/** The text a reader gets: tags gone, entities read, spaces made one. */
const words = (markup: string) =>
  markup
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
const noop = () => {};
const both = searchBoth();
const comparison = (b: SearchMetricsResponse | null = both, missing: string | null = null): Comparison => ({ both: b, missing, loading: false });
const refuse = async (): Promise<SubmitOutcome> => ({ ok: false, message: "x" });
const uploaded = (ai: typeof AI | null) => async (): Promise<AiUpload> => ({ ok: true, aiPerformance: ai, files: [] });
const removed = async () => ({ ok: true });

/** Every element in a tree a hook-runner render returned (children, and elements passed as props). */
function elements(node: unknown, out: ReactElement[] = []): ReactElement[] {
  if (Array.isArray(node)) {
    for (const n of node) elements(n, out);
  } else if (isValidElement(node)) {
    out.push(node);
    for (const v of Object.values(node.props as Record<string, unknown>)) if (v && typeof v === "object") elements(v, out);
  }
  return out;
}
const textOf = (node: unknown): string => (typeof node === "string" || typeof node === "number" ? String(node) : Array.isArray(node) ? node.map(textOf).join("") : isValidElement(node) ? textOf((node.props as { children?: unknown }).children) : "");
const button = (tree: unknown, text: string) => elements(tree).find((e) => e.type === "button" && textOf((e.props as { children?: unknown }).children).includes(text)) as ReactElement<{ onClick: () => void; disabled?: boolean }> | undefined;

describe("Overview", () => {
  const out = html(createElement(BingOverview, { bing: bingMetrics(), comparison: comparison(), picked: null, onPick: noop }));
  const text = words(out);

  it("shows the headline numbers with arrows and words, and Bing's share of search clicks", () => {
    for (const s of ["Clicks", "1,320", "Impressions", "64,782", "CTR", "2.04%", "Avg position", "10.6", "Share of clicks", "6.7%", "Bing's part of 19,740 search clicks"]) assert.ok(text.includes(s), s);
    assert.match(text, /whole numbers from Bing/, "the position's limit is said");
    assert.match(text, /Copilot chat included/, "what the totals include is said");
    assert.match(out, /<span class="sr-only">up <\/span>12\.5%/);
    assert.match(out, /<span class="sr-only">worsened <\/span>1\.1%/, "position's change is in words");
  });

  it("labels the daily charts' days \"Nov 5\", as the engine charts do, never \"11-05\"", () => {
    for (const d of ["Nov 5", "Nov 14", "Nov 23", "Dec 2"]) assert.ok(text.includes(d), d);
    assert.ok(!/\b1[12]-\d{2}\b/.test(text), "no month-day numbers");
    const crawl = words(html(createElement(BingCrawl, { bing: bingMetrics(), suggestions: [], send: refuse })));
    assert.ok(!/\b\d{2}-\d{2}\b/.test(crawl), "the crawl charts too");
    const ai = words(html(createElement(BingAi, { ai: AI, loading: false, problem: null, onUpload: uploaded(AI), onRemove: removed })));
    assert.ok(!/\b\d{2}-\d{2}\b/.test(ai), "and AI Performance's");
  });

  it("draws daily clicks and impressions in two panels, Bing's share line, the waffle and the dumbbell", () => {
    assert.ok(text.includes("Clicks per day") && text.includes("Impressions per day"));
    assert.match(out, /data-chart="share-line"/);
    assert.match(text, /Bing's share of each day/);
    assert.match(out, /data-chart="waffle"/);
    assert.match(out, /data-chart="dumbbell"/);
    assert.match(out, /src="\/brand-icons\/google\.svg"[\s\S]*Google/);
    assert.match(out, /src="\/brand-icons\/bing\.svg"[\s\S]*Bing/);
    assert.match(text, /not in Bing's top queries/, "a query Bing doesn't rank says so");
  });

  it("lists the top queries beside the dumbbell, and each can be picked", () => {
    assert.match(out, /<button type="button" aria-pressed="false"[^>]*>best trail running shoes/);
    assert.ok(text.includes("Top queries on Bing") && text.includes("Bing: 4 weeks to 27 Nov"));
  });

  it("says why a comparison is missing instead of drawing nothing", () => {
    const missing = words(html(createElement(BingOverview, { bing: bingMetrics(), comparison: comparison(null, "Google's numbers couldn't be loaded: Search Console isn't connected."), picked: null, onPick: noop })));
    assert.match(missing, /Google's numbers couldn't be loaded: Search Console isn't connected\./);
    assert.match(missing, /Needs Google's clicks/);
    assert.ok(!/data-chart="dumbbell"/.test(missing));
  });
});

describe("Queries & pages", () => {
  it("top queries and pages with CTR, position, click position and the change; the quadrant with its corners", () => {
    const out = html(createElement(BingQueries, { bing: bingMetrics(), comparison: comparison(), picked: null, onPick: noop }));
    const text = words(out);
    for (const s of ["Top queries on Bing", "Click pos.", "Change", "+12 (+19.0%)", "−5 (−20.0%)", "New", "1 page", "Top pages on Bing", "/guides/trail-running-shoes"]) assert.ok(text.includes(s), s);
    assert.match(out, /data-chart="quadrant"/);
    for (const corner of ["Strong on both", "Better on Bing", "Better on Google", "Weak on both"]) assert.ok(text.includes(corner), corner);
    // Its scope in words: the merged top queries, not every Google query (the Google vs Bing report's count).
    assert.match(text, /Among the top 3 queries by clicks on Google and Bing together: 2 on both engines, 1 only on Google, 0 only on Bing\./);
    assert.ok(!/Only on Google: 1 · only on Bing: 0/.test(text));
    assert.match(out, /data-site-icon/, "pages carry their site's icon");
  });

  it("says how far Bing's pages got when it stopped part-way", () => {
    const text = words(html(createElement(BingQueries, { bing: bingMetrics({ queryPages: "partial", queryPagesMissing: ["a", "b", "c"] }), comparison: comparison(), picked: null, onPick: noop })));
    assert.match(text, /Bing stopped before the other 3, asked for again after an hour/);
  });

  it("says pages are loading from Bing while they arrive", () => {
    const text = words(html(createElement(BingQueries, { bing: bingMetrics({ queryPages: "loading" }), comparison: comparison(), picked: null, onPick: noop })));
    assert.match(text, /Loading pages from Bing…/);
    assert.match(text, /loading…/);
  });
});

describe("Crawl & index", () => {
  const out = html(createElement(BingCrawl, { bing: bingMetrics(), suggestions: [{ url: "https://example.com/gear/ultralight-backpacks", impressions: 27610, clicks: 748, why: "not_on_bing", reason: "Not in Bing's results" }], send: refuse }));
  const text = words(out);

  it("crawl, index, errors by type on one scale, issues in words, sitemaps and links", () => {
    for (const s of ["Crawled pages", "157", "In Bing's index", "379", "Pages crawled per day", "Pages in Bing's index", "Crawl errors by type", "Crawl issues", "Server error (5xx)", "Moved permanently (301)", "Sitemaps", "Success", "20.2 KB", "Pages with the most links", "Bing's first page of 16", "640"]) assert.ok(text.includes(s), s);
    assert.match(out, /data-chart="share-area"/);
    for (const t of ["Not found or refused (4xx)", "Server errors (5xx)", "Blocked by robots.txt", "DNS failures", "Timed out"]) assert.ok(text.includes(t), t);
  });

  it("Submit to Bing: the quota, the suggestions, a field to paste, and no dialog until asked", () => {
    for (const s of ["Submit to Bing", "100 left today · 1,300 this month", "Suggested pages", "/gear/ultralight-backpacks", "Not in Bing's results · 27,610 Google impr.", "Or paste URLs on example.com, one per line", "Nothing chosen yet"]) assert.ok(text.includes(s), s);
    assert.match(out, /<button type="button" disabled=""[^>]*>[\s\S]*?Submit to Bing…/, "off until something is chosen");
    assert.ok(!/role="dialog"|aria-modal/.test(out), "no confirmation yet");
  });
});

describe("Submit to Bing: nothing is sent without the confirmation's yes", () => {
  it("useSubmitFlow sends once per yes, never on ask or cancel", async () => {
    const sent: string[][] = [];
    const send = async (urls: string[]): Promise<SubmitOutcome> => {
      sent.push(urls);
      return { ok: true, result: { ok: true, bingSite: BING_SITE, sent: urls, quota: { daily: 98, monthly: 1298 } } };
    };
    const h = mount(() => useSubmitFlow(send), {});
    h.result.ask(["https://example.com/a", "https://example.com/b"]);
    await h.settle();
    assert.equal(h.result.phase, "asking");
    assert.equal(sent.length, 0, "asking sends nothing");
    h.result.cancel();
    await h.settle();
    assert.equal(h.result.phase, "idle");
    assert.equal(sent.length, 0, "cancel sends nothing");
    await h.result.confirm();
    await h.settle();
    assert.equal(sent.length, 0, "a yes with no question open sends nothing");
    h.result.ask(["https://example.com/a"]);
    await h.settle();
    await h.result.confirm();
    await h.settle();
    assert.deepEqual(sent, [["https://example.com/a"]]);
    assert.ok(h.result.outcome?.ok);
    h.unmount();
  });

  it("the panel: tick a page, press Submit, the dialog names the count and the quota after; Cancel sends nothing; Submit sends once", async () => {
    const sent: string[][] = [];
    const send = async (urls: string[]): Promise<SubmitOutcome> => {
      sent.push(urls);
      return { ok: true, result: { ok: true, bingSite: BING_SITE, sent: urls, quota: { daily: 99, monthly: 1299 } } };
    };
    const props = { bingSite: BING_SITE, quota: { daily: 100, monthly: 1300 }, suggestions: [{ url: "https://example.com/gear/ultralight-backpacks", impressions: 27610, clicks: 748, why: "not_on_bing" as const, reason: "Not in Bing's results" }], send };
    const h = mount(SubmitToBing, props);
    const box = elements(h.result).find((e) => e.type === "input" && (e.props as { type?: string }).type === "checkbox") as ReactElement<{ onChange: () => void }>;
    box.props.onChange();
    await h.settle();
    const submit = button(h.result, "Submit to Bing…")!;
    assert.equal(submit.props.disabled, false);
    submit.props.onClick();
    await h.settle();
    const dialog = elements(h.result).find((e) => e.type === ConfirmDialog) as ReactElement<{ title: string; detail: string; confirmLabel: string; tone: string; onConfirm: () => void; onCancel: () => void }>;
    assert.ok(dialog, "the confirmation opens");
    assert.equal(dialog.props.title, "Submit 1 URL to Bing?");
    assert.equal(dialog.props.confirmLabel, "Submit 1 URL");
    assert.match(dialog.props.detail, /leaving 99 today and 1,299 this month/);
    assert.equal(sent.length, 0, "nothing sent while it asks");
    dialog.props.onCancel();
    await h.settle();
    assert.ok(!elements(h.result).some((e) => e.type === ConfirmDialog), "Cancel closes it");
    assert.equal(sent.length, 0, "Cancel sends nothing");
    button(h.result, "Submit to Bing…")!.props.onClick();
    await h.settle();
    (elements(h.result).find((e) => e.type === ConfirmDialog) as ReactElement<{ onConfirm: () => void }>).props.onConfirm();
    await h.settle();
    assert.deepEqual(sent, [["https://example.com/gear/ultralight-backpacks"]]);
    assert.match(words(html(h.result)), /Bing took 1 URL\. 99 left today\./);
    h.unmount();
  });

  it("an over-quota or bad batch keeps the button off and says why", () => {
    const text = words(html(createElement(SubmitToBing, { bingSite: BING_SITE, quota: { daily: 0, monthly: 10 }, suggestions: [], send: refuse })));
    assert.match(text, /0 left today/);
    assert.match(text, /No suggestions/);
  });
});

describe("AI Performance", () => {
  it("with imports: totals, the trend, cited pages with icons, intents as a waffle, grounding queries, and the preview note", () => {
    const out = html(createElement(BingAi, { ai: AI, loading: false, problem: null, onUpload: uploaded(AI), onRemove: removed }));
    const text = words(out);
    for (const s of ["Citations", "180", "Cited pages a day", "11.0", "Citations per day", "Pages cited per day", "Cited pages", "/guides/trail-running-shoes", "66.7%", "Citations by intent", "Learn and Solve", "Grounding queries", "how to waterproof a tent before camping", "12.0%", "Import from Bing", "How to export"]) assert.ok(text.includes(s), s);
    assert.match(text, /it has no clicks, and there's no API for it yet/);
    assert.match(text, /Bing samples it/);
    assert.match(out, /data-chart="waffle"/);
    assert.match(out, /data-site-icon="saved"/, "imported addresses never make the app contact a site");
  });

  it("with nothing imported: the empty state with the export steps and the import area", () => {
    const out = html(createElement(BingAi, { ai: null, loading: false, problem: null, onUpload: uploaded(null), onRemove: removed }));
    const text = words(out);
    assert.match(out, /data-ai-empty/);
    assert.match(text, /Import your Copilot citations/);
    assert.match(text, /choose Export, then CSV/);
    assert.match(text, /Drop Bing's AI Performance CSV files here/);
    assert.match(out, /<input[^>]*type="file"[^>]*multiple=""/);
    assert.match(out, /data-drop-zone/);
    assert.ok(!text.includes("Imported"), "no list of imports yet");
  });

  it("says what each file was read as, and refuses one it can't read in words", async () => {
    const calls: { names: string[]; range: unknown }[] = [];
    const onUpload = async (files: File[], range: { from: string; to: string } | null): Promise<AiUpload> => {
      calls.push({ names: files.map((f) => f.name), range });
      return {
        ok: true,
        aiPerformance: AI,
        files: [
          { fileName: "pages.csv", ok: true, kind: "pages", rows: 15, range: null },
          { fileName: "panel.xlsx", ok: false, message: "This is an Excel file. … import that file instead." },
          { fileName: "queries.csv", ok: true, kind: "queries", rows: 30, range: null, shareUnit: "fraction", note: "Citation share read as fractions (0.125 = 12.5%)" },
          { fileName: "old-pages.csv", ok: false, kind: "pages", replacedBy: "pages.csv", message: "Not kept: pages.csv, later in this upload, is also cited pages and replaced it. Import one file of each kind at a time." },
        ],
      };
    };
    const h = mount(AiImportArea, { ai: null, onUpload, onRemove: removed });
    const input = elements(h.result).find((e) => e.type === "input" && (e.props as { type?: string }).type === "file") as ReactElement<{ onChange: (e: unknown) => void }>;
    input.props.onChange({ currentTarget: { files: [new File(["Page,Citations\n"], "pages.csv"), new File(["x"], "panel.xlsx")] } });
    await h.settle();
    assert.deepEqual(calls, [{ names: ["pages.csv", "panel.xlsx"], range: null }]);
    const text = words(html(h.result));
    assert.match(text, /pages\.csv: Cited pages · 15 rows · dates not given/);
    assert.match(text, /panel\.xlsx: This is an Excel file/);
    assert.match(text, /queries\.csv: Grounding queries · 30 rows · dates not given · Citation share read as fractions/);
    assert.match(text, /old-pages\.csv: Not kept: pages\.csv, later in this upload/);
    h.unmount();
  });

  it("removing an import asks first, then removes that kind", async () => {
    const gone: string[] = [];
    const h = mount(AiImportArea, { ai: AI, onUpload: uploaded(AI), onRemove: async (kind: string) => (gone.push(kind), { ok: true }) });
    const text = words(html(h.result));
    assert.match(text, /Imported Citations by day ai-overview\.csv · 3 rows/);
    const remove = elements(h.result).find((e) => e.type === "button" && (e.props as { "aria-label"?: string })["aria-label"] === "Remove the cited pages import") as ReactElement<{ onClick: () => void }>;
    remove.props.onClick();
    await h.settle();
    const dialog = elements(h.result).find((e) => e.type === ConfirmDialog) as ReactElement<{ title: string; detail: string; onConfirm: () => Promise<void> }>;
    assert.equal(dialog.props.title, "Remove the cited pages import?");
    assert.match(dialog.props.detail, /ai-pages\.csv \(2 rows\)/);
    assert.deepEqual(gone, [], "nothing removed before the yes");
    await dialog.props.onConfirm();
    await h.settle();
    assert.deepEqual(gone, ["pages"]);
    h.unmount();
  });
});

describe("the page's states", () => {
  const cases: [string, Parameters<typeof BingStatePanel>[0], RegExp[]][] = [
    ["not connected", { state: "not_connected", host: "example.com", onRetry: noop }, [/Connect Bing in Settings → API keys/, /Settings → API Access and generate an API key/, /about 10 seconds/, /href="\/settings\/keys"/]],
    ["no Bing site", { state: "no_site", host: "blog.example.com", reason: "not_in_bing", sites: NO_SITE.sites, onRetry: noop }, [/blog\.example\.com isn't in your Bing account/, /Import from Google Search Console/, /Sites in your Bing account/, /shop\.example\.com/, />[\s\S]*Refresh/]],
    ["not verified", { state: "no_site", host: "blog.example.com", reason: "not_verified", onRetry: noop }, [/isn't verified in Bing yet/]],
    ["throttled", { state: "throttled", host: "example.com", onRetry: noop }, [/Bing asked us to slow down/, /Try again in an hour/]],
    ["bad key", { state: "bad_key", host: "example.com", onRetry: noop }, [/Bing didn't accept the API key/, /href="\/settings\/keys"/]],
    ["failed", { state: "failed", host: "example.com", onRetry: noop }, [/Couldn't reach Bing/, /Try again/]],
  ];
  for (const [name, props, expect] of cases) {
    it(name, () => {
      const out = html(createElement(BingStatePanel, props));
      const text = words(out);
      for (const re of expect) assert.match(re.source.includes("href") || re.source.includes(">") ? out : text, re);
      assert.match(out, /data-bing-state=/);
      assert.match(out, /src="\/brand-icons\/bing\.svg"/);
      assert.match(out, /<span class="[^"]*">(Not connected|Needs a step|Problem)<\/span>/, "a mark and a word");
    });
  }

  it("throttled offers no retry: Bing said to wait", () => {
    assert.equal(stateWords("throttled", "example.com").retry, false);
    assert.equal(stateWords("failed", "example.com").retry, true);
  });

  it("first load says it's fetching from Bing, about 10 seconds", () => {
    assert.match(words(html(createElement(BingLoading))), /Fetching from Bing, about 10 seconds/);
  });

  it("useBingRoute: a state answer is a state with its words, not a blank", async () => {
    const answers: Record<string, [number, unknown]> = { metrics: [409, NOT_CONNECTED] };
    g.fetch = (async (url: RequestInfo | URL) => {
      const [status, body] = answers.metrics;
      void url;
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const property = { properties: [{ siteUrl: SITE }], selected: { siteUrl: SITE, displayName: "example.com" }, connected: true, loading: false, select: noop, refresh: async () => {}, lostSite: null, dismissLostSite: noop, whenLoaded: async () => null };
    const h = mount(() => useBingRoute<BingMetricsResponse>((s) => `/api/bing/metrics?property=${encodeURIComponent(s)}`, "x"), {}, new Map([[PropertyContext, property]]));
    const now = () => h.result;
    await h.settle();
    assert.equal(now().state?.state, "not_connected");
    assert.equal(now().data, null);
    answers.metrics = [200, bingMetrics()];
    now().refresh();
    await h.settle();
    assert.equal(now().data?.bingSite, BING_SITE);
    assert.equal(now().state, null);
    answers.metrics = [429, THROTTLED];
    now().refresh();
    await h.settle();
    assert.equal(now().state?.state, "throttled");
    assert.equal(now().data?.bingSite, BING_SITE, "a throttled refresh keeps the numbers on screen");
    answers.metrics = [403, BAD_KEY];
    now().refresh();
    await h.settle();
    assert.equal(now().state?.state, "bad_key");
    assert.equal(now().data, null, "a bad key doesn't keep showing old numbers as if they were fine");
    answers.metrics = [502, FAILED];
    now().retry();
    await h.settle();
    assert.equal(now().state?.state, "failed");
    h.unmount();
  });
});

describe("the details panel", () => {
  it("a query on Google, on Bing and both, with Bing's pages", () => {
    const out = html(createElement(BingDetails, { picked: { kind: "query", key: "best trail running shoes" }, bing: bingMetrics(), both }));
    const text = words(out);
    for (const s of ["Query", "best trail running shoes", "Google and Bing", "Google", "Bing", "Both", "1,284", "75", "1,359", "4.2", "3", "Pages on Bing", "/guides/trail-running-shoes", "Open in Query Fan-Out"]) assert.ok(text.includes(s), s);
    assert.match(out, /aria-label="This query on each engine"/);
  });

  it("a page and a day show both engines too", () => {
    const page = words(html(createElement(BingDetails, { picked: { kind: "page", key: "https://example.com/" }, bing: bingMetrics(), both })));
    assert.ok(page.includes("1,689") && page.includes("80"), page);
    const day = words(html(createElement(BingDetails, { picked: { kind: "day", key: "2026-11-05" }, bing: bingMetrics(), both })));
    assert.ok(day.includes("600") && day.includes("40") && day.includes("640"), day);
  });
});

describe("Performance: the Google / Bing / Both switch", () => {
  const property = { properties: [{ siteUrl: SITE }], selected: { siteUrl: SITE, displayName: "example.com" }, connected: true, loading: false, select: noop, refresh: async () => {}, lostSite: null, dismissLostSite: noop, whenLoaded: async () => null };
  const contexts = (search: string) => new Map<unknown, unknown>([
    [PropertyContext, property],
    [SearchParamsContext, new URLSearchParams(search)],
  ]);
  function browser() {
    g.window = {
      location: { href: "http://localhost:7171/dashboard/performance" },
      history: { state: null, replaceState: noop },
      localStorage: { getItem: () => null, setItem: noop },
      addEventListener: noop,
      removeEventListener: noop,
      dispatchEvent: () => true,
      matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
    };
  }

  it("Google is the page it always was, with the switch beside Refresh", () => {
    browser();
    const h = mount(() => PerformanceView(), {}, contexts(""));
    const el = h.result as ReactElement<{ engineToggle: ReactElement<{ value: string }> }>;
    assert.equal(el.type, GooglePerformance);
    assert.equal(el.props.engineToggle.props.value, "google");
    h.unmount();
  });

  it("Google reads /api/gsc/metrics, exactly as before; nothing from the engine route", async () => {
    browser();
    const urls: string[] = [];
    g.fetch = (async (url: RequestInfo | URL) => {
      urls.push(String(url));
      return new Response(JSON.stringify({ error: "x" }), { status: 502 });
    }) as typeof fetch;
    const h = mount(() => GooglePerformance({ engineToggle: null }), {}, contexts(""));
    await h.settle();
    assert.deepEqual(urls, ["/api/gsc/metrics?property=sc-domain%3Aexample.com"]);
    h.unmount();
  });

  it("?engine=both and ?engine=bing open the engine view on the engine route", async () => {
    browser();
    for (const engine of ["both", "bing"] as const) {
      const h = mount(() => PerformanceView(), {}, contexts(`engine=${engine}`));
      const el = h.result as ReactElement<{ engine: string }>;
      assert.equal(el.type, EnginePerformance);
      assert.equal(el.props.engine, engine);
      h.unmount();
      const urls: string[] = [];
      g.fetch = (async (url: RequestInfo | URL) => {
        urls.push(String(url));
        return new Response(JSON.stringify(engine === "both" ? both : searchBing()), { status: 200 });
      }) as typeof fetch;
      const e = mount(() => EnginePerformance({ engine, engineToggle: null }), {}, contexts(`engine=${engine}`));
      await e.settle();
      assert.deepEqual(urls, [`/api/search/metrics?property=sc-domain%3Aexample.com&engine=${engine}`]);
      e.unmount();
    }
  });

  const body = (over: Partial<EngineBodyProps>): string =>
    html(createElement(EnginePerformanceBody, { engine: "both", data: both, state: null, problem: null, host: "example.com", layout: "overview", picked: null, onPick: noop, band: null, onBand: noop, onRetry: noop, busy: false, ...over }));

  it("Both: merged tiles with each engine's part, merged CTR and position, deltas per engine on hover", () => {
    const out = body({});
    const text = words(out);
    for (const s of ["Total Clicks", "19,740", "Google 18,420", "Bing 1,320", "Impressions", "707,682", "Average CTR", "2.79%", "Google 2.87%", "Bing 2.04%", "Avg Position", "13.9", "Google 14.2", "Bing 10.6"]) assert.ok(text.includes(s), s);
    assert.match(out, /title="Google up 12\.4% · Bing up 12\.5%"/);
    assert.match(out, /title="Google improved 8\.4% · Bing worsened 1\.1%"/);
    assert.match(out, /role="img" aria-label="Google 93\.3%, Bing 6\.7%"/, "the clicks split bar");
  });

  it("Both: clicks and impressions with each engine in its own lane, Bing's share, and each query's Google and Bing parts", () => {
    const out = body({});
    const text = words(out);
    // Bing is a few % of Google: stacked on one scale it was a sliver whose line lay on Google's.
    assert.equal(out.match(/data-chart="engine-lanes"/g)?.length, 2, "clicks and impressions, a lane per engine");
    assert.equal(out.match(/data-chart="share-line"/g)?.length, 1, "the smaller engine's share of clicks");
    assert.doesNotMatch(out, /data-chart="share-area"/, "nothing stacks Google and Bing on one scale any more");
    assert.equal(out.match(/data-lane="google"/g)?.length, 2);
    assert.equal(out.match(/data-lane="bing"/g)?.length, 3, "two lanes and the share line");
    assert.match(text, /Daily, each engine on its own scale/);
    assert.ok(text.includes("Clicks by engine") && text.includes("Impressions by engine") && text.includes("Share of clicks"));
    assert.match(out, /<span class="sr-only">Google <\/span>1,284/);
    assert.match(out, /<span class="sr-only">Bing <\/span>75/);
    assert.match(out, /<span class="sr-only">Bing <\/span>—/, "a query Bing doesn't have says so");
    assert.match(text, /Traffic Overview \(Google Analytics sessions\) and hourly search come from Google only/);
  });

  it("Both without Bing: Google's numbers and an inline state with the steps, never a blank", () => {
    const out = body({ data: searchBothWithoutBing("no_site", NO_SITE.message), host: "blog.example.com" });
    const text = words(out);
    assert.match(text, /blog\.example\.com isn't in your Bing account/);
    assert.match(text, /Only Google is shown below until Bing is there/);
    assert.ok(text.includes("18,420"));
    const nc = words(body({ data: searchBothWithoutBing("not_connected", NOT_CONNECTED.message) }));
    assert.match(nc, /Connect Bing in Settings → API keys/);
  });

  it("Bing alone: Bing's numbers; not connected: the steps in place of the page", () => {
    const text = words(body({ engine: "bing", data: searchBing() }));
    assert.ok(text.includes("1,320") && text.includes("10.6"));
    assert.ok(!text.includes("Google 18,420"));
    const state = words(body({ engine: "bing", data: null, state: NOT_CONNECTED }));
    assert.match(state, /Connect Bing in Settings → API keys/);
    assert.match(words(body({ engine: "bing", data: null, state: NO_SITE, host: "blog.example.com" })), /blog\.example\.com isn't in your Bing account/);
  });

  it("Opportunities and Calendar follow the engine", () => {
    assert.match(body({ layout: "opportunities" }), /High and to the right/);
    assert.match(body({ layout: "calendar" }), /Clicks per day, 5 Nov to 2 Dec/);
  });
});
