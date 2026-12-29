// The canvas's research asks before it spends (components/flow/ResearchAsk + POST /api/flow/job): the
// research and write jobs touch DataForSEO only with the user's yes (`paid: true`), the free path
// spends nothing, and GET /api/flow/research/cost says what a yes buys in the very words and prices AI
// chat's cards use (lib/flow/research researchSpend, prices from lib/dataforseo/prices). DataForSEO is
// answered at fetch; no AI key, so a write job stops at its writing step — after research, which is
// all this checks.
import assert from "node:assert/strict";
import { afterEach, before, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { articleHtml, publicDns, recordFetch, sendHtml, sendJson, serve } from "./setup";

const { startGenerateJob, startResearchJob, getFlowJob } = await import("../jobs");
const { researchSpend, RESEARCH_AI_MODE } = await import("../research");
const costRoute = await import("../../../app/api/flow/research/cost/route");
const get = async (depth: string) => (await costRoute.GET(new NextRequest(`http://127.0.0.1:7171/api/flow/research/cost?depth=${depth}`))).json();

let site: { port: number };
const page = (i: number) => `http://site.example:${site.port}/p${i}`;
const dfsJson = (result: unknown[], cost?: number) => new Response(JSON.stringify({ status_code: 20000, tasks: [{ status_code: 20000, ...(cost != null ? { cost } : {}), result }] }), { status: 200 });

before(async () => {
  site = await serve((req, res) => {
    const m = (req.url ?? "").match(/^\/p(\d+)$/);
    return m ? sendHtml(res, articleHtml(`Page ${m[1]}`, ["Ratio", "Grind"])) : sendHtml(res, "<html></html>", 404);
  });
  publicDns();
  // The sidecar: a free search with three results, and no crawl4ai reads (plain reads instead).
  const side = await serve((req, res, body) => {
    if (req.url === "/health") return sendJson(res, { ok: true });
    if (req.url === "/search") return sendJson(res, { query: JSON.parse(body).query, results: [1, 2, 3].map((i) => ({ title: `Free ${i}`, url: page(i), snippet: "s" })) });
    return sendJson(res, {}, 404);
  });
  process.env.CRAWL_SERVICE_URL = `http://127.0.0.1:${side.port}`;
});

afterEach(() => {
  delete process.env.DATAFORSEO_USERNAME;
  delete process.env.DATAFORSEO_PASSWORD;
});

const login = () => {
  process.env.DATAFORSEO_USERNAME = "test-user";
  process.env.DATAFORSEO_PASSWORD = "test-pass";
};

/** The models each engine lists; Claude's here only the dearest family unless a test adds Haiku. */
const MODELS: Record<string, string[]> = { chat_gpt: ["gpt-4o-mini"], gemini: ["gemini-2.0-flash"], claude: ["claude-sonnet-4-0", "claude-3-5-haiku-latest"], perplexity: ["sonar"] };

/** The model lists are cached 10 minutes in-process (shared with AI Responses): each test starts clean. */
const clearModelCache = () => (globalThis as { __llmModelCache?: Map<string, unknown> }).__llmModelCache?.clear();

/** Every DataForSEO path asked, answered with a small SERP, one engine answer and an AI Mode answer. */
function dataForSeo() {
  clearModelCache();
  const asked: string[] = [];
  const rec = recordFetch((url) => {
    const path = url.replace("https://api.dataforseo.com/v3", "");
    asked.push(path);
    if (path.endsWith("/organic/live/advanced")) return dfsJson([{ items: [1, 2, 3].map((i) => ({ type: "organic", rank_absolute: i, title: `R${i}`, url: page(i) })) }], 0.004);
    const list = path.match(/ai_optimization\/([a-z_]+)\/llm_responses\/models/);
    if (list) return dfsJson((MODELS[list[1]] ?? []).map((model_name) => ({ model_name })));
    if (/llm_responses\/live/.test(path)) return dfsJson([{ model_name: "m", money_spent: 0.011, items: [{ type: "message", sections: [{ type: "text", text: "cover it" }] }] }]);
    if (path.endsWith("/ai_mode/live/advanced")) return dfsJson([{ keyword: "k", items: [{ type: "ai_overview", markdown: "Google says.", references: [], items: [] }] }], 0.004);
    throw new TypeError(`unexpected DataForSEO call ${path}`);
  });
  return { asked, restore: rec.restore };
}

async function settled(jobId: string) {
  for (let i = 0; i < 400; i++) {
    const job = getFlowJob(jobId);
    if (job && job.status !== "running") return job;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("job did not finish");
}

describe("the canvas's research jobs spend only on the user's yes", () => {
  it("research: no `paid` → free web results, not one DataForSEO request; `paid: true` → the calls the card named", async () => {
    login();
    const dfs = dataForSeo();
    try {
      const free = await settled(startResearchJob("pour over coffee", "deep", "n1"));
      assert.equal(free.status, "done");
      assert.equal((free.result as { serp?: string }).serp, "web");
      assert.equal(dfs.asked.length, 0, "the job never spent without the yes");

      const paid = await settled(startResearchJob("pour over coffee", "deep", "n2", { paid: true }));
      assert.equal((paid.result as { serp?: string }).serp, "dataforseo");
      const spent = dfs.asked.filter((p) => !p.endsWith("/models"));
      assert.equal(spent.length, 5, `deep: 1 SERP + 3 engines + AI Mode, as researchSpend("deep") says: ${spent.join(", ")}`);
      assert.match(researchSpend("deep").calls, /^5 DataForSEO calls/);
      assert.ok(spent.some((p) => p.endsWith("/ai_mode/live/advanced")), "deep asks Google AI Mode now that its card names it");
      // After the run: what DataForSEO said it charged — SERP $0.004 + 3 answers × $0.011 + AI Mode $0.004.
      const digest = paid.result as { cost?: number; costCalls?: number; costUnreported?: number };
      assert.deepEqual([digest.cost, digest.costCalls, digest.costUnreported], [0.041, 5, 0]);
      const { researchCostLine } = await import("../research");
      assert.equal(researchCostLine(digest), "DataForSEO charged $0.041 for this research (5 paid calls).");
      assert.equal((free.result as { cost?: number }).cost, undefined, "free research: nothing charged, nothing said");
    } finally {
      dfs.restore();
    }
  });

  it("write (research inside): no `paidResearch` → free research; with it → paid research", async () => {
    login();
    const dfs = dataForSeo();
    try {
      await settled(startGenerateJob({ property: null, request: "Write a blog post about pour over coffee", depth: "quick" }, "n3"));
      assert.equal(dfs.asked.length, 0, "writing without the yes researched for free");
      await settled(startGenerateJob({ property: null, request: "Write a blog post about pour over coffee", depth: "quick", paidResearch: true }, "n4"));
      assert.deepEqual(dfs.asked.filter((p) => !p.endsWith("/models")).length, 2, "quick: 1 SERP + 1 engine, no AI Mode");
    } finally {
      dfs.restore();
    }
  });
});

describe("GET /api/flow/research/cost", () => {

  it("says whether there is anything to ask, and what a yes buys — each answer priced for the model research will ask", async () => {
    const none = await get("deep");
    assert.equal(none.dataforseo, false, "no login: the canvas asks nothing (free web results)");
    login();
    const dfs = dataForSeo();
    try {
      const deep = await get("deep");
      assert.equal(deep.dataforseo, true);
      assert.deepEqual([deep.depth, deep.results, deep.read], ["deep", 10, 10]);
      assert.deepEqual(deep.spend, researchSpend("deep", { chat_gpt: "gpt-4o-mini", gemini: "gemini-2.0-flash", claude: "claude-3-5-haiku-latest" }));
      // Claude's list leads with Sonnet: the card prices (and research asks) Haiku. Total = SERP + AI Mode + each range.
      assert.equal(deep.spend.calls, "5 DataForSEO calls — 1 Google search ($0.004), 3 AI-engine answers (ChatGPT (gpt-4o-mini) about $0.005–$0.05, Gemini (gemini-2.0-flash) about $0.03–$0.15, Claude (claude-3-5-haiku-latest) about $0.02–$0.10; estimates: the model's own tokens are billed through) and 1 Google AI Mode answer ($0.004) — about $0.063–$0.308 in all");
      assert.deepEqual([deep.spend.low, deep.spend.high, deep.spend.total], [0.063, 0.308, "about $0.063–$0.308"]);
      const quick = await get("quick");
      assert.equal(quick.spend.calls, "2 DataForSEO calls — 1 Google search ($0.004) and 1 AI-engine answer (ChatGPT (gpt-4o-mini) about $0.005–$0.05; estimates: the model's own tokens are billed through) — about $0.009–$0.054 in all");
      assert.equal((await get("full")).depth, "deep", "the canvas researches at quick or deep only");
      assert.deepEqual(RESEARCH_AI_MODE, { quick: false, deep: true, full: true });
    } finally {
      dfs.restore();
    }
  });
});

describe("the card prices the model the run asks", () => {
  it("Claude listing only Opus: the card says Claude Opus at $0.25–$1.00, and that is the model asked", async () => {
    login();
    const saved = MODELS.claude;
    MODELS.claude = ["claude-opus-4-1"];
    const dfs = dataForSeo();
    const asked: string[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/claude/llm_responses/live")) asked.push(JSON.parse(String(init?.body))[0].model_name);
      return real(input, init);
    }) as typeof fetch;
    try {
      const deep = await get("deep");
      assert.match(deep.spend.calls, /Claude \(claude-opus-4-1\) about \$0\.25–\$1\.00/);
      assert.equal(deep.spend.high, 1.208, "0.004 SERP + 0.004 AI Mode + 0.05 + 0.15 + 1.00");
      await settled(startResearchJob("pour over coffee", "deep", "n9", { paid: true }));
      assert.deepEqual(asked, ["claude-opus-4-1"]);
    } finally {
      globalThis.fetch = real;
      MODELS.claude = saved;
      dfs.restore();
    }
  });
});
