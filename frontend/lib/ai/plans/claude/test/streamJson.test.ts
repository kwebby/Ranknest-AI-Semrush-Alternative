// Claude Code's stream-json, with RanknestAI's messages: text, or content parts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isPlanError } from "../../types";
import { buildClaudePrompt, ClaudeStream, EMPTY_SYSTEM, parseClaudeLine, type ClaudeMessage } from "../streamJson";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const JPG = "data:image/jpg;base64,/9j/4AAQ";

describe("buildClaudePrompt", () => {
  it("puts system text in the prompt file and the schema after it in words", () => {
    const p = buildClaudePrompt({
      messages: [
        { role: "system", content: [{ type: "text", text: "Be brief.", cache_control: { type: "ephemeral" } }] },
        { role: "user", content: "Plan it." },
      ],
      jsonSchema: { name: "director_plan", schema: { type: "object" } },
    });
    assert.match(p.system, /^Be brief\.\n\nReply with one JSON object that follows the JSON Schema named director_plan\./);
    assert.ok(p.system.includes('{"type":"object"}'));
    assert.ok(!p.system.includes("cache_control"));
    assert.deepEqual(p.blocks, [{ type: "text", text: "Plan it." }]);
    assert.deepEqual(JSON.parse(p.stdin), {
      type: "user",
      message: { role: "user", content: [{ type: "text", text: "Plan it." }] },
      parent_tool_use_id: null,
    });
    assert.ok(p.stdin.endsWith("\n"));
  });

  it("replaces Claude Code's own prompt even when the caller sent none", () => {
    assert.equal(buildClaudePrompt({ messages: [{ role: "user", content: "hi" }] }).system, EMPTY_SYSTEM);
  });

  it("flattens earlier turns into one user message, pictures before their text, parts kept apart", () => {
    const p = buildClaudePrompt({
      messages: [
        { role: "user", content: [{ type: "text", text: "Look" }, { type: "image_url", image_url: { url: PNG } }] },
        { role: "assistant", content: "A cat." },
        {
          role: "user",
          content: [
            { type: "text", text: '{"reply":"scene"}' },
            { type: "text", text: "" },
            { type: "image_url", image_url: { url: JPG } },
          ],
        },
      ],
    });
    assert.deepEqual(
      p.blocks.map((b) => (b.type === "text" ? b.text : `img:${b.source.media_type}`)),
      [
        "Earlier in this conversation:",
        "User:",
        "img:image/png",
        "Look",
        "Assistant:",
        "A cat.",
        "Now the user says:",
        "img:image/jpeg",
        '{"reply":"scene"}',
      ],
    );
    assert.equal(p.imageCount, 2);
  });

  it("keeps a history that began with tools as labelled text, and skips empty turns", () => {
    const messages: ClaudeMessage[] = [
      { role: "user", content: "How is example.com doing?" },
      {
        role: "assistant",
        content: null,
        tool_calls: [{ function: { name: "gsc_metrics" } }],
      },
      { role: "tool", content: '{"clicks":12}' },
      { role: "assistant", content: "12 clicks." },
      { role: "user", content: null },
      { role: "user", content: "And last week?" },
    ];
    const p = buildClaudePrompt({ messages });
    assert.deepEqual(
      p.blocks.map((b) => (b.type === "text" ? b.text : "img")),
      [
        "Earlier in this conversation:",
        "User:",
        "How is example.com doing?",
        "Assistant:",
        "(Used: gsc_metrics)",
        "Tool result:",
        '{"clicks":12}',
        "Assistant:",
        "12 clicks.",
        "Now the user says:",
        "And last week?",
      ],
    );
  });

  const refusals: [unknown, RegExp][] = [
    [{ type: "file", file: { filename: "a.pdf", file_data: "data:application/pdf;base64,AA" } }, /PDFs/],
    [{ type: "image_url", image_url: { url: "https://example.com/a.png" } }, /web address/],
    [{ type: "image_url", image_url: { url: "data:image/svg+xml;base64,PHN2Zz4=" } }, /PNG, JPEG/],
  ];
  for (const [part, message] of refusals) {
    it(`refuses ${JSON.stringify(part).slice(0, 60)} before anything runs`, () => {
      assert.throws(
        () => buildClaudePrompt({ messages: [{ role: "user", content: [part] }] }),
        (err: unknown) => isPlanError(err) && err.code === "unsupported-input" && message.test(err.message),
      );
    });
  }
});

describe("parseClaudeLine", () => {
  it("reads init, retries, deltas, assistant messages and the result (ignoring its cost)", () => {
    assert.deepEqual(parseClaudeLine('{"type":"system","subtype":"init","model":"m","claude_code_version":"9.9.9"}'), {
      kind: "init",
      model: "m",
      version: "9.9.9",
    });
    assert.deepEqual(
      parseClaudeLine('{"type":"system","subtype":"api_retry","error":"rate_limit","attempt":2,"max_retries":5,"error_status":429}'),
      { kind: "retry", category: "rate_limit", attempt: 2, maxRetries: 5, httpStatus: 429 },
    );
    assert.deepEqual(
      parseClaudeLine('{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"He"}}}'),
      { kind: "delta", text: "He" },
    );
    assert.deepEqual(
      parseClaudeLine('{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"hm"}}}'),
      { kind: "other" },
    );
    assert.deepEqual(
      parseClaudeLine('{"type":"stream_event","parent_tool_use_id":"t1","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"sub"}}}'),
      { kind: "other" },
    );
    const result = parseClaudeLine(
      JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "Hello",
        stop_reason: "end_turn",
        total_cost_usd: 0.5,
        usage: { input_tokens: 10, output_tokens: 3, cache_read_input_tokens: 90, cache_creation_input_tokens: 0 },
      }),
    );
    assert.equal(result?.kind, "result");
    if (result?.kind === "result") {
      assert.equal(result.isError, false);
      assert.equal(result.text, "Hello");
      assert.deepEqual(result.usage, { promptTokens: 100, completionTokens: 3, cachedTokens: 90 });
    }
    assert.ok(!JSON.stringify(result).includes("0.5"));
    assert.equal(parseClaudeLine("not json"), null);
  });
});

describe("ClaudeStream", () => {
  it("hands text to onDelta once: deltas when streamed, else the whole message", () => {
    const seen: string[] = [];
    const s = new ClaudeStream((d) => seen.push(d));
    const ev = (o: unknown): string => JSON.stringify(o) + "\n";
    const all =
      ev({ type: "stream_event", event: { type: "message_start" } }) +
      ev({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Hel" } } }) +
      ev({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "lo" } } }) +
      ev({ type: "assistant", message: { content: [{ type: "thinking", thinking: "x" }, { type: "text", text: "Hello" }] } }) +
      ev({ type: "assistant", message: { content: [{ type: "text", text: "!" }] } }) +
      ev({ type: "result", subtype: "success", is_error: false, result: "Hello!", stop_reason: "max_tokens" });
    // split mid-line to prove buffering
    s.push(all.slice(0, 37));
    s.push(all.slice(37));
    s.end();
    assert.deepEqual(seen, ["Hel", "lo", "!"]);
    assert.equal(s.replyText(), "Hello!");
    assert.equal(s.finishReason(), "length");
  });

  it("never streams the words of an assistant error message (they go to the classifier)", () => {
    const seen: string[] = [];
    const s = new ClaudeStream((d) => seen.push(d));
    s.push(
      JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "text", text: "Not logged in · Please run /login" }] },
        error: "authentication_failed",
      }) + "\n",
    );
    s.end();
    assert.deepEqual(seen, []);
    assert.equal(s.replyText(), "");
    assert.equal(s.lastAssistant?.text, "Not logged in · Please run /login");
    assert.equal(s.lastAssistant?.error, "authentication_failed");
  });

  it("falls back to the assistant text and counts stray lines", () => {
    const s = new ClaudeStream();
    s.push('warning: something\n{"type":"assistant","message":{"content":[{"type":"text","text":"A"}]}}\n');
    s.end();
    assert.equal(s.strayLines, 1);
    assert.equal(s.replyText(), "A");
    assert.equal(s.finishReason(), "stop");
  });
});
