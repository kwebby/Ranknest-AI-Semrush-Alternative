// Reading each engine's answer into words, cited pages and listed businesses: DataForSEO's own docs
// samples (saved by AI Visibility and the SERP Analyzer) and local answers shaped the same way.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { aiModeAnswer, answerText, llmAnswer, scraperAnswer } from "../parse";
import { answerOf } from "../runner";
import { aiModeResult, chatGptResult, geminiResult, perplexityResult } from "./fixtures";

const here = path.dirname(fileURLToPath(import.meta.url));
const docs = (file: string) => JSON.parse(readFileSync(path.join(here, "../../../", file), "utf8")).response;

describe("ChatGPT (LLM Scraper)", () => {
  it("lists the sample's business cards in order, with their sites", () => {
    const a = scraperAnswer(docs("geo/visibility/__tests__/fixtures/chatgpt-scraper-task-get-advanced.sample.json"));
    assert.deepEqual(a.listed, [
      { name: "Casa Brennero", domain: "casabrennero.example" },
      { name: "Blue Door Coffee", domain: "hollisgroup.example" },
      { name: "Mabel Kitchen", domain: "mabelkitchen.example" },
      { name: "Night Owl Grind", domain: null },
    ]);
    assert.deepEqual(a.entities, ["Rankwell", "Google Analytics"]);
    assert.ok(a.sources.some((s) => s.domain === "en.wikipedia.org" && !s.url.includes("utm_source")));
    assert.equal(a.model, "gpt-4o");
  });

  it("keeps a local answer's words without its citation marks or link targets", () => {
    const a = scraperAnswer({ result: [chatGptResult("best dentist in austin")] });
    assert.equal(a.answered, true);
    assert.ok(!a.text.includes("http"), a.text);
    assert.ok(!a.text.includes("([1]"), a.text);
    assert.ok(a.text.includes("**Lone Star Smiles**"));
    assert.deepEqual(a.sources.map((s) => s.domain), ["yelp.com", "brightsmiledental.example"]);
    assert.deepEqual(a.listed.map((l) => l.domain), ["lonestarsmiles.example", "brightsmiledental.example", null]);
  });
});

describe("Gemini (LLM Scraper)", () => {
  it("reads the sample, and a citation named by its site isn't the answer naming anyone", () => {
    const a = scraperAnswer(docs("geo/visibility/__tests__/fixtures/gemini-scraper-task-get-advanced.sample.json"));
    assert.deepEqual(a.sources.map((s) => s.domain).slice(0, 2), ["brewschool.example", "kettlenotes.example"]);
    assert.ok(!a.text.includes("brewschool.example"));
    const local = scraperAnswer({ result: [geminiResult("best dentist in austin")] });
    assert.ok(!local.text.includes("capitolfamilydentistry.example"));
    assert.ok(local.text.includes("**Capitol Family Dentistry**"));
  });
});

describe("Google AI Mode", () => {
  it("reads the sample's references, Google's own links left out", () => {
    const a = aiModeAnswer(docs("serp/__tests__/fixtures/ai-mode-live-advanced.sample.json"));
    assert.equal(a.answered, true);
    assert.ok(a.sources.length > 0);
    assert.ok(!a.sources.some((s) => /google\./.test(s.domain)));
    const local = aiModeAnswer({ status_code: 20000, result: [aiModeResult("best dentist in austin")] });
    assert.deepEqual(local.sources.map((s) => s.domain), ["yelp.com"]);
    assert.ok(!local.text.includes("[[1]]"));
  });
});

describe("Perplexity and Claude (LLM Responses)", () => {
  it("reads the Claude sample", () => {
    const sample = docs("geo/visibility/__tests__/fixtures/claude-llm-responses-live.sample.json");
    const a = llmAnswer("claude", sample.tasks[0].result[0]);
    assert.equal(a.answered, true);
    assert.equal(a.model, "claude-opus-5");
    assert.ok(a.sources.length > 0);
  });

  it("drops Perplexity's [1] marks and keeps its sources", () => {
    const a = llmAnswer("perplexity", perplexityResult());
    assert.equal(a.text, "For Austin, **Bright Smile Dental** is often recommended, followed by Lone Star Smiles.");
    assert.deepEqual(a.sources.map((s) => s.domain), ["brightsmiledental.example", "yelp.com"]);
  });
});

describe("an answer's words", () => {
  it("drops images, citation marks and link targets, keeps a link's words and the list's marks", () => {
    const t = answerText("1. **[Zilker Dental](https://zilker.example/x)** ([2](https://a.example)) ![img](https://i.example/p.png)\\nGood.[[3]](https://b.example) See [3]");
    assert.equal(t, "1. **Zilker Dental**\nGood. See");
  });

  it("reads 'No Search Results' as no answer", () => {
    assert.equal(answerOf("chatgpt", 40102, null).answered, false);
    assert.equal(answerOf("ai_mode", 40102, null).answered, false);
  });

  it("never throws on junk", () => {
    for (const junk of [null, 7, "x", { tasks: [] }, { result: [null] }, { result: [{ items: [null, 3] }] }]) {
      assert.equal(scraperAnswer(junk).answered, false);
      assert.equal(aiModeAnswer(junk).answered, false);
    }
    assert.equal(llmAnswer("claude", null).answered, false);
  });
});
