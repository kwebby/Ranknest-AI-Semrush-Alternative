// The Keywords board shows the batch the price card is for. It's checked against the app's own planRun:
// the same keywords in the same order, for every kind of batch. Its counts match "checked" and "to go",
// and a failed check is never counted as checked.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { batchProgress, isDone, needsCheck } from "@/lib/geo/visibility/batch";
import { byTop } from "@/lib/geo/visibility/keywords";
import { pageOf } from "@/lib/geo/visibility/report";
import { planRun } from "@/lib/geo/visibility/runner";
import type { VisKeyword, VisPlatform } from "@/lib/geo/visibility/types";
import { PAGE_ROWS, POOL_ROWS, afterBatch, isNextBatch, laneCounts, sentTo, splitNext, splitPool, type BatchChoice } from "../track/board";

const PLATFORMS: VisPlatform[] = ["ai_mode", "chatgpt"];
const DAY = "2026-11-24T09:00:00.000Z";
/** 350 keywords: the first 60 are checked everywhere, and the next 10 only on AI Mode (their ChatGPT checks failed). */
const set: VisKeyword[] = Array.from({ length: 350 }, (_, i) => {
  const checkedOn: VisKeyword["checkedOn"] = i < 60 ? { ai_mode: DAY, chatgpt: DAY } : i < 70 ? { ai_mode: DAY } : undefined;
  const impressions = 10_000 - i * 20;
  return {
    key: `k${i}`, keyword: `K${i}`, sources: ["gsc"], branded: false, lang: null, impressions, clicks: 1, position: 5,
    // Every third checked keyword's impressions changed a lot since.
    checkedImpressions: checkedOn ? (i % 3 ? impressions : 10) : null,
    volume: null, rank: null, url: null, aioCited: null, checkedOn, checkedAt: checkedOn ? DAY : null,
  };
});
const languages = { languages: async () => null };

/** What the app would really send. */
const plan = (c: BatchChoice) =>
  planRun({ keywords: set, filter: {}, selection: { mode: c.mode, top: c.top }, kind: c.kind, platforms: PLATFORMS, queue: "standard", languageCode: "en", skipChecked: isNextBatch(c) }, languages);

/** The keywords route's answer: the set in the run's order, a page at a time. */
const read = (done: "unchecked" | "all", page = 1, size = PAGE_ROWS) =>
  pageOf([...set].filter((k) => done === "all" || needsCheck(k, PLATFORMS)).sort(byTop), page, size);

/** What the board would show for a choice, read the way it reads it. */
function board(c: BatchChoice) {
  if (!isNextBatch(c)) {
    const { batch, rest } = splitPool(read("all", 1, POOL_ROWS).rows, c);
    return { batch, waiting: rest };
  }
  const after = afterBatch(c);
  return splitNext(c, read("unchecked").rows, after && after.page > 1 ? read("unchecked", after.page) : null);
}

const choices: BatchChoice[] = (["top", "all"] as const).flatMap((mode) =>
  [1, 10, 50, 99, 100, 101, 150, 250, 289, 290, 291, 500, 60_000].flatMap((top) => [
    { mode, top, recheck: false, kind: "all" as const },
    { mode, top, recheck: true, kind: "all" as const },
    { mode, top, recheck: false, kind: "changed" as const },
  ]),
);

describe("the board's batch", () => {
  it("is exactly what a run would check, in its order", async () => {
    for (const c of choices) {
      const real = (await plan(c)).keywords.map((k) => k.key);
      const shown = board(c);
      const keys = shown.batch.map((k) => k.key);
      assert.ok(keys.length > 0, JSON.stringify(c));
      assert.deepEqual(keys, real.slice(0, keys.length), JSON.stringify(c));
      // It has all of it, or at least a whole page of it: more than its 40 cards.
      assert.ok(keys.length === real.length || keys.length >= PAGE_ROWS, JSON.stringify(c));
    }
  });

  it("never shows a keyword as waiting when it's in the batch", async () => {
    for (const c of choices) {
      const real = new Set((await plan(c)).keywords.map((k) => k.key));
      for (const k of board(c).waiting) assert.ok(!real.has(k.key), `${k.key} ${JSON.stringify(c)}`);
    }
  });

  it("shows nothing waiting when the server answers a page past the end with the last one", () => {
    const c = { mode: "top" as const, top: 500 };
    const later = read("unchecked", afterBatch(c)!.page);
    assert.equal(later.page, 3, "it asked for page 6");
    assert.deepEqual(splitNext(c, read("unchecked").rows, later).waiting, []);
  });
});

describe("laneCounts", () => {
  const progress = { ...batchProgress(set, PLATFORMS), notFetched: 0 };

  it("agree with the app's checked and to go, and a failed check is still to go", () => {
    assert.deepEqual([progress.checked, progress.toGo], [60, 290], "the 10 whose ChatGPT check failed are to go");
    for (const k of set.slice(60, 70)) {
      assert.equal(isDone(k, PLATFORMS), false);
      assert.deepEqual(sentTo(k, PLATFORMS, true, []), ["chatgpt"], "and only that check is sent again");
    }
  });

  it("add up, for every batch", async () => {
    for (const c of choices) {
      const batch = (await plan(c)).keywords.length;
      const next = isNextBatch(c);
      const lanes = laneCounts(next, batch, progress);
      assert.equal(lanes.batch, batch, "the price card's own number");
      assert.equal(lanes.batch + lanes.waiting + lanes.skipped + (next ? lanes.unanswered : 0), set.length, JSON.stringify(c));
      if (next) {
        assert.equal(lanes.skipped, progress.checked);
        assert.equal(lanes.batch + lanes.waiting, progress.toGo, "in the batch and waiting are what's to go");
      } else assert.equal(lanes.skipped, 0, "a re-check skips none");
    }
  });

  it("counts keywords Labs hasn't sent yet as to go, and unanswered ones apart", () => {
    const lanes = laneCounts(true, 50, { checked: 5, toGo: 20, unanswered: 3, notFetched: 400 });
    assert.deepEqual(lanes, { batch: 50, waiting: 370, skipped: 5, unanswered: 3 });
    assert.equal(laneCounts(true, 900, { checked: 5, toGo: 20, unanswered: 0, notFetched: 0 }).waiting, 0, "never below zero while a new price loads");
  });
});

describe("sentTo", () => {
  it("leaves out platforms with a result, and checks the run would skip", () => {
    const skipped = [{ key: "k61", keyword: "K61", platform: "chatgpt" as const, reason: "language" }];
    assert.deepEqual(sentTo(set[100], PLATFORMS, true, skipped), PLATFORMS);
    assert.deepEqual(sentTo(set[61], PLATFORMS, true, skipped), []);
    assert.deepEqual(sentTo(set[0], PLATFORMS, false, []), PLATFORMS, "a re-check sends them all again");
  });
  it("adds up to the checks the price card counts", async () => {
    for (const c of choices) {
      const p = await plan(c);
      const next = isNextBatch(c);
      const sent = p.keywords.reduce((n, k) => n + sentTo(k, PLATFORMS, next, p.skipped).length, 0);
      // The impressions re-check sends every platform again; only the next batch leaves some out.
      assert.equal(sent, p.estimate.checks, JSON.stringify(c));
    }
  });
});
