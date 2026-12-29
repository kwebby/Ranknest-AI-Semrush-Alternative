// Prompt Research's treemap (mapLayout.ts): areas match the volumes, nothing is lost or overlaps, small
// prompts share a tile that can be pressed, and a label is shown only when all of it fits.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PromptCard, PromptCategory } from "@/lib/geo/types";
import { GAP, HEAD, MIN_AREA, cut, figureOf, fitOf, labelOf, layoutPromptMap, linesOf, type PromptMap } from "../mapLayout";
import { difficultyText, exportData, intentText, levelOf, rowsOf, savedQuery, trendText } from "../model";
import { research } from "@/components/airesponses/__tests__/server";

const measure = (text: string, size: number) => text.length * size * 0.55;
const card = (prompt: string, aiSearchVolume: number | null, over: Partial<PromptCard> = {}): PromptCard => ({ prompt, category: "", aiSearchVolume, trendPct: 5, history: [1, 2], intent: "informational", intentConfidence: 0.8, wordCount: 2, difficulty: 40, ...over });
const category = (name: string, volumes: (number | null)[]): PromptCategory => ({ name, count: volumes.length, totalAiVolume: 0, avgDifficulty: 40, cards: volumes.map((v, i) => card(`how to choose ${name} number ${i}`, v)) });
const REAL = [
  category("How-tos", [598, 485, 229, 147, 136, 88, 39, 37]),
  category("Questions", [1729, 1063, 959, 832, 379, 181, 31]),
  category("Comparisons", [1918, 363, 256, 20, 19, 12, 10, 2]),
  category("Best", [1914, 1847, 1303, 1021, 900, 151, 108, 40]),
  category("Definitions", [115, 80, 72, 41, 40, 28, 22, 10]),
];
const SIZES: [number, number][] = [[860, 420], [1140, 520], [690, 300], [360, 300]];

function check(map: PromptMap, categories: PromptCategory[], w: number, h: number) {
  const prompts = map.tiles.flatMap((t) => t.rows.map((r) => r.key));
  assert.equal(new Set(prompts).size, prompts.length, "each prompt has one tile");
  assert.equal(prompts.length + map.missing, rowsOf(categories).length, "none is lost");
  for (const t of map.tiles) assert.ok(t.x >= -0.01 && t.y >= -0.01 && t.x + t.w <= w + 0.01 && t.y + t.h <= h + 0.01, `${t.key} is inside the map`);
  for (const a of map.tiles)
    for (const b of map.tiles) {
      if (a === b) continue;
      const across = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const down = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      assert.ok(across < 0.01 || down < 0.01, "no two tiles overlap");
    }
}

describe("the treemap", () => {
  it("has every prompt once, in its place, at any size", () => {
    for (const [w, h] of SIZES)
      for (const list of [REAL, [REAL[2]], [category("One", [5])], [category("A", [1, 1]), category("B", [100000])]]) check(layoutPromptMap(list, w, h, measure), list, w, h);
  });

  it("gives each prompt in a category an area in proportion to its volume", () => {
    const map = layoutPromptMap(REAL, 860, 420, measure);
    for (const name of REAL.map((c) => c.name)) {
      const tiles = map.tiles.filter((t) => t.category === name);
      const scale = tiles.map((t) => (t.w * t.h) / t.rows.reduce((sum, r) => sum + (r.card.aiSearchVolume ?? 0), 0));
      for (const s of scale) assert.ok(Math.abs(s / scale[0] - 1) < 0.001, name);
    }
  });

  it("puts prompts too small to press together, biggest first, in a tile that's big enough", () => {
    for (const [w, h] of SIZES) {
      const map = layoutPromptMap(REAL, w, h, measure);
      const shared = map.tiles.filter((t) => t.rows.length > 1);
      assert.ok(shared.length > 0);
      for (const t of shared) {
        const volumes = t.rows.map((r) => r.card.aiSearchVolume ?? 0);
        assert.deepEqual(volumes, [...volumes].sort((a, b) => b - a));
        assert.equal(labelOf(t.rows), `${t.rows.length} more`);
      }
      for (const t of map.tiles) {
        const alone = map.tiles.filter((x) => x.category === t.category).length <= 2;
        assert.ok(alone || t.w * t.h >= MIN_AREA - 0.01, `${t.key}: ${t.w * t.h}`);
      }
    }
  });

  it("only shows words that all fit, and never cuts one short", () => {
    for (const [w, h] of SIZES) {
      const map = layoutPromptMap(REAL, w, h, measure);
      for (const t of map.tiles) {
        if (t.fit === "none") continue;
        const large = t.fit === "large";
        const size = large ? 13 : 11;
        const lines = linesOf(labelOf(t.rows), t.fit === "small" ? figureOf(t.rows, map.equal) : "", size, t.w - GAP - 17, measure);
        assert.ok(lines * (large ? 17 : 13) + (large ? 19 : 0) <= t.h - GAP - 10 + 0.01, `${t.key} ${t.fit}`);
      }
      for (const c of map.categories) {
        const name = measure(c.name, 12);
        if (c.heading === "full" || c.heading === "name") assert.ok(name <= c.w - GAP * 2 - 13);
        if (c.heading === "blank") assert.ok(name > c.w - GAP * 2 - 13);
      }
    }
    const box = { x: 0, y: 0, w: 60, h: 400 };
    assert.equal(fitOf("extraordinarily", "", box, measure), "none", "one word is wider than the tile");
    assert.equal(fitOf("a b", "9", { ...box, w: 200, h: 60 }, measure), "large");
    assert.equal(linesOf("one two three", "", 11, 45, measure), 2);
  });

  it("leaves out prompts with no volume, and says how many", () => {
    const list = [category("A", [10, null, 0, 5])];
    const map = layoutPromptMap(list, 600, 300, measure);
    assert.equal(map.missing, 2);
    assert.equal(map.equal, false);
    check(map, list, 600, 300);
  });

  it("makes every tile the same size when no prompt has a volume", () => {
    const list = [category("A", [null, null, null]), category("B", [null, 0])];
    const map = layoutPromptMap(list, 600, 300, measure);
    assert.deepEqual([map.equal, map.missing, map.tiles.length], [true, 0, 5]);
    const areas = map.tiles.filter((t) => t.category === "A").map((t) => Math.round(t.w * t.h));
    assert.equal(new Set(areas).size, 1);
  });

  it("draws nothing without a size, and a tiny category as one tile with no heading", () => {
    assert.deepEqual(layoutPromptMap(REAL, 0, 300, measure).tiles, []);
    assert.deepEqual(layoutPromptMap([], 300, 300, measure).tiles, []);
    assert.deepEqual(cut([{ item: 1, size: 0 }], { x: 0, y: 0, w: 10, h: 10 }), []);
    const map = layoutPromptMap([category("Big", [100000]), category("Tiny", [3, 2])], 600, 300, measure);
    const tiny = map.categories.find((c) => c.name === "Tiny")!;
    assert.equal(tiny.heading, "none");
    assert.deepEqual(map.tiles.filter((t) => t.category === "Tiny").map((t) => t.rows.length), [2]);
    assert.ok(HEAD > 0);
  });
});

describe("how a prompt's numbers are written", () => {
  it("uses words as well as signs", () => {
    assert.deepEqual([0, 29, 30, 59, 60, null, undefined].map(levelOf), ["Easy", "Easy", "Medium", "Medium", "Hard", null, null]);
    assert.equal(trendText(card("x", 5, { trendPct: 12 })), "12% up");
    assert.equal(trendText(card("x", 5, { trendPct: -4 })), "4% down");
    assert.equal(trendText(card("x", 5, { trendPct: 0 })), "No change");
    assert.equal(trendText(card("x", null, { trendPct: 12 })), null);
    assert.equal(difficultyText(card("x", 5, { difficulty: 61, difficultyEstimated: true })), "Hard · 61 *");
    assert.equal(difficultyText(card("x", 5, { difficulty: null })), "—");
    assert.equal(intentText(card("x", 5, { intent: "transactional", intentConfidence: 0.876 })), "Transactional 88%");
    assert.equal(intentText(card("x", 5, { intent: "unknown" })), "Unknown");
  });

  it("exports every prompt, as it always has", () => {
    const report = research();
    const { headers, rows } = exportData(report);
    assert.deepEqual(headers, ["Category", "Prompt", "AI search volume", "Intent", "Intent confidence", "Difficulty", "Difficulty label", "Word count", "Trend %"]);
    assert.equal(rows.length, report.totals.prompts);
    assert.equal(rows[1][2], "", "no volume is an empty cell, not 0");
  });

  it("finds a run by the key the server saves it under", () => {
    assert.equal(savedQuery("  Trekking Poles ", "United States", "EN"), "trekking poles::united states::en");
  });
});
