// lib/dataforseo/llm.ts keeps each citation's place in the answer (annotations start/end), read
// against made-up samples in the shape of DataForSEO's LLM Responses answers.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { madeUp, resultOf } from "./setup";

const { toAnswer } = await import("../../../dataforseo/llm");

describe("LLM Responses annotations keep their place in the answer", () => {
  it("ChatGPT (OpenAI): the indexes point at the ([site](url)) marker, moved into the joined answer", () => {
    const a = toAnswer("chat_gpt", resultOf(madeUp("chatgpt-llm-responses-live")));
    assert.equal(a.annotations.length, 4);
    for (const n of a.annotations) {
      assert.ok(n.start != null && n.end != null);
      const span = a.answer.slice(n.start!, n.end!);
      assert.match(span, /^\(\[[^\]]+\]\(https:\/\//);
      // The marker carries the cited URL.
      assert.ok(span.includes(n.url.slice(0, 40)), span);
    }
    assert.deepEqual(a.fanOut, ["theme parks with good opening season"]);
    assert.equal(a.sources.length, 4);
  });

  it("Gemini: the real page (direct_url), not the vertexaisearch redirect, and the span is the supported text", () => {
    const raw = resultOf<{ items: { sections: { annotations: { text: string }[] }[] }[] }>(madeUp("gemini-llm-responses-live"));
    const a = toAnswer("gemini", raw);
    assert.ok(a.sources.every((s) => !s.url.includes("vertexaisearch")), "sources use direct_url");
    assert.ok(a.sources[0].url.startsWith("https://www.northfield-research.example/"));
    const quoted = raw.items[0].sections[0].annotations.map((x) => x.text);
    assert.deepEqual(
      a.annotations.map((n) => a.answer.slice(n.start!, n.end!)),
      quoted,
    );
  });

  it("Claude: one section per cited claim, so the cited section is the span; reasoning stays out", () => {
    const a = toAnswer("claude", resultOf(madeUp("vis:claude-llm-responses-live")));
    const placed = a.annotations.filter((n) => n.start != null);
    assert.ok(placed.length >= 10);
    assert.ok(placed.every((n) => n.end! > n.start! && n.end! <= a.answer.length));
    const ticket = placed.find((n) => n.url === "https://en.wikipedia.org/wiki/Theme_park_ticket_price");
    assert.ok(ticket);
    assert.ok(a.answer.slice(ticket!.start!, ticket!.end!).length > 20);
    assert.ok(a.reasoning && !a.answer.includes(a.reasoning.slice(0, 40)));
    // Duplicated annotations on one section are one citation.
    const keys = a.annotations.map((n) => `${n.url}|${n.start}|${n.end}`);
    assert.equal(new Set(keys).size, keys.length);
  });

  it("Perplexity: sources with no index and no text get no place (they back the answer as a whole)", () => {
    const a = toAnswer("perplexity", resultOf(madeUp("perplexity-llm-responses-live")));
    assert.equal(a.answer, "");
    assert.equal(a.sources.length, 15);
    assert.ok(a.annotations.every((n) => n.start == null && n.end == null));
    assert.deepEqual(a.fanOut, []);
  });

  it("indexes that disagree with the quoted text are found by the quote; leading whitespace shifts every index", () => {
    const a = toAnswer("chat_gpt", {
      items: [
        {
          type: "message",
          sections: [
            { type: "text", text: "  Café prices rose. ([x.com](https://x.com/a))", annotations: [{ url: "https://x.com/a", title: "X", start_index: 21, end_index: 48, text: "([x.com](https://x.com/a))" }] },
          ],
        },
      ],
    });
    assert.equal(a.answer, "Café prices rose. ([x.com](https://x.com/a))");
    const n = a.annotations[0];
    assert.equal(a.answer.slice(n.start!, n.end!), "([x.com](https://x.com/a))");
  });
});
