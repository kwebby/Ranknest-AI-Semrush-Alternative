// The free half of a gap check: the score the page explains (volume × ease × competitors ranking ×
// distance from page 1), the local-intent filter, and the merge of each competitor's list with yours.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { distanceOf, gapSummary, localReason, localTerms, opportunities, scoreOf, type GapRow, type GapRunData } from "../types";

const business = { city: "Austin", category: "Dentist", categories: ["Dentist", "Cosmetic dentist"], keywords: ["dentist", "emergency dentist", "teeth whitening austin"] };

const row = (keyword: string, volume: number, kd: number | null, position: number | null): GapRow => ({ keyword, volume, kd, intent: "commercial", cpc: null, position, url: "" });

describe("the score", () => {
  it("measures distance from page 1 in pages, ÷ 10", () => {
    assert.equal(distanceOf(null), 1);
    assert.equal(distanceOf(11), 0.1);
    assert.equal(distanceOf(20), 0.1);
    assert.equal(distanceOf(21), 0.2);
    assert.equal(distanceOf(100), 0.9);
    assert.equal(distanceOf(7), 0);
  });

  it("multiplies volume, ease, competitors ranking and distance; unknown difficulty counts as 50", () => {
    assert.equal(scoreOf({ volume: 1000, kd: 20, ranking: 2, you: null }), 1600);
    assert.equal(scoreOf({ volume: 1000, kd: null, ranking: 1, you: null }), 500);
    assert.equal(scoreOf({ volume: 1000, kd: 0, ranking: 3, you: 35 }), 900);
    assert.equal(scoreOf({ volume: 1000, kd: 100, ranking: 3, you: null }), 0);
  });
});

describe("local intent", () => {
  const terms = localTerms(business);

  it("knows the town, near me, the category in its usual forms, and the services followed", () => {
    assert.equal(localReason("dentist austin tx", terms), "city");
    assert.equal(localReason("dentist open now", terms), "near me");
    assert.equal(localReason("pediatric dentists", terms), "category");
    assert.equal(localReason("dental implants cost", terms), "category");
    assert.equal(localReason("cosmetic dentistry", terms), "category");
    assert.equal(localReason("teeth whitening kit", terms), "service");
    assert.equal(localReason("how to floss", terms), null);
    assert.equal(localReason("austinite", terms), null);
  });
});

describe("the opportunity table", () => {
  const data: GapRunData = {
    you: "brightsmiledental.example", locationName: "United States", languageCode: "en",
    competitors: [{ domain: "a.com", name: "A", cid: "1", from: "map" }, { domain: "b.com", name: "B", cid: "2", from: "map" }, { domain: "c.com", name: null, cid: null, from: "typed" }],
    parts: {
      "a.com": { status: "done", rows: [row("emergency dentist austin", 900, 30, 2), row("Dental Implants Cost", 400, 60, 8), row("how to floss", 5000, 10, 4)], cost: 0.02 },
      "b.com": { status: "done", rows: [row("emergency dentist austin", 880, null, 5), row("teeth whitening", 300, 20, 11)], cost: 0.02 },
      "c.com": { status: "failed", rows: [], cost: 0, error: "DataForSEO: timeout" },
    },
    own: { status: "done", rows: [row("dentist near me", 12000, 70, 34), row("dental implants cost", 400, 60, 15), row("best dentist", 500, 40, 4)], cost: 0.01 },
  };

  it("merges keywords across lists, counts who ranks, and marks failed parts as unknown", () => {
    const { rows, all, local } = opportunities(data, business);
    const by = new Map(rows.map((r) => [r.keyword.toLowerCase(), r]));
    const ed = by.get("emergency dentist austin")!;
    assert.deepEqual(ed.positions, { "a.com": 2, "b.com": 5 });
    assert.ok(!("c.com" in ed.positions), "a part that failed says nothing about the keyword");
    assert.equal(ed.ranking, 2);
    assert.equal(ed.kind, "missing");
    assert.equal(ed.kd, 30);
    assert.equal(ed.score, Math.round(900 * 0.7 * 2 * 1));
    // In your list at 15 and in A's: one row, "behind", A's position kept, distance 0.1.
    const imp = by.get("dental implants cost")!;
    assert.equal(imp.you, 15);
    assert.equal(imp.kind, "behind");
    assert.equal(imp.positions["a.com"], 8);
    assert.equal(imp.positions["b.com"], null);
    assert.equal(imp.distance, 0.1);
    // Page 1 for you is no gap.
    assert.ok(!by.has("best dentist"));
    assert.equal(all, 5);
    assert.equal(local, 4);
  });

  it("sorts by score, and filters to local keywords when asked", () => {
    const { rows } = opportunities(data, business, { localOnly: true });
    assert.ok(rows.every((r) => r.local !== null));
    assert.ok(!rows.some((r) => r.keyword === "how to floss"));
    for (let i = 1; i < rows.length; i++) assert.ok(rows[i - 1].score >= rows[i].score);
  });

  it("flags keywords that are also map-pack gaps", () => {
    const { rows } = opportunities(data, business, { mapGaps: ["Emergency  Dentist Austin"] });
    assert.equal(rows.find((r) => r.keyword === "emergency dentist austin")?.mapGap, true);
    assert.equal(rows.filter((r) => r.mapGap).length, 1);
  });

  it("summarises for the Overview: local gaps, competitors that answered, every keyword", () => {
    assert.deepEqual(gapSummary(data, business), { gaps: 4, competitors: 2, keywords: 5 });
  });
});
