// Keyword gaps over time: what closed and opened between two checks, who beats you on most keywords, the
// words for the change, and the trimmed data the timeline is sent.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { beaters, changeWords, gapChange, trimmed } from "../history";
import { opportunities, type GapRow, type GapRunData } from "../types";

const business = { city: "Austin", category: "Dentist", categories: ["Dentist"], keywords: ["dentist"] };
const row = (keyword: string, position: number | null, volume = 500): GapRow => ({ keyword, volume, kd: 30, intent: "commercial", cpc: null, position, url: `https://x.example/${keyword}` });
const check = (a: GapRow[], b: GapRow[], own: GapRow[]): GapRunData => ({
  you: "me.com", locationName: "United States", languageCode: "en",
  competitors: [{ domain: "a.com", name: "A", cid: "1", from: "map" }, { domain: "b.com", name: "B", cid: null, from: "typed" }],
  parts: { "a.com": { status: "done", rows: a, cost: 0 }, "b.com": { status: "done", rows: b, cost: 0 } },
  own: { status: "done", rows: own, cost: 0 },
});

describe("gaps over time", () => {
  const before = opportunities(check([row("dentist austin", 2), row("dentist near me", 5)], [row("dentist near me", 9)], [row("emergency dentist austin", 18)]), business).rows;
  const now = opportunities(check([row("dentist near me", 4), row("dentist 78704", 3)], [], [row("emergency dentist austin", 12)]), business).rows;

  it("says which gaps closed and which opened", () => {
    assert.deepEqual(gapChange(before, now), { closed: ["dentist austin"], opened: ["dentist 78704"] });
    assert.equal(changeWords(gapChange(before, now), "Dec 5"), "1 gap closed, 1 new since Dec 5");
    assert.equal(changeWords({ closed: [], opened: [] }, "Dec 5"), null);
  });

  it("ranks competitors by the keywords they beat you on", () => {
    assert.deepEqual(beaters(check([], [], []), before).map((b) => [b.domain, b.beats]), [["a.com", 2], ["b.com", 1]]);
    assert.deepEqual(beaters(check([], [], []), now).map((b) => [b.domain, b.beats]), [["a.com", 2], ["b.com", 0]]);
  });

  it("sends the timeline every row without its page address", () => {
    const t = trimmed(check([row("x", 1)], [], [row("y", 20)]));
    assert.equal(t.parts["a.com"].rows[0].url, "");
    assert.equal(t.own!.rows[0].url, "");
    assert.equal(t.parts["a.com"].rows[0].keyword, "x");
  });
});
