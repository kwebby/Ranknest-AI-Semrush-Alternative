// The ChatGPT plan's call pieces: the Responses body built
// from RanknestAI's chat messages, the SSE reader (events split across chunks, thinking kept out of the
// answer), the plain-words errors, and the model list mapping. NEW: function tools and the tool history
// mapped to the Responses shapes. The whole call against the mock backend is mockOpenAi.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isPlanError } from "../../types";
import { buildResponsesBody, freshQuirks, type CodexRequest } from "../codexClient";
import { errorFields, errorFromFields, errorFromHttp } from "../errors";
import { mapCodexModels, toPlanModels } from "../models";
import { readResponsesStream } from "../sse";

const base = { format: "none" as const, includeReasoning: true, quirks: freshQuirks() };

describe("the Responses body", () => {
  it("joins system text into instructions, maps turns, and sends only what Codex accepts", () => {
    const body = buildResponsesBody(
      "gpt-6-sol",
      {
        messages: [
          { role: "system", content: "One." },
          { role: "system", content: [{ type: "text", text: "Two.", cache_control: { type: "ephemeral" } }] },
          { role: "user", content: "Hi" },
          { role: "assistant", content: "Hello" },
          { role: "user", content: "Again" },
        ],
        reasoning: { effort: "minimal" },
      },
      base,
    );
    assert.deepEqual(body, {
      model: "gpt-6-sol",
      instructions: "One.\n\nTwo.",
      input: [
        { type: "message", role: "user", content: [{ type: "input_text", text: "Hi" }] },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "Hello" }] },
        { type: "message", role: "user", content: [{ type: "input_text", text: "Again" }] },
      ],
      tools: [],
      tool_choice: "auto",
      parallel_tool_calls: false,
      store: false,
      stream: true,
      include: [],
      reasoning: { effort: "low" },
    });
  });

  it("uses the format rung asked for, and a developer item once instructions were refused", () => {
    const req: CodexRequest = {
      messages: [
        { role: "system", content: "Rules" },
        { role: "user", content: "Go" },
      ],
      jsonSchema: { name: "director plan!", schema: { type: "object" }, strict: false },
    };
    assert.deepEqual(buildResponsesBody("m", req, { ...base, format: "json_schema" }).text, {
      format: { type: "json_schema", name: "director_plan_", schema: { type: "object" }, strict: false },
    });
    assert.deepEqual(buildResponsesBody("m", req, { ...base, format: "json_object" }).text, { format: { type: "json_object" } });
    const dev = buildResponsesBody("m", req, {
      ...base,
      quirks: { instructionsAsDeveloper: true, noMaxOutputTokens: true, noParallelToolCalls: false },
    });
    assert.equal(dev.instructions, undefined);
    assert.deepEqual((dev.input as unknown[])[0], { type: "message", role: "developer", content: [{ type: "input_text", text: "Rules" }] });
  });

  it("refuses a web image and a file part with plain words", () => {
    for (const part of [
      { type: "image_url", image_url: { url: "https://example.com/a.png" } },
      { type: "file", file: { filename: "a.pdf", file_data: "data:application/pdf;base64,AA" } },
    ]) {
      let err: unknown;
      try {
        buildResponsesBody("m", { messages: [{ role: "user", content: [part] }] }, base);
      } catch (e) {
        err = e;
      }
      assert.equal(isPlanError(err) && err.code, "unsupported-input");
    }
  });

  it("sends data: images before the text, with detail", () => {
    const body = buildResponsesBody(
      "m",
      {
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "What is this?" },
              { type: "image_url", image_url: { url: "data:image/png;base64,AAAA", detail: "low" } },
            ],
          },
        ],
      },
      base,
    );
    assert.deepEqual(body.input, [
      {
        type: "message",
        role: "user",
        content: [
          { type: "input_image", image_url: "data:image/png;base64,AAAA", detail: "low" },
          { type: "input_text", text: "What is this?" },
        ],
      },
    ]);
  });

  it("flattens function tools, maps tool_choice, and replays the tool history by call_id", () => {
    const tools = [
      {
        type: "function" as const,
        function: {
          name: "gsc_metrics",
          description: "Search Console totals",
          parameters: { type: "object" as const, properties: { days: { type: "number" as const } }, required: ["days"] },
        },
      },
      { type: "function" as const, function: { name: "fetch_url", description: "Fetch a page", parameters: { type: "object" as const, properties: {} } } },
    ];
    const req: CodexRequest = {
      messages: [
        { role: "system", content: "You are an SEO agent." },
        { role: "user", content: "How did we do?" },
        {
          role: "assistant",
          content: "Let me check.",
          tool_calls: [
            { id: "call_a", type: "function", function: { name: "gsc_metrics", arguments: '{"days":28}' } },
            { id: "call_b", type: "function", function: { name: "fetch_url", arguments: "" } },
          ],
        },
        { role: "tool", tool_call_id: "call_a", content: '{"headline":"1,234 clicks"}' },
        { role: "tool", tool_call_id: "call_b", content: '{"headline":"ok"}' },
        { role: "assistant", content: null, tool_calls: [{ id: "call_c", type: "function", function: { name: "fetch_url", arguments: "{}" } }] },
        { role: "tool", tool_call_id: "call_c", content: "{}" },
      ],
      tools,
      toolChoice: { type: "function", function: { name: "gsc_metrics" } },
    };
    const body = buildResponsesBody("gpt-6-sol", req, base);
    assert.deepEqual(body.tools, [
      {
        type: "function",
        name: "gsc_metrics",
        description: "Search Console totals",
        parameters: { type: "object", properties: { days: { type: "number" } }, required: ["days"] },
        strict: false,
      },
      { type: "function", name: "fetch_url", description: "Fetch a page", parameters: { type: "object", properties: {} }, strict: false },
    ]);
    assert.deepEqual(body.tool_choice, { type: "function", name: "gsc_metrics" });
    assert.equal(body.parallel_tool_calls, true);
    assert.equal(body.instructions, "You are an SEO agent.");
    assert.deepEqual(body.input, [
      { type: "message", role: "user", content: [{ type: "input_text", text: "How did we do?" }] },
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "Let me check." }] },
      { type: "function_call", call_id: "call_a", name: "gsc_metrics", arguments: '{"days":28}' },
      { type: "function_call", call_id: "call_b", name: "fetch_url", arguments: "{}" },
      { type: "function_call_output", call_id: "call_a", output: '{"headline":"1,234 clicks"}' },
      { type: "function_call_output", call_id: "call_b", output: '{"headline":"ok"}' },
      { type: "function_call", call_id: "call_c", name: "fetch_url", arguments: "{}" },
      { type: "function_call_output", call_id: "call_c", output: "{}" },
    ]);
    for (const item of body.input as Record<string, unknown>[]) assert.ok(!("id" in item), "no item ids with store:false");
    assert.equal(buildResponsesBody("m", { ...req, toolChoice: "none" }, base).tool_choice, "none");
    assert.equal(buildResponsesBody("m", { ...req, toolChoice: undefined }, base).tool_choice, "auto");
    const noParallel = buildResponsesBody("m", req, { ...base, quirks: { ...freshQuirks(), noParallelToolCalls: true } });
    assert.equal(noParallel.parallel_tool_calls, false);
  });
});

function streamOf(text: string, cut = 7): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += cut) controller.enqueue(bytes.slice(i, i + cut));
      controller.close();
    },
  });
}

const ev = (type: string, data: object): string => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;

describe("the Responses stream", () => {
  it("streams answer deltas split across chunks, keeps thinking out, and reads usage without cost", async () => {
    const deltas: string[] = [];
    const out = await readResponsesStream(
      streamOf(
        ev("response.created", { response: { model: "gpt-6-sol" } }) +
          ev("response.reasoning_summary_text.delta", { delta: "thinking…" }) +
          ev("response.output_text.delta", { delta: '{"a":' }) +
          ev("response.output_text.delta", { delta: "1}" }) +
          ev("response.completed", {
            response: {
              usage: {
                input_tokens: 10,
                input_tokens_details: { cached_tokens: 4 },
                output_tokens: 3,
                output_tokens_details: { reasoning_tokens: 2 },
              },
            },
          }),
      ),
      { onDelta: (d) => deltas.push(d) },
    );
    assert.equal(out.content, '{"a":1}');
    assert.equal(out.finished, true);
    assert.equal(out.finishReason, "stop");
    assert.equal(out.delivered, true);
    assert.deepEqual(deltas, ['{"a":', "1}"]);
    assert.deepEqual(out.usage, { promptTokens: 10, completionTokens: 3, cachedTokens: 4, reasoningTokens: 2 });
  });

  it("takes the text from the completed response when no delta came, and maps incomplete and failed", async () => {
    const whole = await readResponsesStream(
      streamOf(ev("response.completed", { response: { output: [{ type: "message", content: [{ type: "output_text", text: "Hi" }] }] } })),
      {},
    );
    assert.equal(whole.content, "Hi");
    const cut = await readResponsesStream(
      streamOf(ev("response.incomplete", { response: { incomplete_details: { reason: "max_output_tokens" } } })),
      {},
    );
    assert.equal(cut.finishReason, "length");
    const failed = await readResponsesStream(
      streamOf(ev("response.failed", { response: { error: { code: "server_is_overloaded", message: "busy" } } })),
      {},
    );
    assert.equal(failed.failed?.code, "server_is_overloaded");
  });
});

describe("errors in plain words", () => {
  const ctx = { model: "gpt-6-sol", now: Date.parse("2026-09-26T12:00:00Z") };
  it("maps the backend's replies to codes the UI can act on", () => {
    const cases: [number, unknown, string][] = [
      [401, {}, "signed-out-by-provider"],
      [429, { error: { type: "usage_limit_reached", resets_in_seconds: 300 } }, "plan-limit"],
      [429, { error: { type: "usage_not_included" } }, "internal"],
      [400, { detail: "The 'gpt-9' model is not supported when using Codex with a ChatGPT account." }, "model-not-in-plan"],
      [404, { error: { code: "model_not_found", message: "nope" } }, "model-not-in-plan"],
      [400, { error: { code: "context_length_exceeded", message: "too long" } }, "too-long"],
      [403, { detail: "Forbidden" }, "internal"],
      [502, "bad gateway", "busy"],
    ];
    for (const [status, body, code] of cases) assert.equal(errorFromHttp(status, JSON.stringify(body), ctx).code, code, `${status}`);
    const limit = errorFromHttp(429, JSON.stringify({ error: { type: "usage_limit_reached", resets_in_seconds: 300 } }), ctx);
    assert.equal(limit.resetsAt, "2026-09-26T12:05:00.000Z");
    assert.ok(limit.message.includes("about 5 minutes"));
    assert.ok(limit.message.includes("Settings → API keys & models"));
    assert.equal(limit.source, "chatgpt");
  });

  it("never quotes a token from a provider message", () => {
    const err = errorFromFields(errorFields({ error: { code: "weird", message: `bad token ${['{"abcd"', '{"efgh"'].map((part) => Buffer.from(part).toString("base64url")).join(".")}.sig for Bearer zzz` } }), {
      ...ctx,
    });
    assert.ok(!err.message.includes("eyJ"));
    assert.ok(!err.message.includes("zzz"));
  });
});

describe("the model list", () => {
  it("offers listed models best first, marks the default, and falls back gracefully", () => {
    const models = mapCodexModels({
      models: [
        { slug: "b", display_name: "GPT-6-Sol", visibility: "list", priority: 2, context_window: 1000, input_modalities: ["text"] },
        { slug: "a", display_name: "GPT-6-Astra", visibility: "list", priority: 1 },
        { slug: "hidden", visibility: "hide", priority: 0 },
        { slug: "../bad", visibility: "list", priority: 0 },
      ],
    });
    assert.deepEqual(models, [
      { slug: "a", name: "GPT-6 Astra", seesImages: true },
      { slug: "b", name: "GPT-6 Sol", seesImages: false, contextLength: 1000 },
    ]);
    assert.deepEqual(toPlanModels(models, false), [
      { id: "a", name: "GPT-6 Astra", live: false, isDefault: true },
      { id: "b", name: "GPT-6 Sol", live: false, contextLength: 1000 },
    ]);
    assert.deepEqual(mapCodexModels({ nope: 1 }), []);
  });
});
