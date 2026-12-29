import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { calls, missed } from "../../ai/__tests__/setup";
import { atDaysAgo, daysAgo } from "../../../asof";
import { existed, findPage } from "../../../site";
import { PROPERTIES, QUERIES, day, iso } from "../../../world";
import { answerFor, knownQuestions, type Engine } from "../answers";
import { mainTerm } from "../keywords";
import { dfsPost } from "@/lib/dataforseo/client";
import { dfsTaskGet, dfsTaskPost } from "@/lib/dataforseo/tasks";
import { llmResponse } from "@/lib/dataforseo/llm";
import { backlinksCompare, backlinksOverview, backlinksTable } from "@/lib/backlinks/service";
import { domainOverview, domainTable, keywordGap } from "@/lib/domain/service";
import { aiVisibility } from "@/lib/geo/aivis";
import { researchKeywords } from "@/lib/keywords/research";
import { bulkKeywordDifficulty } from "@/lib/keywords/api";
import { aiModeLive } from "@/lib/serp/aimode";
import { analyzeSerp } from "@/lib/serp/service";
import { searchGoogleNews } from "@/lib/trends/google-news";
import { exploreKeyword } from "@/lib/trends/trends-explore";
import { lighthouse } from "@/lib/audit/vitals";
import { defaultAnswerModel } from "@/lib/geo/visibility/models";
import { QUEUED } from "@/lib/geo/visibility/platforms";

const DAYS = [0, 1, 7, 14, 30, 60, 90];
const US = { location_name: "United States", language_code: "en" };
/** Times of day change with the clock, so only the data is compared. */
const plain = (v: unknown): string => JSON.stringify(v, (k, x) => (/^(datetime|fetchedAt|fetchTime|generatedAt|date_posted|id|cost|checkedAt|at)$/.test(k) ? undefined : typeof x === "string" ? x.replace(/T\d\d:\d\d:\d\d[.\dZ]*|\b\d\d:\d\d(:\d\d)? \+00:00/g, "") : x));

/**
 * The app asks about each competitor at once, adds the replies as they arrive, sorts only by volume, then keeps 300
 * rows (lib/domain/service.ts). So rows with the same volume can come in any order, and those tied with the last one
 * may or may not be kept, even though the service's replies are always the same. Every other row must match exactly.
 */
const sortedRows = (all: { keyword: string; volume: number; positions: object; urls: object }[]) => {
  const inOrder = (o: object) => Object.entries(o).sort(([a], [b]) => a.localeCompare(b)), least = Math.min(...all.map((r) => r.volume)), rows = all.filter((r) => r.volume > least);
  assert.ok(rows.length > 100, String(rows.length));
  return rows.map((r) => ({ ...r, positions: inOrder(r.positions), urls: inOrder(r.urls) })).sort((a, b) => a.keyword.localeCompare(b.keyword));
};

/** Every tool, with how many of the seven days must differ. Volumes are monthly, so they change less often. */
const TOOLS: [name: string, different: number, run: () => Promise<unknown>][] = [
  ["Google results", 5, () => Promise.all(["best trail running shoes", "camping stoves", "email marketing for cafes"].map((keyword) => analyzeSerp({ engine: "google", keyword }).then((r) => r.rows.map((x) => [x.rank, x.url]))))],
  ["Bing results", 5, () => Promise.all(["best trail running shoes", "camping stoves", "winter hiking", "hiking boots"].map((keyword) => analyzeSerp({ engine: "bing", keyword }).then((r) => r.rows.map((x) => x.url))))],
  ["YouTube results", 6, () => analyzeSerp({ engine: "youtube", keyword: "camping stoves" }).then((r) => r.rows.map((x) => x.extra))],
  ["Amazon results", 6, () => analyzeSerp({ engine: "amazon", keyword: "camping stoves" }).then((r) => r.rows.map((x) => x.extra))],
  ["Google AI Mode", 5, () => Promise.all(["best trail running shoes", "camping stoves", "hiking boots"].map((keyword) => aiModeLive({ keyword }).then((r) => r.answer)))],
  ["Google News", 6, () => searchGoogleNews({ keyword: "hiking", date: "week", sort: "newest", depth: 20 }).then((r) => r.map((n) => n.title))],
  ["Google Trends", 6, () => exploreKeyword({ keyword: "hiking", timeRange: "past_90_days" })],
  ["Search volumes", 3, () => researchKeywords({ seed: "camping stoves", source: "google" }).then((r) => r.rows.map((x) => [x.keyword, x.searchVolume]))],
  ["Keyword difficulty", 4, () => bulkKeywordDifficulty(["camping stoves", "winter hiking", "hiking poles", "tents for families", "down jacket care", "best sleeping pads", "email marketing"], { locationName: "United States", languageCode: "en" })],
  ["Domain overview", 6, () => domainOverview({ target: "trailreview.example" }).then((o) => [o.organicTraffic, o.organicKeywords, o.dist])],
  ["example.com's rankings", 6, () => domainTable({ view: "organic", target: "example.com", limit: 300 })],
  ["Competitors", 6, () => domainTable({ view: "competitors", target: "example.com" })],
  ["Keyword gap", 5, () => keywordGap({ you: "example.com", competitors: ["trailreview.example", "runlab.example"], quadrant: "missing" }).then((g) => sortedRows(g.rows))],
  ["Backlink overview", 6, () => backlinksOverview({ target: "example.com" }).then((o) => [o.backlinks, o.referringDomains, o.newBacklinks, o.lostBacklinks])],
  ["Backlink comparison", 6, () => backlinksCompare({ target: "example.com", competitors: ["trailreview.example", "runlab.example"] })],
  ["Referring domains", 6, () => backlinksTable({ view: "referring-domains", target: "example.com", limit: 1000 }).then((t) => (t as { rows: { domain: string }[] }).rows.map((r) => r.domain).sort())],
  ["AI responses", 5, () => Promise.all((["chat_gpt", "gemini", "claude", "perplexity"] as const).flatMap((p) => ["what are the best trail running shoes", "how to choose a camping stove", "what is example.com?"].map(async (prompt) => llmResponse(p, { model: (await defaultAnswerModel(p))!, prompt, webSearch: true }))))],
  ["ChatGPT's web app", 5, () => Promise.all(["best trail running shoes", "camping stoves", "hiking boots"].map((keyword) => dfsPost("/ai_optimization/chat_gpt/llm_scraper/live/advanced", { keyword, ...US })))],
  ["AI Visibility", 5, () => aiVisibility({ domain: "example.com" })],
  ["AI mentions", 5, () => dfsPost("/ai_optimization/llm_mentions/search_mentions/live", { target: [{ domain: "example.com", search_scope: ["sources"] }], platform: "google", ...US, limit: 100 })],
  ["Brand mentions", 6, () => dfsPost("/content_analysis/summary/live", { keyword: "example" })],
  ["Page speed", 6, () => lighthouse("https://example.com/guides/camping-stoves")],
];

describe("results on different days", () => {
  const seen = new Map<string, string[]>();
  for (const [name, different, run] of TOOLS) {
    it(`${name}: the same each time for a day, and different on other days`, async () => {
      const got: string[] = [];
      for (const n of DAYS) {
        const first = plain(await atDaysAgo(n, run)), again = plain(await atDaysAgo(n, run));
        assert.ok(first.length > 10 && !/^(\[\]|\{\})$/.test(first), `${name}: nothing ${n} days ago`);
        assert.equal(first, again, `${name}: changed when asked again for ${n} days ago`);
        got.push(first);
      }
      seen.set(name, got);
      assert.ok(new Set(got).size >= different, `${name}: ${new Set(got).size} of ${DAYS.length} days differ`);
      // Asking about an earlier day hasn't changed today.
      assert.equal(plain(await run()), got[0]);
    });
  }
  it("gives the same results whatever was asked for first, on any day", async () => {
    // Each tool again, with the days in another order and other tools in between.
    const tools = [...TOOLS].reverse().filter(([name]) => /results|overview|gap|Competitors|rankings|AI responses|mentions|Referring|volumes/.test(name));
    for (const n of [60, 0, 30, 90, 1, 14]) for (const [name, , run] of tools) assert.equal(plain(await atDaysAgo(n, run)), seen.get(name)![DAYS.indexOf(n)], `${name}, ${n} days ago`);
  });
  it("shows what changed", () => console.log(`  days that differ, of ${DAYS.length}: ${[...seen].map(([name, got]) => `${name} ${new Set(got).size}`).join(", ")}`));

  it("gets the right day for two requests at once", async () => {
    const run = TOOLS.find(([name]) => name === "Referring domains")![2], alone = [plain(await atDaysAgo(60, run)), plain(await run())];
    const both = await Promise.all([atDaysAgo(60, run), run(), atDaysAgo(60, run), run()]);
    assert.deepEqual(both.map(plain), [alone[0], alone[1], alone[0], alone[1]]);
    assert.equal(daysAgo(), 0);
  });
});

describe("the history makes sense", () => {
  it("keeps today's numbers exactly as they are", async () => {
    const o = await backlinksOverview({ target: "example.com" });
    assert.deepEqual([o.backlinks, o.referringDomains], [2340, 612]);
    assert.equal((await domainOverview({ target: "example.com" })).authority, 41);
    for (const q of QUERIES) {
      const raw = await dfsPost<{ items: { domain?: string; rank_group: number; url: string }[] }>("/serp/google/organic/live/advanced", { keyword: q.q, ...US, depth: 20 });
      const own = raw.items.find((i) => i.domain === "example.com")!;
      assert.deepEqual([own.rank_group, new URL(own.url).pathname], [Math.round(q.position), q.page], q.q);
    }
  });
  it("gives every link fixed dates, and only shows it on days it was there", async () => {
    const all = (n: number, status: string) => atDaysAgo(n, () => dfsPost<{ total_count: number; items: { domain: string; first_seen: string; lost_date: string | null }[] }>("/backlinks/referring_domains/live", { target: "example.com", backlinks_status_type: status, limit: 1000 }));
    const dates = new Map<string, string>(), totals: number[] = [];
    for (const n of DAYS) {
      const on = iso(day(n, new Date())), live = (await all(n, "live")).items;
      for (const s of live) {
        assert.ok(s.first_seen.slice(0, 10) <= on, `${s.domain} on ${on} was first seen on ${s.first_seen}`);
        assert.equal(dates.get(s.domain) ?? s.first_seen, s.first_seen, `${s.domain} changed its first date`);
        dates.set(s.domain, s.first_seen);
      }
      const o = await atDaysAgo(n, () => backlinksOverview({ target: "example.com" }));
      assert.equal(o.referringDomains, live.length, `${n} days ago`);
      assert.ok(o.newBacklinks > 0 && o.lostBacklinks > 0, `${n} days ago: ${o.newBacklinks} new, ${o.lostBacklinks} lost`);
      assert.equal(o.history[12].backlinks, o.backlinks);
      const lost = (await all(n, "lost")).items.filter((s) => s.lost_date);
      for (const s of lost) assert.ok(s.lost_date!.slice(0, 10) <= on && s.first_seen < s.lost_date!, s.domain);
      totals.push(live.length);
    }
    console.log(`  example.com's referring domains ${DAYS.join(", ")} days ago: ${totals.join(", ")}`);
    assert.ok(totals[0] > totals.at(-1)! && totals.at(-1)! > 500, totals.join());
  });
  it("never changes a past month when you look again later", async () => {
    const history = (n: number) => atDaysAgo(n, () => backlinksOverview({ target: "example.com" }).then((o) => new Map((o.history as unknown as { date: string; backlinks: number }[]).slice(0, 12).map((h) => [h.date.slice(0, 7), h.backlinks]))));
    const [now, then] = [await history(0), await history(90)];
    const shared = [...then.keys()].filter((m) => now.has(m));
    assert.ok(shared.length >= 8, String(shared.length));
    for (const m of shared) assert.equal(then.get(m), now.get(m), m);
  });
  it("only ranks or cites pages that were there, and stays sensible on every day", async () => {
    const engines: Engine[] = ["ai_overview", "ai_mode", "chatgpt", "gemini", "claude", "perplexity"];
    const questions = [...QUERIES.map((q) => q.q), "winter tents", "best winter tents", "hiking boots", "what is example.com?"], cited: number[] = [], rates = new Map<number, number>();
    for (const n of [0, 15, 30, 45, 60, 75, 90]) {
      await atDaysAgo(n, async () => {
        const ok = (url: string) => { const u = new URL(url); if (PROPERTIES.some((p) => p.host === u.hostname)) { const p = findPage(u.hostname, u.pathname); assert.ok(p && existed(p, n) && ["live", "extra"].includes(p.reason), `${n} days ago: ${url}`); } };
        for (const q of questions) {
          for (const r of (await analyzeSerp({ engine: "google", keyword: q })).rows) ok(r.url);
          for (const e of engines) answerFor(q, e).sources.forEach((s) => ok(s.url));
        }
        const all = knownQuestions().slice(0, 120).flatMap((q) => engines.map((e) => answerFor(q, e)));
        cited.push(all.filter((a) => a.cited).length);
        rates.set(n, Math.round((all.filter((a) => a.cited).length / all.length) * 100));
        // Competitors stay ahead of example.com, as in the demo, and no site wins every search.
        const rival = await domainOverview({ target: "trailreview.example" }), own = await domainOverview({ target: "example.com" });
        assert.ok(rival.organicTraffic > own.organicTraffic && rival.organicTraffic < own.organicTraffic * 40, `${n}: ${rival.organicTraffic} and ${own.organicTraffic}`);
        assert.ok(rival.authority! > own.authority!);
      });
    }
    console.log(`  example.com is cited in this share of AI answers, by days ago: ${JSON.stringify(Object.fromEntries(rates))}`);
    assert.ok(cited[0] > cited.at(-1)!, cited.join());
  });
  it("never gives a longer search more searches than its main term, on any day", async () => {
    for (const n of [0, 30, 60, 90]) {
      for (const seed of ["camping stoves", "email marketing", "hiking poles", "trail running shoes"]) {
        const r = (await atDaysAgo(n, () => dfsPost<{ items: { keyword: string; keyword_info: { search_volume: number } }[] }>("/dataforseo_labs/google/keyword_suggestions/live", { keyword: seed, ...US, limit: 200, include_seed_keyword: true })));
        const main = r.items.find((i) => i.keyword === seed)?.keyword_info.search_volume ?? 0;
        const bigger = r.items.filter((i) => i.keyword !== seed && mainTerm(i.keyword) === seed && i.keyword_info.search_volume > main);
        assert.ok(main > 0, seed);
        assert.deepEqual(bigger.map((i) => `${i.keyword} ${i.keyword_info.search_volume} > ${main}`), [], `${seed}, ${n} days ago`);
      }
    }
  });
  it("collects a queued task for the day it was posted on, whenever that is", async () => {
    const p = QUEUED.ai_mode, data = { keyword: "camping stoves", ...US };
    const [old] = await atDaysAgo(60, () => dfsTaskPost(p.paths.taskPost, [data])), [fresh] = await dfsTaskPost(p.paths.taskPost, [data]);
    await new Promise((r) => setTimeout(r, 9500));
    // Both are collected by a request about today, as the app's own background check does.
    const read = async (id: string) => { const got = await dfsTaskGet(p.paths.taskGet(id)); assert.equal(got.statusCode, 20000, got.statusMessage); return plain(got.result); };
    const live = (n: number) => atDaysAgo(n, async () => plain([await dfsPost("/serp/google/ai_mode/live/advanced", data)]));
    assert.notEqual(await live(60), await live(0));
    assert.equal(await read(old.id), await live(60));
    assert.equal(await read(fresh.id), await live(0));
  });
  it("had an answer for every request, and would have noticed one that didn't", async () => {
    assert.deepEqual(missed(), []);
    assert.ok(calls.length > 200 && calls.every((c) => c.status > 0));
    await assert.rejects(fetch("https://nobody-answers-this.example.org/"));
    assert.equal(missed().length, 1);
  });
});
