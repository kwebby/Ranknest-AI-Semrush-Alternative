// The maps: everything on the page's table is on them once, cards never overlap, and a map never opens
// with text smaller than 11 px (at the smallest window too). Fit, and only Fit, shows all of one.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { CoverageRow, FanoutQueryRow } from "@/lib/geo/fanout/model";
import type { FanoutAnswer, FanoutEngine } from "@/lib/geo/fanout/types";
import {
  CARD, EDGE, GAP, MAP_TEXT, MOST_QUERIES, OPEN_AT, OTHER, TOP_ROOM, UNCHECKED, ZOOM,
  fitAll, keywordsOf, layoutOpportunities, layoutQueryMap, layoutRun, nudge, openAt, openFull, queryMapModel, runModel, slotTop, zoomBy, type Box, type Size,
} from "../maps";

const fanout = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// The map's window at 980x640 (with and without the sidebar), at 1440x900, and smaller than the app ever is.
const WINDOWS: Size[] = [{ width: 726, height: 396 }, { width: 890, height: 396 }, { width: 878, height: 558 }, { width: 1158, height: 620 }, { width: 420, height: 320 }];

const row = (i: number, keywords: string[], over: Partial<FanoutQueryRow> = {}) =>
  ({ key: `query ${i}`, query: `Query ${i}`, engines: ["chatgpt"], from: keywords.flatMap((keyword) => ["chatgpt", "gemini"].map((engine) => ({ keyword, engine }))), keywordCount: keywords.length, ...over }) as unknown as FanoutQueryRow;
const rows = Array.from({ length: 50 }, (_, i) => row(i, [`Keyword ${i % 7}`, `keyword ${i % 30}`, ...(i % 5 ? [] : ["Shared"])]));

const apart = (boxes: Box[], what: string) => {
  boxes.forEach((a, i) =>
    boxes.slice(i + 1).forEach((b) => {
      const gapX = Math.max(a.x, b.x) - Math.min(a.x + a.width, b.x + b.width);
      const gapY = Math.max(a.y, b.y) - Math.min(a.y + a.height, b.y + b.height);
      assert.ok(Math.max(gapX, gapY) >= 10 - 1e-6, `${what}: cards at ${a.x},${a.y} and ${b.x},${b.y} are ${Math.max(gapX, gapY)} px apart`);
    }),
  );
};
const inside = (boxes: Box[], map: Size, what: string) => boxes.forEach((b) => assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.width <= map.width + 1 && b.y + b.height <= map.height + 1, `${what}: ${JSON.stringify(b)} in ${map.width}x${map.height}`));

describe("a map's window", () => {
  const maps: Size[] = [{ width: 750, height: 180 }, { width: 960, height: 1400 }, { width: 1000, height: 5000 }];

  it("opens with text of at least 11 px, however big the map is", () => {
    assert.ok(MAP_TEXT * OPEN_AT >= 11, "12 px at 92% is 11.04 px");
    for (const box of WINDOWS) for (const map of maps) assert.ok(openAt(map, box).zoom * MAP_TEXT >= 11 && openAt(map, box).zoom <= 1, JSON.stringify([map, box]));
  });

  it("shows the top of the map, clear of the zoom buttons", () => {
    for (const box of WINDOWS) for (const map of maps) assert.ok(openAt(map, box).y >= TOP_ROOM && openAt(map, box).x >= EDGE);
  });

  it("fits all of it when Fit is pressed", () => {
    for (const box of WINDOWS)
      for (const map of maps) {
        const at = fitAll(map, box);
        assert.ok(at.x + map.width * at.zoom <= box.width + 1 && at.y + map.height * at.zoom <= box.height + 1, JSON.stringify([map, box, at]));
      }
  });

  it("full screen opens to be read: whole when that's readable, else as wide as the window, from the map's top left", () => {
    // The full-screen map's window at 1440x900 and 980x640 (the window less its title bar and the notification strip).
    const FULL: Size[] = [{ width: 1440, height: 796 }, { width: 980, height: 536 }];
    for (const box of FULL) {
      for (const map of maps.slice(1)) {
        const at = openFull(map, box);
        assert.ok(at.zoom * MAP_TEXT >= 11, `readable: ${JSON.stringify([map, box, at])}`);
        assert.equal(at.zoom, Math.max(OPEN_AT, (box.width - EDGE * 2) / map.width), "as wide as the window");
        assert.deepEqual([at.x, at.y], [EDGE, TOP_ROOM], "from its top left, clear of the zoom buttons");
        assert.ok(at.zoom > fitAll(map, box).zoom, "bigger than Fit, which is one click away");
      }
      assert.deepEqual(openFull(maps[0], box), fitAll(maps[0], box), "a map that fits whole, readable, opens whole");
    }
    // A window narrower than the map: never smaller than the map opens on the page.
    for (const box of WINDOWS) for (const map of maps) assert.ok(openFull(map, box).zoom >= Math.min(OPEN_AT, openAt(map, box).zoom), JSON.stringify([map, box]));
    assert.equal(openFull({ width: 960, height: 3000 }, { width: 420, height: 320 }).zoom, OPEN_AT);
  });

  it("zooms around a point, and only so far", () => {
    const from = { x: 20, y: 60, zoom: 1 };
    const to = zoomBy(from, 1.5, 300, 200);
    assert.deepEqual([(300 - to.x) / to.zoom, (200 - to.y) / to.zoom].map(Math.round), [280, 140], "the point stays where it is");
    assert.equal(zoomBy(from, 100, 0, 0).zoom, ZOOM.most);
    assert.equal(zoomBy(from, 0.0001, 0, 0).zoom, ZOOM.least);
  });

  it("brings a card that's out of view into view, and leaves the others alone", () => {
    assert.equal(nudge(100, 140, 52, 380), 0);
    assert.equal(nudge(-30, 10, 52, 380), 82);
    assert.equal(nudge(400, 440, 52, 380), -60);
    assert.equal(nudge(0, 900, 52, 380), 52, "one that's too tall starts at the top");
  });

  it("can be dragged without selecting text, and has no text smaller than 12 px", () => {
    const stage = readFileSync(path.join(fanout, "MapStage.tsx"), "utf8");
    for (const part of ["select-none", "touch-none", "cursor-grab", "setPointerCapture", "overflow-clip", "Show the whole map"]) assert.ok(stage.includes(part), part);
    assert.ok(!/text-\[(\d|10)(\.\d+)?px\]|text-\[11px\]/.test(stage), "no text smaller than 12 px on a map");
    for (const file of ["QueryViews.tsx", "KeywordViews.tsx", "OpportunityViews.tsx"]) {
      const card = /export function CardText[\s\S]*?\n}\n/.exec(readFileSync(path.join(fanout, file), "utf8"))?.[0];
      if (card) assert.ok(!card.includes("text-["), `${file}: a card's two lines are both 12 px`);
    }
  });
});

describe("keywords and searches", () => {
  it("counts a search once for each keyword, whatever its case or engine", () => {
    const { keywords, of } = keywordsOf(rows);
    assert.deepEqual(of.get("query 3"), ["keyword 3"]);
    assert.equal(keywords.find((k) => k.key === "shared")?.searches, 10);
    assert.equal(keywords.reduce((n, k) => n + k.searches, 0), [...of.values()].reduce((n, k) => n + k.length, 0));
    assert.ok(keywords.every((k, i) => !i || keywords[i - 1].searches >= k.searches), "most first");
  });

  it("joins every search to a card, and gives the rest one card", () => {
    const all = keywordsOf(rows).keywords.length;
    for (const most of [1, 5, 11, all - 1, all, 99]) {
      const model = queryMapModel(rows, most);
      const cards = new Set([...model.keywords.map((k) => k.key), ...(model.other ? [OTHER] : [])]);
      for (const r of rows) {
        const to = model.of.get(r.key)!;
        assert.ok(to.length && to.every((k) => cards.has(k)) && new Set(to).size === to.length, `${most}: ${r.key}`);
      }
      assert.equal(model.keywords.length + (model.other?.keywords ?? 0), all, `${most}: every keyword once`);
      assert.equal(model.other?.searches ?? 0, rows.filter((r) => model.of.get(r.key)!.includes(OTHER)).length);
      assert.notEqual(model.other?.keywords, 1, "one keyword is always named");
    }
  });

  it("always has a card for the selected keyword", () => {
    const last = keywordsOf(rows).keywords.at(-1)!;
    const model = queryMapModel(rows, 5, last.key);
    assert.ok(model.keywords.includes(model.keywords.find((k) => k.key === last.key)!));
    assert.equal(model.keywords.length, 5);
    assert.equal(queryMapModel(rows, 5, "not here").keywords.length, 5);
  });

  it("has every search once, with nothing on top of anything", () => {
    for (const box of WINDOWS)
      for (const list of [rows, rows.slice(0, 1), rows.slice(0, 7), [row(1, [])]]) {
        const model = queryMapModel(list, 11);
        const at = layoutQueryMap(model, list, box);
        const boxes = [...at.keyword.values(), ...at.query.values()];
        assert.equal(at.query.size, list.length);
        assert.equal(at.keyword.size, model.keywords.length + (model.other ? 1 : 0));
        apart(boxes, `${list.length} searches in ${box.width}`);
        inside(boxes, at, `${list.length} searches in ${box.width}`);
      }
  });

  it("fits the width of every window the app can have, so it only moves up and down", () => {
    for (const box of WINDOWS.slice(0, 4)) {
      const at = layoutQueryMap(queryMapModel(rows, 11), rows, box);
      const open = openAt(at, box);
      assert.ok(open.x + at.width * open.zoom <= box.width - EDGE + 1, `${box.width}: ${at.width} at ${open.zoom}`);
    }
  });
});

const covered = (key: string, level: CoverageRow["level"], url: string | null) => [key, { key, query: key, level, url } as CoverageRow] as const;
const answer = (engine: FanoutEngine, fanOut: string[]) => ({ engine, fanOut, predicted: engine === "google_predicted" }) as unknown as FanoutAnswer;
const coverage = new Map([covered("one", "covered", "https://example.com/a"), covered("two", "weak", "https://example.com/a"), covered("three", "none", "https://example.com/b"), covered("four", "weak", "https://example.com/c")]);
const answers = [answer("chatgpt", ["One", "two"]), answer("gemini", ["one", "Three", "four"]), answer("perplexity", []), answer("google_predicted", ["two", "five"])];

describe("a run", () => {
  const model = runModel(answers, coverage);

  it("has each different search once, under every engine that ran it", () => {
    assert.deepEqual(model.searches.map((s) => [s.key, s.engines]), [["one", ["chatgpt", "gemini"]], ["two", ["chatgpt", "google_predicted"]], ["three", ["gemini"]], ["four", ["gemini"]], ["five", ["google_predicted"]]]);
    assert.deepEqual([model.listed, model.predicted], [7, 2]);
    assert.deepEqual(model.engines.map((e) => [e.engine, e.searches]), [["chatgpt", 2], ["gemini", 3], ["perplexity", 0], ["google_predicted", 2]]);
  });

  it("counts each level once, and never takes unknown for not covered", () => {
    assert.deepEqual(model.counts, { covered: 1, weak: 2, none: 1, unchecked: 1 });
    assert.equal(Object.values(model.counts).reduce((n, v) => n + v, 0), model.searches.length);
    assert.deepEqual(runModel(answers, new Map()).counts, { covered: 0, weak: 0, none: 0, unchecked: 5 });
    assert.deepEqual(runModel(answers, new Map()).pages.map((p) => p.id), [UNCHECKED]);
  });

  it("joins a search to your page only if it's covered or weak there", () => {
    assert.deepEqual(model.pages.map((p) => [p.id, p.searches.map((s) => s.key)]), [["https://example.com/a", ["one", "two"]], ["https://example.com/c", ["four"]], [GAP, ["three"]], [UNCHECKED, ["five"]]]);
  });

  it("adds up two answers of one engine, from before runs had ids", () => {
    const old = runModel([answer("chatgpt", ["one"]), answer("chatgpt", ["one", "two"])], coverage);
    assert.deepEqual(old.engines, [{ engine: "chatgpt", searches: 3, predicted: false }]);
    assert.deepEqual(old.searches.map((s) => s.engines), [["chatgpt"], ["chatgpt"]]);
  });

  it("has nothing on top of anything, fits every window's width, and opens with the keyword in view", () => {
    const many = runModel([answer("chatgpt", Array.from({ length: 20 }, (_, i) => `c ${i}`)), answer("gemini", Array.from({ length: 15 }, (_, i) => `g ${i}`)), ...answers.slice(2)], new Map(Array.from({ length: 20 }, (_, i) => covered(`c ${i}`, "weak", `https://example.com/${i % 9}`))));
    for (const box of WINDOWS)
      for (const m of [model, many, runModel([answer("chatgpt", ["one"])], coverage)]) {
        const at = layoutRun(m, box);
        const boxes = [at.keyword, ...at.engine.values(), ...at.search.values(), ...at.page.values()];
        assert.deepEqual([at.engine.size, at.search.size, at.page.size], [m.engines.length, m.searches.length, m.pages.length]);
        apart(boxes, `${m.searches.length} searches in ${box.width}`);
        inside(boxes, at, `${m.searches.length} searches in ${box.width}`);
        const open = openAt(at, box);
        assert.ok(open.y + (at.keyword.y + at.keyword.height) * open.zoom <= box.height, `${box.height}: the keyword is in view`);
        if (box.width > 600) assert.ok(open.x + at.width * open.zoom <= box.width - EDGE + 1, `${box.width}: ${at.width}`);
      }
  });
});

describe("what to write", () => {
  const items = [1, 2, 6, 7, 44, 0].map((n, i) => ({ id: `o${i}`, queries: Array.from({ length: n }, (_, q) => `query ${i} ${q}`) }));

  it("accounts for every query, and keeps each idea beside its own", () => {
    for (const box of WINDOWS) {
      const at = layoutOpportunities(items, box);
      for (const o of items) {
        const shown = at.queries.filter((q) => q.item === o.id);
        const more = at.more.find((m) => m.item === o.id)?.count ?? 0;
        assert.equal(shown.length + more, o.queries.length, o.id);
        assert.ok(shown.length + (more ? 1 : 0) <= MOST_QUERIES, o.id);
        assert.notEqual(more, 1, `${o.id}: one query is always named`);
        for (const q of shown) assert.ok(Math.abs(q.box.y - at.item.get(o.id)!.y) <= box.height / OPEN_AT, `${o.id} opens beside its queries`);
      }
      const boxes = [...at.item.values(), ...at.queries.map((q) => q.box), ...at.more.map((m) => m.box)];
      apart(boxes, `${box.width}`);
      inside(boxes, at, `${box.width}`);
    }
  });

  it("always has a card for the selected query", () => {
    const at = layoutOpportunities(items, WINDOWS[0], "query 4 40");
    assert.ok(at.queries.some((q) => q.query === "query 4 40"));
    assert.equal(at.queries.filter((q) => q.item === "o4").length, MOST_QUERIES - 1);
  });
});

describe("a short list", () => {
  it("spreads out when it fits, and scrolls when it doesn't", () => {
    assert.deepEqual([0, 1].map((i) => slotTop(i, 2, CARD, 8, 200)), [29, 129]);
    assert.deepEqual([0, 1, 9].map((i) => slotTop(i, 10, CARD, 8, 200)), [0, 50, 450]);
  });
});
