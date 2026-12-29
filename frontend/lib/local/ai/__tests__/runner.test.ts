// The AI check against a made-up DataForSEO (queue and Live) and an in-memory store: where each engine is
// asked from, task ids saved the moment they're posted (before any answer), collecting by id or by tag,
// Live answers a few at a time and each saved as it comes, the summary, an identical order joined, and
// after a restart: queued work collected for free, nothing sent again, Live work in flight marked as
// maybe charged.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { aiQuote, enginePayload } from "../engines";
import { answerOf, newRunData, resumeStale, startAi, work, type AiDeps, type AiOrder } from "../runner";
import type { AiRunData } from "../types";
import { BUSINESS, KNOWN, aiModeResult, chatGptResult, geminiResult, perplexityResult } from "./fixtures";

type Run = { id: string; businessId: string; kind: string; label: string; status: string; cost: number | null; data: AiRunData; note: string | null; summary: unknown; createdAt: string; finishedAt: string | null };

function memoryStore() {
  const runs = new Map<string, Run>();
  const writes: { id: string; data: AiRunData | null; status?: string }[] = [];
  let n = 0;
  const copy = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
  return {
    runs,
    writes,
    startRun: async <T,>(businessId: string, kind: string, label: string, data: T) => {
      const run: Run = { id: `run-${++n}`, businessId, kind, label, status: "running", cost: null, data: copy(data) as unknown as AiRunData, note: null, summary: null, createdAt: "", finishedAt: null };
      runs.set(run.id, run);
      writes.push({ id: run.id, data: copy(run.data) });
      return copy(run) as never;
    },
    updateRun: async (id: string, patch: Record<string, unknown>) => {
      const run = runs.get(id);
      if (!run) return null as never;
      if (patch.data !== undefined) run.data = copy(patch.data) as AiRunData;
      for (const k of ["cost", "note", "status", "summary"] as const) if (patch[k] !== undefined) (run as Record<string, unknown>)[k] = patch[k];
      writes.push({ id, data: patch.data ? copy(patch.data as AiRunData) : null, status: patch.status as string | undefined });
      return copy(run) as never;
    },
    getRun: async (id: string) => (runs.has(id) ? (copy(runs.get(id)) as never) : null),
    runningRuns: async (kind: string) => [...runs.values()].filter((r) => r.kind === kind && r.status === "running").map(copy) as never,
  };
}

/** DataForSEO's queue, made up: tasks are ready on the next tasks_ready, and answer with the fixtures. */
function fakeDfs(opts: { forgetIds?: boolean; postFails?: "lost" | "refused" } = {}) {
  const tasks = new Map<string, { path: string; payload: Record<string, unknown>; collected: boolean }>();
  const calls: string[] = [];
  const live: { path: string; payload: Record<string, unknown> }[] = [];
  let n = 0;
  let inFlight = 0;
  let most = 0;
  const base = (p: string) => p.replace(/\/(task_post|tasks_ready|task_get\/advanced\/.*|live\/advanced|live)$/, "");
  const resultFor = (path: string, payload: Record<string, unknown>) => {
    const k = decodeURIComponent(String(payload.keyword ?? payload.user_prompt ?? ""));
    if (path.includes("chat_gpt")) return chatGptResult(k);
    if (path.includes("gemini")) return geminiResult(k);
    if (path.includes("ai_mode")) return aiModeResult(k);
    return perplexityResult();
  };
  const transport = {
    post: async (path: string, payloads: Record<string, unknown>[]) => {
      calls.push(`post ${base(path)} ×${payloads.length}`);
      // A refusal sets nothing; a lost answer (a timeout) comes after DataForSEO already set the tasks.
      if (opts.postFails === "refused") throw new Error("dataforseo 402: Payment Required");
      const made = payloads.map((payload) => {
        const id = `t-${++n}`;
        tasks.set(id, { path: base(path), payload, collected: false });
        return { id, statusCode: 20100, statusMessage: "Task Created.", cost: 0.0012, tag: String(payload.tag), result: null };
      });
      if (opts.postFails === "lost") throw new Error("The operation was aborted due to timeout");
      return made;
    },
    ready: async (path: string) => {
      calls.push(`ready ${base(path)}`);
      return [...tasks].filter(([, t]) => t.path === base(path) && !t.collected).map(([id, t]) => ({ id, tag: String(t.payload.tag), datePosted: null }));
    },
    get: async (path: string) => {
      const id = decodeURIComponent(path.split("/").pop()!);
      calls.push(`get ${id}`);
      const t = tasks.get(id)!;
      t.collected = true;
      return { id, statusCode: 20000, statusMessage: "Ok.", cost: 0, tag: String(t.payload.tag), result: [resultFor(t.path, t.payload)] };
    },
  };
  const liveCall = async (path: string, payload: Record<string, unknown>) => {
    live.push({ path, payload });
    inFlight += 1;
    most = Math.max(most, inFlight);
    await new Promise((r) => setTimeout(r, 2));
    inFlight -= 1;
    return { statusCode: 20000, statusMessage: "Ok.", cost: path.includes("llm_responses") ? 0.0058 : 0.004, result: [resultFor(path, payload)] };
  };
  return { transport, liveCall, calls, live, tasks, most: () => most, forget: opts.forgetIds };
}

function deps(store: ReturnType<typeof memoryStore>, dfs: ReturnType<typeof fakeDfs>, over: Partial<AiDeps> = {}): AiDeps {
  return {
    store, transport: dfs.transport as never, live: dfs.liveCall as never, sleep: async () => undefined, now: () => Date.now(),
    pollMs: [0], staleMs: 60_000, giveUpMs: 3_600_000, concurrency: 4, known: async () => KNOWN, ...over,
  };
}

const where = { country: "United States", countryCode: "US", coordinate: "30.253100,-97.764300,12z", city: "Austin", language: "en" };
const order = (over: Partial<AiOrder> = {}): AiOrder => ({ business: BUSINESS, prompts: ["best dentist in austin", "who's a good emergency dentist near downtown austin"], engines: ["chatgpt", "ai_mode", "perplexity"], mode: "standard", where, models: { perplexity: "sonar" }, ...over });

describe("where each engine is asked from", () => {
  it("ChatGPT and Gemini per country, AI Mode from the business's point, Perplexity and Claude from its town", () => {
    const gpt = enginePayload("chatgpt", "best dentist in austin", where, { queued: true, tag: "x" });
    assert.deepEqual([gpt.location_name, gpt.force_web_search, gpt.priority, gpt.keyword], ["United States", true, 1, "best dentist in austin"]);
    const mode = enginePayload("ai_mode", "best dentist in austin", where, { queued: false, tag: "x" });
    assert.equal(mode.location_coordinate, "30.253100,-97.764300,12z");
    assert.equal("location_name" in mode, false);
    assert.equal("priority" in mode, false);
    const px = enginePayload("perplexity", "best dentist in austin", where, { queued: false, tag: "x", model: "sonar" });
    assert.deepEqual([px.user_prompt, px.model_name, px.web_search, px.web_search_country_iso_code, px.web_search_city], ["best dentist in austin", "sonar", true, "US", "Austin"]);
    assert.equal(enginePayload("gemini", "50% off + more", where, { queued: true, tag: "x" }).keyword, "50%25 off %2B more");
  });

  it("prices prompts × engines; Perplexity and Claude at the high end of their model's range, always Live", () => {
    const q = aiQuote(10, ["chatgpt", "gemini", "ai_mode"], "standard", {});
    assert.equal(q.price, 0.036);
    const live = aiQuote(10, ["chatgpt"], "live", {});
    assert.equal(live.price, 0.04);
    const px = aiQuote(10, ["perplexity"], "standard", { perplexity: "sonar" });
    assert.equal(px.price, 0.2);
    assert.match(px.lines[0], /estimate/);
  });
});

describe("a Standard check", () => {
  it("saves task ids as soon as they're posted, collects them, asks Perplexity Live, and finishes with a summary", async () => {
    const store = memoryStore();
    const dfs = fakeDfs();
    const { runId } = await startAi(order(), deps(store, dfs));
    assert.equal(runId, "run-1");
    await new Promise((r) => setTimeout(r, 50));
    const run = store.runs.get("run-1")!;
    // Written first, every task with its tag, before anything was sent.
    assert.ok(store.writes[0].data!.tasks.every((t) => t.tag.startsWith("la:") && !t.taskId));
    // The write after a POST has its task ids, before any answer.
    const posted = store.writes.find((w) => w.data?.tasks.some((t) => t.taskId))!;
    assert.ok(posted.data!.tasks.filter((t) => t.engine === "chatgpt").every((t) => t.status === "posted" && t.taskId));
    assert.ok(!posted.data!.tasks.some((t) => t.engine !== "perplexity" && t.status === "done"));
    assert.deepEqual(dfs.calls.filter((c) => c.startsWith("post")), ["post /ai_optimization/chat_gpt/llm_scraper ×2", "post /serp/google/ai_mode ×2"]);
    assert.equal(dfs.live.length, 2);
    assert.ok(dfs.live.every((l) => l.path === "/ai_optimization/perplexity/llm_responses/live"));
    assert.equal(run.status, "done");
    assert.ok(run.data.tasks.every((t) => t.status === "done"));
    assert.equal(run.cost, Math.round((4 * 0.0012 + 2 * 0.0058) * 1e6) / 1e6);
    // ChatGPT names you 2nd, AI Mode doesn't, Perplexity 1st: 4 of 6 answers, (2 + 1 + 2 + 1) / 4.
    assert.deepEqual(run.summary, { prompts: 2, answers: 6, mentioned: 4, share: 4 / 6, avgPosition: 1.5 });
  });

  it("joins an identical order instead of paying twice", async () => {
    const store = memoryStore();
    const dfs = fakeDfs();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = deps(store, dfs, { sleep: () => gate });
    const [a, b] = await Promise.all([startAi(order({ engines: ["chatgpt"] }), slow), startAi(order({ engines: ["chatgpt"] }), slow)]);
    assert.equal(a.runId, b.runId);
    assert.equal(b.joined, true);
    release();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(dfs.calls.filter((c) => c.startsWith("post")).length, 1);
  });
});

describe("a Live check", () => {
  it("asks at most four at a time and saves every answer as it comes", async () => {
    const store = memoryStore();
    const dfs = fakeDfs();
    const prompts = Array.from({ length: 6 }, (_, i) => `best dentist in austin ${i}`);
    await startAi(order({ prompts, engines: ["chatgpt", "gemini"], mode: "live" }), deps(store, dfs));
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(dfs.live.length, 12);
    assert.ok(dfs.most() <= 4 && dfs.most() > 1, String(dfs.most()));
    assert.equal(dfs.calls.length, 0, "nothing is queued");
    const done = store.writes.filter((w) => w.data).map((w) => w.data!.tasks.filter((t) => t.status === "done").length);
    assert.ok(done.includes(1) && done.includes(6) && done.includes(12), "saved one answer at a time");
    assert.equal(store.runs.get("run-1")!.status, "done");
  });
});

describe("after a restart", () => {
  it("collects what was posted for free, finds a task by its tag, and marks Live work in flight as maybe charged", async () => {
    const store = memoryStore();
    const dfs = fakeDfs();
    const data = newRunData(order(), "nonce");
    // Posted before the stop: one with its id saved, one whose POST answer was lost (tag only).
    const [p0, p1] = await dfs.transport.post("/ai_optimization/chat_gpt/llm_scraper/task_post", data.tasks.filter((t) => t.engine === "chatgpt").map((t) => ({ keyword: data.prompts[t.prompt], tag: t.tag })));
    for (const t of data.tasks) {
      if (t.key === "0:chatgpt") Object.assign(t, { status: "posted", taskId: p0.id, postedAt: new Date().toISOString(), cost: 0.0012 });
      if (t.key === "1:chatgpt") Object.assign(t, { status: "posting", postedAt: new Date().toISOString() });
      if (t.engine === "ai_mode") Object.assign(t, { status: "failed", error: "refused" });
    }
    void p1;
    await store.startRun("biz-1", "ai", "x", data);
    dfs.calls.length = 0;
    await resumeStale(async () => BUSINESS as never, deps(store, dfs));
    await new Promise((r) => setTimeout(r, 50));
    const run = store.runs.get("run-1")!;
    assert.equal(dfs.calls.filter((c) => c.startsWith("post")).length, 0, "nothing is sent again");
    assert.equal(dfs.live.length, 0);
    assert.equal(run.data.tasks.find((t) => t.key === "0:chatgpt")!.status, "done");
    const adopted = run.data.tasks.find((t) => t.key === "1:chatgpt")!;
    assert.equal(adopted.status, "done");
    assert.equal(adopted.taskId, p1.id);
    const px = run.data.tasks.filter((t) => t.engine === "perplexity");
    assert.ok(px.every((t) => t.status === "interrupted" && /may have been charged/.test(t.error ?? "")));
    assert.equal(run.status, "done");
    assert.match(String(run.note), /may have been charged/);
  });

  it("says nothing was charged for a task the app never sent", async () => {
    const store = memoryStore();
    const dfs = fakeDfs();
    const data = newRunData(order({ engines: ["gemini"], prompts: ["best dentist in austin"] }), "nonce2");
    const run = (await store.startRun("biz-1", "ai", "x", data)) as unknown as Run;
    await work(run as never, BUSINESS as never, deps(store, dfs), { resume: true });
    const t = store.runs.get(run.id)!.data.tasks[0];
    assert.equal(t.status, "failed");
    assert.match(t.error!, /never sent|before this was sent/i);
    assert.match(t.error!, /Nothing was charged/);
    assert.equal(store.runs.get(run.id)!.status, "failed");
  });

  it("waits for a sent task under its tag, and gives it up only after the waiting limit, as maybe charged", async () => {
    const store = memoryStore();
    const dfs = fakeDfs();
    const data = newRunData(order({ engines: ["gemini"], prompts: ["best dentist in austin"] }), "nonce3");
    let now = Date.parse("2026-12-05T10:00:00Z");
    Object.assign(data.tasks[0], { postedAt: new Date(now - 60_000).toISOString() });
    const run = (await store.startRun("biz-1", "ai", "x", data)) as unknown as Run;
    let rounds = 0;
    const d = deps(store, dfs, {
      now: () => now,
      giveUpMs: 10 * 60_000,
      // Each round, 4 minutes go by: open at 3 and 7 minutes, given up past 10.
      sleep: async () => {
        rounds += 1;
        now += 4 * 60_000;
      },
    });
    await work(run as never, BUSINESS as never, d, { resume: true });
    const t = store.runs.get(run.id)!.data.tasks[0];
    assert.ok(rounds >= 3, String(rounds));
    assert.equal(t.status, "lost");
    assert.match(t.error!, /may have been posted, and charged/);
  });

  it("finishes a run the app stopped after its last answer: done, with its summary", async () => {
    const store = memoryStore();
    const dfs = fakeDfs();
    const data = newRunData(order({ engines: ["chatgpt"], prompts: ["best dentist in austin"] }), "nonce4");
    const raw = await dfs.transport.post("/ai_optimization/chat_gpt/llm_scraper/task_post", [{ keyword: "best dentist in austin", tag: data.tasks[0].tag }]);
    const env = await dfs.transport.get(`/ai_optimization/chat_gpt/llm_scraper/task_get/advanced/${raw[0].id}`);
    Object.assign(data.tasks[0], { status: "done", taskId: raw[0].id, cost: 0.0012, answer: answerOf("chatgpt", env.statusCode, env.result) });
    await store.startRun("biz-1", "ai", "x", data);
    dfs.calls.length = 0;
    await resumeStale(async () => BUSINESS as never, deps(store, dfs));
    await new Promise((r) => setTimeout(r, 30));
    const run = store.runs.get("run-1")!;
    assert.equal(run.status, "done");
    assert.deepEqual(run.summary, { prompts: 1, answers: 1, mentioned: 1, share: 1, avgPosition: 2 });
    assert.deepEqual(dfs.calls, []);
  });
});

describe("a POST whose answer doesn't come back", () => {
  it("keeps the tasks open under their tags and collects them: they may have been set and charged", async () => {
    const store = memoryStore();
    const dfs = fakeDfs({ postFails: "lost" });
    await startAi(order({ engines: ["chatgpt"] }), deps(store, dfs));
    await new Promise((r) => setTimeout(r, 50));
    const run = store.runs.get("run-1")!;
    assert.ok(run.data.tasks.every((t) => t.status === "done" && t.taskId), JSON.stringify(run.data.tasks.map((t) => [t.status, t.error])));
    assert.ok(!run.data.tasks.some((t) => /Nothing (should have been|was) charged/.test(t.error ?? "")));
    assert.equal(run.status, "done");
  });

  it("says nothing was charged only when DataForSEO clearly refused the call", async () => {
    const store = memoryStore();
    const dfs = fakeDfs({ postFails: "refused" });
    await startAi(order({ engines: ["chatgpt"] }), deps(store, dfs));
    await new Promise((r) => setTimeout(r, 30));
    const run = store.runs.get("run-1")!;
    assert.ok(run.data.tasks.every((t) => t.status === "failed" && /Nothing was charged/.test(t.error ?? "")));
    assert.equal(run.status, "failed");
  });
});

describe("a second order", () => {
  it("is refused while this business has an AI check running (after a restart `once` doesn't know it): nothing is bought", async () => {
    const store = memoryStore();
    const dfs = fakeDfs();
    await store.startRun("biz-1", "ai", "earlier check", newRunData(order(), "old"));
    const r = await startAi(order({ prompts: ["another prompt here"] }), deps(store, dfs));
    assert.deepEqual(r, { runId: null, joined: false, busy: "run-1" });
    assert.equal(store.runs.size, 1);
    assert.deepEqual(dfs.calls, []);
    assert.equal(dfs.live.length, 0);
  });
});
