// AI chat's paid DataForSEO results are filed in
// the pages' History and a repeat of the same lookup is answered free from it (lib/ai/tools/saved.ts).
// Same harness as the other tool tests — a REAL PGlite in a scratch folder, every DataForSEO service
// stubbed, nothing reaches the network — but with the REAL History functions switched back on (the
// harness turns them off for every other file) and the pages' own route handlers reading what chat
// saved: the Backlink Analyzer's, Competitor Analysis' and AI Visibility's "reopen last run" GETs, the
// History drawer's list and open, and the pages' own POSTs (demo data: no login in the scratch folder)
// to compare the columns a page files with the ones chat files. Every row made here carries "w2e" and
// is deleted afterwards, so no other file ever reads one.
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { assertFitsModel, ctxFor, db, reporter, setToolServiceOverrides } from "./harness";
import type { ToolContext, ToolResult } from "../types";

const { runTool } = await import("../registry");
const { getHistoryEntry, listHistory, pruneToolHistory, saveHistory } = await import("../../../history/store");
const { brainScopeOf } = await import("../../../brain/scope");
const { FRESH_DAYS, KEEP_PER_QUERY, SAVED_BY_CHAT } = await import("../saved");
const { shortDate } = await import("../kit");
const backlinksRoute = await import("../../../../app/api/backlinks/route");
const domainRoute = await import("../../../../app/api/domain/route");
const aivisRoute = await import("../../../../app/api/geo/ai-visibility/route");
const { reportKey } = await import("../../../geo/mentions/reports");
const keywordsRoute = await import("../../../../app/api/keywords/research/route");
const historyRoute = await import("../../../../app/api/history/route");
const historyItemRoute = await import("../../../../app/api/history/[id]/route");

/* ───────────────────────────── set-up ───────────────────────────── */

const HOME = "w2e-home.example";
const BRAIN = brainScopeOf(HOME);
const OTHER = "w2e-other.example";

/** A chat about HOME, in its own Brain (nothing another test file reads). */
const chat = (over: Partial<ToolContext> = {}): ToolContext =>
  ctxFor({ siteUrl: `sc-domain:${HOME}`, property: HOME, scope: HOME, conversationId: "conv-w2e", ...over });

/** The History functions services.ts really uses — the harness replaces them for other files. */
const REAL_HISTORY = { listRunHistory: listHistory, saveRunHistory: saveHistory, pruneRunHistory: pruneToolHistory, getRunHistory: getHistoryEntry };

const LOCATIONS = {
  countries: ["United States", "United Kingdom", "Germany"].map((name, i) => ({ name, code: String(2840 + i) })),
  languages: [
    { name: "English", code: "en" },
    { name: "German", code: "de" },
  ],
};

type Calls = Record<string, unknown[]>;

/** DataForSEO stubbed (logged in unless `dfs: false`), the real History, every service call counted. */
function stub(opts: { dfs?: boolean; ai?: boolean; demo?: boolean } = {}): Calls {
  const calls: Calls = {};
  const rec =
    <T>(name: string, answer: (o: never) => T) =>
    async (...args: unknown[]) => {
      (calls[name] ??= []).push(args[0]);
      return answer(args[0] as never);
    };
  const demo = opts.demo ?? false;
  setToolServiceOverrides({
    ...REAL_HISTORY,
    hasDataForSeoCredentials: async () => opts.dfs ?? true,
    aiConfigured: async () => opts.ai ?? false,
    listLocations: async () => LOCATIONS,
    researchKeywords: rec("researchKeywords", (o: { seed: string; source: string; locationName: string; languageCode: string }) => ({ ...keywordReport(o), demo })),
    analyzeSerp: rec("analyzeSerp", (o: { engine: string; keyword: string; locationName: string; languageCode: string }) => ({ ...serpReport(o), demo })),
    domainOverview: rec("domainOverview", (o: { target: string; locationName: string; languageCode: string }) => ({ ...domainReport(o), demo })),
    aiVisibility: rec("aiVisibility", (o: { domain: string; brand?: string; locationName: string; languageCode: string }) => ({ ...aivisBundle(o), demo })),
    promptResearch: rec("promptResearch", (o: { seed: string; locationName: string; languageCode: string }) => ({ ...promptReport(o), demo })),
    backlinksOverview: rec("backlinksOverview", (o: { target: string }) => ({ ...backlinkOverview(o.target), demo })),
    backlinksGap: rec("backlinksGap", () => backlinkGap()),
    keywordGap: rec("keywordGap", (o: { competitors: string[]; quadrant: string }) => ({ quadrant: o.quadrant, competitors: o.competitors, footprint: [], rows: [] })),
  } as never);
  return calls;
}

/** Every row this file made (each lookup carries "w2e"), and the overrides back: run after each suite. */
async function cleanUp(): Promise<void> {
  setToolServiceOverrides(null);
  await db.query("DELETE FROM history WHERE query LIKE '%w2e%'");
}

const ORIGIN = "http://127.0.0.1:7171";
const get = (url: string) => new NextRequest(`${ORIGIN}${url}`, { headers: { host: "127.0.0.1:7171" } });
const post = (url: string, json: unknown) =>
  new NextRequest(`${ORIGIN}${url}`, {
    method: "POST",
    headers: { host: "127.0.0.1:7171", "content-type": "application/json", origin: ORIGIN, "sec-fetch-site": "same-origin" },
    body: JSON.stringify(json),
  });

/** This Brain's rows of one lookup, newest first, list columns only (what the History drawer lists). */
const rowsOf = async (tool: Parameters<typeof listHistory>[0], query: string, scope = BRAIN) =>
  (await listHistory(tool, 1000)).filter((r) => r.query === query && (r.scope ?? "") === scope);

/** Back-date a row: freshness is judged on the row's own saved time. */
const age = async (id: string, hours: number) =>
  db.query("UPDATE history SET created_at = $1 WHERE id = $2", [new Date(Date.now() - hours * 3_600_000).toISOString(), id]);

const savedOn = (iso: string) => new RegExp(` · saved on ${shortDate(iso)} \\(no credits used\\)$`);
const SAVED_TODAY = savedOn(new Date().toISOString());

/** Answered from the saved row: no card, no call, its date in the headline, our line first in the note. */
function assertFree(res: ToolResult, id: string, by: "AI chat" | "the page" = "AI chat", at = new Date().toISOString()) {
  assert.match(res.summary.headline, savedOn(at));
  assert.match(res.summary.note ?? "", /^SAVED RUN — answered free from the .+ History: saved on .+, no credits used\. Tell the user: "saved on .+ \(no credits used\) — say 'refresh' to pay for fresh data"/);
  assert.match(res.summary.note ?? "", by === "AI chat" ? / by AI chat, / : / on the page, /);
  assert.equal((res.raw as { saved?: { id: string } }).saved?.id, id, "the raw result names the History row");
  assertFitsModel(res);
}

/* ───────────────────────────── fixtures ───────────────────────────── */

function keywordReport(o: { seed: string; source: string; locationName: string; languageCode: string }) {
  const ai = o.source === "ai";
  const rows = Array.from({ length: 300 }, (_, i) => ({
    keyword: `${o.seed} idea ${i}`,
    isSeed: i === 0,
    searchVolume: ai ? null : 10_000 - i,
    aiSearchVolume: ai ? 5_000 - i : null,
    cpc: ai ? null : 1.25,
    competition: 0.4,
    competitionLevel: "MEDIUM",
    difficulty: ai ? null : 30,
    intent: ai ? "unknown" : "commercial",
    wordCount: 4,
    trendPct: 2,
    history: [1, 2, 3],
    serpFeatures: [],
  }));
  return {
    seed: o.seed,
    source: o.source,
    locationName: o.locationName,
    languageCode: o.languageCode,
    generatedAt: "2026-10-10T00:00:00.000Z",
    ...(ai ? { aiGenerated: 29 } : {}),
    demo: false,
    rows,
    totals: { count: rows.length, totalVolume: 2_000_000, avgDifficulty: ai ? null : 30 },
  };
}

function serpReport(o: { engine: string; keyword: string; locationName: string; languageCode: string }) {
  return {
    engine: o.engine,
    keyword: o.keyword,
    locationName: o.locationName,
    languageCode: o.languageCode,
    generatedAt: "2026-10-10T00:00:00.000Z",
    totalResults: 1_230_000,
    features: ["People also ask"],
    rows: Array.from({ length: 12 }, (_, i) => ({
      rank: i + 1,
      type: "organic",
      title: `Result ${i + 1} about ${o.keyword}`,
      url: `https://site${i + 1}.example/${i + 1}`,
      domain: `site${i + 1}.example`,
      description: "A description.",
      extra: {},
    })),
    demo: false,
  };
}

function domainReport(o: { target: string; locationName: string; languageCode: string }) {
  return {
    target: o.target,
    locationName: o.locationName,
    languageCode: o.languageCode,
    generatedAt: "2026-10-10T00:00:00.000Z",
    demo: false,
    authority: 47,
    organicTraffic: 123_456.4,
    organicKeywords: 34_567,
    paidTraffic: 4_321,
    paidKeywords: 210,
    trafficCost: 98_765,
    backlinks: 456_789,
    referringDomains: 6_543,
    dist: { p1: 1, p2_3: 2, p4_10: 3, p11_20: 4, p21_50: 5, p51_100: 6 },
    movers: { neu: 7, up: 8, down: 9, lost: 1 },
    history: Array.from({ length: 3 }, (_, i) => ({ date: `2026-0${i + 1}`, etv: 100_000 + i, count: 30_000 + i, paidEtv: 4_000 + i })),
  };
}

const aivisReport = (platform: string, score: number) => ({
  domain: "x",
  brand: "x",
  locationName: "United States",
  languageCode: "en",
  platform,
  generatedAt: "2026-10-10T00:00:00.000Z",
  score,
  mentions: score * 10,
  citations: score * 3,
  citedPages: 7,
  audience: 99_000,
  sovShare: 0.12,
  rank: 4,
  trend: [],
  platforms: [],
  sov: [{ domain: "rival.example", mentions: 90, volume: 1, share: 0.36, isYou: false, rank: 1 }],
  topPages: [],
  coMentions: [],
  prompts: Array.from({ length: 5 }, (_, i) => ({ question: `prompt ${i}`, platform, model: "m", volume: 900 - i, cited: false, citedUrl: "", position: null, sources: 5 })),
  mentionKeywords: [],
});

function aivisBundle(o: { domain: string; brand?: string; locationName: string; languageCode: string }) {
  const domain = o.domain.toLowerCase();
  return {
    domain,
    brand: o.brand?.trim() || domain.split(".")[0].replace(/-/g, " "),
    locationName: o.locationName,
    languageCode: o.languageCode,
    generatedAt: "2026-10-10T00:00:00.000Z",
    demo: false,
    google: aivisReport("google", 41),
    chatgpt: aivisReport("chat_gpt", 23),
    combined: aivisReport("combined", 33),
  };
}

function promptReport(o: { seed: string; locationName: string; languageCode: string }) {
  const cards = Array.from({ length: 6 }, (_, i) => ({ prompt: `question ${i} about ${o.seed}?`, category: "Basics", aiSearchVolume: 1000 - i, trendPct: 5, history: [], intent: "informational", intentConfidence: 0.9, wordCount: 6, difficulty: 20 }));
  return {
    seed: o.seed,
    locationName: o.locationName,
    languageCode: o.languageCode,
    generatedAt: "2026-10-10T00:00:00.000Z",
    demo: false,
    totals: { prompts: 6, categories: 1, totalAiVolume: 5985, avgDifficulty: 20 },
    categories: [{ name: "Basics", count: 6, totalAiVolume: 5985, avgDifficulty: 20, cards }],
  };
}

function backlinkOverview(target: string) {
  return {
    target,
    mode: "domain",
    generatedAt: "2026-10-10T00:00:00.000Z",
    demo: false,
    rank: 523,
    spamScore: 4,
    backlinks: 120_000,
    referringDomains: 3_400,
    referringMainDomains: 3_100,
    referringIps: 2_900,
    referringSubnets: 2_500,
    referringPages: 90_000,
    brokenBacklinks: 321,
    brokenPages: 12,
    externalLinks: 500,
    dofollow: 90_000,
    nofollow: 30_000,
    firstSeen: "2016-03-01",
    info: { server: null, ip: null, country: "US" },
    newBacklinks: 1_111,
    lostBacklinks: 222,
    newReferringDomains: 33,
    lostReferringDomains: 4,
    linkTypes: [],
    linkAttributes: [],
    tld: [],
    countries: [],
    platformTypes: [],
    semanticLocations: [],
    history: [],
    newLost: [],
    authorityBuckets: [],
    competitors: [],
    topPages: [],
    topAnchors: Array.from({ length: 6 }, (_, i) => ({ anchor: `anchor ${i}`, backlinks: 1000 - i, referringDomains: 100 - i, spamScore: 2, dofollowDomains: 50 })),
    health: { score: 72, grade: "Strong", editorialPct: 64 },
    radar: { linkPower: 52, trust: 96, dofollow: 75, editorial: 64, diversity: 34 },
    networkNodes: [],
  };
}

function backlinkGap() {
  return {
    level: "domain",
    pageRows: [],
    competitors: ["w2e-rival.example"],
    rows: [{ domain: "prospect.example", rank: 700, backlinks: 40, spamScore: 3, firstSeen: "2024-01-01", dofollow: 30, country: "US", platformTypes: ["blogs"], linksTo: ["w2e-rival.example"] }],
  };
}

/* ───────────────────────────── per page ───────────────────────────── */

describe("AI chat's paid lookups are filed in the page's History and a repeat is free", () => {
  after(cleanUp);

  it("backlinks_overview: the Backlink Analyzer's key, its own GET reopens the run, and a repeat (any spelling) costs nothing", async () => {
    const calls = stub();
    const first = reporter(true);
    const paid = await runTool("backlinks_overview", { domain: "w2e-links.example" }, chat({ report: first.report }));
    assert.deepEqual(first.log.confirms.map((c) => c.spend), ["dataforseo"], "the first ask pays, asked first");
    assert.equal(calls.backlinksOverview.length, 1);
    assert.doesNotMatch(paid.summary.headline, /saved on/);

    const rows = await rowsOf("backlinks", "w2e-links.example");
    assert.equal(rows.length, 1, "one row, in this chat's Brain");
    const row = rows[0];
    assert.deepEqual([row.tool, row.engine, row.location, row.language, row.title], ["backlinks", "domain", null, null, "w2e-links.example"]);
    assert.equal(row.subtitle, "3,400 ref domains · rank 523 · spam 4 · AI chat", "the page's subtitle, labelled as AI chat's");
    assert.equal(row.meta?.via, SAVED_BY_CHAT);
    assert.equal(row.meta?.conversationId, "conv-w2e");

    // The page's "reopen last run": GET /api/backlinks?target=…&mode=domain finds it and restores it.
    const page = await (await backlinksRoute.GET(get("/api/backlinks?target=w2e-links.example&mode=domain"))).json();
    assert.equal(page.found, true);
    assert.equal(page.savedAt, row.createdAt);
    assert.equal(page.overview.target, "w2e-links.example");
    assert.equal(page.overview.referringDomains, 3_400);
    assert.equal(page.analysis, null);

    // The same lookup again — spelled as a URL, in capitals — is answered from that row.
    const again = reporter(true);
    const free = await runTool("backlinks_overview", { domain: "https://www.W2E-Links.example/" }, chat({ report: again.report }));
    assert.equal(again.log.confirms.length, 0, "no card when the saved copy answers");
    assert.equal(calls.backlinksOverview.length, 1, "nothing spent");
    assertFree(free, row.id);
    assert.equal(free.summary.headline.replace(SAVED_TODAY, ""), paid.summary.headline, "the same numbers as the paid answer");
    assert.equal((await rowsOf("backlinks", "w2e-links.example")).length, 1, "a free answer files nothing");
  });

  it("keyword_research: files the columns the page's own POST files; the History drawer lists and opens it; a repeat skips BOTH cards", async () => {
    const calls = stub({ ai: true });
    const seed = "w2e keyword seed";
    const first = reporter(true);
    await runTool("keyword_research", { seed }, chat({ report: first.report }));
    assert.deepEqual(first.log.confirms.map((c) => c.spend), ["dataforseo", "ai"]);
    const [row] = await rowsOf("keyword", seed);
    assert.deepEqual([row.engine, row.location, row.language, row.title, row.subtitle], ["ai", "United States", "en", seed, "300 keywords · ai · AI chat"]);

    // The History drawer: GET /api/history?tool=keyword lists it, GET /api/history/<id> opens what KeywordPreview renders.
    const list = await (await historyRoute.GET(get("/api/history?tool=keyword"))).json();
    assert.ok(list.items.some((i: { id: string; subtitle: string }) => i.id === row.id && /· AI chat$/.test(i.subtitle)));
    const opened = await (await historyItemRoute.GET(get(`/api/history/${row.id}`), { params: Promise.resolve({ id: row.id }) })).json();
    assert.equal(opened.data.source, "ai");
    assert.equal(opened.data.totals.count, 300);
    assert.equal(opened.data.rows[0].keyword, `${seed} idea 0`);

    const again = reporter(true);
    const free = await runTool("keyword_research", { seed: "W2E Keyword  Seed", match: "questions" }, chat({ report: again.report }));
    assert.equal(again.log.confirms.length, 0, "neither the DataForSEO nor the AI card");
    assert.equal(calls.researchKeywords.length, 1);
    assertFree(free, row.id);
    assert.match(free.summary.headline, /· 0 match questions ·/, "the page's filters still run over the saved report");

    // The page's own POST (sample data: no login in the scratch folder) files the very same lookup columns.
    const res = await keywordsRoute.POST(post("/api/keywords/research", { seed, source: "ai", locationName: "United States", languageCode: "en" }));
    assert.equal(res.status, 200);
    const pageRow = (await listHistory("keyword", 1000)).find((r) => r.query === seed && r.scope !== BRAIN);
    assert.ok(pageRow, "the page filed its run");
    assert.deepEqual([pageRow.tool, pageRow.query, pageRow.engine, pageRow.location, pageRow.language, pageRow.title], [row.tool, row.query, row.engine, row.location, row.language, row.title]);
    assert.match(pageRow.subtitle ?? "", /^\d+ keywords · ai$/, "and the subtitle chat follows");
  });

  it("serp_analyzer: filed as the SERP Analyzer files it ({ report, analysis }); one day fresh — 20 h old is free, 25 h old pays; another engine pays", async () => {
    const calls = stub();
    const keyword = "w2e serp query";
    await runTool("serp_analyzer", { keyword }, chat({ report: reporter(true).report }));
    const [row] = await rowsOf("serp", keyword);
    assert.deepEqual([row.engine, row.location, row.language, row.subtitle], ["google", "United States", "en", "Google · 12 results · AI chat"]);
    const opened = await (await historyItemRoute.GET(get(`/api/history/${row.id}`), { params: Promise.resolve({ id: row.id }) })).json();
    assert.equal(opened.data.report.rows.length, 12, "SerpResults renders the saved report");
    assert.equal(opened.data.analysis, null, "no AI pass was run, so the preview says none was saved");

    assert.equal(FRESH_DAYS.serp, 1);
    await age(row.id, 20);
    const [aged] = await rowsOf("serp", keyword);
    const fresh = reporter(true);
    assertFree(await runTool("serp_analyzer", { keyword }, chat({ report: fresh.report })), row.id, "AI chat", aged.createdAt);
    assert.equal(fresh.log.confirms.length, 0);
    assert.equal(calls.analyzeSerp.length, 1);

    await age(row.id, 25);
    const stale = reporter(true);
    const paid = await runTool("serp_analyzer", { keyword }, chat({ report: stale.report }));
    assert.equal(stale.log.confirms.length, 1, "older than a day: asked again");
    assert.equal(calls.analyzeSerp.length, 2);
    assert.doesNotMatch(paid.summary.headline, /saved on/);
    assert.equal((await rowsOf("serp", keyword)).length, 2, "the new run is filed beside the old one");

    const bing = reporter(true);
    await runTool("serp_analyzer", { keyword, engine: "bing" }, chat({ report: bing.report }));
    assert.equal(bing.log.confirms.length, 1, "another engine is another lookup");
  });

  it("domain_overview: the market is part of the key; Competitor Analysis' GET reopens it; the page's POST files the same columns; 8 days old pays", async () => {
    const calls = stub();
    const target = "w2e-domain.example";
    await runTool("domain_overview", { domain: target }, chat({ report: reporter(true).report }));
    const [row] = await rowsOf("domain", target);
    assert.deepEqual([row.engine, row.location, row.language, row.subtitle], [null, "United States", "en", "123,456 traffic · 34,567 keywords · auth 47 · AI chat"]);

    const page = await (await domainRoute.GET(get(`/api/domain?target=${target}&location=United%20States&language=en`))).json();
    assert.equal(page.found, true);
    assert.equal(page.overview.organicKeywords, 34_567);

    const uk = reporter(true);
    await runTool("domain_overview", { domain: target, location: "United Kingdom" }, chat({ report: uk.report }));
    assert.equal(uk.log.confirms.length, 1, "another market pays");
    assert.match(uk.log.confirms[0].detail, /Market: United Kingdom, en/);

    const us = reporter(true);
    assertFree(await runTool("domain_overview", { domain: target, location: "US" }, chat({ report: us.report })), row.id);
    assert.equal(us.log.confirms.length, 0, "the US run answers a US ask (an alias of the same market)");
    assert.equal(calls.domainOverview.length, 2);

    assert.equal(FRESH_DAYS.domain, 7);
    await age(row.id, 8 * 24);
    const old = reporter(true);
    await runTool("domain_overview", { domain: target }, chat({ report: old.report }));
    assert.equal(old.log.confirms.length, 1, "past a week: asked again");
    assert.equal(calls.domainOverview.length, 3);

    // The page's POST of the same lookup (sample data) files the same lookup columns as chat.
    await domainRoute.POST(post("/api/domain", { target, locationName: "United States", languageCode: "en" }));
    const pageRow = (await listHistory("domain", 1000)).find((r) => r.query === target && r.scope !== BRAIN);
    assert.ok(pageRow);
    assert.deepEqual([pageRow.query, pageRow.engine, pageRow.location, pageRow.language, pageRow.title], [row.query, row.engine, row.location, row.language, row.title]);
  });

  it("ai_visibility: filed under the page's cacheKey, so AI Visibility's GET paints it; another brand or Worldwide pays", async () => {
    const calls = stub();
    const domain = "w2e-ai.example";
    await runTool("ai_visibility", { domain }, chat({ report: reporter(true).report }));
    const rows = (await listHistory("aivis", 1000)).filter((r) => r.title === domain && r.scope === BRAIN);
    assert.equal(rows.length, 1);
    const row = rows[0];
    assert.deepEqual([row.query, row.location, row.language, row.subtitle], [`${domain}::w2e ai::united states::en`, "United States", "en", "Score 33 · 99 citations · 330 mentions · AI chat"]);

    // What the page asks on load: the domain, its brand box (empty = the domain's first label), the market.
    const page = await (await aivisRoute.GET(get(`/api/geo/ai-visibility?domain=${domain}&location=United%20States&language=en`))).json();
    assert.equal(page.found, true);
    assert.equal(page.bundle.combined.score, 33);

    const again = reporter(true);
    assertFree(await runTool("ai_visibility", { domain, platform: "chatgpt" }, chat({ report: again.report })), row.id);
    assert.equal(again.log.confirms.length, 0, "another platform's lists come from the same saved bundle");

    const brand = reporter(true);
    await runTool("ai_visibility", { domain, brand: "Acme" }, chat({ report: brand.report }));
    assert.equal(brand.log.confirms.length, 1, "another brand is another lookup");
    const world = reporter(true);
    await runTool("ai_visibility", { domain, location: "Worldwide" }, chat({ report: world.report }));
    assert.equal(world.log.confirms.length, 1, "another market too");
    assert.equal(calls.aiVisibility.length, 3);

    // The page files a real run under the same key as chat. Its POST here answers with sample data (no
    // login in this suite), and a sample is never filed: it would push real reports out of the bound.
    assert.equal(reportKey(domain, "w2e ai", "United States", "en"), row.query, "same query as the page's");
    const before = (await listHistory("aivis", 1000)).filter((r) => r.query === row.query).length;
    await aivisRoute.POST(post("/api/geo/ai-visibility", { domain, locationName: "United States", languageCode: "en" }));
    assert.equal((await listHistory("aivis", 1000)).filter((r) => r.query === row.query).length, before, "the sample filed nothing and removed nothing");
  });

  it("prompt_research: the page's seed::location::language key and { research }; a repeat asks neither card", async () => {
    const calls = stub({ ai: true });
    const first = reporter(true);
    await runTool("prompt_research", { topic: "W2E Prompt Topic" }, chat({ report: first.report }));
    assert.deepEqual(first.log.confirms.map((c) => c.spend), ["dataforseo", "ai"]);
    const [row] = await rowsOf("promptresearch", "w2e prompt topic::united states::en");
    assert.deepEqual([row.title, row.location, row.language, row.subtitle], ["W2E Prompt Topic", "United States", "en", "6 prompts · 1 categories · 6.0k AI vol · AI chat"]);
    // PromptResearchView's onOpenReport shows record.data.research.
    const opened = await (await historyItemRoute.GET(get(`/api/history/${row.id}`), { params: Promise.resolve({ id: row.id }) })).json();
    assert.equal(opened.data.research.categories[0].cards.length, 6);

    const again = reporter(true);
    assertFree(await runTool("prompt_research", { topic: "w2e prompt topic" }, chat({ report: again.report })), row.id);
    assert.equal(again.log.confirms.length, 0);
    assert.equal(calls.promptResearch.length, 1);
  });
});

/* ───────────────────────────── rules ───────────────────────────── */

describe("saved runs: refresh, Brains, declines, sample data, pruning", () => {
  after(cleanUp);

  it("refresh: true skips the saved copy — the card is shown and the run is paid and filed", async () => {
    const calls = stub();
    const domain = "w2e-refresh.example";
    await runTool("backlinks_overview", { domain }, chat({ report: reporter(true).report }));
    const refresh = reporter(true);
    const res = await runTool("backlinks_overview", { domain, refresh: true }, chat({ report: refresh.report }));
    assert.deepEqual(refresh.log.confirms.map((c) => c.title), ["Backlink profile of w2e-refresh.example"], "the card's wording is unchanged");
    assert.equal(calls.backlinksOverview.length, 2);
    assert.doesNotMatch(res.summary.headline, /saved on/);
    assert.equal((await rowsOf("backlinks", domain)).length, 2, "never deduped: both paid runs are kept");

    // In-run cards too (keyword_research asks inside its run).
    await runTool("keyword_research", { seed: "w2e refresh seed", source: "google" }, chat({ report: reporter(true).report }));
    const kw = reporter(true);
    await runTool("keyword_research", { seed: "w2e refresh seed", source: "google", refresh: "true" }, chat({ report: kw.report }));
    assert.equal(kw.log.confirms.length, 1);
    assert.equal(calls.researchKeywords.length, 2);
  });

  it("a run saved in another property's Brain never answers here; another target or source pays", async () => {
    const calls = stub();
    await runTool("keyword_research", { seed: "w2e brain seed", source: "google" }, chat({ report: reporter(true).report }));
    const other = reporter(true);
    await runTool("keyword_research", { seed: "w2e brain seed", source: "google" }, chat({ report: other.report, scope: OTHER, property: OTHER, siteUrl: `sc-domain:${OTHER}` }));
    assert.equal(other.log.confirms.length, 1, "another Brain pays (and files its own row)");
    assert.equal((await rowsOf("keyword", "w2e brain seed", brainScopeOf(OTHER))).length, 1);

    const bing = reporter(true);
    await runTool("keyword_research", { seed: "w2e brain seed", source: "bing" }, chat({ report: bing.report }));
    assert.equal(bing.log.confirms.length, 1, "another source is another report");
    const de = reporter(true);
    await runTool("keyword_research", { seed: "w2e brain seed", source: "google", location: "Germany", language: "de" }, chat({ report: de.report }));
    assert.equal(de.log.confirms.length, 1, "another market too");
    const target = reporter(true);
    await runTool("backlinks_overview", { domain: "w2e-unseen.example" }, chat({ report: target.report }));
    assert.equal(target.log.confirms.length, 1, "another target");
    assert.equal(calls.researchKeywords.length, 4);
  });

  it("a declined card files nothing; sample data (no DataForSEO login) is never filed, and never read back", async () => {
    stub();
    const no = reporter(false);
    const skipped = await runTool("domain_overview", { domain: "w2e-declined.example" }, chat({ report: no.report }));
    assert.match(skipped.summary.headline, /^Skipped: /);
    assert.equal((await rowsOf("domain", "w2e-declined.example")).length, 0);

    // No login: the services answer with sample data, nothing is asked, nothing is filed.
    const calls = stub({ dfs: false, demo: true, ai: true });
    const demo = reporter(true);
    const kw = await runTool("keyword_research", { seed: "w2e demo seed" }, chat({ report: demo.report }));
    const pr = await runTool("prompt_research", { topic: "w2e demo topic" }, chat({ report: demo.report }));
    const bl = await runTool("backlinks_overview", { domain: "w2e-demo.example" }, chat({ report: demo.report }));
    for (const r of [kw, pr, bl]) assert.match(r.summary.headline, /\(demo\)/);
    assert.equal(demo.log.confirms.length, 0);
    assert.equal((await rowsOf("keyword", "w2e demo seed")).length, 0);
    assert.equal((await rowsOf("promptresearch", "w2e demo topic::united states::en")).length, 0);
    assert.equal((await rowsOf("backlinks", "w2e-demo.example")).length, 0);
    await runTool("backlinks_overview", { domain: "w2e-demo.example" }, chat({ report: demo.report }));
    assert.equal(calls.backlinksOverview.length, 2, "sample data is fetched again, never read back");

    // A sample run the page filed (its POST saves sample data) is never passed off as saved real data.
    stub();
    await saveHistory({ tool: "backlinks", query: "w2e-pagedemo.example", engine: "domain", title: "w2e-pagedemo.example", data: { overview: { ...backlinkOverview("w2e-pagedemo.example"), demo: true } }, scope: BRAIN });
    const real = reporter(true);
    await runTool("backlinks_overview", { domain: "w2e-pagedemo.example" }, chat({ report: real.report }));
    assert.equal(real.log.confirms.length, 1, "asked: the saved row was sample data");
  });

  it("a run the page saved answers too, and the note says it came from the page", async () => {
    const calls = stub();
    const id = await saveHistory({
      tool: "backlinks",
      query: "w2e-pagerun.example",
      engine: "domain",
      title: "w2e-pagerun.example",
      subtitle: "3,400 ref domains · rank 523 · spam 4",
      data: { overview: backlinkOverview("w2e-pagerun.example"), analysis: { verdict: "Strong", opportunities: [] } },
      scope: BRAIN,
    });
    const r = reporter(true);
    assertFree(await runTool("backlinks_overview", { domain: "w2e-pagerun.example" }, chat({ report: r.report })), id, "the page");
    assert.equal(r.log.confirms.length, 0);
    assert.equal(calls.backlinksOverview, undefined);
  });

  it(`keeps the newest ${KEEP_PER_QUERY} paid runs of a lookup per Brain`, async () => {
    const calls = stub();
    const domain = "w2e-prune.example";
    for (let i = 0; i < KEEP_PER_QUERY + 3; i++) {
      await runTool("backlinks_overview", { domain, refresh: i > 0 }, chat({ report: reporter(true).report }));
    }
    assert.equal(calls.backlinksOverview.length, KEEP_PER_QUERY + 3, "every refresh paid");
    assert.equal((await rowsOf("backlinks", domain)).length, KEEP_PER_QUERY);
    // Another Brain's runs of the same lookup are its own to keep.
    await runTool("backlinks_overview", { domain }, chat({ report: reporter(true).report, scope: OTHER, property: OTHER, siteUrl: `sc-domain:${OTHER}` }));
    assert.equal((await rowsOf("backlinks", domain)).length, KEEP_PER_QUERY);
    assert.equal((await rowsOf("backlinks", domain, brainScopeOf(OTHER))).length, 1);
  });

  it("the gap tools keep asking every time: their pages keep no History to share", async () => {
    const calls = stub();
    for (let i = 0; i < 2; i++) {
      const r = reporter(true);
      await runTool("backlinks_gap", { domain: "w2e-gap.example", competitors: ["w2e-rival.example"] }, chat({ report: r.report }));
      assert.equal(r.log.confirms.length, 1);
      const k = reporter(true);
      await runTool("domain_keyword_gap", { domain: "w2e-gap.example", competitors: ["w2e-rival.example"] }, chat({ report: k.report }));
      assert.equal(k.log.confirms.length, 1);
    }
    assert.equal(calls.backlinksGap.length, 2);
    assert.equal(calls.keywordGap.length, 2);
    const filed = (await listHistory(undefined, 1000)).filter((r) => /w2e-gap/.test(r.query));
    assert.equal(filed.length, 0);
  });
});
