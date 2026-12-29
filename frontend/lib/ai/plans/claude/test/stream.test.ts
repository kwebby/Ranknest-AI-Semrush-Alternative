// The stream-json → chat-completions SSE translator, end to end: claudePlan.stream() runs the fake
// `claude` for real and the body is read the way app/api/ai/chat reads it (line-buffered `data:` JSON,
// stopping at [DONE]).
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { PlanError, isPlanError, type PlanRequest } from "../../types";
import type { ClaudeCore } from "../core";
import { createClaudePlanProvider } from "../provider";
import type { ClaudeChatRequest } from "../streamJson";
import { failure, fakeCore, leftovers, makeFakeMac, waitFor, type FakeMac } from "./testSupport";

let mac: FakeMac;
beforeEach(() => {
  mac = makeFakeMac();
});
afterEach(() => mac.cleanup());

type Chunk = {
  choices?: { index: number; delta?: { role?: string; content?: string; tool_calls?: unknown }; finish_reason?: string | null }[];
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number; cost?: number };
  error?: { code: string; message: string };
};

/** Reads an SSE body the way the chat route does; `raw` keeps every data line, [DONE] included. */
async function readAll(body: ReadableStream<Uint8Array>): Promise<{ chunks: Chunk[]; raw: string[] }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const chunks: Chunk[] = [];
  const raw: string[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      raw.push(payload);
      if (payload !== "[DONE]") chunks.push(JSON.parse(payload) as Chunk);
    }
  }
  return { chunks, raw };
}

const text = (chunks: Chunk[]) => chunks.map((c) => c.choices?.[0]?.delta?.content ?? "").join("");

function provider(env: Record<string, string> = {}) {
  const core = fakeCore(mac, { claudePath: "", claudeModel: "" }, { env: { ...mac.env, ...env } });
  return { core, plan: createClaudePlanProvider(() => core) };
}

const req = (over: Partial<PlanRequest> = {}): PlanRequest => ({
  model: "sonnet",
  messages: [
    { role: "system", content: "You are RanknestAI's assistant." },
    { role: "user", content: "Summarise my week" },
  ],
  maxTokens: 2048,
  ...over,
});

describe("claudePlan.stream", () => {
  it("streams the reply as chat-completions chunks: role first, text deltas, finish, usage without cost, [DONE]", async () => {
    const { plan } = provider();
    const body = await plan.stream(req());
    const { chunks, raw } = await readAll(body);
    assert.equal(text(chunks), "fake claude (sonnet): Summarise my week");
    const deltas = chunks.filter((c) => c.choices?.[0]?.delta?.content);
    assert.ok(deltas.length > 1, "more than one delta");
    assert.equal(deltas[0].choices?.[0].delta?.role, "assistant");
    assert.equal(deltas[1].choices?.[0].delta?.role, undefined);
    assert.ok(chunks.every((c) => !c.choices?.[0]?.delta?.tool_calls), "never a tool call");
    const finish = chunks.find((c) => c.choices?.[0]?.finish_reason);
    assert.equal(finish?.choices?.[0].finish_reason, "stop");
    const usage = chunks.find((c) => c.usage)?.usage;
    assert.ok(usage && usage.total_tokens === usage.prompt_tokens + usage.completion_tokens && usage.completion_tokens > 0);
    assert.equal(usage?.cost, undefined, "a plan call costs the app nothing");
    assert.equal(raw.at(-1), "[DONE]");
    assert.deepEqual(leftovers(mac.workRoot), []);
    const received = mac.log().find((e) => e.received)?.received as Record<string, unknown>;
    assert.equal(received.maxOutputTokens, "2048");
  });

  it('says "length" when the answer stopped at the output limit', async () => {
    const { plan } = provider({ RANKNEST_FAKE_CLAUDE_MODE: "max-tokens" });
    const { chunks } = await readAll(await plan.stream(req()));
    assert.equal(chunks.find((c) => c.choices?.[0]?.finish_reason)?.choices?.[0].finish_reason, "length");
  });

  it("throws a PlanError when the run fails before the first byte", async () => {
    const { plan, core } = provider({ RANKNEST_FAKE_CLAUDE_MODE: "signed-out" });
    const f = await failure(plan.stream(req()));
    assert.equal(f.code, "not-signed-in");
    assert.equal(core.status().state, "not-signed-in");
    const limit = provider({ RANKNEST_FAKE_CLAUDE_MODE: "rate-limit" });
    assert.equal((await failure(limit.plan.stream(req()))).code, "plan-limit");
  });

  it("ends the body with an error chunk and [DONE] when the run fails after the first byte", async () => {
    const stub = {
      async call(_model: string, r: ClaudeChatRequest) {
        r.onDelta?.("Half an ans");
        await new Promise((res) => setTimeout(res, 10));
        throw new PlanError("claude", "plan-limit", "You've reached your Claude plan's usage limit. Try again later.");
      },
    } as unknown as ClaudeCore;
    const plan = createClaudePlanProvider(() => stub);
    const { chunks, raw } = await readAll(await plan.stream(req()));
    assert.equal(text(chunks), "Half an ans");
    assert.deepEqual(chunks.at(-1), {
      error: { code: "plan-limit", message: "You've reached your Claude plan's usage limit. Try again later." },
    });
    assert.equal(raw.at(-1), "[DONE]");
  });

  it("an error that is not a PlanError reaches the body scrubbed", async () => {
    const stub = {
      async call(_model: string, r: ClaudeChatRequest) {
        r.onDelta?.("x");
        throw new Error("boom Bearer abc.def.ghi");
      },
    } as unknown as ClaudeCore;
    const { chunks } = await readAll(await createClaudePlanProvider(() => stub).stream(req()));
    assert.equal(chunks.at(-1)?.error?.code, "internal");
    assert.ok(!chunks.at(-1)?.error?.message.includes("abc.def"));
  });

  it("stops the run when the reader cancels the body", async () => {
    const { plan, core } = provider({ RANKNEST_FAKE_CLAUDE_MODE: "slow", RANKNEST_FAKE_CLAUDE_DELAY_MS: "300" });
    // 'slow' answers after 300 ms; cancel as soon as the first text is in.
    const body = await plan.stream(req());
    const reader = body.getReader();
    await reader.read();
    await reader.cancel("gone");
    await waitFor(() => assert.deepEqual(core.runningPids(), []));
    await waitFor(() => assert.deepEqual(leftovers(mac.workRoot), []));
  });

  it("cancelling a slow run before any text stops the child and rejects with the caller's reason", async () => {
    const { plan, core } = provider({ RANKNEST_FAKE_CLAUDE_MODE: "slow", RANKNEST_FAKE_CLAUDE_DELAY_MS: "20000" });
    const ac = new AbortController();
    const p = plan.stream(req({ signal: ac.signal }));
    // The fake's first log line comes after it set up its signal handling.
    await waitFor(() => assert.equal(mac.runs().length, 1));
    assert.equal(core.runningPids().length, 1);
    const reason = new DOMException("The operation was aborted.", "AbortError");
    ac.abort(reason);
    await assert.rejects(p, (err) => err === reason);
    await waitFor(() => assert.ok(mac.log().some((e) => e.signal === "SIGINT")));
    await waitFor(() => assert.deepEqual(leftovers(mac.workRoot), []));
    assert.equal(core.status().state, "installed", "a cancel teaches nothing about the sign-in");
  });

  it("complete() returns the text; both refuse tools", async () => {
    const { plan } = provider();
    assert.equal(await plan.complete(req({ model: "default" })), "fake claude (default): Summarise my week");
    const tools = [{ type: "function" as const, function: { name: "web_search", description: "", parameters: { type: "object" as const, properties: {} } } }];
    assert.ok(isPlanError(await plan.complete(req({ tools })).catch((e: unknown) => e)));
    assert.equal(mac.runs().length, 1);
  });
});
