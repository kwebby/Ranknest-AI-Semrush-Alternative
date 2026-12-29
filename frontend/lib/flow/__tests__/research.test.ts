// AI chat's research (lib/flow/research runResearch, depth "full") end to end against local stand-ins:
// the crawl4ai sidecar's search and /extract_many, "public" result pages, and DataForSEO answered at
// fetch. Twenty results read with crawl4ai (or without it, and said so); four AI engines only with a
// DataForSEO login and the user's yes; never the paid search fallback; the canvas's quick research
// unchanged. No AI key is configured, so the synthesis falls back to the pages' own headings.
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { articleHtml, deadPort, extracted, publicDns, recordFetch, sendHtml, sendJson, serve } from "./setup";

const { runResearch } = await import("../research");

let site: { port: number; hits: string[] };
const page = (i: number) => `http://site.example:${site.port}/p${i}`;

before(async () => {
  site = await serve((req, res) => {
    const m = (req.url ?? "").match(/^\/p(\d+)$/);
    if (m) return sendHtml(res, articleHtml(`Result page ${m[1]}`, [`Direct heading ${m[1]}`, "Shared direct heading"]));
    return sendHtml(res, "<html><title>Not found</title></html>", 404);
  });
  publicDns();
});

/** The sidecar: /search answers `hits` results; /extract_many renders all but `failing`. */
async function sidecar(hits: number, failing: number[] = []) {
  const searched: { query: string; max: number }[] = [];
  const many: string[][] = [];
  const single: string[] = [];
  const server = await serve((req, res, body) => {
    if (req.url === "/health") return sendJson(res, { ok: true });
    if (req.url === "/search") {
      const b = JSON.parse(body) as { query: string; max: number };
      searched.push(b);
      return sendJson(res, { query: b.query, results: Array.from({ length: Math.min(hits, b.max) }, (_, i) => ({ title: `Free result ${i + 1}`, url: page(i + 1), snippet: "s" })) });
    }
    if (req.url === "/extract_many") {
      const { urls } = JSON.parse(body) as { urls: string[] };
      many.push(urls);
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      urls.forEach((u, index) => {
        const n = Number(u.match(/p(\d+)$/)?.[1]);
        const item = failing.includes(n)
          ? { url: u, ok: false, statusCode: 0, markdown: "", renderer: "http", error: "net::ERR_TIMED_OUT" }
          : extracted(u, `Rendered ${n}`, { markdown: `# Rendered ${n}\n\n## Brewing ratio\n\n## Grind size\n\n${"Article words rendered by crawl4ai. ".repeat(40)}`, wordCount: 200 + n });
        res.write(JSON.stringify({ index, ...item }) + "\n");
      });
      return res.end();
    }
    if (req.url === "/extract") {
      const { url } = JSON.parse(body) as { url: string };
      single.push(url);
      return sendJson(res, extracted(url, "Rendered single"));
    }
    return sendJson(res, {}, 404);
  });
  process.env.CRAWL_SERVICE_URL = `http://127.0.0.1:${server.port}`;
  return { searched, many, single };
}

const progressOf = () => {
  const phases: string[] = [];
  return { phases, onProgress: (phase: string) => phases.push(phase) };
};

/** DataForSEO's model lists as they come: dearer families first for Claude and Perplexity. */
const MODEL_LISTS: Record<string, string[]> = {
  chat_gpt: ["gpt-4o-mini", "gpt-5"],
  gemini: ["gemini-2.0-flash"],
  claude: ["claude-opus-4-1", "claude-sonnet-4-0", "claude-3-5-haiku-latest"],
  perplexity: ["sonar-pro", "sonar"],
};

const dfsJson = (result: unknown[]) => new Response(JSON.stringify({ status_code: 20000, tasks: [{ status_code: 20000, result }] }), { status: 200 });

/**
 * A Google AI Mode result in DataForSEO's documented shape (lib/serp/__tests__/fixtures holds the docs'
 * sample): it cites result 3 of the SERP (under a different highlight), two pages the SERP doesn't
 * list (one of them twice) and a Google Shopping page.
 */
const aiModeResult = () => ({
  keyword: "pour over coffee",
  type: "ai_mode",
  check_url: "https://www.google.com/search?q=pour+over+coffee&udm=50",
  items: [
    {
      type: "ai_overview",
      markdown: `Use a [1:16 ratio](https://www.google.com/search?q=ratio) and a medium-fine grind.[[1]](${page(3)}#:~:text=ratio)`,
      references: [
        { type: "ai_overview_reference", source: "Site", domain: "site.example", url: `${page(3)}#:~:text=ratio`, title: "Result 3", text: "ratio" },
        { type: "ai_overview_reference", source: "Site", domain: "site.example", url: page(30), title: "Only AI Mode cites this", text: "grind" },
        { type: "ai_overview_reference", source: "Google", domain: "www.google.com", url: "https://www.google.com/search?ibp=oshop&q=kettle", title: "Kettle", text: "" },
        { type: "ai_overview_reference", source: "Site", domain: "site.example", url: page(31), title: "And this", text: "bloom" },
      ],
      items: [{ type: "ai_overview_element", markdown: "Use a 1:16 ratio.", references: [{ url: `${page(30)}#:~:text=again`, domain: "site.example" }] }],
    },
  ],
});

describe("runResearch, full depth", () => {
  it("no DataForSEO login: the free top 20, all read with crawl4ai, no AI engines, no paid fallback", async () => {
    const side = await sidecar(20, [20]);
    const rec = recordFetch();
    const { phases, onProgress } = progressOf();
    try {
      const d = await runResearch("pour over coffee", "full", onProgress);
      assert.deepEqual(side.searched, [{ query: "pour over coffee", max: 20 }]);
      assert.equal(d.sources.length, 20);
      assert.equal(d.depth, "full");
      assert.equal(d.serp, "web");
      assert.equal(d.reader, "crawl4ai");
      assert.deepEqual(side.many, [Array.from({ length: 20 }, (_, i) => page(i + 1))], "one /extract_many for all twenty");
      assert.equal(d.sources.filter((s) => s.renderer === "crawl4ai").length, 19);
      assert.equal(d.sources[19].renderer, "direct", "the page crawl4ai could not read was read directly");
      assert.deepEqual(d.sources[19].headings, ["Direct heading 20", "Shared direct heading"]);
      assert.deepEqual(d.aiTakes, []);
      assert.ok(d.commonHeadings.includes("Brewing ratio"), "no AI model: the pages' own headings");
      assert.ok(d.wordTarget > 0);
      assert.equal(phases[0], "Searching the web for the top 20 results");
      assert.ok(phases.includes("Reading 20 top pages with crawl4ai (7 of 20)"));
      assert.ok(phases.includes("Reading 20 top pages with crawl4ai (20 of 20)"));
      assert.ok(!phases.some((p) => /^Asking/.test(p)), "no engine asked, none claimed");
      assert.ok(!rec.seen.some((u) => u.includes("dataforseo")));
    } finally {
      rec.restore();
    }
  });

  it("a login but no yes for DataForSEO (paid: false): free results only, even when the free search finds one", async () => {
    process.env.DATAFORSEO_USERNAME = "test-user";
    process.env.DATAFORSEO_PASSWORD = "test-pass";
    await sidecar(1);
    const rec = recordFetch();
    try {
      const d = await runResearch("pour over coffee", "full", undefined, { paid: false });
      assert.equal(d.sources.length, 1);
      assert.deepEqual(d.aiTakes, []);
      assert.ok(!rec.seen.some((u) => u.includes("dataforseo")), "neither the SERP, the paid fallback nor an AI engine");
    } finally {
      rec.restore();
      delete process.env.DATAFORSEO_USERNAME;
      delete process.env.DATAFORSEO_PASSWORD;
    }
  });

  it("with DataForSEO: 1 Google search + 4 AI-engine answers + Google AI Mode; crawl4ai down, so read without it and said so", async () => {
    process.env.DATAFORSEO_USERNAME = "test-user";
    process.env.DATAFORSEO_PASSWORD = "test-pass";
    process.env.CRAWL_SERVICE_URL = `http://127.0.0.1:${await deadPort()}`;
    (globalThis as { __llmModelCache?: Map<string, unknown> }).__llmModelCache?.clear();
    const paid: string[] = [];
    const askedModel: Record<string, string> = {};
    const rec = recordFetch((url, init) => {
      if (url.endsWith("/serp/google/organic/live/advanced")) {
        paid.push("serp");
        return dfsJson([{ items: Array.from({ length: 24 }, (_, i) => ({ type: "organic", rank_absolute: i + 1, title: `Google result ${i + 1}`, url: page(i + 1), domain: "site.example", description: "d" })) }]);
      }
      const engine = url.match(/ai_optimization\/([a-z_]+)\/llm_responses\/(models|live)/);
      // DataForSEO's lists lead with dearer families (Opus, Sonnet; Sonar Pro): research asks the cheapest, as its card priced.
      if (engine?.[2] === "models") return dfsJson(MODEL_LISTS[engine[1]].map((model_name) => ({ model_name })));
      if (engine?.[2] === "live") {
        paid.push(engine[1]);
        askedModel[engine[1]] = JSON.parse(String(init?.body))[0].model_name;
        return dfsJson([{ model_name: askedModel[engine[1]], items: [{ type: "message", sections: [{ type: "text", text: `${engine[1]} says: cover the ratio.` }] }] }]);
      }
      if (url.endsWith("/serp/google/ai_mode/live/advanced")) {
        paid.push("ai_mode");
        return dfsJson([aiModeResult()]);
      }
      throw new TypeError(`unexpected DataForSEO call ${url}`);
    });
    const { phases, onProgress } = progressOf();
    try {
      const d = await runResearch("pour over coffee", "full", onProgress, { paid: true });
      assert.deepEqual(paid.sort(), ["ai_mode", "chat_gpt", "claude", "gemini", "perplexity", "serp"], "the six calls the card counts");
      assert.deepEqual(askedModel, { chat_gpt: "gpt-4o-mini", gemini: "gemini-2.0-flash", claude: "claude-3-5-haiku-latest", perplexity: "sonar" }, "Claude Haiku and Sonar, the families the card priced");
      // Google AI Mode: its answer as the last take (its link targets dropped, its sites named) ...
      const take = d.aiTakes.at(-1);
      assert.equal(take?.engine, "Google AI Mode");
      assert.equal(take?.summary, "Use a 1:16 ratio and a medium-fine grind.");
      assert.deepEqual(take?.cites, ["site.example", "google.com"]);
      // ... the SERP page it cites marked, the pages only it cites read too (deduped, Google's own shopping links skipped).
      assert.equal(d.sources[2].aiModePosition, 1);
      assert.equal(d.sources.filter((s) => s.aiModePosition).length, 1);
      assert.deepEqual(d.aiModeSources?.map((s) => [s.url, s.aiModePosition, s.rank, s.renderer]), [
        [page(30), 2, 0, "direct"],
        [page(31), 4, 0, "direct"],
      ]);
      assert.ok(d.aiModeSources?.every((s) => s.headings?.length), "read like the top results");
      assert.equal(d.serp, "dataforseo");
      assert.equal(d.sources.length, 20, "the top 20 organic results");
      assert.equal(d.reader, "direct");
      assert.ok(d.sources.every((s) => s.renderer === "direct"));
      assert.deepEqual(d.aiTakes.map((t) => t.engine), ["ChatGPT", "Gemini", "Claude", "Perplexity", "Google AI Mode"]);
      assert.equal(phases[0], "Searching Google for the top 20 results");
      assert.ok(phases.includes("crawl4ai isn't running — reading pages without it (22 of 22)"), "the 20 results and the 2 pages only AI Mode cites");
      assert.ok(phases.includes("Asking ChatGPT, Gemini, Claude and Perplexity what the piece should cover"));
    } finally {
      rec.restore();
      delete process.env.DATAFORSEO_USERNAME;
      delete process.env.DATAFORSEO_PASSWORD;
    }
  });

  it("nothing spends unasked: a login without paid: true is free; AI Mode at deep and full (not quick); a failed AI Mode call costs the research nothing else", async () => {
    process.env.DATAFORSEO_USERNAME = "test-user";
    process.env.DATAFORSEO_PASSWORD = "test-pass";
    (globalThis as { __llmModelCache?: Map<string, unknown> }).__llmModelCache?.clear();
    await sidecar(20);
    const asked: string[] = [];
    const rec = recordFetch((url) => {
      asked.push(url.replace("https://api.dataforseo.com/v3", ""));
      if (url.endsWith("/serp/google/organic/live/advanced")) return dfsJson([{ items: [1, 2, 3].map((i) => ({ type: "organic", rank_absolute: i, title: `R${i}`, url: page(i) })) }]);
      const lists = url.match(/ai_optimization\/([a-z_]+)\/llm_responses\/models/);
      if (lists) return dfsJson(MODEL_LISTS[lists[1]].map((model_name) => ({ model_name })));
      if (/llm_responses\/live/.test(url)) return dfsJson([{ model_name: "m", items: [{ type: "message", sections: [{ type: "text", text: "cover it" }] }] }]);
      if (url.endsWith("/serp/google/ai_mode/live/advanced")) return new Response("upstream down", { status: 500 });
      throw new TypeError(`unexpected DataForSEO call ${url}`);
    });
    try {
      // A login, but the caller did not say the user agreed (the canvas without its card's yes): free.
      for (const depth of ["quick", "deep", "full"] as const) {
        const unasked = await runResearch("pour over coffee", depth);
        assert.equal(unasked.serp, "web", `${depth}: free results`);
        assert.deepEqual(unasked.aiTakes, []);
      }
      assert.equal(asked.length, 0, "not one DataForSEO request without paid: true");

      const quick = await runResearch("pour over coffee", "quick", undefined, { paid: true });
      assert.ok(!asked.some((u) => u.includes("ai_mode")), "quick research never asks AI Mode");
      assert.equal(quick.aiModeSources, undefined);
      assert.equal(quick.aiTakes.length, 1);
      const deep = await runResearch("pour over coffee", "deep", undefined, { paid: true });
      assert.equal(asked.filter((u) => u.includes("ai_mode")).length, 1, "deep asks AI Mode (its card names it)");
      assert.deepEqual(deep.aiModeSources, []);
      const optedOut = await runResearch("pour over coffee", "full", undefined, { paid: true, aiMode: false });
      assert.equal(asked.filter((u) => u.includes("ai_mode")).length, 1);
      assert.equal(optedOut.aiTakes.length, 4);
      const failed = await runResearch("pour over coffee", "full", undefined, { paid: true });
      assert.equal(asked.filter((u) => u.includes("ai_mode")).length, 2, "asked once more at full depth");
      assert.deepEqual(failed.aiTakes.map((t) => t.engine), ["ChatGPT", "Gemini", "Claude", "Perplexity"], "no AI Mode take, the others kept");
      assert.deepEqual(failed.aiModeSources, []);
      assert.equal(failed.sources.length, 3);
    } finally {
      rec.restore();
      delete process.env.DATAFORSEO_USERNAME;
      delete process.env.DATAFORSEO_PASSWORD;
    }
  });

  it("the canvas's quick research is unchanged: five results, three read one at a time", async () => {
    const side = await sidecar(20);
    const d = await runResearch("pour over coffee", "quick");
    assert.equal(d.sources.length, 5);
    assert.deepEqual(side.many, [], "no /extract_many");
    assert.equal(side.single.length, 3);
    assert.equal(d.sources.filter((s) => s.wordCount).length, 3);
  });
});
