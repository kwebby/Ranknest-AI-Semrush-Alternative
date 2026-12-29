// The SERP Analyzer's History with Google AI Mode in it (POST /api/serp/analyze files a run; GET
// /api/serp/ai-mode finds the answer to reopen free): a paid AI Mode answer is never pushed out by runs of
// other engines, markets or devices (kept 10 per keyword, market and device); other engines keep their one
// newest run per engine and market; and the saved-answer lookup finds the run of the asked
// device even when a newer run on the other device exists. A real PGlite in the scratch data folder; no AI
// model (the analysis is the empty one), no DataForSEO.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NextRequest } from "next/server";
import "./setup";
import type { SerpReport } from "../types";

const analyzeRoute = await import("../../../app/api/serp/analyze/route");
const aiModeRoute = await import("../../../app/api/serp/ai-mode/route");
const { listHistory, saveHistory } = await import("../../history/store");

const ORIGIN = "http://127.0.0.1:7171";

function report(engine: string, keyword: string, over: Partial<SerpReport> = {}): SerpReport {
  const base = {
    engine,
    keyword,
    locationName: "United States",
    languageCode: "en",
    generatedAt: new Date().toISOString(),
    totalResults: null,
    features: [],
    rows: [{ rank: 1, type: "organic", title: "t", url: "https://example.com/a", domain: "example.com", description: "d", extra: {} }],
    demo: false,
  } as unknown as SerpReport;
  const aiMode = engine === "ai_mode" ? { aiSummary: "m", device: "desktop", cost: 0.004, aiMode: { keyword, empty: false, parts: [], references: [], followUps: [], markdown: "m", unknownTypes: [], checkUrl: "", datetime: "", spell: null, languageCode: "en", locationCode: null } } : {};
  return { ...base, ...aiMode, ...over } as SerpReport;
}

const file = async (r: SerpReport) => {
  const res = await analyzeRoute.POST(new NextRequest(`${ORIGIN}/api/serp/analyze`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ report: r }) }));
  assert.equal(res.status, 200);
  // a millisecond apart, so "newest" is well defined
  await new Promise((r) => setTimeout(r, 5));
};
const rowsOf = async (keyword: string) => (await listHistory("serp", 1000)).filter((r) => r.query === keyword);
const savedFor = async (keyword: string, device: string, location = "United States", property?: string) =>
  (await (await aiModeRoute.GET(new NextRequest(`${ORIGIN}/api/serp/ai-mode?keyword=${encodeURIComponent(keyword)}&location=${encodeURIComponent(location)}&language=en&device=${device}${property ? `&property=${encodeURIComponent(property)}` : ""}`))).json()).saved as { id: string } | null;

describe("SERP History with Google AI Mode", () => {
  it("other engines' runs never push a paid AI Mode answer out; they keep one run per engine and market, as before", async () => {
    const kw = "history probe";
    await file(report("ai_mode", kw));
    for (const loc of ["United States", "United Kingdom", "Germany", "Brazil", "India"]) await file(report("google", kw, { locationName: loc }));
    for (const loc of ["United States", "United Kingdom", "Germany", "Brazil", "India", "Canada"]) await file(report("bing", kw, { locationName: loc }));
    await file(report("google", kw)); // the same engine and market again: replaces its run
    const rows = await rowsOf(kw);
    assert.equal(rows.filter((r) => r.engine === "ai_mode").length, 1, "the AI Mode answer survives");
    assert.equal(rows.filter((r) => r.engine === "google").length, 5, "one per market");
    assert.equal(rows.filter((r) => r.engine === "bing").length, 6);
  });

  it("AI Mode keeps its 10 newest answers per keyword, market and device — the other device's and market's untouched", async () => {
    const kw = "history aimode cap";
    await file(report("ai_mode", kw, { device: "mobile" }));
    await file(report("ai_mode", kw, { locationName: "Germany" }));
    for (let i = 0; i < 12; i++) await file(report("ai_mode", kw));
    const rows = await rowsOf(kw);
    assert.equal(rows.length, 12, "10 desktop US + 1 mobile + 1 Germany");
    assert.equal(rows.filter((r) => r.location === "Germany").length, 1);
    assert.equal(rows.filter((r) => /mobile/.test(r.subtitle ?? "")).length, 1);
  });

  it("the saved answer of the asked device is found though a newer run on the other device exists", async () => {
    const kw = "history device lookup";
    assert.equal(await savedFor(kw, "desktop"), null);
    await file(report("ai_mode", kw)); // desktop, older
    await file(report("ai_mode", kw, { device: "mobile" })); // mobile, newer
    const desktop = await savedFor(kw, "desktop");
    const mobile = await savedFor(kw, "mobile");
    assert.ok(desktop && mobile && desktop.id !== mobile.id, "each device finds its own run");
    assert.equal(await savedFor(kw, "desktop", "Germany"), null, "another market finds none");
  });

  it("a saved AI Mode answer is offered free only to the site it was saved for", async () => {
    const kw = "history other site";
    const [mine, other] = ["sc-domain:mine.example", "sc-domain:other.example"];
    await saveHistory({ tool: "serp", query: kw, engine: "ai_mode", location: "United States", language: "en", title: kw, subtitle: "Google AI Mode", data: { report: report("ai_mode", kw), analysis: null }, dedupe: false, scope: mine });
    assert.equal(await savedFor(kw, "desktop", "United States", other), null, "another site's paid answer isn't offered");
    assert.ok(await savedFor(kw, "desktop", "United States", mine), "its own site's is");
  });
});
