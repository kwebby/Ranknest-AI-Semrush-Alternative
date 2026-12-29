// Which Brand Voice reaches the AI. These four prompts used to take the only ready brand, or the first
// property's, so one client's voice went into paid work about another. Each now uses the exact property
// it's given, or none, and a saved result written in one's voice never answers for another.
//
// Every check reads the text that was really sent to the (stubbed) AI. A_WWW is another property of
// A's website: they share a Brain, but each has its own Brand Voice. FIRST is the account's first
// property, which the old code fell back to.
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { ctxFor, db, reporter, setToolServiceOverrides } from "../../ai/tools/__tests__/harness";
import { reads } from "./fakes/crawl";
import type { LlmsJobInput } from "@/lib/llms/types";
import type { ToolContext } from "@/lib/ai/tools/types";

const { runTool } = await import("@/lib/ai/tools/registry");
const { brandMeta, brandUsed, canReuse } = await import("../used");
const { getHistoryEntry, listHistory, saveHistory } = await import("@/lib/history/store");
const { pruneToolHistory } = await import("@/lib/history/store");
const { PROPERTY_LIST_CACHE_KEY } = await import("@/lib/gsc/store");
const { getLlmsJob } = await import("@/lib/llms/jobs");
const { llmsBrandSite } = await import("@/lib/llms/site");
const { getLlmsRecord, saveLlmsDoc } = await import("@/lib/llms/store");
const { runDueLlmsSchedules } = await import("@/lib/llms/scheduler");
const serpRoute = await import("../../../app/api/serp/analyze/route");
const keywordsRoute = await import("../../../app/api/keywords/research/route");
const promptsRoute = await import("../../../app/api/geo/prompt-research/route");
const llmsRoute = await import("../../../app/api/llms/generate/route");
const llmsSavedRoute = await import("../../../app/api/llms/saved/route");

const A = "sc-domain:client-a.example";
const A_WWW = "https://www.client-a.example/";
const B = "sc-domain:client-b.example";
const FIRST = "sc-domain:first.example";
const PLAIN = "sc-domain:no-brand.example";
const STRANGER = "sc-domain:stranger.example";
/** What only that property's Brand Voice says. */
const VOICE: Record<string, string> = {
  [A]: "Gruff lighthouse keeper, storms and rope",
  [A_WWW]: "Velvet opera critic, arias and champagne",
  [B]: "Cheerful robot baker, sourdough and circuits",
  [FIRST]: "Sleepy desert cartographer, dunes and ink",
};

/* ───────────────────────────── the stubbed services ───────────────────────────── */

/** What was sent to the AI, one string per call. */
let prompts: string[] = [];
/** Paid DataForSEO calls. */
let dfs: string[] = [];
const AI_ANSWER = JSON.stringify({
  intent: "compare",
  summary: "A summary.",
  intro: "An intro.",
  facts: ["fact"],
  relatedKeywords: ["related"],
  topicIdeas: ["idea"],
  social: [{ platform: "X", ideas: ["post"] }],
});
const realFetch = globalThis.fetch;
const realError = console.error;
const env = { ...process.env };

before(async () => {
  Object.assign(process.env, { OPENAI_API_KEY: "test-openai-key", AI_PROVIDER: "openai", AI_MODEL: "gpt-4o-mini", DATAFORSEO_USERNAME: "test", DATAFORSEO_PASSWORD: "test" });
  console.error = () => {};
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === "https://api.openai.com/v1/chat/completions") {
      const text = (JSON.parse(String(init?.body)) as { messages: { content: string }[] }).messages.map((m) => m.content).join("\n");
      prompts.push(text);
      const content = /JSON array of strings/.test(text) ? '["hiking boots for women","best boots"]' : /array of objects/.test(text) ? '[{"category":"How-tos","prompt":"how to lace boots"}]' : AI_ANSWER;
      return Response.json({ choices: [{ message: { content } }] });
    }
    if (url.startsWith("https://api.dataforseo.com/")) {
      dfs.push(url);
      return Response.json({ status_code: 20000, tasks: [{ status_code: 20000, result: [{ items: [] }] }] });
    }
    throw new TypeError(`the test refuses ${url}`);
  }) as typeof fetch;
  for (const [property, summary] of Object.entries(VOICE)) {
    await db.query("INSERT INTO brand_brains (property, name, status, voice) VALUES ($1, $2, 'ready', $3::jsonb)", [
      property,
      `Brand of ${property}`,
      JSON.stringify({ summary, tone: [], casing: "", sentenceShape: "", person: "", emoji: "", do: [], dont: [], headlines: [] }),
    ]);
  }
});
after(() => {
  globalThis.fetch = realFetch;
  console.error = realError;
  for (const key of ["OPENAI_API_KEY", "AI_PROVIDER", "AI_MODEL", "DATAFORSEO_USERNAME", "DATAFORSEO_PASSWORD"]) {
    if (env[key] === undefined) delete process.env[key];
    else process.env[key] = env[key];
  }
  setToolServiceOverrides(null);
  (globalThis as unknown as Record<string, unknown>)[PROPERTY_LIST_CACHE_KEY] = null;
});

const account = (value: unknown) => {
  (globalThis as unknown as Record<string, unknown>)[PROPERTY_LIST_CACHE_KEY] = value;
};
const CONNECTED = { at: Date.now() + 3_600_000, result: { properties: [FIRST, A, A_WWW, B, PLAIN].map((siteUrl) => ({ siteUrl, displayName: siteUrl })), connected: true } };

const REPORT = (keyword: string) => ({
  engine: "google",
  keyword,
  locationName: "United States",
  languageCode: "en",
  generatedAt: new Date().toISOString(),
  features: ["organic"],
  rows: [{ rank: 1, type: "organic", domain: "example.com", title: "Boots", url: "https://example.com/", description: "All about boots.", extra: {} }],
  demo: false,
});

let n = 0;
/** A query nothing else here has used, so only its own saved runs can answer it. */
const fresh = (what: string) => `${what} ${++n}`;

beforeEach(() => {
  prompts = [];
  dfs = [];
  reads.count = 0;
  account(CONNECTED);
  setToolServiceOverrides({
    listRunHistory: listHistory,
    saveRunHistory: saveHistory,
    getRunHistory: getHistoryEntry,
    pruneRunHistory: pruneToolHistory,
    listLocations: async () => ({ countries: [{ name: "United States", code: "2840" }], languages: [{ name: "English", code: "en" }] }),
    analyzeSerp: async ({ keyword }: { keyword: string }) => {
      dfs.push("serp");
      return REPORT(keyword);
    },
  } as never);
});

/** Whose Brand Voices were in what the AI was sent since the last look. */
function sent(): string[] {
  const all = prompts.join("\n");
  const found = Object.keys(VOICE).filter((site) => all.includes(VOICE[site]));
  // Every call in one run has the same one.
  for (const site of found) assert.ok(prompts.every((p) => p.includes(VOICE[site])), "every call had it, so two were never mixed");
  prompts = [];
  return found;
}

const post = (body: unknown) =>
  new NextRequest("http://127.0.0.1:7171/api/x", {
    method: "POST",
    headers: { host: "127.0.0.1:7171", "content-type": "application/json", origin: "http://127.0.0.1:7171", "sec-fetch-site": "same-origin" },
    body: JSON.stringify(body),
  });
async function until(jobId: string) {
  for (let i = 0; i < 2000; i++) {
    const job = getLlmsJob(jobId);
    if (job && job.status !== "running") return job;
    await new Promise((r) => setImmediate(r));
  }
  return assert.fail("the llms.txt job never finished");
}

/* ───────────────────────────── the routes ───────────────────────────── */

interface Route {
  name: string;
  /** Sends what the page sends, for this property. */
  call: (property: unknown, query: string) => Promise<Response>;
  /** Its History row. */
  row: (query: string) => Promise<{ scope?: string | null; meta?: Record<string, unknown> | null } | undefined>;
}
const rowOf = (tool: Parameters<typeof listHistory>[0]) => async (query: string) => (await listHistory(tool, 200)).find((r) => r.query.startsWith(query));
const ROUTES: Route[] = [
  { name: "POST /api/serp/analyze", call: (property, q) => serpRoute.POST(post({ report: REPORT(q), property })), row: rowOf("serp") },
  {
    name: "POST /api/keywords/research",
    // As the page does: the price first, then the lookup with its approval.
    call: async (property, q) => {
      const asked = await keywordsRoute.POST(post({ seed: q, source: "ai", property, quote: true }));
      const { quote } = (await asked.clone().json()) as { quote?: { card?: string } };
      return quote ? keywordsRoute.POST(post({ seed: q, source: "ai", property, card: quote.card })) : asked;
    },
    row: rowOf("keyword"),
  },
  { name: "POST /api/geo/prompt-research", call: (property, q) => promptsRoute.POST(post({ seed: q, property })), row: rowOf("promptresearch") },
];

for (const route of ROUTES) {
  describe(route.name, () => {
    for (const [what, property] of [["A", A], ["A's other property, which shares its Brain", A_WWW], ["B", B]] as const) {
      it(`sends only its own brand: ${route.name}, for ${what}`, async () => {
        const q = fresh("route");
        assert.equal((await route.call(property, q)).status, 200);
        assert.deepEqual(sent(), [property]);
        const row = await route.row(q);
        assert.equal(row?.scope, property === B ? "client-b.example" : "client-a.example", "and it's filed in that property's Brain");
        assert.equal(brandUsed(row?.meta), property);
      });
    }

    for (const [what, property] of [["no property", undefined], ["a blank property", " "], ["a property with no brand", PLAIN]] as const) {
      it(`sends no brand: ${route.name}, for ${what}`, async () => {
        const q = fresh("route");
        assert.equal((await route.call(property, q)).status, 200);
        assert.ok(prompts.length, "the AI was asked");
        assert.deepEqual(sent(), []);
        assert.equal(brandUsed((await route.row(q))?.meta), property === PLAIN ? PLAIN : null);
      });
    }

    for (const bad of [STRANGER, "SC-DOMAIN:CLIENT-A.EXAMPLE", 7, [A]]) {
      it(`spends nothing: ${route.name}, for ${JSON.stringify(bad)}`, async () => {
        const q = fresh("route");
        const res = await route.call(bad, q);
        assert.deepEqual([res.status, ((await res.json()) as { error: string }).error], [404, "unknown_property"]);
        assert.deepEqual([prompts, dfs, await route.row(q)], [[], [], undefined]);
      });
    }

    it(`spends nothing: ${route.name}, when the sites can't be checked`, async () => {
      account({
        at: Date.now() + 3_600_000,
        get result() {
          throw new Error("offline");
        },
      });
      const res = await route.call(A, fresh("route"));
      assert.deepEqual([res.status, ((await res.json()) as { error: string }).error], [503, "sites_unavailable"]);
      assert.deepEqual([prompts, dfs], [[], []]);
    });

    it(`never mixes: ${route.name}, for A, B and no property at once`, async () => {
      const q = fresh("together");
      const answers = await Promise.all([route.call(A, `${q} a`), route.call(B, `${q} b`), route.call(undefined, `${q} none`)]);
      assert.deepEqual(answers.map((r) => r.status), [200, 200, 200]);
      for (const [end, own] of [["a", A], ["b", B], ["none", null]] as const) {
        const mine = prompts.filter((p) => p.includes(`${q} ${end}`));
        assert.ok(mine.length);
        for (const text of mine) assert.deepEqual(Object.keys(VOICE).filter((s) => text.includes(VOICE[s])), own ? [own] : []);
      }
    });
  });
}

/* ───────────────────────────── AI chat's tools, and what they save ───────────────────────────── */

const CHAT: Record<string, Partial<ToolContext>> = {
  A: { siteUrl: A, property: "client-b.example", scope: "client-a.example" },
  A_WWW: { siteUrl: A_WWW, property: "client-a.example", scope: "client-a.example" },
  B: { siteUrl: B, property: "client-b.example", scope: "client-b.example" },
  // A General chat, with a selected property's name as its label.
  none: { siteUrl: null, property: "client-a.example", scope: "" },
  /** No site, but in A's Brain. */
  noneInA: { siteUrl: null, property: null, scope: "client-a.example" },
};
const SITE: Record<string, string | null> = { A, A_WWW, B, none: null, noneInA: null };

interface Tool {
  name: string;
  args: (q: string) => Record<string, unknown>;
  tool: "serp" | "keyword" | "promptresearch";
  /** Paid DataForSEO calls when only the AI part has to be done again. */
  dfsAgain: boolean;
}
const TOOLS: Tool[] = [
  { name: "serp_analyze_ai", args: (q) => ({ keyword: q }), tool: "serp", dfsAgain: false },
  { name: "keyword_research", args: (q) => ({ seed: q, source: "ai" }), tool: "keyword", dfsAgain: true },
  { name: "prompt_research", args: (q) => ({ topic: q }), tool: "promptresearch", dfsAgain: true },
];

async function ask(tool: Tool, chat: keyof typeof CHAT, q: string) {
  const { report, log } = reporter(true);
  dfs = [];
  const res = await runTool(tool.name, tool.args(q), ctxFor({ ...CHAT[chat], report }));
  return { res, asked: log.confirms.length, free: / · saved on /.test(res.summary.headline) && !log.confirms.length };
}

for (const tool of TOOLS) {
  describe(`AI chat's ${tool.name}`, () => {
    for (const chat of ["A", "A_WWW", "B", "none"] as const) {
      it(`sends only the chat's own brand: ${tool.name}, ${chat}`, async () => {
        const { asked } = await ask(tool, chat, fresh("tool"));
        assert.ok(asked, "it asked before it spent");
        assert.ok(prompts.length);
        assert.deepEqual(sent(), SITE[chat] ? [SITE[chat]] : []);
      });
    }

    it(`reuses: ${tool.name}, its own saved result, free`, async () => {
      const q = fresh("own");
      await ask(tool, "A", q);
      prompts = [];
      const again = await ask(tool, "A", q);
      assert.ok(again.free);
      assert.deepEqual([prompts, dfs], [[], []]);
    });

    for (const [first, second] of [["A", "A_WWW"], ["A_WWW", "A"], ["A", "noneInA"]] as const) {
      it(`never reuses: ${tool.name}, a saved ${first} result for ${second}, in the same Brain`, async () => {
        const q = fresh("cached");
        await ask(tool, first, q);
        assert.deepEqual(sent(), [SITE[first]]);
        const { free, asked } = await ask(tool, second, q);
        assert.ok(!free && asked, "it asks to pay again");
        assert.deepEqual(sent(), SITE[second] ? [SITE[second]] : []);
        assert.equal(dfs.length > 0, tool.dfsAgain, "a results page has no brand in it, so it's still free");
        prompts = [];
        assert.ok((await ask(tool, first, q)).free || tool.tool === "serp", "the first one's is still there for it");
      });
    }

    it(`never reuses: ${tool.name}, a saved A result for B`, async () => {
      const q = fresh("cached");
      await ask(tool, "A", q);
      prompts = [];
      assert.ok(!(await ask(tool, "B", q)).free);
      assert.deepEqual(sent(), [B]);
    });

    it(`reuses: ${tool.name}, a result with no brand in it, for any property in its Brain`, async () => {
      const q = fresh("plain");
      await ask(tool, "noneInA", q);
      assert.deepEqual(sent(), []);
      for (const chat of ["A", "A_WWW"] as const) assert.ok((await ask(tool, chat, q)).free, chat);
      assert.deepEqual(prompts, []);
    });

    it(`never reuses: ${tool.name}, an older result that doesn't say whose brand it has`, async () => {
      const q = fresh("older");
      await ask(tool, "A", q);
      await db.query("UPDATE history SET meta = meta - 'brandSite' WHERE tool = $1 AND query LIKE $2", [tool.tool, `${q}%`]);
      prompts = [];
      assert.ok(!(await ask(tool, "A", q)).free);
      assert.deepEqual(sent(), [A]);
    });

    it(`reuses: ${tool.name}, what its page saved, only for the same property`, async () => {
      const route = ROUTES.find((r) => r.name.includes({ serp: "serp", keyword: "keywords", promptresearch: "prompt-research" }[tool.tool]))!;
      const q = fresh("page");
      assert.equal((await route.call(A, q)).status, 200);
      prompts = [];
      assert.ok((await ask(tool, "A", q)).free);
      assert.deepEqual(prompts, []);
      assert.ok(!(await ask(tool, "A_WWW", q)).free);
      assert.deepEqual(sent(), [A_WWW]);
    });
  });
}

describe("what the AI doesn't write", () => {
  it("reuses: a Google keyword report for any property in its Brain, as it did", async () => {
    const google: Tool = { name: "keyword_research", args: (q) => ({ seed: q, source: "google" }), tool: "keyword", dfsAgain: true };
    const q = fresh("google");
    await ask(google, "A", q);
    assert.ok((await ask(google, "A_WWW", q)).free);
    assert.deepEqual(prompts, []);
    assert.equal(brandUsed((await rowOf("keyword")(q))?.meta), undefined, "it records no brand");
  });
});

describe("whose brand a saved result has", () => {
  it("reads back what was saved, and nothing else", () => {
    assert.deepEqual([A, null].map((s) => brandUsed(brandMeta(s))), [A, null]);
    for (const meta of [undefined, null, {}, { brandSite: "" }, { brandSite: 7 }, { brandSite: undefined }, { via: "ai-chat" }]) assert.equal(brandUsed(meta as never), undefined);
    assert.deepEqual([canReuse(A, A), canReuse(A, A_WWW), canReuse(A, null), canReuse(null, A), canReuse(null, null), canReuse(undefined, A), canReuse(undefined, null)], [true, false, false, true, true, false, false]);
  });
});

/* ───────────────────────────── llms.txt ───────────────────────────── */

describe("llms.txt", () => {
  const start = async (body: Record<string, unknown>) => {
    const res = await llmsRoute.POST(post({ source: "crawl", ...body }));
    const json = (await res.json()) as { jobId?: string; error?: string };
    return json.jobId ? { job: await until(json.jobId) } : { status: res.status, error: json.error };
  };

  for (const [what, siteUrl, domain] of [["A", A, "client-a.example"], ["A's other property", A_WWW, "client-a.example"], ["B", B, "client-b.example"]] as const) {
    it(`sends only its own brand: llms.txt, for ${what}`, async () => {
      const { job } = await start({ siteUrl, domain });
      assert.equal(job?.status, "done");
      assert.deepEqual(sent(), [siteUrl]);
      assert.equal((await getLlmsRecord(job!.savedId!))?.input?.brandSite, siteUrl);
    });
  }
  it("sends no brand: llms.txt, with no property", async () => {
    const { job } = await start({ domain: "client-a.example" });
    assert.equal(job?.status, "done");
    assert.ok(prompts.length);
    assert.deepEqual(sent(), []);
  });
  for (const [what, body, error] of [
    ["an unknown property", { siteUrl: STRANGER, domain: "stranger.example" }, "unknown_property"],
    ["a property that isn't the domain's", { siteUrl: A, domain: "client-b.example" }, "site_mismatch"],
  ] as const) {
    it(`spends nothing: llms.txt, for ${what}`, async () => {
      assert.equal((await start(body)).error, error);
      assert.deepEqual([prompts, reads.count], [[], 0]);
    });
  }

  it("only uses a brand that's the file's own site's", () => {
    const input = { domain: "client-a.example", siteUrl: null as string | null };
    assert.equal(llmsBrandSite({ ...input, brandSite: A }), A);
    assert.equal(llmsBrandSite({ ...input, brandSite: A_WWW }), A_WWW);
    assert.equal(llmsBrandSite({ ...input, brandSite: B }), null);
    assert.equal(llmsBrandSite({ ...input, siteUrl: A, brandSite: null }), null, "none was chosen");
    assert.equal(llmsBrandSite({ ...input, siteUrl: A }), A, "a file saved before this keeps its site's");
    assert.equal(llmsBrandSite({ ...input, siteUrl: FIRST }), null, "but not one the old code fell back to");
    assert.equal(llmsBrandSite({ ...input, domain: "blog.client-a.example", siteUrl: A }), null);
  });

  const saved = (over: Partial<LlmsJobInput>, scope = "client-a.example", daily = false) => {
    const domain = over.domain ?? "client-a.example";
    const doc = { domain, siteName: domain, summary: "", intro: "", pages: [], source: "crawl", totalUrls: 1, fetched: 1 };
    const input: LlmsJobInput = { source: "crawl", domain, siteUrl: null, maxPages: 5, useAi: true, ...over };
    return saveLlmsDoc(doc as never, input, daily ? { daily: true, lastRunAt: "2020-01-01T00:00:00.000Z" } : undefined, { scope });
  };
  const sync = async (id: string) => {
    const res = await llmsSavedRoute.POST(post({ id, action: "sync" }));
    return { status: res.status, json: (await res.json()) as { error?: string; message?: string } };
  };

  it("sends only its own brand: llms.txt's Sync, the saved one", async () => {
    for (const site of [A, A_WWW]) {
      assert.equal((await sync(await saved({ siteUrl: site, brandSite: site }))).status, 200);
      assert.deepEqual(sent(), [site]);
    }
  });
  it("sends no brand: llms.txt's Sync, for an older file with another site's property", async () => {
    assert.equal((await sync(await saved({ siteUrl: FIRST }))).status, 200);
    assert.ok(prompts.length);
    assert.deepEqual(sent(), []);
  });
  it("spends nothing: llms.txt's Sync, when its property isn't the account's any more or can't be checked", async () => {
    const id = await saved({ siteUrl: A, brandSite: A });
    account({ ...CONNECTED, result: { ...CONNECTED.result, properties: [{ siteUrl: B }] } });
    const gone = await sync(id);
    assert.deepEqual([gone.status, gone.json.error], [404, "unknown_property"]);
    assert.match(gone.json.message!, /\w+ \w+/);
    account({ ...CONNECTED, result: { properties: [], connected: true, unchecked: true } });
    assert.equal((await sync(id)).status, 503);
    assert.deepEqual([prompts, reads.count], [[], 0]);
  });
  it("sends no brand: llms.txt's daily refresh, which never uses the AI", async () => {
    await db.query("DELETE FROM history WHERE tool = 'llms'");
    await saved({ siteUrl: A, brandSite: A }, "client-a.example", true);
    assert.deepEqual(await runDueLlmsSchedules(), { ran: ["client-a.example"], failed: [] });
    assert.deepEqual([prompts, reads.count], [[], 1]);
  });

  const chatRun = async (name: string, args: Record<string, unknown>, chat: keyof typeof CHAT) => {
    const { report } = reporter(true);
    return runTool(name, args, ctxFor({ ...CHAT[chat], property: "client-a.example", report }));
  };
  for (const [what, chat, args, brand] of [
    ["its own site", "A", {}, [A]],
    ["its own site, by the other property", "A_WWW", {}, [A_WWW]],
    ["another site", "A", { domain: "client-b.example" }, []],
  ] as const) {
    it(`sends only the chat's own brand: llms_txt_generate, ${what}`, async () => {
      await chatRun("llms_txt_generate", { source: "crawl", max_pages: 5, ...args }, chat);
      assert.ok(prompts.length);
      assert.deepEqual(sent(), brand);
    });
  }
  for (const [what, chat, over, brand] of [
    ["a file for its own property", "A", { siteUrl: A }, [A]],
    ["a file with no property", "A", { siteUrl: null }, [A]],
    ["a file saved with the other property", "A", { siteUrl: A_WWW, brandSite: A_WWW }, []],
    ["a file for another site", "A", { domain: "docs.client-a.example" }, []],
    ["in a chat with no site", "noneInA", { siteUrl: A, brandSite: A }, []],
  ] as const) {
    it(`sends only the chat's own brand: llms_refresh, ${what}`, async () => {
      await db.query("DELETE FROM history WHERE tool = 'llms'");
      const id = await saved(over);
      await chatRun("llms_refresh", { id }, chat);
      assert.ok(prompts.length);
      assert.deepEqual(sent(), brand);
    });
  }
});
