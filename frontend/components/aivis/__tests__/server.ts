// A made-up server for the page tests: it answers what the pages ask for, and keeps every request. A
// request it doesn't know fails the test, so a new one has to be added here, and its cost decided.
import type { GapRow, KeywordRow, VisPlatform } from "@/lib/geo/visibility/types";
import { demoAiVisBundle } from "@/lib/geo/aivis-demo";
import { requested } from "./pageRunner";

export interface Call {
  method: string;
  path: string;
  params: Record<string, string>;
  body: Record<string, unknown>;
}

const API = "/api/geo/ai-visibility";

/** The requests that cost money. Everything that spends on these pages is here. */
export function spends(c: Call): boolean {
  if (c.method !== "POST") return false;
  if ([API, `${API}/compare`, `${API}/mentions`, `${API}/track/runs`].includes(c.path)) return true;
  if (c.path.startsWith(`${API}/track/runs/`)) return c.body.action !== "stop";
  return c.path === `${API}/track/keywords` && c.body.action === "labs_count";
}

/** The requests that only read. The estimate is a POST, but it only works out a price. */
export const onlyReads = (c: Call): boolean => c.method === "GET" || (c.method === "POST" && c.path === `${API}/track/estimate`);

export const PLATFORMS: VisPlatform[] = ["ai_mode", "ai_overview", "chatgpt", "gemini"];
export const DAY = "2026-11-24T09:00:00.000Z";
const LATER = "2026-12-01T09:00:00.000Z";

export interface World {
  /** The newest run's state. */
  run: "done" | "posting" | "running" | "paused" | "none";
  /** A competitor is open. */
  competitor: boolean;
  /** Its keywords haven't been counted yet. */
  counted: boolean;
  /** A report is saved. Otherwise the page shows the sample report. */
  report: boolean;
  /** A price changed after the card was shown, so the server refuses. */
  refuses: boolean;
  /** How the check for a saved report of the same lookup goes wrong. "none" when it works, and there isn't one. */
  exact: "none" | "lost" | "error" | "error in a 200" | "unavailable" | "not JSON" | "empty" | "found, with no report";
  /** Runs when that check is asked for. */
  onExact: (() => void) | null;
}

export const world: World = { run: "done", competitor: false, counted: true, report: true, refuses: false, exact: "none", onExact: null };
export const calls: Call[] = [];

/**
 * A site that only an AI's words, a keyword or a question names. Its icon must never be fetched
 * (safe.test.ts). Not ".example": the brand's name is marked in an answer, which would split it.
 */
export const NAMED = "named-in-text.shop";

const keyword = (i: number) => ({
  key: `keyword ${i}`, keyword: i ? `Keyword ${i}` : `${NAMED} reviews`, sources: ["gsc"], branded: i === 1, lang: null, impressions: 500 - i, clicks: 5, position: 4.2,
  checkedImpressions: 400, volume: 90, rank: null, url: null, aioCited: i === 2, gscStale: i === 3,
  checkedOn: i < 3 ? { ai_mode: DAY, chatgpt: DAY } : {}, checkedAt: i < 3 ? DAY : null, done: i < 3,
});
const keywords = [0, 1, 2, 3, 4, 5].map(keyword);

const run = (id: string, at: string) => ({
  id, setId: "set", scope: "example.com", target: "example.com", brand: "example", status: id === "run-2" ? world.run : "done", queue: "standard",
  // An earlier run asked Claude too. The next one mustn't, unless it's chosen again.
  platforms: [...PLATFORMS, "claude"],
  locationName: "United States", languageCode: "en", kind: "all", keywordCount: 6, total: 24, done: world.run === "done" || id === "run-1" ? 24 : 10, failed: 1, skipped: 0, unconfirmed: 0,
  estimate: 0.0288, cost: 0.012, error: null, createdAt: at, updatedAt: at, finishedAt: at, cited: 9, share: 0.1, results: 24,
});

const summary = {
  runId: "set:set", at: LATER,
  platforms: PLATFORMS.map((platform, i) => ({ platform, checked: 6, answered: 5, cited: 2, mentioned: 1, absent: 2, noAnswer: 1, failed: i === 3 ? 1 : 0, skipped: 0, share: 0.2, avgPosition: 2.1 })),
  overall: { checked: 24, cited: 8, mentioned: 4, share: 0.2, keywordsCited: 3, keywords: 6 },
  topDomains: [
    { domain: "rival.example", citations: 14, keywords: 5, share: 0.35, byPlatform: { ai_mode: 5, ai_overview: 4, chatgpt: 3, gemini: 2 }, isYou: false },
    { domain: "example.com", citations: 8, keywords: 3, share: 0.2, byPlatform: { ai_mode: 2, ai_overview: 2, chatgpt: 2, gemini: 2 }, isYou: true },
  ],
  totalCitations: 40,
};
const point = (runId: string, at: string, cited: number) => ({ runId, at, kind: "all", keywords: 6, byPlatform: Object.fromEntries(PLATFORMS.map((p) => [p, { cited, checked: 6, share: 0.1 }])), overallShare: 0.2, cited: cited * 4 });

const rows: KeywordRow[] = keywords.map((k, i) => ({
  ...k, sources: ["gsc"], citedOn: i < 3 ? 1 : 0, organicRank: null,
  checks: Object.fromEntries(PLATFORMS.map((p, n) => [p, { s: ([3, 2, 1, 0, -1, null] as const)[(i + n) % 6], p: (i + n) % 6 === 0 ? 1 : null }])),
}));
const gaps: GapRow[] = keywords.flatMap((k, i) => PLATFORMS.slice(0, 2).map((platform) => ({ key: k.key, keyword: k.keyword, platform, impressions: k.impressions, position: 4, competitors: [{ d: i % 2 ? "rival.example" : "other.example", p: 1, u: "https://rival.example/a" }] })));
const pages = [0, 1, 2].map((i) => ({ url: `https://example.com/page-${i}`, citations: 3, keywords: 2, byPlatform: { ai_mode: 2, chatgpt: 1 }, sample: ["Keyword 1", `${NAMED} reviews`] }));

const mention = (i: number) => ({
  question: i ? `Question ${i}?` : `Is ${NAMED} good?`, platform: i % 2 ? "ChatGPT" : "Google AI", model: "", volume: 40, cited: i === 0, citedUrl: i === 0 ? "https://example.com/page-0" : "", position: i === 0 ? 1 : null, sources: 2,
  found: i === 2 ? "check" : "database", isNew: i === 2, named: i === 1, checkPlatforms: i === 2 ? ["gemini"] : [], excerpt: `An excerpt that names ${NAMED}.`, firstFound: DAY, lastSeen: LATER, gone: i === 1,
  fkey: `question ${i}`, fam: i % 2 ? "chatgpt" : "google", hasDetail: i < 2, origins: [i === 2 ? "check" : "database"],
});
const mentions = [0, 1, 2].map(mention);
/** A keyword check's answer that cites the site without naming it: a mention all the same (`cited=own` lists it). */
export const CITED_BY_CHECK = {
  ...mention(2), question: "Cited by a check?", platform: "Gemini", cited: true, named: false, citedUrl: "https://example.com/page-1", position: 2, isNew: true, gone: false, excerpt: "An answer that never names the brand.",
  fkey: "cited by a check", fam: "gemini", hasDetail: false, checkPlatforms: ["gemini"], origins: ["check"],
};
const counts = { total: 1, totalCited: 1, fresh: 1, freshCited: 1, own: 1, database: true, fetched: 2, rows: 3, cited: 1, dropped: 0 };
const months = [9, 10, 11].map((month) => ({ year: 2026, month, volume: month * 10 }));
const stored = {
  fkey: "question 0", question: "Question 0?", platform: "google", model: "", locationCode: 2840, languageCode: "en", aiSearchVolume: 40, monthly: months, firstResponseAt: DAY, lastResponseAt: LATER,
  webSearch: true, answer: `Try Example. It is better than ${NAMED}.`, sources: [{ url: "https://example.com/page-0", domain: "example.com", title: "A page", text: `Text that names ${NAMED}`, rank: 1, you: true }], searchResults: [],
  brandEntities: [{ title: "Example", category: "Shop" }], fanOut: [`${NAMED} reviews`], citedUrl: "https://example.com/page-0", citedRank: 1, named: true, read: false,
};
const lastMentions = { at: DAY, platforms: ["google", "chat_gpt"], rowsGot: 2, rowsNew: 1, cost: 0.4, price: 0.6, matched: [], capped: 0, unsaved: null, failed: [] };

const price = (top: number, all: boolean) => {
  const n = all ? 3 : Math.min(top, 3);
  return { mode: all ? "all" : "top", label: all ? "All 3 unchecked keywords" : `Next ${n} unchecked keywords`, keywords: n, labsToFetch: 0, ...(all && world.competitor && !world.counted ? { needsCount: true } : {}), estimate: { checks: n * 4, total: TOTAL(n), low: TOTAL(n), estimated: false, lines: [], keywords: n } };
};
/** What the card for `n` keywords costs, in dollars. */
export const TOTAL = (n: number) => Math.round(n * 4 * 0.0012 * 1e6) / 1e6;

function answer(c: Call): unknown {
  // "Add to notes" with no quick note window, as here, saves to today's planner page. Free.
  if (c.method === "POST" && c.path === "/api/planner/note") return { ok: true };
  const at = c.path.replace(API, "");
  const view = c.params.view;
  if (c.method === "GET") {
    switch (at) {
      case "": {
        const bundle = { ...demoAiVisBundle("example.com", "Example", "United States", "en", DAY), demo: false };
        const reports = [LATER, DAY].map((when, i) => ({ id: `report-${i}`, at: when, key: "example.com::example", brand: "Example", locationName: "United States", languageCode: "en", mentions: 5, citations: 3, citedPages: 2, audience: 100, prompts: 3, byChat: false, otherBrain: false, empty: false, change: null }));
        if (c.params.exact) {
          world.onExact?.();
          if (world.exact === "error") return { error: "db_unavailable", status: 503 };
          if (world.exact === "error in a 200") return { found: false, error: "db_unavailable", reports: [] };
          if (world.exact === "unavailable") return { found: false, unavailable: true, reports: [] };
          if (world.exact === "found, with no report") return { found: true, reports };
          if (world.exact === "empty") return {};
        }
        if (!world.report || c.params.exact) return { found: false, reports: [] };
        return { found: true, id: c.params.id ?? "report-0", savedAt: DAY, bundle, reports, defaultId: "report-0" };
      }
      case "/track": {
        const own = !c.params.target;
        const target = c.params.target || "example.com";
        return {
          property: "sc-domain:example.com", scope: "example.com", ownTarget: "example.com", target, own, gsc: true, dfs: true,
          set: { id: own ? "set" : "rival", target, own, brand: "example", brandTerms: ["example"], count: 6, bySource: { gsc: 6 }, branded: 1, gscRange: { startDate: "2026-08-31", endDate: "2026-11-28" }, selection: { mode: "top", top: 50 }, filter: {}, labsTotal: own || !world.counted ? null : 6, labsFetched: null },
          sets: [{ id: "set", target: "example.com", own: true, count: 6 }, { id: "rival", target: "rival.example", own: false, count: 6 }],
          runs: world.run === "none" ? [] : [run("run-2", LATER), run("run-1", DAY)],
          latest: world.run === "none" ? null : { ...run("run-2", LATER), phase: "Sending 10 of 24", counts: { pending: 14, posted: 4, unconfirmed: 1 }, ...(world.run === "paused" ? { remaining: { checks: 15, total: 0.018, byPlatform: { ai_mode: 15 } } } : {}) },
          summary: world.run === "none" ? null : summary,
          trend: world.run === "none" ? [] : [point("run-1", DAY, 1), point("run-2", LATER, 2)],
          view: c.params.run ? { mode: "run", runId: c.params.run } : { mode: "set", coverage: { keywords: 6, runs: 2, firstAt: DAY, latestAt: LATER }, platforms: PLATFORMS, noResult: 2 },
        };
      }
      case "/track/report":
        if (view === "keywords") return { rows, page: 1, pages: 2, total: 120 };
        if (view === "gaps") return c.params.all ? { rows: gaps, best: { [gaps[0].key]: "https://example.com/page-0" } } : { rows: gaps, page: 1, pages: 2, total: gaps.length };
        if (view === "pages") return { rows: pages, page: 1, pages: 1, total: pages.length };
        if (view === "keyword") return { keyword: keywords[0], checks: PLATFORMS.map((platform, i) => ({ platform, status: i === 3 ? "failed" : "done", state: i === 3 ? -1 : 3, error: i === 3 ? "It didn't answer" : null, cost: 0, at: DAY, facts: i === 3 ? null : { a: true, c: true, m: true, p: 1, y: ["https://example.com/page-0"], d: [{ d: "example.com", p: 1, u: "https://example.com/page-0" }], x: `An excerpt that names ${NAMED}.`, f: [`${NAMED} reviews`], r: 2 } })) };
        break;
      case "/track/keywords":
        return { rows: c.params.done === "checked" ? keywords.slice(0, 3) : c.params.done === "unchecked" ? keywords.slice(3) : keywords, page: 1, pages: 2, filtered: 6, progress: { checked: 3, toGo: 3, unanswered: 0 } };
      case "/track/mentions":
        if (c.params.cited === "own") return { rows: [CITED_BY_CHECK], page: 1, pages: 1, total: 1, counts };
        return { rows: mentions, page: 1, pages: 2, total: 3, counts };
      case "/track/mentions/export":
        if (c.params.cited === "own") return { rows: [CITED_BY_CHECK], total: 1 };
        return { rows: mentions, total: 3 };
      case "/mentions":
        if (view === "detail") return { rows: [stored, stored] };
        if (view === "headline") return { report: null, stored: { rows: 2, cited: 1, pages: 1, volume: 40, mentions: 2, lastAt: DAY }, own: { total: 3, totalCited: 1, fresh: 3, freshCited: 1, database: true } };
        return {
          last: lastMentions, dfs: true,
          extras: { brands: { at: DAY, brand: "Example", rows: [{ brand: "Example", mentions: 4, aiSearchVolume: 9, you: true }] }, history: [{ platform: "google", brand: "Example", months: months.map((m) => ({ year: m.year, month: m.month, mentions: m.volume })) }] },
        };
    }
  }
  if (c.method === "POST") {
    if (at === "/track/estimate") {
      const selection = c.body.selection as { mode: string; top: number };
      const options = { top: price(selection.top, false), all: price(selection.top, true) };
      const chosen = selection.mode === "all" ? options.all : options.top;
      return {
        set: { id: "set" }, options, chosen, balance: 48.72, covers: { ok: true, short: 0 },
        plan: { skipped: [{ key: "keyword 5", keyword: "Keyword 5", platform: "gemini", reason: "Gemini does not answer in eo" }], skippedByPlatform: {}, unsupported: [{ platform: "gemini", language: "eo" }], keywords: chosen.keywords },
        card: { title: `Check ${chosen.keywords} keywords`, lines: [], detail: `Total $${chosen.estimate.total}` },
        facets: { total: 6, branded: 1, langs: [{ lang: "latin", count: 5 }, { lang: "ja", count: 1 }], sources: { gsc: 5, paste: 1 }, changed: 2 },
        progress: { checked: 3, toGo: 3, unanswered: 0, notFetched: 0, recheck: !!c.body.recheck },
      };
    }
    // Anything that changes or spends. The tests read what was sent.
    if (at === "/track/runs" && world.refuses) return { error: "price_changed", message: "The price changed. Nothing was spent.", status: 409 };
    if (at === "/track/keywords") return { ok: true, added: 1, total: 7, rows: 6, found: true, cost: 0.0121 };
    if (at === "/mentions") return { run: lastMentions };
    if (at === "/compare") return { generatedAt: DAY, demo: false, locationName: "United States", languageCode: "en", platform: "google", rows: [{ key: "you", label: "example.com", brand: "Example", score: 60, mentions: 5, citations: 3, audience: 100, isYou: true }] };
    if (at === "") return { ...demoAiVisBundle("example.com", "Example", "United States", "en", LATER), demo: false };
    if (at === "/track/runs" || at.startsWith("/track/runs/")) return { run: run("run-3", LATER) };
  }
  throw new Error(`the made-up server doesn't know ${c.method} ${c.path}?${new URLSearchParams(c.params)}. Add it to server.ts, and to spends() if it can cost money.`);
}

/** Requests nobody has decided the cost of. */
export const unknown: string[] = [];

(globalThis as unknown as { fetch: unknown }).fetch = async (input: string, init: { method?: string; body?: string } = {}) => {
  const url = new URL(String(input), "http://localhost:7171");
  const call: Call = { method: init.method ?? "GET", path: url.pathname, params: Object.fromEntries(url.searchParams), body: init.body ? JSON.parse(init.body) : {} };
  calls.push(call);
  let json: unknown;
  try {
    if (url.origin !== "http://localhost:7171") throw new Error(`a request to another site: ${url.href}`);
    json = answer(call);
  } catch (err) {
    unknown.push((err as Error).message);
    throw err;
  }
  const status = (json as { status?: number }).status ?? 200;
  // It answers a moment later, as a real one does, so a page can be caught in between.
  requested(1);
  await new Promise((done) => setImmediate(done));
  requested(-1);
  if (call.method === "GET" && call.path === API && call.params.exact) {
    if (world.exact === "lost") throw new TypeError("fetch failed");
    if (world.exact === "not JSON") return { ok: true, status, json: async () => JSON.parse("<html>"), text: async () => "<html>" };
  }
  return { ok: status < 400, status, json: async () => structuredClone(json), text: async () => JSON.stringify(json) };
};
