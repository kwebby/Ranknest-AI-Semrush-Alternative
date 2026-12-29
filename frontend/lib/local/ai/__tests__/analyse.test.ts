// A check's numbers: share of answers naming you, your average place, per engine, who the AI recommends
// most, and the sites it reads. Plus the free prompt ideas.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { aiSummary, analyse, knownBusinesses } from "../analyse";
import { ignoreWords } from "../match";
import { aiModeAnswer, llmAnswer, scraperAnswer } from "../parse";
import { cleanPrompts, suggestPrompts } from "../prompts";
import type { AiRunData, AiTask } from "../types";
import { BUSINESS, KNOWN, aiModeResult, chatGptResult, geminiResult, perplexityResult } from "./fixtures";

const done = (prompt: number, engine: AiTask["engine"], answer: AiTask["answer"], cost = 0.0012): AiTask => ({ key: `${prompt}:${engine}`, prompt, engine, status: "done", tag: "t", cost, answer });

const data: AiRunData = {
  prompts: ["best dentist in austin", "who's a good emergency dentist near downtown austin"],
  engines: ["chatgpt", "gemini", "ai_mode", "perplexity"],
  mode: "standard",
  where: { country: "United States", countryCode: "US", coordinate: "30.2531,-97.7643,12z", city: "Austin", language: "en" },
  models: { perplexity: "sonar" },
  tasks: [
    done(0, "chatgpt", scraperAnswer({ result: [chatGptResult("best dentist in austin")] })),
    done(0, "gemini", scraperAnswer({ result: [geminiResult("best dentist in austin")] })),
    done(0, "ai_mode", aiModeAnswer({ status_code: 20000, result: [aiModeResult("best dentist in austin")] })),
    done(0, "perplexity", llmAnswer("perplexity", perplexityResult()), 0.006),
    done(1, "chatgpt", scraperAnswer({ result: [chatGptResult("x", ["Bright Smile Dental", "Lone Star Smiles"])] })),
    done(1, "gemini", { answered: false, text: "", sources: [], listed: [], entities: [] }),
    { key: "1:ai_mode", prompt: 1, engine: "ai_mode", status: "posted", tag: "t", cost: 0.0012, taskId: "x" },
    { key: "1:perplexity", prompt: 1, engine: "perplexity", status: "failed", tag: "t", cost: 0, error: "DataForSEO: Internal Error" },
  ],
};

describe("the numbers", () => {
  const a = analyse(data, KNOWN, { name: BUSINESS.name, domain: BUSINESS.domain }, ignoreWords(BUSINESS));

  it("counts answers given, the ones naming you, your share and your average place", () => {
    assert.equal(a.prompts, 2);
    assert.equal(a.asked, 8);
    assert.equal(a.answers, 5);
    // ChatGPT #2, Gemini #3, Perplexity #1, ChatGPT #1; AI Mode doesn't name you.
    assert.equal(a.mentioned, 4);
    assert.equal(a.share, 4 / 5);
    assert.equal(a.avgPosition, 1.8);
    assert.equal(a.waiting, 1);
    assert.equal(a.failed, 1);
    assert.equal(a.cited, 3);
    assert.equal(a.cost, 0.0132);
  });

  it("gives each engine its own result", () => {
    const by = Object.fromEntries(a.engines.map((e) => [e.engine, e]));
    assert.deepEqual([by.chatgpt.answers, by.chatgpt.mentioned, by.chatgpt.avgPosition], [2, 2, 1.5]);
    assert.deepEqual([by.gemini.answers, by.gemini.mentioned, by.gemini.share], [1, 1, 1]);
    assert.deepEqual([by.ai_mode.answers, by.ai_mode.mentioned, by.ai_mode.waiting], [1, 0, 1]);
    assert.equal(by.perplexity.failed, 1);
  });

  it("ranks who the AI recommends, you among them (a tie goes to the better average place)", () => {
    assert.deepEqual(a.leaderboard.slice(0, 3).map((c) => [c.name, c.answers]), [
      ["Lone Star Smiles", 4],
      ["Bright Smile Dental", 4],
      ["Capitol Family Dentistry", 2],
    ]);
    const z = a.leaderboard.find((c) => c.name === "Zilker Dental Studio")!;
    assert.equal(z.known, false);
    assert.deepEqual(z.engines, ["chatgpt", "gemini"]);
  });

  it("lists the sites the answers read, yours and other businesses' marked", () => {
    const by = Object.fromEntries(a.sources.map((s) => [s.domain, s]));
    assert.equal(a.sources[0].domain, "yelp.com");
    assert.equal(by["yelp.com"].answers, 4);
    assert.equal(by["yelp.com"].kind, "other");
    assert.equal(by["brightsmiledental.example"].kind, "you");
    assert.equal(by["capitolfamilydentistry.example"].kind, "business");
  });

  it("puts the matrix cell's place and citation on each answer", () => {
    const cell = a.cells.find((c) => c.key === "0:gemini")!;
    assert.equal(cell.position, 3);
    assert.equal(cell.cited, false);
    assert.equal(a.cells.find((c) => c.key === "0:perplexity")!.cited, true);
  });

  it("summarises for the Overview", () => {
    assert.deepEqual(aiSummary(a), { prompts: 2, answers: 5, mentioned: 4, share: 0.8, avgPosition: 1.8 });
  });

  it("writes an unknown share, not 0%, when no answer came back", () => {
    const none = analyse({ ...data, tasks: data.tasks.map((t) => ({ ...t, status: "failed" as const, answer: undefined })) }, KNOWN, { name: BUSINESS.name, domain: BUSINESS.domain });
    assert.deepEqual(aiSummary(none), { prompts: 2, answers: 0, mentioned: 0, share: null, avgPosition: null });
  });

  it("matches against known places, never the business itself twice", () => {
    const k = knownBusinesses([{ cid: "111", name: "Bright Smile Dental", domain: "brightsmiledental.example" }, { cid: "222", name: "Lone Star Smiles", domain: null }], "111");
    assert.deepEqual(k.map((x) => x.key), ["c:222"]);
  });
});

describe("prompt ideas", () => {
  const ideas = suggestPrompts(BUSINESS);

  it("starts from the category and town, uses the keywords, never says near me, at most 20, no repeats", () => {
    assert.equal(ideas[0], "best dentist in austin");
    assert.ok(ideas.includes("who's a good emergency dentist near downtown austin"), ideas.join(" | "));
    assert.ok(ideas.length <= 20 && ideas.length >= 8);
    assert.ok(!ideas.some((p) => /near me/i.test(p)));
    assert.equal(new Set(ideas.map((p) => p.toLowerCase())).size, ideas.length);
  });

  it("turns near me into the town", () => {
    const more = suggestPrompts({ ...BUSINESS, keywords: ["dentist near me", "teeth whitening"] });
    assert.ok(!more.some((p) => /near me/i.test(p)));
    assert.ok(more.includes("best teeth whitening in austin"), more.join(" | "));
  });

  it("never asks \"best best\" for a keyword that already says best", () => {
    const more = suggestPrompts({ ...BUSINESS, keywords: ["best dentist near me", "top rated teeth whitening"] });
    assert.ok(!more.some((p) => /\b(best|top)\s+(best|top)\b/i.test(p)), more.join(" | "));
    assert.ok(!more.some((p) => /\ban? (best|top)\b/i.test(p)), more.join(" | "));
    assert.ok(more.includes("best teeth whitening in austin"), more.join(" | "));
  });

  it("tidies the user's own list", () => {
    assert.deepEqual(cleanPrompts(["  best  dentist ", "Best dentist", "", "x", 7, "a\nb c"]), ["best dentist", "a b c"]);
    assert.equal(cleanPrompts(Array.from({ length: 30 }, (_, i) => `prompt number ${i}`)).length, 20);
  });
});
