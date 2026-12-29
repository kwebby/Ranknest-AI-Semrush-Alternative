import assert from "node:assert/strict";
import { describe, it } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { calls, frontend, missed } from "../../ai/__tests__/setup";
import { askedAbout, asksForPlan, topicFor } from "../../ai/topics";
import { findPage } from "../../../site";
import { COMPETITORS, PROPERTIES, QUERIES, SAMPLE_KEY } from "../../../world";
import { answerFor, knownQuestions, type Engine } from "../answers";
import { replyTo } from "../../ai/questions";
import { ownRanks } from "../rankings";
import { getAccessToken, searchAnalytics } from "@/lib/gsc/google";
import { rangeWindows } from "@/lib/gsc/ranges";
import { dfsBalance, dfsTaskGet, dfsTaskPost, dfsTasksReady } from "@/lib/dataforseo/tasks";
import { dfsGet, dfsLiveTask, dfsPost } from "@/lib/dataforseo/client";
import { loadLocations } from "@/lib/dataforseo/locations";
import { llmModels, llmResponse } from "@/lib/dataforseo/llm";
import { GOOGLE_AI_MODE_PRICE, llmAnswerRange } from "@/lib/dataforseo/prices";
import { researchKeywords } from "@/lib/keywords/research";
import { aiKeywordSearchVolume, bulkKeywordDifficulty, searchIntent } from "@/lib/keywords/api";
import { toAiRow } from "@/lib/keywords/mappers";
import { promptResearch } from "@/lib/geo/prompts";
import { compareDomains, domainOverview, domainTable, keywordGap, pageKeywords } from "@/lib/domain/service";
import { ORGANIC_FILTERS } from "@/lib/domain/filters";
import { backlinksCompare, backlinksGap, backlinksOverview, backlinksTable } from "@/lib/backlinks/service";
import { BACKLINK_FILTERS } from "@/lib/backlinks/filters";
import { analyzeSerp } from "@/lib/serp/service";
import { aiModeLanguages, aiModeLive, checkAiModeLanguage } from "@/lib/serp/aimode";
import { aiVisibility, aiVisibilityCompare } from "@/lib/geo/aivis";
import { answerFromChatGpt, answerFromLlm, CHATGPT_LIVE_PATH, chatgptPayload } from "@/lib/geo/fanout/answers";
import { QUEUED } from "@/lib/geo/visibility/platforms";
import { defaultAnswerModel } from "@/lib/geo/visibility/models";
import { whoOf } from "@/lib/geo/visibility/parse";
import { parseBrands, parseHistory, parseSearch } from "@/lib/geo/mentions/parse";
import { planMentions } from "@/lib/geo/mentions/plan";
import { labsKeywords } from "@/lib/geo/visibility/keywords";
import { exploreKeyword } from "@/lib/trends/trends-explore";
import { searchGoogleNews } from "@/lib/trends/google-news";
import { discoverThumbnails } from "@/lib/thumbs/discover";
import { videoId, videoTitle } from "../videos";
import { resolveSource } from "@/lib/carousels/source";
import { aiVisibility as auditVisibility, lighthouse } from "@/lib/audit/vitals";

const US = { locationName: "United States", languageCode: "en" };
const sumOf = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const madeUp = (host: string) => host.endsWith(".example") || host === "example.com" || host.endsWith(".example.com");
const same = async (run: () => Promise<unknown>) => assert.deepEqual(JSON.parse(JSON.stringify(await run())), JSON.parse(JSON.stringify(await run())));

describe("the account, places and models", () => {
  it("gives a balance that stays the same, countries and languages", async () => {
    assert.equal(await dfsBalance(), 48.72);
    assert.equal(await dfsBalance(), 48.72);
    const l = await loadLocations();
    assert.ok(l.countries.length > 50 && l.countries.some((c) => c.name === "Germany" && c.code === "2276"));
    assert.ok(l.languages.some((x) => x.code === "es"));
    assert.equal((await aiModeLanguages({ refresh: true })).source, "live");
    assert.equal((await checkAiModeLanguage("pt")).ok, true);
    assert.equal((await checkAiModeLanguage("sw")).ok, false);
    assert.ok((await QUEUED.chatgpt.languages())!.has("de"));
  });
  it("lists each assistant's models, including the app's defaults", async () => {
    for (const p of ["chat_gpt", "gemini", "claude", "perplexity"] as const) {
      const list = await llmModels(p);
      assert.ok(list.length >= 4 && list.some((m) => m.webSearch), p);
      assert.ok(list.some((m) => m.name === llmModelOf(p)), `${p} has the app's default`);
      assert.ok(await defaultAnswerModel(p));
    }
  });
});
const llmModelOf = (p: string) => ({ chat_gpt: "gpt-4o-mini", gemini: "gemini-2.0-flash", claude: "claude-3-5-haiku-latest", perplexity: "sonar" })[p];

describe("keywords", () => {
  it("researches any keyword on Google, Bing and Amazon", async () => {
    for (const source of ["google", "bing", "amazon"]) {
      for (const seed of ["ultralight backpack", "best crm for small business", "how to bake sourdough bread"]) {
        const r = await researchKeywords({ seed, source });
        assert.equal(r.demo, false);
        assert.ok(r.rows.length >= 15, `${source} ${seed}: ${r.rows.length}`);
        assert.equal(r.rows[0].keyword, seed);
        assert.ok(r.rows[0].isSeed && (r.rows[0].searchVolume ?? 0) >= 10 && r.rows[0].history.length === 12);
        assert.equal(new Set(r.rows.map((x) => x.keyword)).size, r.rows.length, "no repeats");
        if (source === "google") assert.ok(r.rows.every((x) => x.difficulty !== null && x.cpc !== null && x.intent !== "unknown"));
      }
    }
    await same(() => researchKeywords({ seed: "merino base layers", source: "google" }).then((r) => r.rows));
  });
  it("fits the market and its language", async () => {
    const us = await researchKeywords({ seed: "best camping stove", source: "google" });
    const de = await researchKeywords({ seed: "campingkocher", source: "google", locationName: "Germany", languageCode: "de" });
    const uk = await researchKeywords({ seed: "best camping stove", source: "google", locationName: "United Kingdom" });
    assert.ok(uk.rows[0].searchVolume! < us.rows[0].searchVolume!);
    assert.ok(de.rows.some((r) => r.keyword === "campingkocher kaufen") && de.rows.some((r) => r.keyword.startsWith("wie wählt man")));
  });
  it("gives difficulty and intent for a list", async () => {
    const kd = await bulkKeywordDifficulty(["ultralight backpack", "buy hiking boots"], US), intent = await searchIntent(["how to waterproof a tent", "buy hiking boots"], US);
    assert.ok(kd["ultralight backpack"]! > 0 && kd["ultralight backpack"]! <= 100);
    assert.equal(intent["how to waterproof a tent"].label, "informational");
    assert.equal(intent["buy hiking boots"].label, "transactional");
  });
});

describe("search results", () => {
  it("puts example.com where world.ts says, with only made-up sites around it", async () => {
    for (const q of QUERIES) {
      const r = await analyzeSerp({ engine: "google", keyword: q.q });
      const own = r.rows.filter((x) => x.domain === "example.com");
      assert.equal(own.length, 1, q.q);
      const groups = calls[calls.length - 1];
      assert.match(groups.url, /serp\/google\/organic\/live\/advanced$/);
      assert.equal(new URL(own[0].url).pathname, q.page);
      const raw = await dfsPost<{ items: { type: string; domain?: string; rank_group: number }[] }>("/serp/google/organic/live/advanced", { keyword: q.q, ...{ location_name: "United States", language_code: "en", depth: 20 } });
      assert.equal(raw.items.find((i) => i.domain === "example.com")!.rank_group, Math.round(q.position));
      assert.ok(r.rows.length >= 18 && r.rows.every((x) => madeUp(x.domain)), q.q);
      assert.ok(r.rows.some((x) => (COMPETITORS as readonly string[]).includes(x.domain)));
      assert.ok(r.features.length >= 2 && r.cost! > 0);
    }
    await same(() => analyzeSerp({ engine: "google", keyword: "winter tents" }).then((r) => r.rows));
  });
  it("answers every other engine, for any keyword", async () => {
    for (const engine of ["bing", "yahoo", "baidu", "youtube", "amazon"] as const) {
      for (const keyword of ["best trail running shoes", "email marketing for cafes"]) {
        const r = await analyzeSerp({ engine, keyword });
        assert.ok(r.rows.length >= 10, `${engine} ${keyword}: ${r.rows.length}`);
        assert.ok(r.rows.every((x) => x.title && x.url && x.rank > 0));
        if (engine === "youtube") assert.ok(r.rows.every((x) => x.extra.thumbnail!.startsWith("data:image/png;base64,")));
      }
    }
    const found = await discoverThumbnails({ keyword: "camping stoves", limit: 12 });
    assert.ok(found.length >= 6, String(found.length));
    for (const t of found) {
      // Each id is one of ours, made from its own title. It can't be a real video's: YouTube's 11th character is never "z".
      assert.match(t.videoId, /^SMPL[0-9A-Za-z]{6}z$/);
      assert.equal(videoTitle(t.videoId, "search"), t.title);
      assert.equal(videoId(t.title), t.videoId);
      assert.ok(t.thumbnail.startsWith("data:image/"), t.thumbnail.slice(0, 60));
    }
    assert.equal(new Set(found.map((t) => t.videoId)).size, found.length);
  });
  it("gives a Google AI Mode answer the app reads fully, at the listed price", async () => {
    for (const keyword of ["best trail running shoes", "how to waterproof a tent", "buy camping stove", "email marketing for cafes"]) {
      const { answer, cost } = await aiModeLive({ keyword });
      assert.equal(cost, GOOGLE_AI_MODE_PRICE.live);
      assert.deepEqual(answer.unknownTypes, []);
      assert.ok(!answer.empty && answer.references.length >= 5 && answer.followUps.length >= 3 && answer.parts.some((p) => p.kind === "table"));
      assert.ok(answer.references.every((r) => madeUp(r.domain)));
    }
    assert.ok((await aiModeLive({ keyword: "buy camping stove" })).answer.parts.some((p) => p.kind === "shopping"));
    assert.match((await aiModeLive({ keyword: "campingkocher", locationName: "Germany", languageCode: "de" })).answer.markdown, /Was du vergleichen solltest/);
    assert.equal((await aiModeLive({ keyword: "no results" })).answer.empty, true);
  });
});

describe("domains", () => {
  it("matches example.com's visits to its Search Console clicks", async () => {
    const o = await domainOverview({ target: "example.com" });
    // Search Console hides the rarest queries, and no keyword tool can see those either.
    const named = sumOf([...ownRanks("example.com").values()].map((r) => r.clicks));
    assert.ok(Math.abs(o.organicTraffic - (named * 30) / 28) < 3, `${o.organicTraffic} for ${named} clicks`);
    const t = await domainTable({ view: "organic", target: "example.com", limit: 1000 });
    assert.ok(t.view === "organic" && t.total === o.organicKeywords && t.total > 1000);
    assert.equal(sumOf(Object.values(o.dist)), o.organicKeywords);
    for (const q of QUERIES) {
      const rows = (t as unknown as { rows: { keyword: string; position: number; posChange: string | null }[] }).rows;
      const row: { position: number; posChange: string | null } = rows.find((r) => r.keyword === q.q)!;
      assert.equal(row.position, Math.round(q.position));
      assert.equal(row.posChange, Math.round(q.before.position) > row.position ? "up" : Math.round(q.before.position) < row.position ? "down" : null);
    }
    assert.ok(o.history.length === 24 && Math.abs(o.history[23].etv - o.organicTraffic) < 2);
    assert.ok(o.authority === 41 && o.referringDomains === 612);
  });
  it("agrees with Search Console on every query of all three sites", async () => {
    for (const p of PROPERTIES) {
      const own = ownRanks(p.host), seen = new Map<string, { position: number; url: string }>();
      for (let offset = 0; offset < own.size; offset += 1000) {
        const t = await dfsPost<{ items: { keyword_data: { keyword: string }; ranked_serp_element: { serp_item: { rank_group: number; url: string } } }[] }>("/dataforseo_labs/google/ranked_keywords/live", { target: p.host, ...{ location_name: "United States", language_code: "en", limit: 1000, offset, item_types: ["organic"] } });
        for (const i of t.items) seen.set(i.keyword_data.keyword, { position: i.ranked_serp_element.serp_item.rank_group, url: i.ranked_serp_element.serp_item.url });
      }
      const wrong = [...own.values()].filter((r) => { const s = seen.get(r.query); return !s || s.position !== r.position || s.url !== r.url; });
      assert.deepEqual(wrong.slice(0, 3).map((r) => [r.query, r.position, r.url, seen.get(r.query)]), [], `${p.host}: ${wrong.length} of ${own.size} don't match`);
      // Never a page that Google doesn't have.
      for (const s of seen.values()) assert.ok(["live", "extra"].includes(findPage(p.host, new URL(s.url).pathname)?.reason ?? ""), s.url);
    }
    // And through the app's own Search Console code.
    const w = rangeWindows("28d").cur;
    const rows = await searchAnalytics((await getAccessToken())!, "sc-domain:example.com", { startDate: w.startDate, endDate: w.endDate, dimensions: ["query"], rowLimit: 25 });
    assert.equal(rows.length, 25);
    for (const r of rows) assert.equal(ownRanks("example.com").get(r.keys![0])!.clicks, r.clicks, r.keys![0]);
  });
  it("never ranks or cites a page Google doesn't have, and every page it cites opens", async () => {
    const engines: Engine[] = ["ai_overview", "ai_mode", "chatgpt", "gemini", "claude", "perplexity"];
    const questions = [...QUERIES.map((q) => q.q), "best merino base layers", "merino base layers", "down vs synthetic jacket", "how to clean a water filter", "what to pack for a winter hike", "email marketing for cafes"];
    let checked = 0;
    for (const q of questions) {
      const results = (await analyzeSerp({ engine: "google", keyword: q })).rows.map((r) => r.url);
      for (const url of [...results, ...engines.flatMap((e) => answerFor(q, e).sources.map((s) => s.url))]) {
        const u = new URL(url);
        assert.notEqual(u.pathname, "/gear/merino-base-layers", `${q}: ${url}`);
        if (PROPERTIES.some((p) => p.host === u.hostname)) assert.ok(["live", "extra"].includes(findPage(u.hostname, u.pathname)?.reason ?? ""), `${q}: ${url}`);
      }
      for (const url of new Set([...results.slice(0, 6), ...engines.flatMap((e) => answerFor(q, e).sources.slice(0, 3).map((s) => s.url))])) {
        const res = await fetch(url);
        assert.equal(res.status, 200, `${q}: ${url}`);
        checked += 1;
      }
    }
    assert.ok(checked >= 80, String(checked));
  });
  it("fills every table, filter and page", async () => {
    for (const f of ORGANIC_FILTERS) {
      const t = await domainTable({ view: "organic", target: "example.com", limit: 50, ...f.params });
      assert.ok(t.view === "organic" && t.rows.length > 0, f.key);
      if (f.key === "top3") assert.ok((t as { rows: { position: number }[] }).rows.every((r) => r.position <= 3));
      if (f.key === "new") assert.ok((t as { rows: { isNew: boolean }[] }).rows.every((r) => r.isNew));
      if (f.key === "lost") assert.ok((t as { rows: { isLost: boolean }[] }).rows.every((r) => r.isLost));
    }
    const first = await domainTable({ view: "organic", target: "trailreview.example", limit: 30 }), next = await domainTable({ view: "organic", target: "trailreview.example", limit: 30, offset: 30 });
    const k = (t: unknown) => (t as { rows: { keyword: string }[] }).rows.map((r) => r.keyword);
    assert.equal(new Set([...k(first), ...k(next)]).size, 60);
    for (const view of ["pages", "subdomains", "competitors"] as const) assert.ok((await domainTable({ view, target: "example.com" })).rows.length >= 3, view);
    const rivals = await domainTable({ view: "competitors", target: "example.com" });
    assert.deepEqual((rivals as { rows: { domain: string }[] }).rows.slice(0, 5).map((r) => r.domain).sort(), [...COMPETITORS].sort());
    assert.ok((await pageKeywords({ url: "https://example.com/guides/trail-running-shoes" })).some((r) => r.keyword === "best trail running shoes"));
    assert.ok((await domainOverview({ target: "some-other-site.example" })).organicKeywords > 20);
  });
  it("finds keyword gaps that agree with the rankings", async () => {
    for (const quadrant of ["shared", "missing", "weak", "strong", "untapped"] as const) {
      const g = await keywordGap({ you: "example.com", competitors: ["trailreview.example", "runlab.example"], quadrant });
      assert.ok(g.rows.length > 0, quadrant);
      if (quadrant === "missing") assert.ok(g.rows.every((r) => r.you === null));
      assert.ok(g.footprint.every((f) => f.keywords > 100));
    }
    const compared = await compareDomains({ targets: ["example.com", "trailreview.example"] });
    assert.ok(compared[1].authority! > compared[0].authority! && compared[1].organicTraffic > 0 && compared[0].backlinks === 2340);
  });
});

describe("backlinks", () => {
  it("builds an overview whose numbers add up", async () => {
    const o = await backlinksOverview({ target: "example.com" });
    const all = await backlinksTable({ view: "backlinks", target: "example.com", limit: 1000 });
    const domains = await backlinksTable({ view: "referring-domains", target: "example.com", limit: 1000 });
    assert.ok(all.view === "backlinks" && all.total === o.backlinks, `${(all as { total: number }).total} and ${o.backlinks}`);
    assert.equal(domains.rows.length, o.referringDomains);
    assert.equal(sumOf((domains as { rows: { backlinks: number }[] }).rows.map((r) => r.backlinks)), o.backlinks);
    assert.ok(o.history.length === 13 && o.history[12].backlinks === o.backlinks && o.competitors.length === 9 && o.topPages.length === 5 && o.topAnchors.length >= 10);
    assert.ok(o.health.score > 50 && o.newBacklinks > 0 && o.lostBacklinks > 0);
  });
  it("fills every table and filter", async () => {
    for (const f of BACKLINK_FILTERS) {
      const t = await backlinksTable({ view: "backlinks", target: "example.com", limit: 50, filters: f.params.filters, orderBy: f.params.orderBy, backlinksStatusType: f.params.statusType });
      assert.ok(t.rows.length > 0, f.key);
      assert.ok((t as { rows: { domainFrom: string }[] }).rows.every((r) => madeUp(r.domainFrom)));
    }
    for (const view of ["networks", "anchors", "pages"] as const) assert.ok((await backlinksTable({ view, target: "example.com" })).rows.length > 4, view);
    assert.ok((await backlinksTable({ view: "backlinks", target: "https://example.com/blog/waterproof-a-tent", mode: "url" })).rows.length > 0);
  });
  it("finds sites that link to rivals but not to you", async () => {
    const own = new Set(((await backlinksTable({ view: "referring-domains", target: "example.com", limit: 1000 })) as { rows: { domain: string }[] }).rows.map((r) => r.domain));
    const gap = await backlinksGap({ target: "example.com", competitors: ["trailreview.example", "runlab.example"] });
    assert.ok(gap.rows.length > 20 && gap.rows.every((r) => !own.has(r.domain)) && gap.rows[0].linksTo.length === 2);
    const pages = await backlinksGap({ target: "example.com", competitors: ["trailreview.example", "runlab.example"], level: "page" });
    assert.ok(pages.pageRows.length > 20 && pages.pageRows[0].anchor && pages.pageRows[0].url);
    assert.ok((await backlinksCompare({ target: "example.com", competitors: [...COMPETITORS] })).every((r) => r.rank > 0 && r.spamScore !== null));
  });
});

describe("AI answers", () => {
  const who = whoOf("example.com", "example"), ctx = { id: "1", scope: "example.com", keyword: "k", who, cost: 0, createdAt: "" };
  it("gets an answer with sources, places and fan-out from each assistant, at a fair price", async () => {
    let cited = 0, named = 0;
    for (const prompt of ["best trail running shoes", "how to waterproof a tent", "down vs synthetic jacket", "email marketing for cafes"]) {
      for (const [provider, engine] of [["chat_gpt", "chatgpt"], ["gemini", "gemini"], ["claude", "claude"], ["perplexity", "perplexity"]] as const) {
        const model = (await defaultAnswerModel(provider))!, a = await llmResponse(provider, { model, prompt, webSearch: true }), range = llmAnswerRange(provider, model);
        assert.ok(a.answer.length > 300 && a.sources.length >= 2 && a.fanOut.length >= 3, `${provider} ${prompt}`);
        assert.ok(a.cost! >= range.low && a.cost! <= range.high, `${a.cost} is in the card's range`);
        assert.ok(a.sources.every((s) => madeUp(new URL(s.url).hostname)));
        if (provider !== "perplexity") assert.ok(a.annotations.every((x) => x.start !== null && x.end! <= a.answer.length), provider);
        if (engine !== "chatgpt") { const f = answerFromLlm(engine, a, ctx); cited += Number(f.brand.cited); named += Number(f.brand.mentioned); }
      }
    }
    assert.ok(cited > 0 && cited < 12 && named < 12, `${cited} cited, ${named} named`);
    const off = await llmResponse("chat_gpt", { model: "gpt-4o-mini", prompt: "best camping stove", webSearch: false });
    assert.ok(off.sources.length === 0 && off.answer.length > 200);
  });
  it("answers AI Flow's research question by its subject, with none of its instructions, on every engine", async () => {
    // The app's own question, read from its code, so this fails if its wording changes.
    const asked = /prompt: `(What should [^`]*\$\{keyword\}[^`]*)`/.exec(fs.readFileSync(path.join(frontend, "lib/flow/research.ts"), "utf8"))![1];
    const instructions = /what[ -]should[ -]an?\b|comprehensive|accurate|must-include|subtopics,|key subtopics, the|real people|be specific|concise|\blist the\b|%20cover|-cover\b|\bcover\?/i;
    for (const subject of ["winter tents", "best trail running shoes", "how to waterproof a tent", "down vs synthetic jacket", "email marketing for cafes"]) {
      const question = asked.replace("${keyword}", subject), name = topicFor(subject).name, replies: Record<string, unknown> = {};
      assert.deepEqual([askedAbout(question), asksForPlan(question)], [subject, true]);
      for (const provider of ["chat_gpt", "gemini", "claude", "perplexity"] as const) for (const webSearch of [true, undefined]) {
        const a = await llmResponse(provider, { model: (await defaultAnswerModel(provider))!, prompt: question, maxOutputTokens: 900, webSearch });
        assert.ok(a.answer.length > 300 && a.answer.toLowerCase().includes(subject), `${provider}: ${a.answer.slice(0, 120)}`);
        for (const part of ["Key subtopics", "Facts to include", "Questions people ask"]) assert.ok(a.answer.includes(part), `${provider}: ${part}`);
        for (const s of topicFor(subject).sections) assert.ok(a.answer.includes(s.heading), `${provider}: ${s.heading}`);
        replies[`${provider} ${webSearch}`] = { ...a, raw: undefined };
      }
      // Each reply also repeats the search itself, and links to it on Google, just as the real service does. Those aren't part of the answer.
      replies.scraper = (await dfsLiveTask<{ markdown?: string }>(CHATGPT_LIVE_PATH, chatgptPayload(question, US))).result.map((r) => ({ ...r, keyword: "", prompt: "", check_url: "" }));
      replies.aiMode = { ...(await aiModeLive({ keyword: question })).answer, keyword: "", checkUrl: "" };
      replies.serp = (await dfsLiveTask<{ items: unknown[] }>("/serp/google/organic/live/advanced", { keyword: question, location_name: "United States", language_code: "en" })).result.map((r) => r.items);
      for (const [from, reply] of Object.entries(replies)) {
        const said = JSON.stringify(reply).replace(/Key subtopics/g, ""), found = instructions.exec(said);
        assert.equal(found && `${from}, ${subject}: …${said.slice(Math.max(0, found.index - 80), found.index + 80)}…`, null);
        assert.ok(said.toLowerCase().includes(subject) || said.includes(name), `${from} is about ${subject}`);
      }
    }
  });
  it("still answers ordinary searches and questions exactly as they were asked", () => {
    for (const q of [...QUERIES.map((x) => x.q), "best crm for small business", "What do people say about example.com?", "how do I keep a tent dry in heavy rain without a porch"]) assert.deepEqual([askedAbout(q), asksForPlan(q)], [q, false]);
  });
  it("gives each heading once in Google's AI answers, as real replies do", async () => {
    // In a real reply (and the sample saved with the app), an element's heading is only in its title. "### Heading" is only in the whole answer's markdown.
    type El = { type: string; title?: string | null; markdown?: string; items?: El[] };
    const elements = (v: unknown): El[] => (v && typeof v === "object" ? [...((v as El).type === "ai_overview_element" ? [v as El] : []), ...Object.values(v).flatMap(elements)] : []);
    const real = elements(JSON.parse(fs.readFileSync(path.join(frontend, "lib/serp/__tests__/fixtures/ai-mode.sample.json"), "utf8")));
    const repeats = (list: El[]) => list.filter((x) => /^\s*#/.test(x.markdown ?? "") || (x.title && (x.markdown ?? "").replace(/[#*_\s]/g, "").startsWith(x.title.replace(/\s/g, ""))));
    assert.ok(real.filter((x) => x.title).length >= 3);
    assert.deepEqual(repeats(real), []);
    for (const keyword of ["best trail running shoes", "how to waterproof a tent"]) for (const url of ["/serp/google/ai_mode/live/advanced", "/serp/google/organic/live/advanced"]) {
      const result = (await dfsLiveTask<{ items: El[] }>(url, { keyword, location_name: "United States", language_code: "en" })).result[0], overview = result.items.find((x) => x.type === "ai_overview");
      if (!overview) continue;
      const list = elements(overview), headings = list.flatMap((x) => x.title ?? []);
      assert.ok(headings.length >= 2);
      assert.deepEqual(repeats(list), [], `${url} ${keyword}`);
      for (const h of headings) assert.equal(overview.markdown!.split(`### ${h}`).length, 2, h);
    }
    // The app shows a part's title above its markdown.
    const { answer } = await aiModeLive({ keyword: "best trail running shoes" });
    for (const p of answer.parts) if (p.kind === "text" && p.title) assert.ok(!p.markdown.includes(p.title), p.title);
  });
  it("answers the question that was asked, with no grammar that repeats it", async () => {
    // The filler's questions and the app's example are read from their files, so a new one is checked too.
    const seedQuestions = JSON.parse(/const QUESTIONS = (\[[^\]]+\]);/.exec(fs.readFileSync(path.join(frontend, "sample/seed/content.mjs"), "utf8"))![1]) as string[];
    const example = /placeholder="Ask anything — e\.g\. “([^”]+)”"/.exec(fs.readFileSync(path.join(frontend, "components/airesponses/AiResponsesView.tsx"), "utf8"))![1];
    const more = ["Which camping chair is easiest to carry?", "What is the best lightweight camping chair?", "Do I need trekking poles?", "Which headlamp is best for running?", "How do I choose a hiking map?", "What should I know about hiking maps?", "Are gaiters worth it?", "Which CRM is best for a small team?", "Why is my website slow?", "Is email marketing worth it?", "How can I start a newsletter?"];
    const all = [...new Set([...seedQuestions, example, ...more, ...knownQuestions()])];
    assert.ok(seedQuestions.length >= 2 && all.length > 130, String(all.length));
    for (const q of all) for (const engine of ["ai_mode", "ai_overview", "chatgpt", "gemini", "claude", "perplexity"] as const) {
      const a = answerFor(q, engine), words = q.toLowerCase().replace(/\?$/, ""), says = [...a.parts.flatMap((p) => [p.heading, p.text, ...p.bullets]), ...(a.table?.rows.flat() ?? [])].join(" ").toLowerCase();
      if (!/^how to /.test(words) && words.split(" ").length > 3) assert.ok(!says.includes(words), `${engine}, ${q}: ${says.slice(0, 160)}`);
      assert.doesNotMatch(says, /\b(?:choose|start|for) (?:what|which|how do|how can|do you|do i|is|are|does|can|should|why) /, `${engine}, ${q}`);
      assert.doesNotMatch(says, /\bstart (?:[\w-]+ )*(?:chairs?|maps?|kits?|liners?|stakes?|ratings?|snacks|boots|tents?) with a short/, q);
      for (const f of a.fanOut.filter((x) => x !== words && !x.startsWith(`${words} `))) assert.doesNotMatch(f, /\b(?:best|choose|for) (?:what|which|how|do|is|are|does|can|should|why) /, `${q}: ${f}`);
    }
    // A question the guides answer gets that answer, and a keyword gets its usual one.
    assert.match(answerFor("Is down warmer than synthetic?", "chatgpt").parts[0].text, /^Yes, for the same weight/);
    assert.match(answerFor("Which camping chair is easiest to carry?", "claude").parts[0].text, /thin pole frame/);
    assert.match(answerFor("Do you need hiking boots?", "gemini").parts[0].text, /^Not for every trip/);
    assert.deepEqual(["best trail running shoes", "camping chairs", "hiking", "email marketing for cafes"].map(replyTo), [null, null, null, null]);
  });
  it("gives AI search volumes that match their months", async () => {
    type Row = { ai_search_volume?: number; monthly_searches?: { year: number; month: number; search_volume: number }[]; platform?: string };
    const rows = (v: unknown): Row[] => (v && typeof v === "object" ? [...(Array.isArray((v as Row).monthly_searches) && typeof (v as Row).ai_search_volume === "number" ? [v as Row] : []), ...Object.values(v).flatMap(rows)] : []);
    const newest = (r: Row) => [...r.monthly_searches!].sort((a, b) => b.year * 12 + b.month - (a.year * 12 + a.month))[0].search_volume, average = (r: Row) => sumOf(r.monthly_searches!.map((m) => m.search_volume)) / r.monthly_searches!.length;
    // ChatGPT's number is the newest month's. Google's is close to the 12-month average.
    for (const [platform, check] of [["chat_gpt", (r: Row) => newest(r) === r.ai_search_volume], ["google", (r: Row) => Math.abs(average(r) - r.ai_search_volume!) <= Math.max(1, r.ai_search_volume! * 0.01) && (r.ai_search_volume! < 10 || newest(r) !== r.ai_search_volume)]] as const) {
      const call = planMentions({ domain: "example.com", brand: "example", rows: 100, platforms: [platform], brands: false, history: false }).calls.find((c) => c.kind === "search")!;
      const mine = rows((await dfsLiveTask(call.path, call.payload)).result);
      assert.ok(mine.length > 5 && mine.every(check), `${platform}: ${JSON.stringify(mine.find((r) => !check(r)))}`);
    }
    // Prompt Research and AI keywords show the number, its months and the change over them.
    for (const item of await aiKeywordSearchVolume(["hiking boots", "which tent is best for rain", "crm for small teams"], US)) {
      const row = toAiRow(item, "x");
      assert.equal(row.aiSearchVolume, row.history.at(-1), item.keyword);
      assert.equal(row.trendPct, Math.round(((row.aiSearchVolume! - row.history[0]) / row.history[0]) * 100), item.keyword);
      assert.equal(row.history.length, 12);
    }
    const cards = (await promptResearch({ seed: "hiking boots", ...US })).categories.flatMap((c) => c.cards ?? (c as unknown as { prompts: typeof c.cards }).prompts ?? []);
    assert.ok(cards.length > 5);
    for (const c of cards.filter((x) => x.aiSearchVolume !== null)) { assert.equal(c.aiSearchVolume, c.history.at(-1), c.prompt); assert.equal(c.trendPct, Math.round(((c.aiSearchVolume! - c.history[0]) / c.history[0]) * 100), c.prompt); }
  });
  it("says example.com is named or cited only when it is, on every engine", async () => {
    const { answerFor } = await import("../answers");
    const { parseAiOverview } = await import("@/lib/geo/visibility/parse");
    const prompts = [...QUERIES.map((q) => q.q), "what weight of merino is best", "how to pitch a tent in snow", "best crm for small business", "What do people say about example.com?"];
    for (const q of prompts) {
      const gpt = answerFromChatGpt(await dfsLiveTask(CHATGPT_LIVE_PATH, chatgptPayload(q, US)), { ...ctx, keyword: q });
      const found: Record<string, { mentioned: boolean; cited: boolean }> = { chatgpt: gpt.brand };
      for (const engine of ["gemini", "claude", "perplexity"] as const) found[engine] = answerFromLlm(engine, await llmResponse(engine, { model: (await defaultAnswerModel(engine))!, prompt: q, webSearch: true }), ctx).brand;
      const gptApi = answerFromLlm("claude", await llmResponse("chat_gpt", { model: "gpt-4o-mini", prompt: q, webSearch: true }), ctx).brand;
      assert.deepEqual([gptApi.mentioned, gptApi.cited], [gpt.brand.mentioned, gpt.brand.cited], `ChatGPT agrees with itself on ${q}`);
      for (const [engine, how] of [["ai_mode", "/serp/google/ai_mode/live/advanced"], ["ai_overview", "/serp/google/organic/live/advanced"]] as const) {
        const result = await dfsLiveTask<{ items: { type: string }[] }>(how, { keyword: q, location_name: "United States", language_code: "en" });
        if (engine === "ai_overview" && !result.result[0].items.some((i) => i.type === "ai_overview")) continue;
        const f = engine === "ai_mode" ? QUEUED.ai_mode.parse({ result: result.result }, who) : parseAiOverview({ result: result.result }, who);
        found[engine] = { mentioned: f.m, cited: f.c };
      }
      for (const [engine, brand] of Object.entries(found)) {
        const truth = answerFor(q, engine as "chatgpt");
        assert.deepEqual([brand.mentioned, brand.cited], [truth.named, truth.cited], `${engine} on ${q}`);
      }
      assert.ok(gpt.pool.length >= gpt.citations.length && gpt.fanOut.length >= 3);
    }
  });
  it("runs the queue from start to finish on all four platforms", async () => {
    for (const p of Object.values(QUEUED)) {
      const payloads = ["best trail running shoes", "ultralight backpack", "no results", "a sample error please"].map((keyword) => p.payload({ keyword, ...US, queue: "priority", tag: `tag-${keyword.slice(0, 9)}` }));
      const sent = await dfsTaskPost(p.paths.taskPost, payloads);
      assert.deepEqual(sent.map((t) => t.statusCode), [20100, 20100, 20100, 50301]);
      assert.equal(sent[0].cost, p.price.priority);
      assert.equal((await dfsTaskGet(p.paths.taskGet(sent[0].id))).statusCode, 40602);
      await new Promise((r) => setTimeout(r, 4300));
      const ready = await dfsTasksReady(p.paths.tasksReady);
      assert.ok(ready.some((t) => t.id === sent[0].id && t.tag === "tag-best trai"));
      const got = await dfsTaskGet(p.paths.taskGet(sent[0].id)), facts = p.parse(got, who);
      assert.ok(got.statusCode === 20000 && got.cost === 0);
      if (p.key === "ai_overview") assert.equal(facts.r, 4); else assert.ok(facts.a && facts.d.length >= 3, p.key);
      assert.ok(!(await dfsTasksReady(p.paths.tasksReady)).some((t) => t.id === sent[0].id), "collected once");
      assert.equal((await dfsTaskGet(p.paths.taskGet(sent[2].id))).statusCode, 40102);
      assert.equal((await dfsTaskGet(p.paths.taskGet("missing"))).statusCode, 40400);
    }
  });
  it("fills AI Visibility, its comparison and the audit's check", async () => {
    const v = await aiVisibility({ domain: "example.com" });
    assert.ok(!v.demo && !v.failed, JSON.stringify(v.failed));
    for (const r of [v.google, v.chatgpt, v.combined]) assert.ok(r.mentions > 0 && r.citations > 0 && r.sov.length >= 5 && r.topPages.length >= 3 && r.prompts.length >= 5 && r.score > 0, r.platform);
    const c = await aiVisibilityCompare({ you: "example.com", competitors: ["trailreview.example", "runlab.example"] });
    assert.ok(c.rows.length === 3 && c.rows[0].isYou && c.rows.every((r) => r.mentions > 0 && r.citations > 0));
    assert.ok((await auditVisibility("example.com")).mentions.some((m) => m.position !== null && m.url.includes("example.com")));
  });
  it("fills every step of Get every mention", async () => {
    const plan = planMentions({ domain: "example.com", brand: "example", rows: 100, platforms: ["google", "chat_gpt"], brands: true, history: true });
    for (const call of plan.calls) {
      const task = await dfsLiveTask<unknown>(call.path, call.payload);
      assert.equal(task.statusCode, 20000, JSON.stringify(call));
      if (call.kind === "search") { const s = parseSearch(task.result[0], call.platform, who); assert.ok(s.records.length === s.got && s.got > 0 && s.records.every((r) => r.question && r.monthly.length === 12 && (call.search === "domain" ? r.citedUrl : r.named)), `${call.platform} ${call.search}`); }
      if (call.kind === "brands") assert.ok(parseBrands(task.result[0], who).some((b) => b.you));
      if (call.kind === "history") assert.ok(parseHistory(task.result[0]).length >= 12);
    }
  });
  it("gives AI search volumes", async () => assert.ok((await researchKeywordsAi()).length === 2));
  it("lists ranked keywords with AI Overview citations, as AI Visibility reads them", async () => {
    const out = await labsKeywords(async (payload) => { const [t] = await dfsTaskPost("/dataforseo_labs/google/ranked_keywords/live", [payload]); const r = t.result![0] as { total_count: number; items: never[] }; return { totalCount: r.total_count, items: r.items, cost: t.cost }; }, "example.com", { ...US, wanted: 400 });
    assert.ok(out.inputs.length === 400 && out.cost > 0.04 && out.inputs.some((i) => i.aioCited));
  });
});
const researchKeywordsAi = async () => { const { aiKeywordSearchVolume } = await import("@/lib/keywords/api"); return aiKeywordSearchVolume(["ultralight backpack", "any other phrase"], US); };

describe("everything else", () => {
  it("draws trends for each range, ending today", async () => {
    for (const [timeRange, least] of [["past_day", 100], ["past_7_days", 160], ["past_30_days", 28], ["past_90_days", 88], ["past_12_months", 50], ["past_5_years", 255]] as const) {
      const t = await exploreKeyword({ keyword: "winter tents", timeRange });
      assert.ok(t.graph.length >= least && t.graph.every((p) => p.value >= 1 && p.value <= 100) && t.top.length > 8 && t.rising.some((q) => q.metric === "Breakout"), timeRange);
      assert.ok(Date.now() - t.graph[t.graph.length - 1].time! * 1000 < 8 * 86_400_000);
    }
    assert.ok((await exploreKeyword({ keyword: "tents", dateFrom: "2026-01-01", dateTo: "2026-03-01" })).graph.length > 50);
  });
  it("finds news inside the time limit, newest first when asked", async () => {
    const day = await searchGoogleNews({ keyword: "hiking", date: "today", sort: "newest", depth: 20 });
    assert.ok(day.length >= 10 && day.every((n) => Date.now() - Date.parse(n.publishedAt!) < 86_400_000 && madeUp(new URL(n.url!).hostname)));
    assert.deepEqual(day.map((n) => n.publishedAt), [...day].map((n) => n.publishedAt).sort().reverse());
  });
  it("scores pages and reads brand sentiment", async () => {
    const l = await lighthouse("https://example.com/guides/camping-stoves");
    assert.ok(l.performance! > 20 && l.lcp! > 0.5 && l.lcp! < 8 && l.cls !== null && l.seo! >= 90);
    const s = await dfsPost<{ total_count: number; connotation_types: Record<string, number>; top_domains: Record<string, number> }>("/content_analysis/summary/live", { keyword: "example" });
    assert.equal(sumOf(Object.values(s.connotation_types)), s.total_count);
    const video = await dfsPost<{ items: { title: string }[] }>("/serp/youtube/video_info/live/advanced", { video_id: "SAMPLE-not-a-real-video-how-to-waterproof-a-tent" });
    assert.equal(video.items[0].title, "How to waterproof a tent");
    // X Master cuts ids to 11 characters. That finds nothing, rather than the wrong video.
    await assert.rejects(dfsPost("/serp/youtube/video_info/live/advanced", { video_id: "SAMPLE-not-" }), /40102|No Search Results|no result/i);
    // So a carousel made from a sample video reads the video's own page instead.
    const source = await resolveSource({ kind: "youtube", topic: "", url: "https://www.youtube.com/watch?v=SAMPLE-not-a-real-video-how-to-waterproof-a-tent" });
    assert.match(source.topic, /How to waterproof a tent/i);
    assert.match(source.digest ?? "", /# How to waterproof a tent/i);
  });
  it("fails the way DataForSEO does", async () => {
    await assert.rejects(analyzeSerp({ engine: "google", keyword: "sample error" }), /dataforseo task 50301: 3rd Party API Service Unavailable/);
    await assert.rejects(domainOverview({ target: "example.com", locationName: "Atlantis" }), /40501: Invalid Field: 'location_name'/);
    await assert.rejects(dfsPost("/dataforseo_labs/google/ranked_keywords/live", { target: "example.com", limit: 5000 }), /40501: Invalid Field: 'limit'/);
    await assert.rejects(dfsPost("/backlinks/summary/live", {}), /40501: Invalid Field: 'target'/);
    const many = await fetch("https://api.dataforseo.com/v3/serp/google/ai_mode/task_post", { method: "POST", headers: { Authorization: `Basic ${btoa(`sam:${SAMPLE_KEY}-dataforseo`)}` }, body: JSON.stringify(Array.from({ length: 101 }, () => ({ keyword: "x" }))) });
    assert.equal(((await many.json()) as { status_code: number }).status_code, 40006);
    // Only the made-up login works: anything else is refused, like a wrong password.
    for (const login of [undefined, "Basic eA==", `Basic ${btoa("me:some-other-password")}`, `Basic ${btoa(`${SAMPLE_KEY}:other`)}`, `Bearer ${SAMPLE_KEY}`]) {
      assert.equal((await fetch("https://api.dataforseo.com/v3/appendix/user_data", { headers: login ? { Authorization: login } : {} })).status, 401, login);
    }
    assert.deepEqual(await dfsGet("/appendix/user_data").then((r) => r.length), 1);
  });
  it("answered every request the app made", () => assert.deepEqual(missed(), []));
});
