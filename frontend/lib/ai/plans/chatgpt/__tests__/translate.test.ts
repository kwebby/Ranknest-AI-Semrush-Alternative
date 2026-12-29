// Responses SSE → chat-completions SSE (translate.ts), checked the way it will be used: the translated
// bytes are cut at awkward places and fed to a copy of the AI chat route's own parser and tool-loop
// accumulator (routeParser.ts). Tool calls must come out whole, with finish_reason "tool_calls" (the
// route stops its loop on "stop"), text must reach both the chat route and the Flow writer, thinking
// must stay in the reasoning channel, and a failure after the first byte must end with the error chunk.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { errorFromFields } from "../errors";
import { ResponsesEventReader } from "../sse";
import { ChatSseTranslator, errorLines } from "../translate";
import { bytesOf, consumeLikeChatRoute, consumeLikeFlowWrite } from "./routeParser";

const ev = (type: string, data: object): string => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;

/** Responses SSE text → the translated chat-completions SSE text (cut into `cut`-byte reads on the way in). */
async function translate(responsesSse: string, cut = 5): Promise<string> {
  const events = new ResponsesEventReader(bytesOf(responsesSse, cut));
  const tr = new ChatSseTranslator({ model: "gpt-6-sol", id: "chatcmpl-test", created: 1 });
  let out = "";
  for (;;) {
    const e = await events.next();
    if (!e) break;
    out += tr.push(e).join("");
    if (tr.failed) {
      const err = errorFromFields(tr.failed, { model: "gpt-6-sol", now: Date.now() });
      out += errorLines(err).join("");
      break;
    }
    if (tr.finished) break;
  }
  return out;
}

const ARGS_A = JSON.stringify({ query: "café crème brûlée 🍮", limit: 25, filters: { country: "fr", device: "mobile" } });
const ARGS_B = JSON.stringify({ url: "https://example.com/a?b=c&d=e" });

/** A function-call turn as the Codex backend streams it: output_item.added, argument deltas, done. */
function toolTurn(o: { preamble?: string; whole?: boolean } = {}): string {
  let s = ev("response.created", { response: { id: "r1", model: "gpt-6-sol" } });
  let index = 0;
  const output: object[] = [];
  if (o.preamble) {
    s += ev("response.output_item.added", { output_index: index, item: { id: "msg1", type: "message", role: "assistant", content: [] } });
    for (const d of o.preamble.match(/[\s\S]{1,6}/g) ?? [])
      s += ev("response.output_text.delta", { item_id: "msg1", output_index: index, content_index: 0, delta: d });
    output.push({ id: "msg1", type: "message", role: "assistant", content: [{ type: "output_text", text: o.preamble }] });
    index++;
  }
  for (const [n, [name, args]] of [["keyword_research", ARGS_A], ["fetch_url", ARGS_B]].entries()) {
    const item = { id: `fc${n}`, type: "function_call", call_id: `call_${n}`, name, arguments: args, status: "completed" };
    if (!o.whole) {
      s += ev("response.output_item.added", { output_index: index, item: { ...item, arguments: "", status: "in_progress" } });
      for (const d of args.match(/[\s\S]{1,4}/g) ?? [])
        s += ev("response.function_call_arguments.delta", { item_id: `fc${n}`, output_index: index, delta: d });
      s += ev("response.function_call_arguments.done", { item_id: `fc${n}`, output_index: index, arguments: args });
      s += ev("response.output_item.done", { output_index: index, item });
    }
    output.push(item);
    index++;
  }
  s += ev("response.completed", {
    response: { id: "r1", model: "gpt-6-sol", output, usage: { input_tokens: 50, output_tokens: 20, total_tokens: 70 } },
  });
  return s;
}

describe("function calls through the chat route's parser", () => {
  for (const cut of [1, 3, 7, 64]) {
    it(`come out whole with finish_reason tool_calls (translated SSE read ${cut} bytes at a time)`, async () => {
      const sse = await translate(toolTurn({ preamble: "Checking two things…" }), 5);
      const round = await consumeLikeChatRoute(bytesOf(sse, cut));
      assert.equal(round.error, null);
      assert.equal(round.finishReason, "tool_calls");
      assert.equal(round.breaksLoop, false, "the tool loop must go on to run the calls");
      assert.equal(round.text, "Checking two things…");
      assert.deepEqual(round.calls, [
        { id: "call_0", type: "function", function: { name: "keyword_research", arguments: ARGS_A } },
        { id: "call_1", type: "function", function: { name: "fetch_url", arguments: ARGS_B } },
      ]);
      assert.deepEqual(JSON.parse(round.calls[0].function.arguments).query, "café crème brûlée 🍮");
      assert.deepEqual(round.usage, { costUsd: undefined, tokens: 70 });
    });
  }

  it("come out whole when the backend sends them only inside response.completed", async () => {
    const round = await consumeLikeChatRoute(bytesOf(await translate(toolTurn({ whole: true })), 3));
    assert.equal(round.finishReason, "tool_calls");
    assert.deepEqual(
      round.calls.map((c) => [c.id, c.function.name, c.function.arguments]),
      [
        ["call_0", "keyword_research", ARGS_A],
        ["call_1", "fetch_url", ARGS_B],
      ],
    );
  });

  it("are not duplicated by the done events and the completed output repeating them", async () => {
    const sse = await translate(toolTurn());
    const argumentsSent = [...sse.matchAll(/"arguments":"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`)).join("");
    assert.equal(argumentsSent, ARGS_A + ARGS_B);
    assert.equal((sse.match(/"name":"keyword_research"/g) ?? []).length, 1);
    assert.equal((sse.match(/"finish_reason":"tool_calls"/g) ?? []).length, 1);
    assert.ok(sse.endsWith("data: [DONE]\n\n"));
  });

  it("recover a call whose added event was missed (arguments first, name from the done item)", async () => {
    const sse = await translate(
      ev("response.function_call_arguments.delta", { item_id: "fcX", output_index: 0, delta: '{"q":' }) +
        ev("response.function_call_arguments.delta", { item_id: "fcX", output_index: 0, delta: '"x"}' }) +
        ev("response.output_item.done", {
          output_index: 0,
          item: { id: "fcX", type: "function_call", call_id: "call_X", name: "web_search", arguments: '{"q":"x"}' },
        }) +
        ev("response.completed", { response: { output: [] } }),
    );
    const round = await consumeLikeChatRoute(bytesOf(sse, 4));
    assert.deepEqual(round.calls, [{ id: "call_X", type: "function", function: { name: "web_search", arguments: '{"q":"x"}' } }]);
    assert.equal(round.finishReason, "tool_calls");
  });
});

describe("text, thinking, limits and failures", () => {
  const textTurn =
    ev("response.created", { response: { model: "gpt-6-sol" } }) +
    ev("response.reasoning_summary_text.delta", { delta: "Weighing the SERP…" }) +
    ev("response.output_text.delta", { delta: "## Plan\n\n" }) +
    ev("response.output_text.delta", { delta: "Write about “naïve” keywords — 👍" }) +
    ev("response.completed", { response: { usage: { input_tokens: 9, output_tokens: 4 } } });

  it("text ends the loop with stop and reaches the Flow writer too; thinking stays out of the answer", async () => {
    const sse = await translate(textTurn);
    const round = await consumeLikeChatRoute(bytesOf(sse, 2));
    assert.equal(round.finishReason, "stop");
    assert.equal(round.breaksLoop, true);
    assert.equal(round.text, "## Plan\n\nWrite about “naïve” keywords — 👍");
    assert.equal(round.reasoning, "Weighing the SERP…");
    assert.deepEqual(round.usage, { costUsd: undefined, tokens: 13 });
    assert.ok(!sse.includes('"cost"'));
    assert.equal(await consumeLikeFlowWrite(bytesOf(sse, 3)), "## Plan\n\nWrite about “naïve” keywords — 👍");
  });

  it("a reply that came whole in response.completed is still streamed as content", async () => {
    const sse = await translate(
      ev("response.completed", { response: { output: [{ type: "message", content: [{ type: "output_text", text: "Whole." }] }] } }),
    );
    assert.equal((await consumeLikeChatRoute(bytesOf(sse))).text, "Whole.");
  });

  it("max_output_tokens ends with finish_reason length", async () => {
    const sse = await translate(
      ev("response.output_text.delta", { delta: "Half" }) +
        ev("response.incomplete", { response: { incomplete_details: { reason: "max_output_tokens" } } }),
    );
    const round = await consumeLikeChatRoute(bytesOf(sse));
    assert.equal(round.finishReason, "length");
    assert.equal(round.text, "Half");
  });

  it("a failure after the first byte ends with the plan error chunk, in plain words", async () => {
    const sse = await translate(
      ev("response.output_text.delta", { delta: "Start" }) +
        ev("response.failed", { response: { error: { code: "server_is_overloaded", message: "busy" } } }),
    );
    const round = await consumeLikeChatRoute(bytesOf(sse));
    assert.equal(round.text, "Start");
    assert.deepEqual(round.error, { code: "busy", message: "ChatGPT is busy right now. Try again in a moment." });
    assert.ok(sse.endsWith("data: [DONE]\n\n"));
  });
});
