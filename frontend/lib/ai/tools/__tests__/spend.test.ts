// Every step that costs credits asks first — the tool side of it (the run side is
// lib/ai/agent/__tests__/spend.test.ts): X research asks before each call and only
// when the call would spend; prompt_research names BOTH its DataForSEO lookups and its call to the
// user's AI model; the catalog marks every one as a paid call; and no page calls webSearch
// without deciding about its paid fallback. Same harness as the other tool tests: a REAL PGlite,
// every metered service stubbed, nothing reaches the network.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { assertWithinBudget, ctxFor, reporter, setToolServiceOverrides } from "./harness";
import { fakeProvider } from "../../../x/__tests__/fakeProvider";
import type { PromptResearchReport } from "../../../geo/types";

const { runTool } = await import("../registry");
const { TOOL_META } = await import("../catalog");

/* ───────────────────────────── X research ───────────────────────────── */

type Calls = { searched: unknown[]; read: unknown[] };

/** A stand-in for the X data provider (or none), and every call is counted. */
function stubX(on = true): Calls {
  const calls: Calls = { searched: [], read: [] };
  const provider = {
    ...fakeProvider,
    search: async (opts: unknown) => {
      calls.searched.push(opts);
      return {
        items: [{ id: "t1", source: "x", title: "Post", subtitle: "@someone", snippet: "Threads on AI SEO", stats: { likes: 12, retweets: 3, replies: 1 } }],
        nextCursor: null,
        hasNext: false,
      } as never;
    },
    getUserPosts: async (opts: unknown) => {
      calls.read.push(opts);
      return {
        posts: [{ text: "How I write threads", likeCount: 40, retweetCount: 5, replyCount: 2, viewCount: 900, isRetweet: false, authorFollowers: 1200 }],
        nextCursor: null,
        hasNext: false,
      } as never;
    },
  };
  setToolServiceOverrides({ xData: async () => (on ? provider : null) });
  return calls;
}

describe("X research asks before every call", () => {
  it("the catalog makes both X tools paid calls, and says they ask first", () => {
    for (const name of ["x_search", "x_account_posts"]) {
      assert.equal(TOOL_META[name].cost, "x", name);
      assert.match(TOOL_META[name].description, /asked first/, name);
    }
  });

  it("x_search: Approve reaches the provider once, with the query; Skip never does", async () => {
    const calls = stubX();
    const yes = reporter(true);
    const res = await runTool("x_search", { query: "ai seo", sort: "latest" }, ctxFor({ report: yes.report }));
    assert.deepEqual(yes.log.confirms, [{ title: "Search X for “ai seo”", detail: "Reads 10 posts through Test X data, for up to $0.003.", spend: "x" }]);
    assert.deepEqual(calls.searched, [{ query: "ai seo", type: "Latest", limit: 10 }]);
    assert.equal(res.summary.headline, "Searched X for “ai seo” — 1 posts");
    assertWithinBudget(res);

    const no = reporter(false);
    const skipped = await runTool("x_search", { query: "geo" }, ctxFor({ report: no.report }));
    assert.equal(no.log.confirms.length, 1);
    assert.equal(calls.searched.length, 1, "a Skip never reaches the provider");
    assert.equal(skipped.summary.headline, "Skipped: Search X for “geo” — the user did not approve it.");
    assert.match(skipped.summary.note ?? "", /X data credits/);
    assert.equal(skipped.raw, undefined);
  });

  it("x_account_posts: Approve reads the account once; Skip never does", async () => {
    const calls = stubX();
    const yes = reporter(true);
    const res = await runTool("x_account_posts", { handle: "@kelmio" }, ctxFor({ report: yes.report }));
    assert.deepEqual(yes.log.confirms, [
      { title: "Read @kelmio's recent X posts", detail: "Reads its latest 10 posts through Test X data, for up to $0.003.", spend: "x" },
    ]);
    assert.deepEqual(calls.read.map((c) => [(c as { handle: string }).handle, (c as { limit: number }).limit]), [["kelmio", 10]]);
    assert.equal(res.summary.headline, "@kelmio — 1 recent posts");

    const no = reporter(false);
    const skipped = await runTool("x_account_posts", { username: "someone" }, ctxFor({ report: no.report }));
    assert.equal(calls.read.length, 1);
    assert.match(skipped.summary.headline, /^Skipped: Read @someone's recent X posts/);
  });

  it("asks nothing when the call would spend nothing: no query or handle, or no X data provider", async () => {
    const calls = stubX();
    const r = reporter(true);
    assert.equal((await runTool("x_search", { query: "  " }, ctxFor({ report: r.report }))).summary.headline, "What should I search X for?");
    assert.equal((await runTool("x_account_posts", { handle: "@" }, ctxFor({ report: r.report }))).summary.headline, "Which X account should I read?");
    assert.equal(r.log.confirms.length, 0);

    stubX(false);
    for (const [name, args] of [["x_search", { query: "ai seo" }], ["x_account_posts", { handle: "kelmio" }]] as const) {
      const off = await runTool(name, args, ctxFor({ report: r.report }));
      assert.match(off.summary.headline, /^Live X data is optional, and off in this copy\./, name);
      assert.equal(off.summary.link, undefined, "no page turns it on");
    }
    assert.equal(r.log.confirms.length, 0);
    assert.equal(calls.searched.length + calls.read.length, 0);
  });

  it("where no card can be shown, nothing is searched and the model hears 'could not ask'", async () => {
    const calls = stubX();
    const legacy = reporter(false, { canAsk: false });
    const res = await runTool("x_search", { query: "ai seo" }, ctxFor({ report: legacy.report }));
    assert.equal(res.summary.headline, "Not run: Search X for “ai seo” — it uses X data credits and this chat cannot ask the user first.");
    assert.equal(calls.searched.length, 0);
    // No reporter at all (an older caller): the same, without even asking.
    const bare = await runTool("x_search", { query: "ai seo" }, ctxFor());
    assert.match(bare.summary.headline, /^Not run: .*cannot ask the user first\.$/);
    assert.equal(calls.searched.length, 0);
  });
});

/* ───────────────────────────── prompt_research ───────────────────────────── */

const report = (seed: string): PromptResearchReport =>
  ({
    seed,
    demo: false,
    categories: [{ name: "Basics", cards: [{ prompt: `what is ${seed}`, aiSearchVolume: 90, intent: "informational" }] }],
    totals: { prompts: 1, categories: 1, totalAiVolume: 90 },
  }) as never;

function stubResearch(opts: { dfs: boolean; ai: boolean }): string[] {
  const ran: string[] = [];
  setToolServiceOverrides({
    hasDataForSeoCredentials: async () => opts.dfs,
    aiConfigured: async () => opts.ai,
    promptResearch: async ({ seed }) => {
      ran.push(seed);
      return report(seed);
    },
  });
  return ran;
}

describe("prompt_research names both of its spends", () => {
  it("asks for the DataForSEO lookups AND the AI model, each on its own card, before anything runs", async () => {
    const ran = stubResearch({ dfs: true, ai: true });
    const { report: r, log } = reporter(true);
    const res = await runTool("prompt_research", { topic: "ai seo tools" }, ctxFor({ report: r }));
    assert.deepEqual(
      log.confirms.map((c) => [c.spend, c.title]),
      [
        ["dataforseo", "AI prompt research for “ai seo tools”"],
        ["ai", "Write the AI prompts about “ai seo tools”"],
      ],
    );
    assert.match(log.confirms[0].detail, /DataForSEO calls/);
    assert.match(log.confirms[1].detail, /One completion on your AI model/);
    assert.deepEqual(ran, ["ai seo tools"]);
    assert.match(res.summary.headline, /^ai seo tools: 1 prompts in 1 categories/);
    assert.match(TOOL_META.prompt_research.description, /asked first/);
  });

  it("a no to either ends it: nothing runs, and a no to DataForSEO never asks about the AI model", async () => {
    const ran = stubResearch({ dfs: true, ai: true });
    const noDfs = reporter((c) => c.spend !== "dataforseo");
    const first = await runTool("prompt_research", { topic: "geo" }, ctxFor({ report: noDfs.report }));
    assert.deepEqual(noDfs.log.confirms.map((c) => c.spend), ["dataforseo"]);
    assert.match(first.summary.headline, /^Skipped: AI prompt research for “geo”/);

    const noAi = reporter((c) => c.spend !== "ai");
    const second = await runTool("prompt_research", { topic: "geo" }, ctxFor({ report: noAi.report }));
    assert.deepEqual(noAi.log.confirms.map((c) => c.spend), ["dataforseo", "ai"]);
    assert.match(second.summary.headline, /^Skipped: Write the AI prompts about “geo”/);
    assert.match(second.summary.note ?? "", /the user's AI model/);
    assert.deepEqual(ran, [], "nothing was looked up or written");
  });

  it("asks only for what it would spend: no AI model → DataForSEO only; no DataForSEO login → sample data, no card", async () => {
    let ran = stubResearch({ dfs: true, ai: false });
    const a = reporter(true);
    await runTool("prompt_research", { topic: "geo" }, ctxFor({ report: a.report }));
    assert.deepEqual(a.log.confirms.map((c) => c.spend), ["dataforseo"]);
    assert.deepEqual(ran, ["geo"]);

    ran = stubResearch({ dfs: false, ai: true });
    const b = reporter(true);
    await runTool("prompt_research", { topic: "geo" }, ctxFor({ report: b.report }));
    assert.equal(b.log.confirms.length, 0);
    assert.deepEqual(ran, ["geo"]);

    // No topic: nothing to ask about.
    const c = reporter(true);
    assert.equal((await runTool("prompt_research", {}, ctxFor({ report: c.report }))).summary.headline, "What topic should I find AI prompts for?");
    assert.equal(c.log.confirms.length, 0);
  });
});

/* ───────────────────────────── webSearch's callers ───────────────────────────── */

describe("no page pays for web search's Google fallback unasked", () => {
  const frontend = fileURLToPath(new URL("../../../../", import.meta.url));

  function sources(dir: string): string[] {
    const out: string[] = [];
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === "__tests__" || name.startsWith(".")) continue;
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) out.push(...sources(full));
      else if (/\.(ts|tsx)$/.test(name)) out.push(full);
    }
    return out;
  }

  it("every webSearch(…) call in the app passes confirmPaid", () => {
    const calls: string[] = [];
    for (const file of [...sources(path.join(frontend, "app")), ...sources(path.join(frontend, "lib")), ...sources(path.join(frontend, "components"))]) {
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(/\bawait webSearch\(/g)) {
        // The call's own argument list: up to its closing parenthesis at depth 0.
        let depth = 0;
        let end = m.index! + m[0].length - 1;
        for (; end < text.length; end++) {
          if (text[end] === "(") depth++;
          else if (text[end] === ")" && --depth === 0) break;
        }
        const call = text.slice(m.index!, end + 1);
        calls.push(path.relative(frontend, file));
        assert.match(call, /confirmPaid/, `${path.relative(frontend, file)}: ${call.slice(0, 120)}`);
      }
    }
    // AI chat's web_search, Flow's writer, research and fact-check, X Master's composer.
    assert.deepEqual(
      [...new Set(calls)].sort(),
      ["app/api/flow/write/route.ts", "lib/ai/tools/registry.ts", "lib/flow/factcheck.ts", "lib/flow/research.ts", "lib/x/jobs/write.ts"],
    );
  });
});
