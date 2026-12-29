import { keywordKey } from "@/lib/geo/visibility/keywords";
import type { CoverageRow, FanoutQueryRow, Opportunity } from "@/lib/geo/fanout/model";
import type { FanoutAnswer, FanoutEngine } from "@/lib/geo/fanout/types";

/**
 * Query Fan-Out's maps: what's on them, where each card goes, and how a map sits in its window. Pure,
 * so it's tested (__tests__/maps.test.ts). Coverage always comes from the app's own rows, and nothing
 * here works it out again.
 */

export interface Size {
  width: number;
  height: number;
}

/* ───────────────────────────── the window on a map ───────────────────────────── */

export interface MapWindow {
  x: number;
  y: number;
  zoom: number;
}

/** Every word on a map is this size at 100%. */
export const MAP_TEXT = 12;
/** The smallest a map opens, so its text is at least 11 px (12 px at 92% is 11.04 px). */
export const OPEN_AT = 0.92;
/** Small enough for Fit to show the tallest map. */
export const ZOOM = { least: 0.05, most: 2 } as const;
/** The space kept clear around a map, and above it for the zoom buttons. */
export const EDGE = 16;
export const TOP_ROOM = 52;

const fitting = (map: Size, box: Size): number => Math.min(1, (box.width - EDGE * 2) / map.width, (box.height - TOP_ROOM - EDGE) / map.height);

const placed = (map: Size, box: Size, zoom: number): MapWindow => ({
  zoom,
  x: Math.max(EDGE, (box.width - map.width * zoom) / 2),
  y: Math.max(TOP_ROOM, (box.height + TOP_ROOM - EDGE - map.height * zoom) / 2),
});

/** How a map opens: all of it if its text can still be read, or else its top, at the smallest readable size. */
export const openAt = (map: Size, box: Size): MapWindow => placed(map, box, Math.max(OPEN_AT, fitting(map, box)));

/** The whole map, however small that makes it. Only the Fit button does this. */
export const fitAll = (map: Size, box: Size): MapWindow => placed(map, box, Math.max(ZOOM.least, fitting(map, box)));

/**
 * How a map opens full screen, where it's there to be read: all of it when that's still readable, or else as
 * wide as the window (never smaller than it opens on the page), from its top left, to be moved down. Fit
 * still shows all of it.
 */
export function openFull(map: Size, box: Size): MapWindow {
  if (fitting(map, box) >= OPEN_AT) return fitAll(map, box);
  const zoom = Math.min(ZOOM.most, Math.max(OPEN_AT, (box.width - EDGE * 2) / map.width));
  return { zoom, x: EDGE, y: TOP_ROOM };
}

/** Zooms by `factor`, keeping the point at (cx, cy) where it is. */
export function zoomBy(at: MapWindow, factor: number, cx: number, cy: number): MapWindow {
  const zoom = Math.max(ZOOM.least, Math.min(ZOOM.most, at.zoom * factor));
  return { zoom, x: cx - ((cx - at.x) * zoom) / at.zoom, y: cy - ((cy - at.y) * zoom) / at.zoom };
}

/** How far to move so that `from`–`to` is between `low` and `high`. 0 when it already is. */
export const nudge = (from: number, to: number, low: number, high: number): number => (from < low ? low - from : to > high ? Math.max(low - from, high - to) : 0);

/** As wide as the window has room for when the map opens, so it only has to move up and down. */
export const mapWidth = (box: Size, least: number, most: number): number => Math.floor(Math.max(least, Math.min(most, (box.width - EDGE * 2) / OPEN_AT)));

/** A curve from one card's side to another's. */
export const curve = (x1: number, y1: number, x2: number, y2: number): string => {
  const mid = (x1 + x2) / 2;
  return `M${x1} ${y1.toFixed(1)}C${mid} ${y1.toFixed(1)} ${mid} ${y2.toFixed(1)} ${x2} ${y2.toFixed(1)}`;
};

/* ───────────────────────────── where cards go ───────────────────────────── */

export const CARD = 42;
export const STEP = 54;
const SPACE = STEP - CARD;

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Cards in a column, at the heights they'd like, moved down only as far as they need to not overlap. */
export function settle(wanted: { id: string; y: number }[], height: number): Map<string, number> {
  const out = new Map<string, number>();
  let floor = 0;
  for (const w of [...wanted].sort((a, b) => a.y - b.y)) {
    const y = Math.max(0, w.y, floor);
    out.set(w.id, y);
    floor = y + height + SPACE;
  }
  return out;
}

/** Where an item of a list starts: spread over `height` when that keeps them `gap` apart, or else one after another. */
export function slotTop(i: number, count: number, row: number, gap: number, height: number): number {
  return count * (row + gap) > height ? i * (row + gap) : (height / count) * (i + 0.5) - row / 2;
}

/* ───────────────────────────── keywords and the searches they share ───────────────────────────── */

export interface QueryKeyword {
  key: string;
  name: string;
  /** How many of these searches it led to. */
  searches: number;
}

/** The keywords behind these searches, the one behind the most first, and which led to which. */
export function keywordsOf(rows: readonly FanoutQueryRow[]): { keywords: QueryKeyword[]; of: Map<string, string[]> } {
  const by = new Map<string, QueryKeyword>();
  const of = new Map<string, string[]>();
  for (const row of rows) {
    const keys: string[] = [];
    for (const f of row.from) {
      const key = keywordKey(f.keyword);
      if (!key || keys.includes(key)) continue;
      keys.push(key);
      const known = by.get(key);
      if (known) known.searches += 1;
      else by.set(key, { key, name: f.keyword, searches: 1 });
    }
    of.set(row.key, keys);
  }
  return { keywords: [...by.values()].sort((a, b) => b.searches - a.searches || a.name.localeCompare(b.name)), of };
}

/** The card that stands for every keyword the map has no room to name. */
export const OTHER = "\u0000other";

export interface QueryMapModel {
  keywords: QueryKeyword[];
  /** The keywords without a card of their own, if there are any, and how many searches they led to. */
  other: { keywords: number; searches: number } | null;
  /** For each search, the cards it's joined to. Never empty for a search that came from a keyword. */
  of: Map<string, string[]>;
}

/** At most `most` keywords have a card. `keep` (the selected one) always does, and the rest share one. */
export function queryMapModel(rows: readonly FanoutQueryRow[], most: number, keep: string | null = null): QueryMapModel {
  const all = keywordsOf(rows);
  // A shared card for a single keyword would only hide its name.
  let shown = all.keywords.length > most + 1 ? all.keywords.slice(0, most) : all.keywords;
  const kept = keep ? all.keywords.find((k) => k.key === keep) : undefined;
  if (kept && !shown.includes(kept)) shown = [...shown.slice(0, -1), kept];
  const named = new Set(shown.map((k) => k.key));
  const of = new Map<string, string[]>();
  let shared = 0;
  for (const row of rows) {
    const keys = all.of.get(row.key) ?? [];
    const cards = keys.filter((k) => named.has(k));
    if (cards.length < keys.length) {
      cards.push(OTHER);
      shared += 1;
    }
    of.set(row.key, cards);
  }
  const rest = all.keywords.length - shown.length;
  return { keywords: shown, other: rest ? { keywords: rest, searches: shared } : null, of };
}

export interface QueryMapLayout extends Size {
  keyword: Map<string, Box>;
  query: Map<string, Box & { side: "left" | "right" }>;
}

const KEYWORD_CARD = 58;

/**
 * The keyword cards from top to bottom, and the searches in the order that keeps each near its keywords:
 * a few rounds of placing each side at the average of what it's joined to. The shared card is always last,
 * and only places a search that nothing else does.
 */
export function orderQueryMap(model: QueryMapModel, rows: readonly FanoutQueryRow[]): { keywords: string[]; rows: FanoutQueryRow[] } {
  let keywords = model.keywords.map((k) => k.key);
  let ordered = [...rows];
  const average = (list: number[], none: number) => (list.length ? list.reduce((n, v) => n + v, 0) / list.length : none);
  for (let round = 0; round < 6; round += 1) {
    const rank = new Map(keywords.map((key, i) => [key, i]));
    const level = new Map(rows.map((r) => [r.key, average((model.of.get(r.key) ?? []).flatMap((k) => rank.get(k) ?? []), keywords.length)]));
    ordered = [...rows].sort((a, b) => level.get(a.key)! - level.get(b.key)! || a.query.localeCompare(b.query));
    const place = new Map(ordered.map((r, i) => [r.key, i]));
    const middle = new Map(keywords.map((key) => [key, average(rows.filter((r) => model.of.get(r.key)?.includes(key)).map((r) => place.get(r.key)!), 0)]));
    const next = [...keywords].sort((a, b) => middle.get(a)! - middle.get(b)! || rank.get(a)! - rank.get(b)!);
    if (next.every((key, i) => key === keywords[i])) break;
    keywords = next;
  }
  return { keywords: [...keywords, ...(model.other ? [OTHER] : [])], rows: ordered };
}

/** Keywords down the middle, with the searches on both sides. */
export function layoutQueryMap(model: QueryMapModel, rows: readonly FanoutQueryRow[], box: Size): QueryMapLayout {
  const width = mapWidth(box, 680, 960);
  const middle = Math.round(Math.min(210, width * 0.23));
  const gap = Math.round(width * 0.07);
  const side = Math.floor((width - middle - gap * 2) / 2);
  const order = orderQueryMap(model, rows);
  const cards = order.keywords;
  const tall = Math.max(Math.ceil(rows.length / 2) * STEP - SPACE, cards.length * (KEYWORD_CARD + SPACE) - SPACE, CARD);
  const query: QueryMapLayout["query"] = new Map();
  order.rows.forEach((row, i) => {
    const left = i % 2 === 0;
    query.set(row.key, { x: left ? 0 : width - side, y: Math.floor(i / 2) * STEP, width: side, height: CARD, side: left ? "left" : "right" });
  });
  const keyword: QueryMapLayout["keyword"] = new Map();
  cards.forEach((key, i) => keyword.set(key, { x: side + gap, y: slotTop(i, cards.length, KEYWORD_CARD, SPACE, tall), width: middle, height: KEYWORD_CARD }));
  return { width, height: tall, keyword, query };
}

/* ───────────────────────────── one keyword's run ───────────────────────────── */

export interface RunSearch {
  key: string;
  text: string;
  /** Every engine whose answer listed it. */
  engines: FanoutEngine[];
  /** Null until its coverage is known: still being checked, over the limit, or no Knowledge Base. */
  coverage: CoverageRow | null;
}

export interface RunPage {
  /** A page's address, GAP or UNCHECKED. */
  id: string;
  searches: RunSearch[];
}

/** Searches no page of yours covers, even weakly. */
export const GAP = "gap";
/** Searches whose coverage isn't known. */
export const UNCHECKED = "unchecked";

export interface RunModel {
  engines: { engine: FanoutEngine; searches: number; predicted: boolean }[];
  /** The different searches of the run: one that two engines ran is here once. */
  searches: RunSearch[];
  pages: RunPage[];
  /** Searches listed, counting one again for each engine that ran it. */
  listed: number;
  predicted: number;
  counts: { covered: number; weak: number; none: number; unchecked: number };
}

/** Where a search goes in the pages column: your page that covers it (or partly does), or one of the two other cards. */
export const pageIdOf = (c: CoverageRow | null): string => (!c ? UNCHECKED : c.level === "none" || !c.url ? GAP : c.url);

export function runModel(answers: readonly FanoutAnswer[], coverage: ReadonlyMap<string, CoverageRow>): RunModel {
  const searches = new Map<string, RunSearch>();
  // An older run can hold two answers of one engine, asked in the same minute.
  const engines = new Map<FanoutEngine, RunModel["engines"][number]>();
  for (const a of answers) {
    const engine = engines.get(a.engine);
    if (engine) engine.searches += a.fanOut.length;
    else engines.set(a.engine, { engine: a.engine, searches: a.fanOut.length, predicted: a.predicted });
    for (const text of a.fanOut) {
      const key = keywordKey(text);
      if (!key) continue;
      const known = searches.get(key);
      if (!known) searches.set(key, { key, text, engines: [a.engine], coverage: coverage.get(key) ?? null });
      else if (!known.engines.includes(a.engine)) known.engines.push(a.engine);
    }
  }
  const list = [...searches.values()];
  const pages = new Map<string, RunPage>();
  for (const s of list) {
    const id = pageIdOf(s.coverage);
    const page = pages.get(id);
    if (page) page.searches.push(s);
    else pages.set(id, { id, searches: [s] });
  }
  const last = (p: RunPage) => (p.id === UNCHECKED ? 2 : p.id === GAP ? 1 : 0);
  const count = (level: CoverageRow["level"]) => list.filter((s) => s.coverage?.level === level).length;
  return {
    engines: [...engines.values()],
    searches: list,
    pages: [...pages.values()].sort((a, b) => last(a) - last(b) || b.searches.length - a.searches.length),
    listed: answers.reduce((n, a) => n + a.fanOut.length, 0),
    predicted: answers.reduce((n, a) => n + (a.predicted ? a.fanOut.length : 0), 0),
    counts: { covered: count("covered"), weak: count("weak"), none: count("none"), unchecked: list.filter((s) => !s.coverage).length },
  };
}

export interface RunLayout extends Size {
  keyword: Box;
  engine: Map<FanoutEngine, Box>;
  search: Map<string, Box>;
  page: Map<string, Box>;
}

const ROOT_CARD = 78;
const GROUP = 14;

/** Four columns: the keyword, its engines, their searches and your pages. Each card sits level with what it joins. */
export function layoutRun(model: RunModel, box: Size): RunLayout {
  const width = mapWidth(box, 680, 1000);
  const gap = Math.round(width * 0.045);
  const room = width - gap * 3;
  const w = { keyword: Math.round(room * 0.18), engine: Math.round(room * 0.175), page: Math.round(room * 0.26) };
  const searchWidth = room - w.keyword - w.engine - w.page;
  const x = { engine: w.keyword + gap, search: w.keyword + gap + w.engine + gap, page: width - w.page };

  const search: RunLayout["search"] = new Map();
  const engineAt: { id: string; y: number }[] = [];
  let y = 0;
  for (const e of model.engines) {
    const top = y;
    // Under the first engine that ran it: a search two engines ran has one card, joined to both.
    const own = model.searches.filter((s) => s.engines[0] === e.engine);
    for (const s of own) {
      search.set(s.key, { x: x.search, y, width: searchWidth, height: CARD });
      y += STEP;
    }
    if (!own.length) y += STEP;
    engineAt.push({ id: e.engine, y: (top + y - STEP) / 2 });
    y += GROUP;
  }
  const engineTop = settle(engineAt, CARD);
  const pageTop = settle(
    model.pages.map((p) => ({ id: p.id, y: p.searches.reduce((n, s) => n + (search.get(s.key)?.y ?? 0), 0) / p.searches.length })),
    CARD,
  );
  const height = Math.max(ROOT_CARD, ...[...search.values()].map((b) => b.y + CARD), ...[...engineTop.values(), ...pageTop.values()].map((top) => top + CARD));
  // In the middle of what's in view when the map opens, however many searches are below it.
  const inView = Math.max(ROOT_CARD, Math.min(height, (box.height - TOP_ROOM - EDGE) / OPEN_AT));
  return {
    width,
    height,
    keyword: { x: 0, y: (inView - ROOT_CARD) / 2, width: w.keyword, height: ROOT_CARD },
    engine: new Map(model.engines.map((e) => [e.engine, { x: x.engine, y: engineTop.get(e.engine) ?? 0, width: w.engine, height: CARD }])),
    search,
    page: new Map(model.pages.map((p) => [p.id, { x: x.page, y: pageTop.get(p.id) ?? 0, width: w.page, height: CARD }])),
  };
}

/* ───────────────────────────── what to write ───────────────────────────── */

export interface OpportunityLayout extends Size {
  item: Map<string, Box>;
  /** Each item's own searches, in its order. A search two items answer has a card beside each. */
  queries: { id: string; item: string; query: string; box: Box }[];
  /** The card that stands for the rest of an item's searches. */
  more: { id: string; item: string; count: number; box: Box }[];
}

const ITEM_CARD = 60;
/** The most cards beside one thing to write, so it always opens in view beside them. */
export const MOST_QUERIES = 6;

/**
 * Each thing to write on the right, with the searches it answers on the left. One with more than
 * MOST_QUERIES shows the first few and a card for the rest. `keep` (the selected search) always has its own.
 */
export function layoutOpportunities(items: readonly Pick<Opportunity, "id" | "queries">[], box: Size, keep: string | null = null): OpportunityLayout {
  const width = mapWidth(box, 660, 960);
  const queryWidth = Math.round(width * 0.41);
  const itemWidth = Math.round(width * 0.45);
  const out: OpportunityLayout = { width, height: ITEM_CARD, item: new Map(), queries: [], more: [] };
  let y = 0;
  for (const o of items) {
    let shown = o.queries.length > MOST_QUERIES ? o.queries.slice(0, MOST_QUERIES - 1) : o.queries;
    if (keep && !shown.includes(keep) && o.queries.includes(keep)) shown = [...shown.slice(0, -1), keep];
    const rest = o.queries.length - shown.length;
    const column = Math.max(0, (shown.length + (rest ? 1 : 0)) * STEP - SPACE);
    const tall = Math.max(column, ITEM_CARD);
    const top = y + (tall - column) / 2;
    const at = (i: number): Box => ({ x: 0, y: top + i * STEP, width: queryWidth, height: CARD });
    shown.forEach((query, i) => out.queries.push({ id: `${o.id} ${i}`, item: o.id, query, box: at(i) }));
    if (rest) out.more.push({ id: `${o.id} more`, item: o.id, count: rest, box: at(shown.length) });
    out.item.set(o.id, { x: width - itemWidth, y: y + (tall - ITEM_CARD) / 2, width: itemWidth, height: ITEM_CARD });
    y += tall + SPACE + 8;
  }
  out.height = Math.max(ITEM_CARD, y - SPACE - 8);
  return out;
}
