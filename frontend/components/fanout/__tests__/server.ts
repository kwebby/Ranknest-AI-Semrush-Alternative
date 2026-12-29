// A made-up server for the page tests: it answers what the pages ask for, and keeps every request. A
// request it doesn't know fails the test, so a new one has to be added here, and its cost decided.
import { requested } from "@/components/aivis/__tests__/pageRunner";
import { historyRowOfRun, type EngineChange, type HistoryRow } from "@/lib/geo/fanout/history";
import { ENGINE_LABEL, type CoverageLevel, type CoverageRow, type FanoutQueryRow, type Opportunity } from "@/lib/geo/fanout/model";
import type { HeldAnalysis } from "@/lib/geo/fanout/analyze";
import type { HeldLookup } from "@/lib/geo/fanout/held";
import type { HeldReport, SavedReport } from "@/lib/geo/fanout/report";
import type { FanoutAnswer, FanoutEngine } from "@/lib/geo/fanout/types";
import type { Comparison, PageRead } from "@/lib/geo/grounding/compare";
import type { GroundingDetail, GroundingRow, GroundingState } from "@/lib/geo/grounding/types";
import { ALL_PLATFORMS } from "@/lib/geo/visibility/types";

export interface Call {
  method: string;
  path: string;
  params: Record<string, string>;
  body: Record<string, unknown>;
}

export const API = "/api/geo/query-fan-out";

/** The requests that cost money. Everything that spends on these pages is here: only these named actions are free. */
export function spends(c: Call): boolean {
  if (c.method !== "POST") return false;
  if (c.path === `${API}/answer`) return !["save", "discard"].includes(String(c.body.action));
  if (c.path === `${API}/opportunities`) return !["coverage", "keep", "discard"].includes(String(c.body.action));
  if (c.path === `${API}/grounding/compare`) return !["read", "cancel", "save", "discard"].includes(String(c.body.action));
  return false;
}

/** What a page may do by itself: read. The one-time copy of earlier checks is free, and takes its steps by itself. */
export const onlyReads = (c: Call): boolean => c.method === "GET" || (c.path === API && c.body.action === "backfill");

export const DAY = "2026-11-24T09:00:00.000Z";
const LATER = "2026-12-01T09:00:00.000Z";

export interface World {
  /** What's saved for a keyword. "fresh" is only what its own new lookup saved. */
  saved: "runs" | "checks" | "nothing";
  /** The Knowledge Base search was run. */
  covered: boolean;
  /** "Analyze with AI" was run. */
  analyzed: boolean;
  /** No AI model or DataForSEO account is set up. */
  noKeys: boolean;
  /** The price changed after the card was shown, so the server refuses. */
  refuses: boolean;
  /** The paid answer couldn't be saved. */
  unsaved: boolean;
  /** The comparison: not read yet, read, or read with a report. `earlier` is a report from the reading before. */
  compared: "no" | "read" | "report" | "earlier";
  /** What a reading says when it's asked about. */
  job: "reading" | "done" | "cancelled";
  /** The earlier checks have been copied in. */
  copied: boolean;
  /** There's nothing on any page yet. */
  empty: boolean;
  /** A whole page of searches, so the map is taller than its window. */
  many: boolean;
  /** How often the pages were read. Each reading is its own comparison. */
  readings: number;
  /** Paid work that's waiting can't be saved. */
  saveFails: boolean;
  /** What's waiting can't be read. */
  heldFails: boolean;
  /** What's waiting is on the server's disk, not only in its memory. */
  onDisk: boolean;
  /** The same paid work was already running, or had just finished, so it's joined and nothing is paid. */
  joins: boolean;
  /** Paid work that's waiting from before, or running in another window. All of it is for the usual property. */
  lookup: "none" | "running" | "cutOff" | "allCutOff" | "unreadable";
  analysis: "none" | "running" | "partial" | "unsaved" | "unusable" | "cutOff";
  report: "none" | "running" | "unsaved" | "unusable" | "cutOff";
  /** The saved report was cut off. */
  cutReport: boolean;
  /** The saved analysis isn't complete. */
  cutAnalysis: boolean;
  /** What costs money is sent, but no answer comes back. */
  offline: boolean;
  /** A save or discard is done, but its answer never comes back. */
  answerLost: boolean;
  /** The keyword that can't be opened. */
  broken: string;
  /** The AI model doesn't answer. */
  reportFails: boolean;
  /** The Knowledge Base: the property's own, the same site's built under another form of its property, or none. */
  kb: "own" | "other" | "none";
}

export const world: World = { saved: "runs", covered: true, analyzed: true, noKeys: false, refuses: false, unsaved: false, compared: "report", job: "reading", copied: true, empty: false, many: false, readings: 1, saveFails: false, heldFails: false, onDisk: true, joins: false, lookup: "none", analysis: "none", report: "none", cutReport: false, cutAnalysis: false, offline: false, answerLost: false, broken: "", reportFails: false, kb: "own" };
export const calls: Call[] = [];

/** The usual property. */
export const HOME = "sc-domain:example.com";
/** The same website under another form of its property, where its Knowledge Base can be built. */
export const OTHER_FORM = "https://www.example.com/";
const siteOf = (property: string) => property.replace("sc-domain:", "");
/** The price card's token. The pages must send back the one that came with the price. */
export const CARD = "this-start.7";
/** Opportunities' usual AI model and size, and what's missing from a stopped analysis. */
export const SIZE = { model: "gpt-5-mini", tokens: 3900, finish: 2600, report: 9967, rest: 4321 };

/** A site that only text names. Its icon must never be fetched (safe.test.ts). */
export const NAMED = "named-in-text.shop";
/** Text from another website or an AI. It must only ever be shown as text. */
export const MARKUP = `<img src=x onerror=alert(1)> [a link](https://evil.shop) ${NAMED}`;

/** Each search's coverage, which every page must show the same way. */
export const COVERAGE: Record<string, CoverageLevel> = { "tents for wind": "covered", "tent weight comparison": "weak", "tent poles for snow": "none" };
const SEARCHES = Object.keys(COVERAGE);
const pageOf = (q: string) => (COVERAGE[q] === "covered" ? "https://example.com/guides/tents" : "https://example.com/blog/tent-care");
const coverageRow = (q: string): CoverageRow => ({ key: q, query: q, level: COVERAGE[q], url: pageOf(q), heading: "A heading", score: 0.5, matched: 2, terms: 4, passage: `A passage. ${MARKUP}` });

const queries = (): FanoutQueryRow[] =>
  [...SEARCHES, `${NAMED} tents`, ...(world.many ? Array.from({ length: 46 }, (_, i) => `tents ${i}`) : [])].map((query, i) => ({
    key: query,
    query,
    engines: i === 2 ? (["google_predicted"] as FanoutEngine[]) : (["chatgpt", "gemini"] as FanoutEngine[]).slice(0, 2 - (i % 2)),
    predictedOnly: i === 2,
    from: ["tents", "winter tents", `${NAMED} review`].slice(0, 3 - (i % 2)).map((keyword, n) => ({ keyword, engine: i === 2 ? ("google_predicted" as const) : ("chatgpt" as const), brand: i === 2 ? ("none" as const) : (["cited", "named", "absent"] as const)[n], times: n + 1, lastSeen: DAY, kind: i === 2 ? "related" : null })),
    keywordCount: 3 - (i % 2),
    times: 3,
    brand: i === 2 ? { cited: 0, named: 0, absent: 0, answers: 0 } : { cited: 1, named: 1, absent: 1, answers: 3 },
    kinds: [],
    firstSeen: DAY,
    lastSeen: LATER,
    tracked: i === 0,
    coverage: world.covered && COVERAGE[query] ? coverageRow(query) : null,
  }));

const opportunities: Opportunity[] = [
  { id: "o1", title: `Write about poles ${NAMED}`, type: "article", url: null, queries: ["tent poles for snow"], why: `Because. ${MARKUP}`, priority: "high" },
  { id: "o2", title: "Add a weight table", type: "section", url: `https://${NAMED}/made-up`, queries: ["tent weight comparison", "a search that is gone"], why: "", priority: "low" },
];

const answer = (engine: FanoutEngine, runId: string): FanoutAnswer => ({
  id: `${runId}-${engine}`,
  scope: "example.com",
  keyword: "tents",
  engine,
  model: engine === "chatgpt" ? "gpt-5" : null,
  text: engine === "google_predicted" ? "" : `**An answer** that names ${NAMED}. ${MARKUP}`,
  fanOut: engine === "perplexity" ? [] : engine === "google_predicted" ? SEARCHES.slice(1) : SEARCHES.slice(0, 2),
  citations: engine === "google_predicted" ? [] : [{ url: "https://rival.example/tents", domain: "rival.example", title: MARKUP, start: null, end: null }, { url: "javascript:alert(1)", domain: "javascript:alert(1)", title: "Bad", start: null, end: null }],
  pool: engine === "chatgpt" ? [{ url: "https://rival.example/tents", domain: "rival.example" }, { url: "https://example.com/guides/tents", domain: "example.com" }] : [],
  brand: { cited: engine === "gemini", mentioned: engine === "chatgpt", position: engine === "gemini" ? 2 : null },
  predicted: engine === "google_predicted",
  cost: engine === "google_predicted" ? 0 : 0.004,
  createdAt: LATER,
  market: { locationName: "United States", languageCode: "en" },
});
const ENGINES_ASKED: FanoutEngine[] = ["chatgpt", "gemini", "perplexity", "google_predicted"];
const run = (id: string, at: string) => ({ id, at, market: { locationName: "United States", languageCode: "en" }, searches: 6, brand: "cited" as const, cost: 0.012, old: false, trimmed: false, engines: ENGINES_ASKED.map((engine) => ({ engine, searches: engine === "perplexity" ? 0 : 2, failed: false, predicted: engine === "google_predicted" })) });
const changes: EngineChange[] = [
  { engine: "chatgpt", predicted: false, status: "compared", previous: { id: "run-1", at: DAY }, added: [`New ${NAMED}`], gone: ["Gone"], reworded: [{ from: "Before", to: "tent weight comparison" }], same: 1, brandBefore: "absent", brandAfter: "named", brandChanged: true },
  { engine: "gemini", predicted: false, status: "first", previous: null, added: [], gone: [], reworded: [], same: 0, brandBefore: null, brandAfter: "cited", brandChanged: false },
];
const limits = { paidMax: 1000, predictedMax: 100, paid: 30, predicted: 2, paidDropped: 1, predictedDropped: 1 };
const market = { locationName: "United States", languageCode: "en" };
const backfill = () => ({ done: world.copied, processed: 118, total: 194 });

const keywordView = (property: string, q: string, wanted: string) => {
  const key = q.trim().toLowerCase();
  const head = { property, site: siteOf(property), market, backfill: backfill(), limits, dfs: true, keyword: key ? q.trim() : "", key };
  const saved = !key ? "nothing" : bought.includes(key) ? "runs" : world.saved;
  const runs = saved === "runs" ? [run("run-2", LATER), run("run-1", DAY)] : [];
  const shown = runs.find((r) => r.id === wanted) ?? runs[0];
  return {
    ...head,
    runs,
    run: shown ? { id: shown.id, at: shown.at, market, cost: shown.cost, old: false, trimmed: false, answers: ENGINES_ASKED.map((e) => answer(e, shown.id)), failed: [{ engine: "claude", message: "it took too long" }] } : null,
    runMissing: !!wanted && shown?.id !== wanted,
    changes: shown ? changes : [],
    seen: saved === "nothing" ? [] : [{ key: "tents for wind", query: "tents for wind", engine: "gemini", brand: "cited", times: 2, firstSeen: DAY, lastSeen: LATER, origins: ["check"] }, { key: `${NAMED} tents`, query: `${NAMED} tents`, engine: "chatgpt", brand: "absent", times: 1, firstSeen: DAY, lastSeen: DAY, origins: ["mentions"] }],
    tracked: ["tents for wind"],
  };
};
/** Keywords a lookup was bought for in this test. */
const bought: string[] = [];
/** Paid answers the server keeps, by property, as lib/geo/fanout/held does. */
const keptLookups = new Map<string, HeldLookup[]>();
/** What saving or discarding did in this test. */
export const settled: string[] = [];
/** Forgets what earlier tests bought. */
export const forget = () => {
  bought.splice(0);
  keptLookups.clear();
  settled.splice(0);
  jobs = 0;
};
const keep = (property: string, keyword: string, engines: FanoutEngine[], unsaved: FanoutEngine[], runId: string) => {
  const answers = engines.filter((e) => unsaved.includes(e)).map((e) => ({ ...answer(e, runId), keyword }));
  const held: HeldLookup = { runId, keyword, engines, state: "waiting", answers, saved: engines.filter((e) => !unsaved.includes(e)), cutOff: [], failed: [], unreadable: [], cost: answers.reduce((n, a) => n + a.cost, 0), startedAt: LATER, onDisk: world.onDisk };
  keptLookups.set(property, [...(keptLookups.get(property) ?? []), held]);
};
const heldLookups = (property: string): HeldLookup[] => {
  const before: HeldLookup = { runId: "run-before", keyword: "winter tents", engines: ["claude", "gemini"], state: "waiting", answers: [], saved: ["gemini"], cutOff: ["claude"], failed: [], unreadable: [], cost: 0, startedAt: DAY, onDisk: true };
  const old = property !== HOME || world.lookup === "none" ? [] : world.lookup === "running" ? [{ ...before, state: "running" as const, cutOff: [], saved: [] }] : world.lookup === "allCutOff" ? [{ ...before, engines: ["claude" as const], saved: [] }] : world.lookup === "unreadable" ? [{ ...before, cutOff: [], failed: [{ engine: "claude" as const, message: "It couldn't be read." }], unreadable: [{ engine: "claude" as const, reply: `Not an answer. ${MARKUP}` }], onDisk: world.onDisk }] : [before];
  return [...(keptLookups.get(property) ?? []).map((h) => ({ ...h, onDisk: world.onDisk })), ...old];
};
const heldAnalyses = (property: string): HeldAnalysis[] => {
  const kind = world.analysis;
  if (property !== HOME || kind === "none") return [];
  const found = kind === "partial" || kind === "unsaved" ? opportunities : [];
  const calls = kind === "unsaved" ? 0 : 2;
  return [{ id: "w-analysis", state: kind === "running" ? "running" : "waiting", startedAt: DAY, model: SIZE.model, made: kind === "cutOff" ? 0 : 1, calls, tokens: calls ? SIZE.finish : 0, maxOut: 3000, missing: { queries: calls ? 7 : 0, merged: !calls }, cutOff: kind === "cutOff" ? 1 : 0, opportunities: found, unusable: kind === "unusable" ? [`Not a list. ${MARKUP}`] : [], onDisk: world.onDisk }];
};
const heldReports = (property: string): HeldReport[] => {
  const state = world.report;
  if (property !== HOME || state === "none") return [];
  return [{ id: "w-report", comparisonId: "c1", keyword: "tents", state, model: SIZE.model, startedAt: DAY, reply: state === "unsaved" || state === "unusable" ? `The AI's words. ${MARKUP}` : "", onDisk: world.onDisk }];
};

const historyRows = (): HistoryRow[] => {
  const lookup = (id: string, at: string, keyword: string): HistoryRow =>
    historyRowOfRun({ id, keyword, kwKey: keyword, at, market, engines: ENGINES_ASKED.map((engine) => ({ engine, answerId: id, predicted: engine === "google_predicted", searches: 2, fanOut: [], brand: "cited", position: 1, cost: 0.003, model: null, failed: engine === "gemini" ? "it failed" : null })), searches: 6, brand: "cited", brandCounts: { cited: 1, named: 0, absent: 1, answers: 2 }, cost: 0.012, old: false, trimmed: id === "run-1" });
  return [lookup("run-2", LATER, "tents"), lookup("run-1", DAY, `${NAMED} review`), { kind: "check", id: "check:winter tents", keyword: "winter tents", at: DAY, market: null, engines: [{ engine: "chatgpt", searches: null, failed: false, predicted: false }], searches: 3, brand: "named", brandCounts: null, cost: null, old: false, trimmed: false }];
};

const STATES: GroundingState[] = ["cited", "retrieved", "not_retrieved", "unknown"];
const groundingRows: GroundingRow[] = ["tents", `${NAMED} review`].flatMap((keyword, k) =>
  ALL_PLATFORMS.slice(0, 4).map((platform, i): GroundingRow => {
    const state = STATES[(i + k) % 4];
    return { id: `${platform}:${keyword}`, key: keyword, keyword, platform, impressions: 900 - k, source: i === 2 ? "answer" : "check", answerId: i === 2 ? "a1" : null, at: LATER, state, why: state === "unknown" ? "no_pool" : null, yourUrl: state === "cited" || state === "retrieved" ? "https://example.com/guides/tents" : null, position: state === "cited" ? 2 : null, mentioned: true, citedInstead: [{ d: "rival.example", p: 1, u: "https://rival.example/tents" }], cited: 4, pool: platform === "chatgpt" ? 7 : null };
  }),
);
const detail: GroundingDetail = {
  row: groundingRows.find((r) => r.state === "retrieved")!,
  pool: [{ domain: "rival.example", url: "https://rival.example/tents", position: 1, you: false }, { domain: "example.com", url: null, position: null, you: true }],
  poolKnown: true,
  excerpt: MARKUP,
  fanOut: [`${NAMED} tents`],
  answers: [{ id: "a1", engine: "chatgpt", model: "gpt-5", createdAt: LATER, segments: [{ text: `A sentence about ${NAMED}.`, cited: [1] }, { text: MARKUP, cited: [] }, { text: "[1]", cited: [1], marker: true }], sources: [{ n: 1, url: "https://rival.example/tents", domain: "rival.example", title: MARKUP, you: false }], unplaced: [1], clipped: true, fanOut: [] }],
  passages: [{ url: "https://example.com/guides/tents", headingPath: "Tents", text: MARKUP, score: 1 }],
  topCompetitor: { d: "rival.example", p: 1, u: "https://rival.example/tents" },
};

const page = (url: string, ours: boolean, words: number, answerAt: number | null): PageRead => ({
  url, ours, platforms: ours ? [] : ["chatgpt"], position: ours ? null : 1, ok: words > 0, error: words ? null : "It took too long.", renderer: "crawl4ai", title: MARKUP, text: MARKUP,
  facts: words ? { words, headings: [], answerAt, lists: 3, tables: 1, questions: 2, schema: ["Article"], faqSchema: false, published: null, modified: "2026-11-01", author: MARKUP, passage: { heading: MARKUP, text: MARKUP, score: 1 }, coverage: [1, 0.5] } : null,
});
/** Whose comparison each id is. The server only finds one for the property it belongs to. */
const owners = new Map<string, { property: string; keyword: string }>();
const comparison = (property: string, keyword: string): Comparison => {
  const id = `${property === HOME && keyword === "tents" ? "c1" : `${property} ${keyword}`}${world.readings > 1 ? ` (reading ${world.readings})` : ""}`;
  owners.set(id, { property, keyword });
  const missing: Pick<SavedReport, "missing"> = world.cutReport ? { missing: ["fixes", "dontCopy"] } : {};
  const report: SavedReport = { ...missing, summary: `A summary. ${MARKUP}`, why: [MARKUP], lacks: [MARKUP], fixes: [{ title: `Fix ${NAMED}`, priority: "high" as const, where: MARKUP, passage: MARKUP, why: MARKUP }], dontCopy: [MARKUP], model: "gpt-5-mini", createdAt: LATER };
  return {
    id, scope: siteOf(property), keyword, key: keyword, fanOut: ["tents for wind", `${NAMED} tents`],
    pages: [page("https://example.com/guides/tents", true, 900, 120), page("https://rival.example/tents", false, 1400, 20), page("https://slow.example/tents", false, 0, null)],
    report: world.compared === "report" ? report : null,
    earlier: world.compared === "earlier" ? { report, readAt: DAY } : null,
    createdAt: LATER, updatedAt: LATER,
  };
};
/** Readings started in this test. */
let jobs = 0;
const job = (status: string, id = "j1") => ({ id, keyword: "tents", status, phase: "pages", done: 1, total: 3, comparisonId: null, error: null });

/** What the card's lines say. The server works them out, so the page can't change them. */
export const QUOTE_HIGH = 0.244;
const quote = (engines: FanoutEngine[], high = QUOTE_HIGH) => ({
  lines: engines.map((engine) => ({ engine, label: ENGINE_LABEL[engine], spend: engine === "google_predicted" ? "ai" : "dataforseo", low: 0, high: 0.1, model: null, price: "$0.004 (Live)", ready: !world.noKeys, ...(world.noKeys ? { why: "Add DataForSEO credentials in Settings → API Keys." } : {}) })),
  low: 0.06,
  high,
  aiCalls: engines.includes("google_predicted") ? 1 : 0,
  ai: { ready: !world.noKeys, label: "gpt-5-mini", plan: false },
});

function reply(c: Call): unknown {
  // The LLM prompt buttons save the file in the Library. Free.
  if (c.method === "POST" && c.path.startsWith("/api/library")) return { ok: true, id: "l1", created: true };
  if (!c.path.startsWith(API)) throw new Error("not a fan-out request");
  const at = c.path.slice(API.length);
  // The real server also knows the cookie's property for a read. A change must name its own.
  const named = c.params.property || (typeof c.body.property === "string" ? c.body.property : "");
  if (c.method !== "GET" && !named) throw new Error("a change that doesn't name its property");
  const about = { property: named || null, site: siteOf(named) };
  if (c.method === "GET") {
    switch (at) {
      case "": {
        const rows = world.empty ? [] : queries();
        const head = { ...about, tracking: true, dfs: true, market, backfill: backfill(), bound: { kept: 50000, pruned: 1204 } };
        if (!world.copied) return { ...head, coverage: null, totals: null, rows: [], total: 0, page: 1, pages: 1, untracked: 0 };
        const found = c.params.search === "nothing" ? [] : rows;
        return { ...head, coverage: world.covered ? { id: "cov", createdAt: DAY, counts: { covered: 1, weak: 1, none: 1 }, kbPages: 142 } : null, totals: { queries: rows.length, keywords: 3, cited: 3, named: 0, absent: 0, predicted: 1 }, rows: found, total: found.length, page: Number(c.params.page) || 1, pages: 3, untracked: 3 };
      }
      case "/suggest":
        return { suggestions: [{ keyword: `${NAMED} review`, answers: 2, searches: 3, lastAt: DAY }, { keyword: "tents", answers: 0, searches: 1, lastAt: DAY }] };
      case "/export":
        return { ...about, total: 4, rows: queries() };
      case "/answer":
        if (c.params.held === "1") return world.heldFails ? { error: "unsure", message: "It couldn't be read.", status: 503 } : { property: named, held: heldLookups(named) };
        return { card: CARD, quote: quote(c.params.engines.split(",") as FanoutEngine[]), market: { locationName: c.params.locationName, languageCode: c.params.languageCode } };
      case "/opportunities":
        return {
          ...about, held: heldAnalyses(named), card: CARD, backfill: backfill(), queries: world.empty ? 0 : 3,
          kb: world.kb === "none" ? { property: null, pages: 0 } : world.kb === "other" ? { property: OTHER_FORM, pages: 412, insteadOf: named, lastSync: DAY } : { property: named || null, pages: 142 },
          ai: { ready: !world.noKeys, label: "gpt-5-mini", plan: false },
          coverage: world.covered && world.kb !== "none" ? { id: "cov-2", createdAt: LATER, property: world.kb === "other" ? OTHER_FORM : "sc-domain:example.com", kbPages: world.kb === "other" ? 412 : 142, rows: SEARCHES.map(coverageRow), counts: { covered: 1, weak: 1, none: 1 }, skipped: 2 } : null,
          // The AIs behind each searched query, as the route sends them: the same as the Queries rows.
          engines: world.covered ? Object.fromEntries(queries().filter((r) => COVERAGE[r.query]).map((r) => [r.key, r.engines])) : {},
          opportunities: world.analyzed ? { id: "an", createdAt: LATER, coverageId: "cov-1", model: "gpt-5-mini", calls: 3, queries: 2, skipped: 1, opportunities, ...(world.cutAnalysis ? { missing: { queries: 7, merged: false } } : {}) } : null,
          plan: world.covered ? { calls: 3, queries: 2, skipped: 1, tokens: 3900, maxOut: 3000 } : { calls: 0, queries: 0, skipped: 0, tokens: 0, maxOut: 3000 },
        };
      case "/keyword":
        if (c.params.q && c.params.q === world.broken) return { error: "failed", message: `Couldn't open ${c.params.q}.`, status: 500 };
        return { ...keywordView(named, c.params.q ?? "", c.params.run ?? ""), ...about };
      case "/keyword/coverage":
        return { kb: { property: "sc-domain:example.com", pages: 142 }, rows: SEARCHES.map(coverageRow), skipped: 1 };
      case "/history": {
        const rows = world.empty ? [] : historyRows().filter((r) => r.kind === "lookup" || c.params.checks === "1");
        return { ...about, backfill: backfill(), limits, lookups: 2, checks: 1, rows, total: rows.length, page: Number(c.params.page) || 1, pages: c.params.page ? 2 : 1 };
      }
      case "/grounding": {
        if (c.params.view === "detail") return { ...detail };
        if (c.params.view === "fixes") return { target: "example.com", property: "sc-domain:example.com", fixes: groundingRows.filter((r) => r.state === "retrieved"), total: 1, bestPages: {} };
        const rows = world.empty ? [] : groundingRows.filter((r) => !c.params.state || c.params.state === "fixable" || r.state === c.params.state);
        return { property: "sc-domain:example.com", scope: "example.com", target: "example.com", hasSet: true, checks: 8, answers: 1, chatgptPool: false, summary: ALL_PLATFORMS.slice(0, 4).map((platform) => ({ platform, cited: 1, retrieved: 1, notRetrieved: 0, unknown: 0, total: 2 })), totalAll: world.empty ? 0 : groundingRows.length, fixable: 4, kbPages: 142, rows, page: Number(c.params.page) || 1, pages: 2, total: rows.length };
      }
      case "/grounding/compare": {
        if (c.params.job) return { job: job(world.job, c.params.job) };
        const property = named || HOME;
        if (c.params.held === "1") return world.heldFails ? { error: "unsure", message: "It couldn't be read.", status: 503 } : { property, kept: heldReports(property) };
        if (!c.params.keyword) return { property: "sc-domain:example.com", target: "example.com", keywords: [{ keyword: "tents", impressions: null, compared: true }, { keyword: `${NAMED} review`, impressions: 90, compared: false }] };
        const { keyword } = c.params;
        if (keyword === world.broken) return { error: "failed", message: `Couldn't open ${keyword}.`, status: 500 };
        const none = keyword === "nothing cited";
        const cited = none ? [] : ["https://rival.example/tents", "https://slow.example/tents"].map((url, i) => ({ url, domain: new URL(url).hostname, platforms: ["chatgpt"], position: i + 1 }));
        return { property, target: siteOf(property), sidecar: true, ask: { ready: !world.noKeys, label: SIZE.model, plan: false, calls: 1, tokens: SIZE.report }, card: CARD, finish: world.cutReport && world.compared === "report" ? { missing: ["fixes", "dontCopy"], tokens: SIZE.rest } : null, last: none || world.compared === "no" ? null : comparison(property, keyword), plan: { keyword: c.params.keyword, key: c.params.keyword, cited, ours: { url: "https://example.com/guides/tents", from: "cited" }, fanOut: ["tents for wind"] } };
      }
    }
  }
  if (c.method === "POST") {
    const { action } = c.body;
    if (at === "" && action === "backfill") {
      world.copied = true;
      return { ok: true, backfill: { done: true, processed: 194, total: 194 } };
    }
    if (at === "" && action === "track") return { ok: true, added: 1, total: 7 };
    if (at === "/opportunities" && action === "coverage") return { ok: true };
    // Saving and discarding what's waiting. Both are free.
    const unknownWork = { error: "unknown_work", message: "This site has no such paid work waiting. Nothing was changed.", status: 404 };
    if (["save", "keep", "discard"].includes(String(action)) && at !== "") {
      if (action === "discard" && c.body.confirmed !== true) return { error: "not_confirmed", message: "Nothing was discarded.", status: 409 };
      const id = String(c.body.runId ?? c.body.id ?? c.body.work);
      const all: { id: string }[] = at === "/answer" ? heldLookups(named).map((h) => ({ id: h.runId })) : at === "/opportunities" ? heldAnalyses(named) : heldReports(named);
      if (!all.some((w) => w.id === id)) return unknownWork;
      if (action !== "discard" && world.saveFails) return at === "/answer" ? { ok: true, saved: [], left: ["gemini"], held: heldLookups(named) } : { error: "unsaved", message: "It could not be saved. It's kept.", status: 500 };
      settled.push(`${String(action)} ${id} for ${named}`);
      if (at === "/answer") {
        if (id === "run-before") world.lookup = "none";
        keptLookups.set(named, (keptLookups.get(named) ?? []).filter((h) => h.runId !== id));
        return { ok: true, ...(action === "save" ? { saved: ["gemini"], left: [] } : {}), held: heldLookups(named) };
      }
      if (at === "/opportunities") {
        world.analysis = "none";
        return { ok: true };
      }
      world.report = "none";
      return { kept: [] };
    }
    const joined = world.joins ? { joined: true } : {};
    // Anything from here on spends, or stops a reading. The tests read what was sent.
    if (at === "/opportunities" && action === "finish") {
      if (c.body.id !== heldAnalyses(named)[0]?.id) return unknownWork;
      if (world.refuses) return { error: "price_changed", message: "The number of calls changed. Nothing was spent.", status: 409 };
      world.analysis = "none";
      return { ok: true, ...joined };
    }
    if (at === "/opportunities" && action === "analyze") return world.refuses ? { error: "price_changed", message: "The number of calls changed. Nothing was spent.", status: 409 } : { ok: true, ...joined };
    if (at === "/answer" && action === undefined) {
      const engines = c.body.engines as FanoutEngine[];
      const keyword = String(c.body.keyword);
      if (world.refuses) return { error: "price_changed", message: "The price changed. Nothing was sent.", quote: quote(engines, 0.3), card: `${CARD}-new`, status: 409 };
      // The same lookup can't be bought while its answers are waiting.
      if (heldLookups(named).some((h) => h.keyword === keyword && h.state === "waiting" && String(h.engines) === String(engines))) return { error: "waiting", message: "This was already paid for, and what came back is still waiting. Nothing was sent.", status: 409 };
      bought.push(keyword.toLowerCase());
      const runId = `run-${bought.length + 1}`;
      const unsaved: FanoutEngine[] = world.unsaved ? ["gemini"] : [];
      if (unsaved.length) keep(named, keyword, engines, unsaved, runId);
      return { ok: true, runId, cost: 0.08, answers: engines.map((e) => answer(e, runId)), unsaved, failed: [], ...joined };
    }
    if (at === "/grounding/compare") {
      if (action === "read") return { job: job("reading", `j${(jobs += 1)}`) };
      if (action === "cancel") return { job: job(world.job === "done" ? "done" : "cancelled", String(c.body.job)) };
      const owner = owners.get(String(c.body.id));
      const property = named;
      if (action === "finish" && (!world.cutReport || owner?.property !== property)) return unknownWork;
      if (action === "finish") {
        const before = comparison(property, owner!.keyword);
        world.cutReport = false;
        return { comparison: { ...before, report: { ...before.report, missing: undefined, dontCopy: ["The rest"], createdAt: LATER }, updatedAt: "2026-12-01T09:05:00.000Z" }, joined: world.joins };
      }
      if (action === "report" && owner?.property !== property) return { error: "not_found", message: "That comparison is gone. Read the pages again.", status: 404 };
      if (action === "report" && world.reportFails) return { error: "ai_failed", message: "The AI model didn't answer. Nothing was saved.", status: 502 };
      const found = comparison(property, owner?.keyword ?? "tents");
      if (action === "report") return { comparison: { ...found, id: String(c.body.id), report: found.report ?? found.earlier?.report ?? { summary: "Written", why: [], lacks: [], fixes: [], dontCopy: [], model: "gpt-5-mini", createdAt: LATER } }, joined: world.joins };
    }
  }
  throw new Error("nobody has decided what this costs");
}

/** A reply that's ready but held back, until the test lets it go. They can be let go in any order. */
export interface Held {
  call: Call;
  letGo: () => void;
}
let holds: { wanted: (c: Call) => boolean; held: Held[] } | null = null;
/** Holds back the replies to these requests from now on. */
export function hold(wanted: (c: Call) => boolean): Held[] {
  holds = { wanted, held: [] };
  return holds.held;
}
/** Stops holding. Replies already held stay held. */
export const holdNothing = () => {
  holds = null;
};

/** Requests nobody has decided the cost of. */
export const unknown: string[] = [];

(globalThis as unknown as { fetch: unknown }).fetch = async (input: string, init: { method?: string; body?: string } = {}) => {
  const url = new URL(String(input), "http://localhost:7171");
  const call: Call = { method: init.method ?? "GET", path: url.pathname, params: Object.fromEntries(url.searchParams), body: typeof init.body === "string" ? JSON.parse(init.body) : {} };
  calls.push(call);
  if (world.offline && spends(call)) throw new TypeError("Failed to fetch");
  let json: unknown;
  try {
    if (url.origin !== "http://localhost:7171") throw new Error("a request to another site");
    json = reply(call);
  } catch (err) {
    unknown.push(`${call.method} ${url.pathname}${url.search} ${JSON.stringify(call.body)}: ${(err as Error).message}. Add it to server.ts, and to spends() if it can cost money.`);
    throw err;
  }
  if (world.answerLost && call.method === "POST" && !spends(call)) throw new TypeError("Failed to fetch");
  const status = (json as { status?: number }).status ?? 200;
  // Nothing waits for a held reply, so the page can be used while it's on its way.
  if (holds?.wanted(call)) {
    const { held } = holds;
    await new Promise<void>((letGo) => held.push({ call, letGo }));
  }
  // It answers a moment later, as a real one does, so a page can be caught in between.
  requested(1);
  await new Promise((done) => setImmediate(done));
  requested(-1);
  return { ok: status < 400, status, json: async () => structuredClone(json), text: async () => JSON.stringify(json) };
};
