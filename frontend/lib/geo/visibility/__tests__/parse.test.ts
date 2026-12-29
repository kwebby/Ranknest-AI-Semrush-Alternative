// One parser per platform, read against made-up samples in DataForSEO's shape: cited / mentioned / position / every cited domain / fan-out / organic rank.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { madeUp } from "./setup";

const parse = await import("../parse");
const { parseAiModeFacts } = await import("../platforms");
const { stateOf } = await import("../report");

type Env = { tasks: { result: Record<string, unknown>[] }[] };

describe("Google AI Overviews (organic SERP + load_async_ai_overview)", () => {
  const sample = madeUp<Env>("organic-task-get-advanced");

  it("reads the ai_overview item's references in order and finds the cited domain", () => {
    const who = parse.whoOf("motorledger.example", "motorledger");
    const f = parse.parseAiOverview(sample, who);
    assert.equal(f.a, true);
    assert.equal(f.c, true);
    assert.equal(f.p, 1);
    assert.deepEqual(f.d.map((d) => d.d), ["motorledger.example", "enginebench.example"]);
    // The "#:~:text=" fragment AI Overviews adds is not part of the page.
    assert.equal(f.y[0], "https://www.motorledger.example/car-visibility/noise-for-city-parking.html");
    assert.equal(stateOf(f), 3);
  });

  it("gives the organic rank (the overlay) and 'no AI answer' when there is no AI Overview", () => {
    const who = parse.whoOf("signalpeak.example", "signalpeak");
    const f = parse.parseAiOverview(sample, who);
    assert.equal(f.r, 26);
    assert.equal(f.c, false);
    const items = (sample.tasks[0].result[0].items as { type: string }[]).filter((i) => i.type !== "ai_overview");
    const none = parse.parseAiOverview({ ...sample.tasks[0].result[0], items }, who);
    assert.equal(none.a, false);
    assert.equal(stateOf(none), 0);
    assert.equal(none.r, 26);
  });
});

describe("ChatGPT (LLM Scraper)", () => {
  const sample = madeUp<Env>("chatgpt-scraper-task-get-advanced");

  it("sources by first position, utm_source stripped, fan-out queries and brand entities kept", () => {
    const f = parse.parseChatGpt(sample, parse.whoOf("brewhistory.example", "brewhistory"));
    assert.equal(f.c, true);
    assert.equal(f.p, 2);
    // Top-level sources first, then every item's (the navigation list cites circuitweekly.example and cityreader.example).
    assert.deepEqual(f.d.map((d) => [d.d, d.p]), [["en.wikipedia.org", 1], ["brewhistory.example", 2], ["circuitweekly.example", 4], ["cityreader.example", 5]]);
    assert.equal(f.y[0], "https://www.brewhistory.example/best-pour-over-brews-for-a-slow-morning/water-temperature-for-light-roasts");
    assert.deepEqual(f.f, ["pour over coffee history"]);
    assert.deepEqual(f.b, ["Rankwell", "Google Analytics"]);
  });

  it("a brand ChatGPT names (brand_entities) is a mention without a citation", () => {
    const f = parse.parseChatGpt(sample, parse.whoOf("rankwell.example", "Rankwell"));
    assert.equal(f.c, false);
    assert.equal(f.m, true);
    assert.equal(stateOf(f), 2);
  });
});

describe("Gemini (LLM Scraper)", () => {
  it("top-level and per-paragraph sources", () => {
    const sample = madeUp<Env>("gemini-scraper-task-get-advanced");
    const f = parse.parseGemini(sample, parse.whoOf("brewschool.example", "Brew School"));
    assert.equal(f.a, true);
    assert.equal(f.c, true);
    assert.equal(f.p, 1);
    assert.ok(f.x.length > 0 && f.x.length <= 242);
  });
});

describe("Google AI Mode (lib/serp/aimode.ts reader)", () => {
  it("references as citations, and 40102 'No Search Results' as no answer", () => {
    const sample = madeUp<Env>("serp:ai-mode-task-get-advanced");
    const f = parseAiModeFacts(sample, parse.whoOf("pricewren.example", "pricewren"));
    assert.equal(f.a, true);
    assert.equal(f.c, true);
    assert.ok(f.p! >= 1);
    assert.ok(f.d.some((d) => d.d === "thriftlane.example"));
    const empty = parseAiModeFacts({ tasks: [{ status_code: 40102, status_message: "No Search Results.", result: null }] }, parse.whoOf("pricewren.example", "pricewren"));
    assert.equal(empty.a, false);
  });
});

describe("Claude / Perplexity (LLM Responses)", () => {
  it("the answer's sources in order", () => {
    const f = parse.parseLlmAnswer({ answer: "Kelmio and others explain it.", sources: [{ url: "https://rival.com/a" }, { url: "https://www.kelmio.example/b?utm_source=x" }] }, parse.whoOf("kelmio.example", "kelmio"));
    assert.equal(f.c, true);
    assert.equal(f.p, 2);
    assert.equal(f.m, true);
    assert.deepEqual(f.y, ["https://www.kelmio.example/b"]);
  });

  it("never throws on junk", () => {
    for (const junk of [null, undefined, 42, "x", { tasks: [] }, { tasks: [{ result: null }] }, { items: "nope" }]) {
      assert.equal(parse.parseAiOverview(junk, parse.whoOf("a.com", "a")).a, false);
      assert.equal(parse.parseChatGpt(junk, parse.whoOf("a.com", "a")).a, false);
      assert.equal(parse.parseGemini(junk, parse.whoOf("a.com", "a")).a, false);
    }
  });
});

describe("a link's target is not a name, on every platform", () => {
  const { whoOf, parseChatGpt, parseGemini, parseLlmAnswer, parseAiOverview } = parse;
  const who = whoOf("kelmio.example", "Kelmio");
  const link = "Try [this list](https://rival.example/best-kelmio-alternatives) or [that one](https://rival.example/kelmio.example-review).";
  const cited = "Good picks.[[1]](https://www.kelmio.example/guide)";
  const words = "Kelmio is one option, and so is rival.example.";
  const nameInLinkText = "See [Kelmio's guide](https://rival.example/a).";

  const each: [string, (text: string, urls?: string[]) => { c: boolean; m: boolean }][] = [
    ["ChatGPT", (text, urls = []) => parseChatGpt({ result: [{ markdown: text, sources: urls.map((url) => ({ url })) }] }, who)],
    ["Gemini", (text, urls = []) => parseGemini({ result: [{ markdown: text, sources: urls.map((url) => ({ url })) }] }, who)],
    ["Claude / Perplexity", (text, urls = []) => parseLlmAnswer({ answer: text, sources: urls.map((url) => ({ url })) }, who)],
    ["AI Overviews", (text, urls = []) => parseAiOverview({ result: [{ items: [{ type: "ai_overview", markdown: text, references: urls.map((url) => ({ url })) }] }] }, who)],
    ["AI Mode", (text, urls = []) => parseAiModeFacts({ result: [{ items: [{ type: "ai_overview", markdown: text, references: urls.map((url) => ({ url, domain: new URL(url).hostname, title: "t" })) }] }] }, who)],
  ];

  for (const [name, parse] of each) {
    it(`${name}: only the target of a link says Kelmio: neither named nor cited`, () => {
      const f = parse(link);
      assert.deepEqual([f.c, f.m], [false, false]);
    });
    it(`${name}: a citation carried as a link: cited, not named`, () => {
      const f = parse(cited, ["https://www.kelmio.example/guide"]);
      assert.deepEqual([f.c, f.m], [true, false]);
    });
    it(`${name}: named in the words: named, not cited`, () => {
      const f = parse(words, ["https://rival.example/a"]);
      assert.deepEqual([f.c, f.m], [false, true]);
    });
    it(`${name}: named in a link's text: that is words the reader sees`, () => {
      assert.equal(parse(nameInLinkText).m, true);
    });
  }
});
