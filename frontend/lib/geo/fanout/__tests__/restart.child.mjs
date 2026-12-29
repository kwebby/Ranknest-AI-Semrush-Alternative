// One run of the app for restart.test.ts, in a process of its own that can really be killed. It uses the
// data folder in SEOFY_DATA_DIR, and adds a line to the file in CALLS for each paid call, so a kill
// can't lose one. The steps to take are its arguments. Each prints one line of JSON.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { swapped } from "../../../gsc/__tests__/swap.mjs";

const frontend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
globalThis.fetch = async (url) => {
  throw new Error(`network is off in tests: ${String(url)}`);
};
const jiti = createJiti(import.meta.url, { alias: { "@": frontend }, moduleCache: true, fsCache: false, ...swapped(frontend) });
const load = (file) => jiti.import(path.join(frontend, file));
const say = (value) => fs.writeSync(1, `${JSON.stringify(value)}\n`);
const paidCall = (what) => fs.appendFileSync(process.env.CALLS, `${what}\n`);
const never = () => new Promise(() => setInterval(() => undefined, 1000));

const svc = await load("lib/geo/fanout/service.ts");
const analyze = await load("lib/geo/fanout/analyze.ts");
const store = await load("lib/geo/fanout/store.ts");
const grounding = await load("lib/geo/grounding/analysis.ts");

const SITE = "restart.example";
const PROPERTY = `sc-domain:${SITE}`;
const owner = { scope: SITE, property: PROPERTY, target: SITE };
const MARKET = { locationName: "United States", languageCode: "en" };
const AI = { ready: true, label: "OpenAI · gpt-4o-mini" };
const ideas = (title) => JSON.stringify({ opportunities: [{ title, type: "article", page: null, queries: [1], why: "w", priority: "high" }] });
/** "hang": the second part never answers. */
let hang = false;

svc.setFanoutTestDeps({
  dfsReady: async () => true,
  ai: async () => ({ ...AI, plan: false }),
  model: async () => "model-1",
  llm: async (provider) => {
    paidCall(`lookup ${provider}`);
    if (hang && provider !== "perplexity") await never();
    return { model: "model-1", answer: `An answer from ${provider}.`, sources: [], annotations: [], fanOut: ["restart tents"], cost: 0.02 };
  },
});
let batches = 0;
const complete = async () => {
  batches += 1;
  paidCall("analysis");
  if (hang && batches === 2) await never();
  return ideas(`Idea ${batches}`);
};
grounding.DEFAULT_DEPS.aiConfig = async () => ({ provider: "openai", model: "gpt-4o-mini", kind: "api" });
grounding.DEFAULT_DEPS.complete = async () => {
  paidCall("report");
  if (hang) await never();
  return JSON.stringify({ summary: "A summary.", why: [], lacks: [], fixes: [], dontCopy: [] });
};

const buyLookup = async (engines) => {
  const q = await svc.quoteFanout(engines, { market: MARKET });
  return svc.runFanout({ scope: SITE, property: PROPERTY, target: SITE, keyword: "tents", market: MARKET, engines, approvedHigh: q.high, approvedAi: false });
};
const buyAnalysis = () => analyze.runOpportunities({ scope: SITE, property: PROPERTY, site: SITE, approvedCalls: 3, ai: AI, complete });
/** What Compare's route calls. With its old code swapped in, that's writeReport. */
const oldRoute = !!process.env.SWAPS && JSON.parse(fs.readFileSync(process.env.SWAPS, "utf8")).some((swap) => swap.with && swap.file.endsWith("grounding/compare/route.ts"));
const buyReport = async () => (oldRoute ? grounding.writeReport({ scope: SITE, id: "cmp", site: SITE }) : (await load("lib/geo/fanout/report.ts")).buyReport(owner, { id: "cmp", finish: false }));
const result = async (run) => {
  try {
    const got = await run();
    return { ok: true, missing: got?.missing };
  } catch (err) {
    return { ok: false, code: err.code, work: err.work ?? err.detail?.work };
  }
};

const steps = {
  async setup() {
    const rows = Array.from({ length: 70 }, (_, i) => `restart topic ${i}`);
    await store.recordHits(SITE, rows.map((query, i) => ({ query, engine: "chatgpt", keyword: `kw ${i}`, brand: "absent" })), "s");
    await store.saveAnalysis(SITE, "coverage", { id: "cov", createdAt: new Date().toISOString(), property: PROPERTY, kbPages: 1, rows: rows.map((query) => ({ key: query, query, level: "none", url: null, heading: null, score: 0, matched: 0, terms: 3, passage: null })), counts: { covered: 0, weak: 0, none: 70 }, skipped: 0 });
    const page = (url, ours) => ({ url, ours, platforms: [], position: null, ok: true, error: null, renderer: "direct", title: "T", text: "Text.", facts: null });
    await grounding.saveComparison({ id: "cmp", scope: SITE, keyword: "tents", key: "tents", fanOut: [], pages: [page("https://restart.example/a", true), page("https://rival.example/a", false)], report: null, earlier: null, createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z" });
    return "ready";
  },
  // Starts all three, and stays alive with a paid call of each still waiting for its answer.
  async hang() {
    hang = true;
    void buyLookup(["perplexity", "claude"]).catch(() => undefined);
    void buyAnalysis().catch(() => undefined);
    void buyReport().catch(() => undefined);
    for (;;) {
      await new Promise((r) => setTimeout(r, 25));
      const calls = fs.readFileSync(process.env.CALLS, "utf8").trim().split("\n");
      if (calls.length >= 5) break;
    }
    await new Promise((r) => setTimeout(r, 300));
    return "waiting";
  },
  again: async () => ({ lookup: await result(() => buyLookup(["claude", "perplexity"])), analysis: await result(buyAnalysis), report: await result(buyReport) }),
  async held() {
    const { heldLookups } = await load("lib/geo/fanout/held.ts");
    const { heldReports } = await load("lib/geo/fanout/report.ts");
    return {
      lookups: heldLookups(owner).map((h) => ({ runId: h.runId, state: h.state, answers: h.answers.map((a) => a.text), cutOff: h.cutOff, onDisk: h.onDisk })),
      analyses: analyze.heldAnalyses(owner).map((h) => ({ id: h.id, state: h.state, made: h.made, calls: h.calls, cutOff: h.cutOff, found: h.opportunities.map((o) => o.title) })),
      reports: heldReports(owner).map((h) => ({ id: h.id, state: h.state })),
    };
  },
  async deal() {
    const { heldLookups, saveHeldLookup } = await load("lib/geo/fanout/held.ts");
    const { heldReports, discardHeldReport } = await load("lib/geo/fanout/report.ts");
    const { keywordView } = await load("lib/geo/fanout/runs.ts");
    const [lookup] = heldLookups(owner);
    const saved = await saveHeldLookup(owner, lookup.runId);
    const view = await keywordView(SITE, "tents", lookup.runId);
    const [analysis] = analyze.heldAnalyses(owner);
    const finished = await analyze.finishOpportunities(owner, analysis.id, { approvedCalls: 2, ai: AI, complete });
    await discardHeldReport(owner, heldReports(owner)[0].id);
    return { saved, run: view.run && { answers: view.run.answers.map((a) => a.engine), failed: view.run.failed }, finished: finished.opportunities.map((o) => o.title).sort() };
  },
};

for (const step of process.argv.slice(2)) say({ [step]: await steps[step]() });
const { pg } = await load("lib/db/pg.ts");
await (await pg())?.end();
process.exit(0);
