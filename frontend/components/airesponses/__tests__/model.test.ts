// What AI Responses works out from its answers (model.ts): prices, where your site is, and which sites
// the answers share.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bundleOf, formatCost, priceLine, readAnswers, runsOfBundle, siteRows, spentOf, standingText, together, totalPrice, youOf, type AiAnswer, type AiRun, type ProviderId } from "../model";

const answer = (provider: ProviderId, urls: string[], text = "An answer.", cost: number | null = 0.01): AiAnswer => ({ provider, answer: text, fanOut: [], sources: urls.map((url) => ({ url, title: url })), cost });
const run = (a: AiAnswer, over: Partial<AiRun> = {}): AiRun => ({ provider: a.provider, model: "m", status: "done", answer: a, ...over });
const who = youOf("sc-domain:example.com");

describe("prices", () => {
  it("prices Google AI Mode exactly, and the others as a range for their model", () => {
    const mode = priceLine({ provider: "ai_mode", model: "Google AI Mode", webSearch: true, market: { location: "Canada", language: "en", device: "mobile" } }, "English");
    assert.equal(mode.text, "Google AI Mode (mobile, Canada, English): $0.004");
    const haiku = priceLine({ provider: "claude", model: "claude-haiku-4-5", webSearch: true }, "");
    const opus = priceLine({ provider: "claude", model: "claude-opus-4-0", webSearch: false }, "");
    assert.match(haiku.text, /^Claude \(claude-haiku-4-5, web search\): about \$0\.02–\$0\.10$/);
    assert.match(opus.text, /^Claude \(claude-opus-4-0\): about \$/);
    assert.ok(opus.high > haiku.high, "a dearer model costs more");
    assert.equal(totalPrice([mode]), "$0.004");
    assert.equal(totalPrice([mode, haiku]), "about $0.024–$0.104");
  });

  it("adds up only what DataForSEO said it charged, and nothing for samples", () => {
    const a = answer("chat_gpt", [], "x", 0.0123);
    assert.equal(spentOf([run(a), run(answer("claude", [], "x", null))]), 0.0123);
    assert.equal(spentOf([run(a, { demo: true }), run(a)]), null, "a sample's cost is made up");
    assert.equal(spentOf([run(answer("claude", [], "x", null))]), null);
    assert.equal(spentOf([{ provider: "claude", model: "m", status: "error" }]), null);
    assert.deepEqual([null, 0, 0.0004, 0.0123, 1.5].map(formatCost), ["—", "$0", "<$0.001", "$0.012", "$1.50"]);
  });
});

describe("your site in an answer", () => {
  const stand = (a: AiAnswer) => standingText(readAnswers([run(a)], who)[0].you!);
  it("is cited, with its place", () => {
    assert.deepEqual(stand(answer("gemini", ["https://a.example/", "https://blog.example.com/x"])), { tone: "ok", text: "You: cited #2" });
  });
  it("is only named, or absent", () => {
    assert.equal(stand(answer("gemini", ["https://a.example/"], "Try Example for this.")).text, "You: named, not linked");
    assert.equal(stand(answer("gemini", ["https://notexample.com/"], "Nothing here.")).text, "You: absent", "another site that ends the same way isn't yours");
  });
  it("isn't judged without a property", () => {
    assert.equal(youOf(null), null);
    assert.equal(youOf(""), null);
    const reads = readAnswers([run(answer("gemini", ["https://example.com/"], "Example"))], null);
    assert.equal(reads[0].you, null);
    assert.equal(reads[0].named, false);
    assert.deepEqual(together(reads, siteRows(reads, null)), [["Different sites cited", "1"]]);
  });
});

describe("the sites the answers share", () => {
  const runs = [
    run(answer("chat_gpt", ["https://www.a.example/1?utm_source=openai", "https://a.example/2", "https://b.example/"])),
    run(answer("claude", ["https://example.com/p", "https://a.example/1"], "Example is good.")),
    { provider: "gemini" as const, model: "m", status: "error" as const },
    run(answer("perplexity", ["javascript:alert(1)", "not a site"])),
  ];
  const reads = readAnswers(runs, who);
  const rows = siteRows(reads, who);

  it("leaves out assistants that didn't answer, and anything that isn't a web page", () => {
    assert.deepEqual(reads.map((r) => r.provider), ["chat_gpt", "claude", "perplexity"]);
    assert.deepEqual(reads[2].sites, []);
  });

  it("puts the sites most answers cite first, with each one's first place", () => {
    assert.deepEqual(rows.map((r) => [r.host, r.count, r.places]), [
      ["a.example", 2, [1, 2, null]],
      ["example.com", 1, [null, 1, null]],
      ["b.example", 1, [3, null, null]],
    ]);
    assert.deepEqual(rows.map((r) => r.you), [false, true, false]);
    assert.deepEqual(rows[0].pages, [{ provider: "chat_gpt", url: "https://www.a.example/1" }, { provider: "claude", url: "https://a.example/1" }], "without the tracking part");
  });

  it("counts who cites and names you", () => {
    assert.deepEqual(together(reads, rows), [["Cite your site", "1 of 3"], ["Name your brand", "1 of 3"], ["Different sites cited", "3"]]);
  });
});

describe("a saved run", () => {
  it("opens even without the lists that older runs don't have", () => {
    const bundle = bundleOf({ bundle: { prompt: "x", createdAt: "", answers: [{ provider: "claude", answer: "x" }], analysis: null } });
    assert.ok(bundle);
    assert.deepEqual(runsOfBundle(bundle)[0].answer?.sources, []);
    assert.deepEqual(runsOfBundle(bundle)[0].answer?.fanOut, []);
  });
  it("isn't taken from something else", () => {
    for (const data of [null, undefined, {}, { bundle: {} }, { bundle: { prompt: "x", answers: [] } }, { report: {} }]) assert.equal(bundleOf(data), null);
  });
});
