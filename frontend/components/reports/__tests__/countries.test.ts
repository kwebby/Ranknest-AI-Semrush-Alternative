// The world map (countries.ts): every tile is a real country and appears once, and every row of
// Search Console data is either on the map or under "Other countries", so no visits are lost.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { DimensionRow } from "@/lib/gsc/types";
import { MAP_COLUMNS, MAP_ROWS, MAP_TILES, countryCode, countryName, splitByTile } from "../countries";

const row = (key: string, clicks: number, impressions = clicks * 10): DimensionRow => ({ key, clicks, impressions, ctr: 0.1, position: 5 });

// The countries the app has always named.
const NAMED =
  "usa ind gbr can aus deu fra esp ita nld bra mex jpn chn kor rus idn pak bgd nga zaf egy tur sau are isr swe nor dnk fin pol prt irl che aut bel grc cze rou hun ukr phl vnm tha mys sgp nzl arg col chl per ven lka npl ken gha mar dza twn hkg hrv srb svk svn bgr ltu lva est isl lux qat kwt omn bhr jor lbn irq uzb kaz ecu bol pry ury cri pan gtm dom tun eth tza uga mmr khm".split(" ");

describe("the tile map", () => {
  it("has a known country on every tile, each only once and inside the grid", () => {
    assert.ok(MAP_TILES.length > 150, `${MAP_TILES.length} tiles`);
    for (const tile of MAP_TILES) {
      assert.ok(tile.key, `${tile.code} isn't a known country code`);
      assert.equal(countryCode(tile.key), tile.code);
      assert.ok(tile.column >= 1 && tile.column <= MAP_COLUMNS && tile.row >= 1 && tile.row <= MAP_ROWS);
    }
    assert.equal(new Set(MAP_TILES.map((t) => t.code)).size, MAP_TILES.length, "a country appears twice");
    assert.equal(new Set(MAP_TILES.map((t) => `${t.column},${t.row}`)).size, MAP_TILES.length, "two countries share a place");
  });

  it("has a tile for every country the app names", () => {
    const keys = new Set(MAP_TILES.map((t) => t.key));
    assert.deepEqual(NAMED.filter((key) => !keys.has(key)), []);
  });
});

describe("country names and codes", () => {
  it("reads Search Console's codes in either case", () => {
    assert.equal(countryName("usa"), "United States");
    assert.equal(countryName("GBR"), "United Kingdom");
    assert.equal(countryCode("Nzl"), "NZ");
  });
  it("names countries outside the app's own list, and unknown ones", () => {
    assert.equal(countryName("fji"), "Fiji");
    assert.equal(countryName("zzz"), "Unknown region");
    assert.equal(countryCode("zzz"), null);
    assert.equal(countryName("qqq"), "QQQ");
  });
});

describe("splitByTile", () => {
  it("puts every row in exactly one list, so the totals don't change", () => {
    const rows = [row("usa", 8912), row("zzz", 41), row("mco", 12), row("FRA", 300), row("qqq", 7), row("xkk", 3), row("ind", 0, 900)];
    const { onMap, others } = splitByTile(rows);
    assert.equal(onMap.length + others.length, rows.length);
    const sum = (list: DimensionRow[], key: "clicks" | "impressions") => list.reduce((s, r) => s + r[key], 0);
    const all = [...onMap.map((m) => m.row), ...others];
    assert.equal(sum(all, "clicks"), sum(rows, "clicks"));
    assert.equal(sum(all, "impressions"), sum(rows, "impressions"));
    assert.deepEqual(others.map((r) => r.key), ["zzz", "mco", "qqq", "xkk"]);
  });

  it("keeps a country that comes up twice", () => {
    const { onMap, others } = splitByTile([row("usa", 10), row("USA", 4)]);
    assert.deepEqual(onMap.map((m) => m.row.clicks), [10]);
    assert.deepEqual(others.map((r) => r.clicks), [4]);
  });

  it("lists the most clicks first, and copes with no data", () => {
    assert.deepEqual(splitByTile([row("deu", 5), row("usa", 50), row("fra", 20)]).onMap.map((m) => m.row.key), ["usa", "fra", "deu"]);
    assert.deepEqual(splitByTile([]), { onMap: [], others: [] });
  });
});
