// The Overview's sums: each platform's parts add up to what it checked, a failed or skipped check is
// never counted as checked, the rates never invent a point, and the picture of the keywords never
// shows none (or all) of them as cited when that isn't true.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { summarize } from "@/lib/geo/visibility/report";
import type { CheckFacts, TrendPoint, VisPlatform } from "@/lib/geo/visibility/types";
import { answerRate, partsOf, ratePoints, scaleTop, squares, stretches, sumPlatforms } from "../track/figures";

const answer = (over: Partial<CheckFacts>): CheckFacts => ({ a: true, c: false, m: false, p: null, y: [], d: [], x: "", ...over });
const cited = answer({ c: true, p: 1, y: ["https://example.com/a"], d: [{ d: "example.com", p: 1, u: "https://example.com/a" }, { d: "rival.example", p: 2, u: "" }] });
const named = answer({ m: true, d: [{ d: "rival.example", p: 1, u: "" }] });
const absent = answer({ d: [{ d: "rival.example", p: 1, u: "" }] });
const none = answer({ a: false });

describe("the platforms' numbers", () => {
  // The app's own summary, from made-up answers: what the page is given.
  const summary = summarize({
    runId: "r",
    at: "2026-11-28T09:00:00.000Z",
    target: "example.com",
    platforms: ["ai_mode", "chatgpt"],
    keywordCount: 4,
    facts: [
      { platform: "ai_mode", key: "a", facts: cited },
      { platform: "ai_mode", key: "b", facts: named },
      { platform: "ai_mode", key: "c", facts: absent },
      { platform: "ai_mode", key: "d", facts: none },
      { platform: "chatgpt", key: "a", facts: cited },
      { platform: "chatgpt", key: "b", facts: absent },
    ],
    statuses: [
      ...["a", "b", "c", "d"].map(() => ({ platform: "ai_mode" as const, status: "done" })),
      { platform: "chatgpt", status: "done" },
      { platform: "chatgpt", status: "done" },
      { platform: "chatgpt", status: "failed" },
      { platform: "chatgpt", status: "skipped" },
    ],
  });

  it("add up to what each one checked, and a failed or skipped check isn't checked", () => {
    const [mode, chat] = summary.platforms;
    for (const p of summary.platforms) assert.equal(partsOf(p), p.checked, p.platform);
    assert.deepEqual([mode.checked, mode.failed, mode.skipped], [4, 0, 0]);
    assert.deepEqual([chat.checked, chat.failed, chat.skipped], [2, 1, 1], "two came back; the failed and skipped ones are counted apart");
  });

  it("add up to the totals the report gives for all of them", () => {
    const all = sumPlatforms(summary.platforms);
    assert.equal(all.checked, summary.overall.checked);
    assert.equal(all.cited, summary.overall.cited);
    assert.equal(all.mentioned, summary.overall.mentioned);
    assert.equal(partsOf(all), all.checked);
    assert.deepEqual([all.failed, all.skipped], [1, 1]);
    const domains = summary.topDomains.reduce((n, d) => n + d.citations, 0);
    assert.equal(domains, summary.totalCitations, "the sites' citations are all of them");
    for (const d of summary.topDomains) assert.equal(Object.values(d.byPlatform).reduce((n, v) => n + v, 0), d.citations, d.domain);
  });

  it("give a rate of the answers, and none without an answer", () => {
    assert.equal(answerRate(summary.platforms[0]), 1 / 3, "the keyword with no AI answer isn't an answer");
    assert.equal(answerRate({ cited: 0, answered: 0 }), null);
  });
});

describe("ratePoints", () => {
  const run = (id: string, byPlatform: TrendPoint["byPlatform"]): TrendPoint => ({ runId: id, at: `2026-11-0${id}T00:00:00.000Z`, kind: "all", keywords: 10, byPlatform, overallShare: 0.1, cited: 1 });
  const trend = [
    run("1", { gemini: { cited: 2, checked: 10, share: 0 } }),
    run("2", { gemini: { cited: 9, checked: 30, share: 0 }, chatgpt: { cited: 1, checked: 4, share: 0 } }),
    run("3", { gemini: { cited: 0, checked: 0, share: 0 }, chatgpt: { cited: 2, checked: 4, share: 0 } }),
    run("4", { gemini: { cited: 15, checked: 30, share: 0 } }),
  ];

  it("is the share of what was checked, so more keywords isn't a rise", () => {
    const points = ratePoints(trend, "gemini");
    assert.deepEqual(points.map((p) => p && [p.cited, p.checked, p.rate, p.delta]), [[2, 10, 0.2, null], [9, 30, 0.3, 10], null, [15, 30, 0.5, null]]);
  });

  it("leaves a gap where a platform wasn't checked, and compares only with the run before", () => {
    assert.deepEqual(ratePoints(trend, "chatgpt").map((p) => p && [p.rate, p.delta]), [null, [0.25, null], [0.5, 25], null]);
    assert.deepEqual(ratePoints(trend, "claude" as VisPlatform), [null, null, null, null]);
    assert.deepEqual(stretches(ratePoints(trend, "gemini")).map((s) => [s.from, s.points.length]), [[0, 2], [3, 1]]);
  });
});

describe("scaleTop", () => {
  it("is the next round tenth, never less than any rate", () => {
    assert.equal(scaleTop([0.35, 0.17]), 0.4);
    assert.equal(scaleTop([0.3]), 0.3, "a rate already on a tenth");
    assert.equal(scaleTop([0.1 + 0.2]), 0.3, "0.30000000000000004 is 30%");
    assert.equal(scaleTop([1]), 1);
    assert.equal(scaleTop([]), 0.1);
    assert.equal(scaleTop([0]), 0.1, "never an empty scale");
    for (let n = 0; n <= 60; n += 1) assert.ok(scaleTop([n / 60]) >= n / 60 - 1e-3, `${n} of 60`);
  });
});

describe("squares", () => {
  it("is one for each keyword, up to 100", () => {
    assert.deepEqual(squares(31, 60), { filled: 31, total: 60, each: "keyword" });
    assert.deepEqual(squares(0, 0), { filled: 0, total: 0, each: "keyword" });
    assert.deepEqual(squares(100, 100), { filled: 100, total: 100, each: "keyword" });
  });
  it("is one for each 1% of more, and never rounds to none or all", () => {
    assert.deepEqual(squares(620, 2480), { filled: 25, total: 100, each: "percent" });
    assert.equal(squares(1, 2480).filled, 1);
    assert.equal(squares(2479, 2480).filled, 99);
    assert.equal(squares(2480, 2480).filled, 100);
    assert.equal(squares(0, 2480).filled, 0);
  });
});
