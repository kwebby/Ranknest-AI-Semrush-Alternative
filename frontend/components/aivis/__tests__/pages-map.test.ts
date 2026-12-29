// The map of your pages: its pages, platforms and links all add up to the same total however many are
// drawn, it never opens with text smaller than 11 px, and Fit (and only Fit) shows all of it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { CitedPageRow, VisPlatform } from "@/lib/geo/visibility/types";
import { EDGE, REST, TOP_ROOM, ZOOM, fitAll, linkWidth, openAt, pageLabel, pagesMap, spread, stack, zoomBy } from "../track/pagesMap";
import { bigMapSize } from "../track/PagesMaps";

const track = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../track");
const PLATFORMS: VisPlatform[] = ["ai_mode", "ai_overview", "chatgpt", "gemini"];
const rows: CitedPageRow[] = Array.from({ length: 31 }, (_, i) => {
  const byPlatform = { ai_mode: 1 + (i % 3), ...(i % 2 ? { chatgpt: 1 } : {}), ...(i === 4 ? { gemini: 2 } : {}) };
  return { url: `https://example.com/page-${i}`, citations: Object.values(byPlatform).reduce((n, v) => n + v, 0), keywords: 1, byPlatform, sample: [] };
});
const total = rows.reduce((n, r) => n + r.citations, 0);
const sum = (list: { citations: number }[]) => list.reduce((n, x) => n + x.citations, 0);

describe("pagesMap", () => {
  it("adds up to the same total, whatever is drawn", () => {
    for (const most of [1, 8, 29, 30, 31, 100]) {
      const model = pagesMap(rows, PLATFORMS, "example.com", most);
      assert.equal(model.total, total);
      assert.equal(sum(model.pages), total, `pages, ${most}`);
      assert.equal(sum(model.platforms), total, `platforms, ${most}`);
      assert.equal(sum(model.links), total, `links, ${most}`);
      assert.equal(model.pages.reduce((n, p) => n + p.pages, 0), rows.length, `every page once, ${most}`);
      for (const p of model.platforms) assert.equal(sum(model.links.filter((l) => l.platform === p.platform)), p.citations, p.platform);
      for (const p of model.pages) assert.equal(sum(model.links.filter((l) => l.page === p.id)), p.citations, p.id);
    }
  });

  it("puts the rest in one box, but never a single page", () => {
    const eight = pagesMap(rows, PLATFORMS, "example.com", 8);
    assert.equal(eight.pages.length, 9);
    assert.deepEqual([eight.pages[8].id, eight.pages[8].label, eight.pages[8].url, eight.pages[8].keywords], [REST, "23 more pages", null, null]);
    assert.ok(pagesMap(rows, PLATFORMS, "example.com", 30).pages.every((p) => p.url), "31 pages are all named");
    assert.deepEqual(pagesMap([], PLATFORMS, "example.com", 8).pages, []);
  });

  it("names pages by their path, and other hosts in full", () => {
    assert.equal(pageLabel("https://www.example.com/", "example.com"), "/ (home)");
    assert.equal(pageLabel("https://example.com/blog/tents?a=1", "www.example.com"), "/blog/tents?a=1");
    assert.equal(pageLabel("https://shop.example.com/", "example.com"), "shop.example.com");
    assert.equal(pageLabel("not a url", "example.com"), "not a url");
  });
});

describe("the Map view", () => {
  // The map's box at 980x640 (with and without the sidebar), at 1440x900, and smaller than the app ever is.
  const boxes = [{ width: 694, height: 396 }, { width: 860, height: 396 }, { width: 844, height: 558 }, { width: 400, height: 320 }];
  const models = [1, 5, 12, 31].map((n) => pagesMap(rows.slice(0, n), PLATFORMS, "example.com", 30));

  it("opens at full size, however big the map is, so its 11 px text stays 11 px", () => {
    for (const box of boxes)
      for (const model of models) {
        const at = openAt(bigMapSize(model, box), box);
        assert.ok(at.zoom * 11 >= 11, `${model.pages.length} pages in ${box.width}x${box.height} open at ${at.zoom}`);
        assert.ok(at.x >= EDGE && at.y >= TOP_ROOM, "from its top left corner, clear of the zoom buttons");
      }
  });

  it("uses no text smaller than 11 px", () => {
    for (const file of ["PagesMaps.tsx", "MapStage.tsx"]) {
      const sizes = [...readFileSync(path.join(track, file), "utf8").matchAll(/text-\[(\d+(?:\.\d+)?)px\]/g)].map((m) => Number(m[1]));
      assert.ok(sizes.length || file === "MapStage.tsx");
      for (const size of sizes) assert.ok(size >= 11, `${file}: ${size}px`);
    }
  });

  it("is never wider than the smallest window's map, so it only has to move up and down there", () => {
    for (const model of models) assert.ok(bigMapSize(model, boxes[0]).width + EDGE * 2 <= boxes[0].width);
  });

  it("shows all of it with Fit, never bigger than full size", () => {
    for (const box of boxes)
      for (const model of models) {
        const map = bigMapSize(model, box);
        const at = fitAll(map, box);
        assert.ok(at.zoom <= 1 && at.zoom >= ZOOM.least);
        if (at.zoom === ZOOM.least) continue;
        assert.ok(at.x + map.width * at.zoom <= box.width - EDGE + 0.01, "its right side");
        assert.ok(at.y + map.height * at.zoom <= box.height - EDGE + 0.01, "its bottom");
      }
  });

  it("keeps the Fit button, and only that button fits the map", () => {
    const stage = readFileSync(path.join(track, "MapStage.tsx"), "utf8");
    assert.match(stage, /<Scan aria-hidden \/> Fit/);
    assert.equal(stage.split("setFitted(true)").length - 1, 1);
    assert.match(stage, /title="Show the whole map"\s+onClick=\{\(\) => \{\s+setFitted\(true\);/);
    assert.match(stage, /useState\(false\);\s+const el = /, "it doesn't start fitted");
  });

  it("zooms around the pointer, within its limits", () => {
    const at = { x: 20, y: 60, zoom: 1 };
    const closer = zoomBy(at, 1.2, 220, 160);
    assert.ok(Math.abs((220 - closer.x) / closer.zoom - 200) < 1e-9, "the point under the pointer stays there");
    assert.equal(zoomBy(at, 100, 0, 0).zoom, ZOOM.most);
    assert.equal(zoomBy(at, 0.001, 0, 0).zoom, ZOOM.least);
  });
});

describe("where the boxes go", () => {
  it("never overlap", () => {
    const at = stack(5, 26, 8, 400);
    for (let i = 1; i < 5; i += 1) assert.equal(at(i) - at(i - 1), 34);
    assert.equal(at(0), (400 - 162) / 2);
    assert.equal(stack(20, 26, 8, 100)(0), 0, "taller than its space starts at the top");
    assert.deepEqual([0, 1, 2].map(spread(3, 40, 200)), [0, 80, 160]);
    assert.equal(spread(1, 40, 200)(0), 80);
  });
  it("and one citation is always a thin line", () => {
    assert.equal(linkWidth(1, 2, 12), 1.5);
    assert.ok(linkWidth(2, 2, 12) < 3);
    assert.equal(linkWidth(35, 35, 12), 12);
    assert.ok(linkWidth(9, 35, 12) > linkWidth(3, 35, 12));
  });
});
