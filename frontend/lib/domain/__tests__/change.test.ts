// How a keyword's place has changed, in Competitor Analysis: the table, its details, notes and export,
// and the rows AI chat reads. DataForSEO's earlier place counts everything on the results page, and
// the position shown counts only organic results, so the two must never be compared or mixed.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { organicItem, positionText } from "@/components/domain/items";
import { Moved } from "@/components/domain/marks";
import { demoKeywordRows } from "../demo";
import { toKeywordRow } from "../mappers";
import type { DomainKeywordRow, RawRankedKeywordItem, RawSerpItem } from "../types";

type Changes = NonNullable<RawSerpItem["rank_changes"]>;
/** A row as DataForSEO sends it: the organic position, the place on the whole page, and what it says changed. */
const row = (group: number | undefined, page: number | undefined, changes: Changes | Record<string, unknown> = {}, lost = false): DomainKeywordRow =>
  toKeywordRow({
    keyword_data: { keyword: "winter tents" },
    ranked_serp_element: { is_lost: lost, serp_item: { rank_group: group, rank_absolute: page, rank_changes: changes as Changes } },
  } as RawRankedKeywordItem);
/** What the table's cell shows beside the position. */
const cell = (r: DomainKeywordRow) => renderToStaticMarkup(createElement(Moved, { row: r })).replace(/<[^>]*>/g, "");
const all = (r: DomainKeywordRow) => [r.position, r.posChange, r.moved, cell(r), positionText(r)];

const UP = { is_new: false, is_up: true, is_down: false };
const DOWN = { is_new: false, is_up: false, is_down: true };
const SAME = { is_new: false, is_up: false, is_down: false };

describe("a keyword's change", () => {
  it("down: 5th of the organic results, and from 6th to 7th on the page", () => {
    assert.deepEqual(all(row(5, 7, { ...DOWN, previous_rank_absolute: 6 })), [5, "down", -1, "down 1", "5 (down 1 on the whole results page)"]);
  });

  it("down, when the earlier place happens to equal the position", () => {
    assert.deepEqual(all(row(7, 8, { ...DOWN, previous_rank_absolute: 7 })), [7, "down", -1, "down 1", "7 (down 1 on the whole results page)"]);
  });

  it("up, however far apart the two kinds of number are", () => {
    assert.deepEqual(all(row(4, 9, { ...UP, previous_rank_absolute: 12 })), [4, "up", 3, "up 3", "4 (up 3 on the whole results page)"]);
    assert.deepEqual(all(row(2, 11, { ...UP, previous_rank_absolute: 14 })), [2, "up", 3, "up 3", "2 (up 3 on the whole results page)"]);
  });

  it("unchanged: nothing is shown", () => {
    assert.deepEqual(all(row(3, 6, { ...SAME, previous_rank_absolute: 6 })), [3, null, 0, "", "3"]);
  });

  it("new: it has no earlier place, even if one is sent", () => {
    for (const previous_rank_absolute of [undefined, null, 9]) {
      assert.deepEqual(all(row(8, 10, { is_new: true, previous_rank_absolute })), [8, "new", null, "New", "8 (new)"]);
    }
  });

  it("lost: it says so, and its position is the last one", () => {
    assert.equal(positionText(row(12, 15, { ...DOWN, previous_rank_absolute: 11 }, true)), "12 (lost)");
  });

  it("with no number of the same kind to compare, no change is shown, whatever DataForSEO says", () => {
    const missing = [undefined, null, 0, -4, 6.5, Number.NaN, "6"];
    for (const flags of [UP, DOWN, SAME]) {
      for (const previous_rank_absolute of missing) {
        assert.deepEqual(all(row(5, 7, { ...flags, previous_rank_absolute })), [5, null, null, "", "5"], `no earlier place: ${String(previous_rank_absolute)}`);
      }
      for (const page of missing) {
        const r = row(5, page as number | undefined, { ...flags, previous_rank_absolute: 6 });
        assert.deepEqual(all(r), [5, null, null, "", "5"], `no place now: ${String(page)}`);
      }
    }
    assert.deepEqual(all(toKeywordRow({})), [0, null, null, "", "0"]);
  });

  it("the numbers decide which way it moved, not DataForSEO's own word", () => {
    assert.deepEqual(all(row(5, 7, { ...UP, previous_rank_absolute: 6 })), [5, "down", -1, "down 1", "5 (down 1 on the whole results page)"]);
    assert.deepEqual(all(row(5, 7, { ...DOWN, previous_rank_absolute: 9 })), [5, "up", 2, "up 2", "5 (up 2 on the whole results page)"]);
    assert.deepEqual(all(row(5, 7, { ...UP, previous_rank_absolute: 7 })), [5, null, 0, "", "5"]);
  });

  it("the position itself is what it always was: organic, or the page's place when there's no other", () => {
    assert.deepEqual([row(5, 7).position, row(undefined, 7).position, row(0, 7).position, row(5, undefined).position], [5, 7, 7, 5]);
    // Then the position is a page place, but it's still compared the same way.
    assert.deepEqual(all(row(undefined, 7, { ...DOWN, previous_rank_absolute: 6 })), [7, "down", -1, "down 1", "7 (down 1 on the whole results page)"]);
  });
});

describe("an earlier place on the page is never shown as an earlier position", () => {
  /** Everything anyone can read or copy from a row. Not the arrow's drawing, which has sizes in it. */
  const everywhere = (r: DomainKeywordRow) => {
    const tooltip = /title="([^"]*)"/.exec(renderToStaticMarkup(createElement(Moved, { row: r })))?.[1];
    return JSON.stringify([r, organicItem(r), cell(r), tooltip]);
  };

  it("in any row, note, cell or tooltip", () => {
    for (let before = 20; before < 100; before += 1) {
      for (const page of [before + 1, before - 1]) {
        const r = row(5, page, { ...(page > before ? DOWN : UP), previous_rank_absolute: before });
        assert.doesNotMatch(everywhere(r), new RegExp(`\\b${before}\\b`), `the earlier place, ${before}`);
      }
    }
  });

  it("so AI chat, which only says \"from #N\" when there's an earlier position, never says it", () => {
    for (const flags of [UP, DOWN, SAME, { is_new: true }]) {
      assert.equal(row(5, 7, { ...flags, previous_rank_absolute: 6 }).prevPosition, null);
    }
    assert.ok(demoKeywordRows().every((r) => r.prevPosition === null));
  });

  it("nor for rows loaded before this, whose only earlier number is of the wrong kind", () => {
    const old = (posChange: DomainKeywordRow["posChange"]) => {
      const { moved: _moved, ...rest } = row(5, 7);
      return { ...rest, posChange, prevPosition: 6 } as DomainKeywordRow;
    };
    for (const change of ["up", "down"] as const) assert.deepEqual([cell(old(change)), positionText(old(change))], ["", "5"]);
    assert.deepEqual([cell(old("new")), positionText(old("new"))], ["New", "5 (new)"]);
  });
});

describe("what's shown", () => {
  it("says what the number counts, for a pointer", () => {
    assert.match(renderToStaticMarkup(createElement(Moved, { row: row(5, 7, { previous_rank_absolute: 9 }) })), /title="Up and down count places on the whole results page, including features and ads\. The position counts only organic results\."/);
  });

  it("the demo has each kind of change, worked out the same way", () => {
    const rows = demoKeywordRows();
    assert.deepEqual([...new Set(rows.map((r) => r.posChange))].sort(), [null, "down", "new", "up"].sort());
    for (const r of rows) {
      const want = r.posChange === "new" ? null : r.posChange === "up" ? 1 : r.posChange === "down" ? -1 : 0;
      assert.equal(r.moved == null ? null : Math.sign(r.moved), want, r.keyword);
    }
  });
});
