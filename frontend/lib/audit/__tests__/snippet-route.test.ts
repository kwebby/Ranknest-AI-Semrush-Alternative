// POST /api/audit/snippets/generate, driven through its real handler and lib/ai/provider.ts with a
// fake Claude plan (setPlanTestOverrides) and a scratch data folder. Nothing reaches a real AI
// source: the plan is a stub, and the one key-provider case answers from a stubbed fetch.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import { NextRequest } from "next/server";

const scratch = mkdtempSync(join(tmpdir(), "ranknest-snippet-route-"));
process.env.SEOFY_DATA_DIR = scratch;
delete process.env.SEOFY_CONFIG_PATH;
after(() => rmSync(scratch, { recursive: true, force: true }));

const { setPlanTestOverrides } = await import("../../ai/plans/index");
const { PLAN_CAPABILITIES, PlanError } = await import("../../ai/plans/types");
const route = await import("../../../app/api/audit/snippets/generate/route");
const { lintSnippet } = await import("../snippet-lint");
type PlanProvider = import("../../ai/plans/types").PlanProvider;
type PlanRequest = import("../../ai/plans/types").PlanRequest;

const ORIGIN = "http://127.0.0.1:7171";
const PATH = "/api/audit/snippets/generate";

function post(body: unknown, init: { headers?: Record<string, string>; signal?: AbortSignal } = {}): NextRequest {
  return new NextRequest(`${ORIGIN}${PATH}`, {
    method: "POST",
    headers: {
      host: "127.0.0.1:7171",
      "content-type": "application/json",
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      ...init.headers,
    },
    body: JSON.stringify(body),
    signal: init.signal,
  });
}

async function answer(res: Response): Promise<{ status: number; body: Record<string, unknown> }> {
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const GOOD = `// name: FAQ Count
// columns: Schema questions, Visible questions
// about: Questions in FAQPage schema and visible FAQ items; 0 means none.
let schema = 0;
for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
  try {
    const j = JSON.parse(s.textContent || '');
    const items = [].concat(j['@graph'] || j);
    for (const it of items) if (it && it['@type'] === 'FAQPage') schema += (it.mainEntity || []).length;
  } catch (e) {}
}
const visible = document.querySelectorAll('details > summary').length;
return seofy.data([schema, visible]);`;

const BAD = `// name: FAQ Count
// columns: Questions
// about: Counts questions.
const r = await fetch('/faq.json');
return seofy.data((await r.json()).length);`;

/** A Claude plan that answers from a script and records every request. */
function fakePlan(
  replies: (string | Error | ((req: PlanRequest) => Promise<string>))[],
  readiness: Awaited<ReturnType<PlanProvider["readiness"]>> = { ready: true },
): PlanProvider & { calls: PlanRequest[] } {
  const calls: PlanRequest[] = [];
  return {
    id: "claude",
    capabilities: PLAN_CAPABILITIES.claude,
    readiness: async () => readiness,
    models: async () => [{ id: "default", name: "Default", live: true, isDefault: true }],
    complete: async (req) => {
      calls.push(req);
      const next = replies.shift();
      if (next instanceof Error) throw next;
      if (typeof next === "function") return next(req);
      return next ?? "";
    },
    stream: async () => {
      throw new Error("not used");
    },
    calls,
  };
}

function usePlan(plan: PlanProvider) {
  process.env.AI_PROVIDER = "claude";
  process.env.AI_MODEL = "default";
  setPlanTestOverrides({ providers: { claude: plan } });
}

const realFetch = globalThis.fetch;

beforeEach(() => {
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.OPENAI_API_KEY;
});
afterEach(() => {
  setPlanTestOverrides(null);
  globalThis.fetch = realFetch;
  delete process.env.AI_PROVIDER;
  delete process.env.AI_MODEL;
});

describe("POST /api/audit/snippets/generate", () => {
  it("success: one call, the contract as the system turn, a checked snippet back", async () => {
    const plan = fakePlan([GOOD]);
    usePlan(plan);
    const { status, body } = await answer(await route.POST(post({ prompt: "Count FAQ questions", existingNames: ["Word count"] })));
    assert.equal(status, 200);
    assert.equal(plan.calls.length, 1);
    const [system, user] = plan.calls[0].messages;
    assert.equal(system.role, "system");
    assert.match(String(system.content), /seofy has exactly four members/);
    assert.equal(user.role, "user");
    assert.match(String(user.content), /Request: """Count FAQ questions"""/);
    assert.match(String(user.content), /already in use.*Word count/);
    assert.equal(plan.calls[0].maxTokens, 4000);
    assert.ok(plan.calls[0].signal, "the plan run can be cancelled");

    const snippet = body.snippet as { name: string; columns: string[]; about: string; code: string };
    assert.equal(snippet.name, "FAQ Count");
    assert.deepEqual(snippet.columns, ["Schema questions", "Visible questions"]);
    assert.ok(snippet.code.startsWith("// Questions in FAQPage schema"));
    assert.deepEqual(lintSnippet(snippet.code).errors, []);
    assert.equal(body.repaired, false);
    assert.equal(body.model, "claude:default");
    assert.deepEqual(body.warnings, []);
  });

  it("a failing answer gets exactly one repair, as a single user turn listing the problems", async () => {
    const plan = fakePlan([BAD, "```js\n" + GOOD + "\n```"]);
    usePlan(plan);
    const { status, body } = await answer(await route.POST(post({ prompt: "Count FAQ questions" })));
    assert.equal(status, 200);
    assert.equal(body.repaired, true);
    assert.equal(plan.calls.length, 2);
    const repair = plan.calls[1].messages;
    assert.equal(repair.length, 2, "system + ONE user turn");
    assert.equal(repair[1].role, "user");
    assert.match(String(repair[1].content), /Your previous answer:[\s\S]*fetch\('\/faq\.json'\)/);
    assert.match(String(repair[1].content), /It failed these checks:\n- It makes a network request/);
  });

  it("an empty reply (a model that spent its budget thinking) is repaired, not called 'no AI'", async () => {
    const plan = fakePlan(["", GOOD]);
    usePlan(plan);
    const { status, body } = await answer(await route.POST(post({ prompt: "Count FAQ questions" })));
    assert.equal(status, 200);
    assert.equal(body.repaired, true);
    assert.match(String(plan.calls[1].messages[1].content), /\(empty\)[\s\S]*The answer was empty\./);
  });

  it("unsupported: 422 with the model's reason, no repair", async () => {
    const plan = fakePlan(["// unsupported: Status codes aren't visible to JavaScript in the page."]);
    usePlan(plan);
    const { status, body } = await answer(await route.POST(post({ prompt: "HTTP status of every page" })));
    assert.equal(status, 422);
    assert.deepEqual(body, { error: "unsupported", message: "Status codes aren't visible to JavaScript in the page." });
    assert.equal(plan.calls.length, 1);
  });

  it("invalid_output: still failing after the repair, issues listed, code for reading only", async () => {
    const plan = fakePlan([BAD, BAD]);
    usePlan(plan);
    const { status, body } = await answer(await route.POST(post({ prompt: "Count FAQ questions" })));
    assert.equal(status, 422);
    assert.equal(body.error, "invalid_output");
    assert.ok(Array.isArray(body.issues) && body.issues.length >= 1 && body.issues.length <= 5);
    assert.match(String(body.code), /fetch/);
    assert.equal(plan.calls.length, 2, "one repair, never more");
  });

  it("plan blocked: the plan's own words and status, nothing sent", async () => {
    const plan = fakePlan([GOOD], {
      ready: false,
      code: "not-signed-in",
      message: "Claude Code isn't signed in. Open Terminal to sign in from Settings → API keys & models.",
    });
    usePlan(plan);
    const { status, body } = await answer(await route.POST(post({ prompt: "Count FAQ questions" })));
    assert.equal(status, 401);
    assert.equal(body.code, "not-signed-in");
    assert.equal(body.source, "claude");
    assert.match(String(body.message), /signed in/);
    assert.equal(plan.calls.length, 0);
  });

  it("plan limit mid-call: 429 with when it resets", async () => {
    const plan = fakePlan([new PlanError("claude", "plan-limit", "You've reached your plan's limit.", { resetsAt: "2026-10-06T18:00:00Z" })]);
    usePlan(plan);
    const { status, body } = await answer(await route.POST(post({ prompt: "Count FAQ questions" })));
    assert.equal(status, 429);
    assert.equal(body.code, "plan-limit");
    assert.equal(body.resetsAt, "2026-10-06T18:00:00Z");
  });

  it("no_ai: nothing set up gets the plan-aware sentence", async () => {
    process.env.AI_PROVIDER = "openrouter";
    process.env.AI_MODEL = "some/model";
    globalThis.fetch = (async () => {
      throw new Error("no request may be made without a key");
    }) as typeof fetch;
    const { status, body } = await answer(await route.POST(post({ prompt: "Count FAQ questions" })));
    assert.equal(status, 400);
    assert.equal(body.error, "no_ai");
    assert.match(String(body.message), /OpenRouter or OpenAI key, or use your ChatGPT or Claude plan/);
  });

  it("a key provider's refusal is said in plain words; its body is never echoed", async () => {
    process.env.AI_PROVIDER = "openrouter";
    process.env.AI_MODEL = "some/model";
    process.env.OPENROUTER_API_KEY = "test-key-not-real";
    globalThis.fetch = (async () => new Response("UPSTREAM-SECRET-BODY", { status: 401 })) as typeof fetch;
    const res = await route.POST(post({ prompt: "Count FAQ questions" }));
    const text = await res.text();
    assert.equal(res.status, 502);
    assert.ok(!text.includes("UPSTREAM-SECRET-BODY"));
    const body = JSON.parse(text) as Record<string, unknown>;
    assert.equal(body.error, "ai_failed");
    assert.match(String(body.message), /key was rejected/);
  });

  it("cancel reaches the plan run", async () => {
    const ctrl = new AbortController();
    const plan = fakePlan([
      (req) =>
        new Promise<string>((_, reject) => {
          req.signal?.addEventListener("abort", () => reject(req.signal?.reason), { once: true });
          setTimeout(() => ctrl.abort(), 5);
        }),
    ]);
    usePlan(plan);
    const { status, body } = await answer(await route.POST(post({ prompt: "Count FAQ questions" }, { signal: ctrl.signal })));
    assert.equal(status, 499);
    assert.equal(body.error, "canceled");
  });

  it("refuses a cross-site POST and bad input before any model call", async () => {
    const plan = fakePlan([GOOD]);
    usePlan(plan);
    const foreign = await route.POST(post({ prompt: "x x x" }, { headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site" } }));
    assert.equal(foreign.status, 403);
    const plain = await route.POST(post({ prompt: "x x x" }, { headers: { "content-type": "text/plain" } }));
    assert.equal(plain.status, 403);
    assert.equal((await answer(await route.POST(post({ prompt: " a " })))).body.error, "empty_prompt");
    assert.equal((await answer(await route.POST(post({ prompt: "x".repeat(601) })))).body.error, "prompt_too_long");
    assert.equal(plan.calls.length, 0);
  });
});
