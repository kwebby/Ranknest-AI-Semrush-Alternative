// Each question across checks ("always add to tracking"): tracked questions first, each check's engines
// naming you and the average place, the change between the last two checks, and the tracked list a check
// leaves behind.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ignoreWords } from "../match";
import { scraperAnswer } from "../parse";
import { mergeTracked, questionHistory, trendOf } from "../history";
import type { AiRunData, AiTask } from "../types";
import { BUSINESS, KNOWN, chatGptResult } from "./fixtures";

const where = { country: "United States", countryCode: "US", coordinate: null, city: "Austin", language: "en" };
const named = (order: string[]) => scraperAnswer({ result: [chatGptResult("q", order)] });
const task = (prompt: number, engine: AiTask["engine"], answer: AiTask["answer"] | null, status: AiTask["status"] = "done"): AiTask => ({ key: `${prompt}:${engine}`, prompt, engine, status, tag: "t", cost: 0, ...(answer ? { answer } : {}) });
const run = (id: string, createdAt: string, prompts: string[], tasks: AiTask[]): { id: string; createdAt: string; data: AiRunData } => ({
  id, createdAt, data: { prompts, engines: ["chatgpt", "gemini"], mode: "standard", where, models: {}, tasks },
});

const you = { name: BUSINESS.name, domain: BUSINESS.domain };

describe("question history", () => {
  const runs = [
    // Newest first, as the route lists them: the history puts them oldest first.
    run("r2", "2026-12-06T10:00:00Z", ["best dentist in austin", "Emergency dentist Austin"], [
      task(0, "chatgpt", named(["Bright Smile Dental", "Lone Star Smiles"])),
      task(0, "gemini", named(["Lone Star Smiles", "Bright Smile Dental"])),
      task(1, "chatgpt", named(["Lone Star Smiles"])),
      task(1, "gemini", null, "failed"),
    ]),
    run("r1", "2026-12-05T10:00:00Z", ["best dentist in austin", "dentist open saturday"], [
      task(0, "chatgpt", named(["Lone Star Smiles", "Zilker Dental Studio", "Bright Smile Dental"])),
      task(0, "gemini", named(["Lone Star Smiles"])),
      task(1, "chatgpt", named(["Bright Smile Dental"])),
      task(1, "gemini", null, "posted"),
    ]),
  ];
  const h = questionHistory(runs, { known: KNOWN, you, ignore: ignoreWords(BUSINESS), tracked: ["best dentist in austin", "emergency dentist austin", "teeth whitening austin"] });

  it("lists the checks oldest first, and the tracked questions first, then the rest", () => {
    assert.deepEqual(h.checks.map((c) => c.id), ["r1", "r2"]);
    assert.deepEqual(h.rows.map((r) => [r.text, r.tracked]), [
      ["best dentist in austin", true],
      ["emergency dentist austin", true],
      ["teeth whitening austin", true],
      ["dentist open saturday", false],
    ]);
  });

  it("gives each check the engines naming you and the average place, with each engine's result", () => {
    const [first, second] = h.rows[0].cells;
    assert.deepEqual([first!.answered, first!.named, first!.avgPosition], [2, 1, 3]);
    assert.deepEqual([second!.answered, second!.named, second!.avgPosition], [2, 2, 1.5]);
    assert.deepEqual(second!.engines.map((e) => [e.engine, e.state, e.position]), [["chatgpt", "named", 1], ["gemini", "named", 2]]);
    // Matched ignoring case; not asked in the first check; one engine failed.
    assert.equal(h.rows[1].cells[0], null);
    assert.deepEqual(h.rows[1].cells[1]!.engines.map((e) => e.state), ["not named", "failed"]);
    assert.deepEqual(h.rows[2].cells, [null, null]);
    assert.deepEqual(h.rows[3].cells[0]!.engines.map((e) => e.state), ["named", "waiting"]);
  });

  it("says how a question moved between its last two checks", () => {
    assert.equal(trendOf(h.rows[0]), "up");
    assert.equal(trendOf(h.rows[1]), null);
    const worse = { ...h.rows[0], cells: [...h.rows[0].cells].reverse() };
    assert.equal(trendOf(worse), "down");
  });

  it("keeps the last checks only", () => {
    const many = Array.from({ length: 9 }, (_, i) => run(`r${i}`, `2026-12-0${i + 1}T10:00:00Z`, ["q"], []));
    assert.deepEqual(questionHistory(many, { known: [], you, tracked: [], max: 6 }).checks.map((c) => c.id), ["r3", "r4", "r5", "r6", "r7", "r8"]);
  });
});

describe("the tracked list a check leaves", () => {
  it("puts what was asked first, keeps the rest, no repeats, at most 20", () => {
    assert.deepEqual(mergeTracked(["New one", "best dentist in austin"], ["Best dentist  in Austin", "old one"]), ["New one", "best dentist in austin", "old one"]);
    assert.equal(mergeTracked(Array.from({ length: 15 }, (_, i) => `a${i}`), Array.from({ length: 15 }, (_, i) => `b${i}`)).length, 20);
  });
});
