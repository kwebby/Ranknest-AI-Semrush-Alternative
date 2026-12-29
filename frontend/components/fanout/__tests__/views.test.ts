// The other views: the Grounding matrix only says "None" (no saved answer) when that's certain, the board shows the
// states that were asked for, Answer depth only says what was measured, and the timeline has every
// lookup and cost once.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { HistoryRow } from "@/lib/geo/fanout/history";
import type { PageRead } from "@/lib/geo/grounding/compare";
import type { GroundingRow } from "@/lib/geo/grounding/types";
import { depthText, depthTitle, depthsOf, numberPages, pageLabel } from "../grounding/depth";
import { LANES, keepsTogether, lanesFor, matrixOf } from "../grounding/views";
import { byDay, costText } from "../historyDays";

describe("the Grounding matrix", () => {
  const cell = (key: string, platform: string) => ({ id: `${platform}:${key}`, key, keyword: key, platform }) as unknown as GroundingRow;
  const rows = [cell("a", "ai_mode"), cell("a", "chatgpt"), cell("b", "chatgpt"), cell("c", "gemini")];
  const whole = (all: boolean, grouped: boolean, before: boolean, after: boolean) => matrixOf(rows, { all, grouped, more: { before, after } }).map((r) => r.whole);

  it("has each keyword once, in the table's order, with every answer", () => {
    const matrix = matrixOf(rows, { all: true, grouped: true, more: { before: false, after: false } });
    assert.deepEqual(matrix.map((r) => [r.key, Object.keys(r.cells)]), [["a", ["ai_mode", "chatgpt"]], ["b", ["chatgpt"]], ["c", ["gemini"]]]);
  });

  it("says None only when no answer can be on another page or filtered out", () => {
    assert.deepEqual(whole(true, true, false, false), [true, true, true]);
    assert.deepEqual(whole(true, true, true, false), [false, true, true], "the first keyword may have started on the page before");
    assert.deepEqual(whole(true, true, false, true), [true, true, false], "the last one may go on to the next page");
    assert.deepEqual(whole(false, true, false, false), [false, false, false], "a filter may have left some out");
    assert.deepEqual(whole(true, false, false, false), [false, false, false], "this order splits keywords up");
    assert.deepEqual([null, "keyword", "impressions", "state", "platform", "cited", "pool", "at"].map(keepsTogether), [true, true, true, false, false, false, false, false]);
  });
});

describe("the Grounding board", () => {
  it("shows the states that were asked for, what to fix first", () => {
    assert.deepEqual(lanesFor(""), [...LANES]);
    assert.deepEqual(lanesFor("fixable"), ["retrieved", "not_retrieved"]);
    for (const state of LANES) assert.deepEqual(lanesFor(state), [state]);
  });
});

describe("Answer depth", () => {
  const page = (ours: boolean, words: number | null, answerAt: number | null = null) => ({ url: `https://${ours ? "example.com" : `site-${words}-${answerAt}.example`}/`, ours, ok: words !== null, facts: words === null ? null : { words, answerAt } }) as unknown as PageRead;
  const depths = (...pages: PageRead[]) => depthsOf(numberPages(pages));

  it("numbers the cited pages, and never yours", () => {
    assert.deepEqual(numberPages([page(false, 10), page(true, 10), page(false, null), page(false, 20)]).map(pageLabel), ["Page 1", "Yours", "Page 2", "Page 3"]);
  });

  it("puts every page on one scale, and leaves out what couldn't be read", () => {
    const list = depths(page(true, 500, 100), page(false, 1000, 0), page(false, null), page(false, 250, null));
    assert.deepEqual(list.map((d) => [d.words, d.length, d.mark]), [[500, 0.5, 0.1], [1000, 1, 0], [250, 0.25, null]]);
    assert.deepEqual(depths(page(false, 0, 0)).map((d) => [d.length, d.mark]), [[0, 0]], "no division by zero");
  });

  it("says only what was measured", () => {
    const title = (...pages: PageRead[]) => depthTitle(depths(...pages));
    assert.equal(title(page(true, 900, 410), page(false, 900, 45), page(false, 900, 160)), "Your answer starts 410 words in. The cited pages answer within 160 words.");
    assert.equal(title(page(true, 900, 1), page(false, 900, 45)), "Your answer starts 1 word in. The cited page answers within 45 words.");
    assert.equal(title(page(true, 900, 0), page(false, 900, 0), page(false, 900, 0)), "Your page starts with its answer. Every cited page starts with its answer.");
    assert.equal(title(page(true, 900, null), page(false, 900, 20), page(false, 900, null)), "Your page never answers directly. 1 of the 2 cited pages answers directly, within 20 words.");
    assert.equal(title(page(true, 900, 5), page(false, 900, null), page(false, 900, null)), "Your answer starts 5 words in. No cited page answers directly.");
    assert.equal(title(page(false, 900, 30), page(false, 900, 0)), "The cited pages answer within 30 words", "without a page of yours");
    assert.equal(title(page(true, 900, 5), page(false, null)), "None of the cited pages could be read");
    assert.deepEqual([[410, 1880], [0, 527], [null, 1]].map(([at, words]) => depthText({ at, words: words! })), ["Answers after 410 of 1,880 words", "Starts with its answer, 527 words", "Never answers directly, 1 word"]);
  });
});

describe("the History timeline", () => {
  const lookup = (id: string, at: Date | string, cost: number | null = 0.0125) => ({ kind: cost === null ? "check" : "lookup", id, at: typeof at === "string" ? at : at.toISOString(), cost }) as unknown as HistoryRow;
  const now = new Date(2026, 11, 1, 12);

  it("has every row once, newest first, by the user's own days", () => {
    const rows = [lookup("old", new Date(2025, 4, 2, 9)), lookup("late", new Date(2026, 10, 28, 23, 59)), lookup("new", new Date(2026, 11, 1, 0, 1)), lookup("early", new Date(2026, 10, 28, 0, 1)), lookup("broken", "")];
    const days = byDay(rows, now);
    assert.deepEqual(days.map((d) => [d.day, d.rows.map((r) => r.id)]), [["2026-12-01", ["new"]], ["2026-11-28", ["late", "early"]], ["2025-05-02", ["old"]], ["", ["broken"]]]);
    assert.match(days[2].label, /2025/, "another year is named");
    assert.doesNotMatch(days[0].label, /2026/);
    assert.equal(days[3].label, "No date");
  });

  it("adds up what each day cost, and never charges for a check", () => {
    const day = new Date(2026, 10, 28, 9);
    assert.deepEqual(byDay([lookup("a", day), lookup("b", day, 0.1), lookup("c", day, null)], now).map((d) => d.cost), ["$0.113"]);
    assert.deepEqual(byDay([lookup("c", day, null)], now).map((d) => d.cost), ["From checks"]);
    assert.deepEqual([costText([]), costText([lookup("free", day, 0)]), costText(Array.from({ length: 3 }, (_, i) => lookup(`${i}`, day, 0.1)))], ["$0", "$0", "$0.30"]);
  });
});
