"use client";

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { RotateCw, Search, X } from "lucide-react";
import { BRANDS, BRAND_CATEGORIES, BrandLogo, type Brand } from "@/components/icons/brands";
import { lucideLabel, searchLucideNames, useLucideIcons, type LucideMap } from "@/components/icons/lucideCatalog";
import { lucideSynonyms } from "@/components/icons/lucideTags";
import { SHAPE_KEYS, SHAPE_LABELS, renderShape } from "./shapes";
import type { ShapeType } from "./types";

/**
 * The canvas shape library: the ten shapes, every Lucide icon and the brand logos in one popover.
 *
 * Lucide 1.x has no brand marks, so "insta" would find nothing among the icons; search covers all
 * three tabs at once and, when the words match a brand's name ("insta", "linkedin", "chatgpt"), the
 * Logos results lead so the user lands on the real mark rather than a generic glyph. Tabs show
 * their match counts while searching, and clicking one scrolls to its results.
 *
 * The icon set is ~1,750 glyphs. It loads (once per session, as its own chunk) when the library
 * mounts, and the grid is windowed: only the rows in view plus a little overscan are in the DOM, so
 * opening the Icons tab never mounts 1,750 SVGs. Rows have fixed heights per tab, which is what lets
 * the window be computed from scrollTop alone.
 *
 * Keyboard: focus stays in the search box while the arrows move a highlight (aria-activedescendant);
 * Enter picks it — or the best match straight after typing — and Escape closes without reaching the
 * canvas. Letters typed here never trigger board shortcuts.
 *
 * Picking calls the matching callback and nothing else; the host decides whether to close. A click
 * outside closes (via onClose) unless it lands inside an element marked `data-shape-library-host` —
 * a host whose own buttons switch or toggle the library marks them, so its handlers stay in charge.
 */

export type ShapeLibraryTab = "shapes" | "icons" | "logos";

const TABS: { key: ShapeLibraryTab; label: string }[] = [
  { key: "shapes", label: "Shapes" },
  { key: "icons", label: "Icons" },
  { key: "logos", label: "Logos" },
];

const TAB_KEY = "seofy.shapeLibrary.tab";

/** Columns and row height per tab. Fixed heights keep the windowing arithmetic exact. */
const GEOMETRY: Record<ShapeLibraryTab, { cols: number; rowH: number }> = {
  shapes: { cols: 5, rowH: 70 },
  icons: { cols: 8, rowH: 40 },
  logos: { cols: 6, rowH: 52 },
};

const HEADER_H = 28;
const SECTION_GAP = 6;
const SKELETON_H = 128;
const ERROR_H = 116;
const NOTE_H = 52;
const PAD_TOP = 4;
const PAD_BOTTOM = 8;
/** Pixels rendered beyond each edge of the viewport, so a fast scroll does not flash empty rows. */
const OVERSCAN = 160;
/** Before the scroller is measured (and in tests, where layout is zero): roughly its real height. */
const FALLBACK_VIEW_H = 340;
const PAGE_ROWS = 6;

const number = (n: number) => n.toLocaleString("en-US");

/* ------------------------------------------------------------------ catalogue */

type Cell =
  | { type: "shape"; id: string; label: string; shape: ShapeType }
  | { type: "icon"; id: string; label: string; name: string }
  | { type: "logo"; id: string; label: string; brand: Brand };

// Extra words for the shapes, so "circle" finds the ellipse and "box" the rectangle.
const SHAPE_WORDS: Record<ShapeType, string[]> = {
  rect: ["rectangle", "box", "square", "block"],
  rounded: ["rounded", "rectangle", "card", "button", "pill"],
  ellipse: ["circle", "oval", "round", "dot"],
  triangle: ["triangle", "pyramid"],
  diamond: ["decision", "rhombus"],
  star: ["favourite", "favorite", "rating"],
  hexagon: ["honeycomb", "polygon"],
  arrow: ["direction", "next", "pointer"],
  line: ["divider", "rule", "connector"],
  heart: ["love", "like"],
};

const SHAPE_CELLS: Cell[] = SHAPE_KEYS.map((shape) => ({
  type: "shape",
  id: `shape-${shape}`,
  label: SHAPE_LABELS[shape],
  shape,
}));

const LOGO_CELLS: Cell[] = BRANDS.map((brand) => ({ type: "logo", id: `logo-${brand.key}`, label: brand.name, brand }));

// Category names and a few generic words also find logos: "ai" lists the AI marks, "logo" all of them.
const LOGO_WORDS = new Map(BRANDS.map((b) => [b.key, [...b.keywords, b.category, "logo", "brand"]]));

interface Section {
  key: string;
  tab: ShapeLibraryTab;
  label: string;
  header: boolean;
  cells: Cell[];
  /** The icon set is still loading, or failed to: drawn in place of the icon cells. */
  status?: "loading" | "error";
  /** The one-line tip under the shapes. */
  note?: boolean;
  /** Logos leading a search because the words matched a brand's name. */
  lead?: boolean;
}

/* ------------------------------------------------------------------ search */

const fold = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
const flat = (s: string) => fold(s).replace(/[^a-z0-9]+/g, "");

/**
 * How well a flattened query matches a shape or logo: 0 the whole name, 1 its start, 2 the start of
 * a word in it, 3 a whole keyword, 4 the start of a keyword or anywhere in the name, 5 anywhere in a
 * keyword; -1 no match. Tiers, not scores, so sections from different tabs compare on one scale.
 */
function textTier(q: string, name: string, keywords: readonly string[]): number {
  const n = flat(name);
  if (n === q) return 0;
  if (n.startsWith(q)) return 1;
  if (fold(name).split(/[^a-z0-9]+/).some((w) => w && w.startsWith(q))) return 2;
  let best = -1;
  const better = (t: number) => (best = best < 0 ? t : Math.min(best, t));
  for (const k of keywords) {
    const f = flat(k);
    if (f === q) return 3;
    if (f.startsWith(q)) better(4);
    else if (q.length >= 3 && f.includes(q)) better(5);
  }
  if (q.length >= 2 && n.includes(q)) better(4);
  return best;
}

function rankCells(q: string, cells: Cell[], words: (c: Cell) => readonly string[]): { cells: Cell[]; tier: number } {
  const hits = cells
    .map((c, i) => ({ c, i, t: textTier(q, c.label, words(c)) }))
    .filter((h) => h.t >= 0)
    .sort((a, b) => a.t - b.t || a.i - b.i);
  return { cells: hits.map((h) => h.c), tier: hits.length ? hits[0].t : Infinity };
}

/** lucideLabel, plus a split between capitals ("AArrowDown" → "A Arrow Down", not "AArrow Down"). */
const iconLabel = (name: string) => lucideLabel(name).replace(/([A-Z])([A-Z][a-z])/g, "$1 $2");

/**
 * Icons for a query, best first: the exact name, then the concepts it names exactly ("money" →
 * Banknote), then names that start with it, names with a word that does, looser concept matches,
 * and names that merely contain it. The name ranking is searchLucideNames'; the synonyms slot in by
 * how sure they are. `tier` is on the textTier scale so the Icons section can be ordered against the
 * others — with a mid-word hit (4) below a logo's whole keyword (3), so "fb" or "twitter" leads with
 * the brand.
 */
function searchIcons(
  query: string,
  names: readonly string[],
  byName: Map<string, Cell>,
): { cells: Cell[]; tier: number } {
  const q = flat(query);
  const ranked = searchLucideNames(names, query);
  const exactName: string[] = [];
  const prefix: string[] = [];
  const word: string[] = [];
  const contains: string[] = [];
  for (const n of ranked) {
    const low = n.toLowerCase();
    if (low === q) exactName.push(n);
    else if (low.startsWith(q)) prefix.push(n);
    else if (lucideLabel(n).toLowerCase().split(" ").some((w) => w.startsWith(q))) word.push(n);
    // Mid-word hits are noise for two letters ("ig" is in Sigma and Signal): only from three.
    else if (q.length >= 3) contains.push(n);
  }
  const syn = lucideSynonyms(query);
  const exactSyn = syn.exact.filter((n) => byName.has(n));
  const related = syn.related.filter((n) => byName.has(n));
  const order = [...new Set([...exactName, ...exactSyn, ...prefix, ...word, ...related, ...contains])];
  let tier = order.length ? 4 : Infinity;
  if (related.length) tier = 3;
  if (exactSyn.length || word.length) tier = 2;
  if (prefix.length) tier = 1;
  if (exactName.length) tier = 0;
  return { cells: order.map((n) => byName.get(n)!), tier };
}

const TAB_ORDER: Record<ShapeLibraryTab, number> = { shapes: 0, icons: 1, logos: 2 };

function searchSections(
  query: string,
  icons: { names: readonly string[]; byName: Map<string, Cell> } | null,
  iconStatus: "loading" | "error" | null,
): Section[] {
  const q = flat(query);
  if (!q) return [];
  const found: (Section & { tier: number })[] = [];

  const shapes = rankCells(q, SHAPE_CELLS, (c) => (c.type === "shape" ? SHAPE_WORDS[c.shape] : []));
  if (shapes.cells.length) found.push({ key: "s-shapes", tab: "shapes", label: "Shapes", header: true, ...shapes });

  if (icons) {
    const hit = searchIcons(query, icons.names, icons.byName);
    if (hit.cells.length) found.push({ key: "s-icons", tab: "icons", label: "Icons", header: true, ...hit });
  } else if (iconStatus) {
    // Still loading (or failed): say so in the results rather than implying there are no icons.
    found.push({ key: "s-icons", tab: "icons", label: "Icons", header: true, cells: [], status: iconStatus, tier: 99 });
  }

  const logos = rankCells(q, LOGO_CELLS, (c) => (c.type === "logo" ? (LOGO_WORDS.get(c.brand.key) ?? []) : []));
  if (logos.cells.length) found.push({ key: "s-logos", tab: "logos", label: "Logos", header: true, ...logos });

  // Best tier first. On a tie between strong matches a brand wins ("x" is the X logo before the X
  // glyph); otherwise shapes, then icons, then logos — so "star" leads with the star, not Trustpilot.
  found.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (a.tier <= 2 && (a.tab === "logos" || b.tab === "logos")) return a.tab === "logos" ? -1 : 1;
    return TAB_ORDER[a.tab] - TAB_ORDER[b.tab];
  });
  if (found[0]?.tab === "logos" && found[0].tier <= 2) found[0].lead = true;
  return found;
}

function browseSections(
  tab: ShapeLibraryTab,
  iconCells: Cell[] | null,
  iconStatus: "loading" | "error" | null,
): Section[] {
  if (tab === "shapes") {
    return [{ key: "b-shapes", tab, label: "Shapes", header: false, cells: SHAPE_CELLS, note: true }];
  }
  if (tab === "icons") {
    const status = iconCells ? undefined : (iconStatus ?? "loading");
    return [{ key: "b-icons", tab, label: "Icons", header: false, cells: iconCells ?? [], status }];
  }
  return BRAND_CATEGORIES.map((c) => ({
    key: `b-logos-${c.key}`,
    tab,
    label: c.label,
    header: true,
    cells: LOGO_CELLS.filter((it) => it.type === "logo" && it.brand.category === c.key),
  }));
}

/* ------------------------------------------------------------------ layout (for windowing) */

type Row =
  | { kind: "header" | "status" | "note"; si: number; top: number; h: number }
  | { kind: "cells"; si: number; top: number; h: number; start: number; count: number };

interface Layout {
  rows: Row[];
  /** Every cell in display order: the flat index is what the highlight and the option ids use. */
  cells: Cell[];
  /** The cell rows only, in order — what Up/Down walk. */
  nav: { row: number; start: number; count: number }[];
  navOfCell: number[];
  /** Each section's header row, or -1. */
  headerRow: number[];
  total: number;
}

function buildLayout(sections: Section[]): Layout {
  const rows: Row[] = [];
  const cells: Cell[] = [];
  const nav: Layout["nav"] = [];
  const navOfCell: number[] = [];
  const headerRow: number[] = [];
  let y = PAD_TOP;
  sections.forEach((s, si) => {
    if (si > 0) y += SECTION_GAP;
    headerRow.push(s.header ? rows.length : -1);
    if (s.header) {
      rows.push({ kind: "header", si, top: y, h: HEADER_H });
      y += HEADER_H;
    }
    if (s.status) {
      const h = s.status === "loading" ? SKELETON_H : ERROR_H;
      rows.push({ kind: "status", si, top: y, h });
      y += h;
    }
    const { cols, rowH } = GEOMETRY[s.tab];
    for (let i = 0; i < s.cells.length; i += cols) {
      const count = Math.min(cols, s.cells.length - i);
      const start = cells.length + i;
      for (let k = 0; k < count; k++) navOfCell.push(nav.length);
      nav.push({ row: rows.length, start, count });
      rows.push({ kind: "cells", si, top: y, h: rowH, start, count });
      y += rowH;
    }
    for (const c of s.cells) cells.push(c);
    if (s.note) {
      rows.push({ kind: "note", si, top: y, h: NOTE_H });
      y += NOTE_H;
    }
  });
  return { rows, cells, nav, navOfCell, headerRow, total: y + PAD_BOTTOM };
}

/** The first row whose bottom is below `y`. */
function rowAt(rows: Row[], y: number): number {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid].top + rows[mid].h > y) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/* ------------------------------------------------------------------ storage (per user, best effort) */

function readTab(): ShapeLibraryTab {
  try {
    const v = window.localStorage.getItem(TAB_KEY);
    return TABS.some((t) => t.key === v) ? (v as ShapeLibraryTab) : "shapes";
  } catch {
    return "shapes";
  }
}

function writeTab(tab: ShapeLibraryTab) {
  try {
    window.localStorage.setItem(TAB_KEY, tab);
  } catch {
    /* private window or storage full: the library still works, it just forgets */
  }
}

/* ------------------------------------------------------------------ cells */

function ShapeGlyph({ shape, className }: { shape: ShapeType; className: string }) {
  return (
    <svg viewBox="0 0 100 100" preserveAspectRatio="xMidYMid meet" aria-hidden className={className}>
      {renderShape(shape, "#94a3b8", "transparent", 3)}
    </svg>
  );
}

function CellGlyph({ cell, icons, size }: { cell: Cell; icons: LucideMap | null; size: "cell" | "footer" }) {
  const footer = size === "footer";
  switch (cell.type) {
    case "shape":
      return <ShapeGlyph shape={cell.shape} className={footer ? "h-5 w-5" : "h-7 w-7"} />;
    case "logo":
      return <BrandLogo brand={cell.brand.key} size={footer ? 20 : 28} />;
    case "icon": {
      const Icon = icons?.[cell.name];
      return Icon ? <Icon aria-hidden className={footer ? "h-[18px] w-[18px]" : "h-5 w-5"} strokeWidth={1.75} /> : null;
    }
  }
}

/* ------------------------------------------------------------------ the library */

export function ShapeLibrary({
  onShape,
  onIcon,
  onLogo,
  onClose,
  initialTab,
  activeShape,
  className,
}: {
  onShape: (type: ShapeType) => void;
  onIcon: (name: string) => void;
  onLogo: (brand: string) => void;
  onClose: () => void;
  initialTab?: ShapeLibraryTab;
  activeShape?: ShapeType;
  className?: string;
}) {
  const uid = useId().replace(/[^A-Za-z0-9_-]/g, "");
  const listId = `${uid}-list`;
  const optionId = (i: number) => `${uid}-o${i}`;

  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const lastPointer = useRef<{ x: number; y: number } | null>(null);

  const [tab, setTabState] = useState<ShapeLibraryTab>(() => initialTab ?? readTab());
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(-1);
  /** Whether the highlight is in use (arrows or pointer) — until then Left/Right move the caret. */
  const [navigating, setNavigating] = useState(false);
  const [vp, setVp] = useState({ top: 0, h: FALLBACK_VIEW_H });
  const [shown, setShown] = useState(false);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // The whole Lucide set: requested as soon as the library opens, since search needs it on any tab.
  const { icons, error: iconError, retry } = useLucideIcons(true);
  const iconStatus = icons ? null : iconError ? "error" : "loading";
  const iconData = useMemo(() => {
    if (!icons) return null;
    const names = Object.keys(icons);
    const cells = names.map((name) => ({ type: "icon" as const, id: `icon-${name}`, label: iconLabel(name), name }));
    return { names, cells: cells as Cell[], byName: new Map<string, Cell>(cells.map((c) => [c.name, c])) };
  }, [icons]);

  const q = query.trim();
  const searching = q.length > 0;

  // Kept apart so a tab click mid-search (which changes `tab`) leaves the results untouched.
  const results = useMemo(
    () => (searching ? searchSections(q, iconData, iconStatus) : null),
    [searching, q, iconData, iconStatus],
  );
  const browse = useMemo(() => browseSections(tab, iconData?.cells ?? null, iconStatus), [tab, iconData, iconStatus]);
  const sections = results ?? browse;
  const layout = useMemo(() => buildLayout(sections), [sections]);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  const counts: Record<ShapeLibraryTab, number | null> = useMemo(() => {
    if (!results) {
      return { shapes: SHAPE_CELLS.length, icons: iconData ? iconData.names.length : null, logos: LOGO_CELLS.length };
    }
    const c: Record<ShapeLibraryTab, number | null> = { shapes: 0, icons: iconData ? 0 : null, logos: 0 };
    for (const s of results) c[s.tab] = s.status ? null : s.cells.length;
    return c;
  }, [results, iconData]);
  const matchCount = results ? layout.cells.length : 0;

  /* ---------------------------------------------------------------- lifecycle */

  // Entrance: a short scale-and-fade (skipped under reduced motion).
  useEffect(() => {
    const raf = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(raf);
  }, []);

  // Focus the search on open; hand focus back to whatever opened the library when it goes away.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    inputRef.current?.focus({ preventScroll: true });
    const root = rootRef.current;
    return () => {
      const now = document.activeElement;
      if (opener?.isConnected && (!now || now === document.body || (root && root.contains(now)))) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);

  // Click outside closes. `click`, not pointerdown, so the button that toggles the library closes it
  // once instead of closing and reopening; the timestamp skips the very click that opened it.
  useEffect(() => {
    const openedAt = performance.now();
    const onClick = (e: MouseEvent) => {
      if (e.timeStamp < openedAt) return;
      const path = e.composedPath();
      const root = rootRef.current;
      if (root && path.includes(root)) return;
      if (path.some((n) => n instanceof Element && n.hasAttribute("data-shape-library-host"))) return;
      onCloseRef.current();
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  // Escape closes the library and nothing else: caught before the canvas's own Escape handling.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      onCloseRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // The scroller's height, for the window. jsdom (and the first frame) report 0: keep the fallback.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () =>
      setVp((v) => (el.clientHeight && el.clientHeight !== v.h ? { ...v, h: el.clientHeight } : v));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const scrollTo = useCallback((wanted: number) => {
    const el = scrollRef.current;
    let top = wanted;
    // The browser clamps a position past the end — and when nothing moves, no scroll event fires to
    // correct us. Window from where the list really is, or the top rows are never drawn.
    if (el) {
      el.scrollTop = wanted;
      top = el.scrollTop;
    }
    setVp((v) => (v.top === top ? v : { ...v, top }));
  }, []);

  // A new search starts at the top with its best match highlighted, so Enter picks it. The icon set
  // arriving mid-search reorders the results, so it restarts them too.
  useEffect(() => {
    scrollTo(0);
    setActive(searching ? 0 : -1);
    setNavigating(false);
  }, [q, searching, scrollTo, iconData]);

  // Browsing a new tab starts at its top.
  useEffect(() => {
    if (searching) return;
    scrollTo(0);
    setActive(-1);
    setNavigating(false);
  }, [tab, searching, scrollTo]);

  const scrollToTab = useCallback(
    (t: ShapeLibraryTab) => {
      const { rows, headerRow } = layoutRef.current;
      const si = sections.findIndex((s) => s.tab === t);
      if (si < 0) return;
      const r = headerRow[si] >= 0 ? headerRow[si] : rows.findIndex((row) => row.si === si);
      if (r >= 0) scrollTo(Math.max(0, rows[r].top - PAD_TOP));
    },
    [sections, scrollTo],
  );

  // The host can switch the open library to another tab (AI Flow's Shapes and Icons buttons open the
  // same library). Not on mount: the initial state already took it.
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    if (!initialTab) return;
    setTabState(initialTab);
    if (query.trim()) scrollToTab(initialTab);
    inputRef.current?.focus({ preventScroll: true });
    // Only a change of the prop should do this, not every search keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTab]);

  // Keep the highlight in view, clear of the pinned section header.
  useEffect(() => {
    const el = scrollRef.current;
    const { nav, navOfCell, rows } = layout;
    if (active < 0 || !el || navOfCell[active] === undefined) return;
    const row = rows[nav[navOfCell[active]].row];
    const pinned = sections[row.si]?.header ? HEADER_H : 0;
    const viewH = el.clientHeight || FALLBACK_VIEW_H;
    const cur = el.scrollTop;
    let top = cur;
    if (row.top - pinned < cur) top = Math.max(0, row.top - pinned - 2);
    else if (row.top + row.h > cur + viewH) top = row.top + row.h - viewH + 4;
    if (top !== cur) scrollTo(top);
  }, [active, layout, sections, scrollTo]);

  /* ---------------------------------------------------------------- actions */

  const setTab = useCallback((t: ShapeLibraryTab) => {
    setTabState(t);
    writeTab(t);
  }, []);

  const pick = useCallback(
    (c: Cell) => {
      if (c.type === "shape") onShape(c.shape);
      else if (c.type === "icon") onIcon(c.name);
      else onLogo(c.brand.key);
    },
    [onShape, onIcon, onLogo],
  );

  const move = useCallback(
    (from: number, rowsBy: number): number => {
      const { cells, nav, navOfCell } = layoutRef.current;
      if (!cells.length) return -1;
      if (from < 0 || from >= cells.length) return rowsBy > 0 ? 0 : -1;
      const r = navOfCell[from];
      const col = from - nav[r].start;
      let next = r + rowsBy;
      if (next < 0) {
        if (rowsBy === -1) return -1;
        next = 0;
      }
      if (next >= nav.length) {
        if (rowsBy === 1) return from;
        next = nav.length - 1;
      }
      return nav[next].start + Math.min(col, nav[next].count - 1);
    },
    [],
  );

  const onNavKey = (e: ReactKeyboardEvent, fromInput: boolean) => {
    if (e.nativeEvent.isComposing) return;
    const last = layout.cells.length - 1;
    const step = (rowsBy: number) => {
      e.preventDefault();
      setNavigating(true);
      const next = move(active, rowsBy);
      setActive(next);
      if (next < 0 && !fromInput) inputRef.current?.focus();
    };
    switch (e.key) {
      case "ArrowDown":
        return step(1);
      case "ArrowUp":
        return step(-1);
      case "PageDown":
        return step(PAGE_ROWS);
      case "PageUp":
        return step(-PAGE_ROWS);
      case "ArrowRight":
      case "ArrowLeft": {
        if (fromInput && (!navigating || active < 0)) return;
        e.preventDefault();
        const d = e.key === "ArrowRight" ? 1 : -1;
        setActive((a) => (a < 0 ? 0 : Math.min(last, Math.max(0, a + d))));
        return;
      }
      case "Home":
      case "End": {
        if (fromInput || last < 0) return;
        e.preventDefault();
        setActive(e.key === "Home" ? 0 : last);
        return;
      }
      case "Enter": {
        const idx = active >= 0 ? active : searching ? 0 : -1;
        const cell = layout.cells[idx];
        if (!cell) return;
        e.preventDefault();
        pick(cell);
        return;
      }
    }
  };

  // Tabbing into the grid highlights the first cell in view, so there is something to see and Enter
  // picks it. Keyboard focus only: a click on a gap leaves the highlight to the pointer.
  const onGridFocus = (e: ReactFocusEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (e.target !== el || active >= 0 || !layout.cells.length || !el.matches(":focus-visible")) return;
    const { rows, nav } = layout;
    const first = nav.find((n) => rows[n.row].top + rows[n.row].h / 2 >= el.scrollTop + HEADER_H);
    setActive(first ? first.start : 0);
    setNavigating(true);
  };

  // Hover moves the highlight, but only for a real pointer move: scrolling under a still mouse must
  // not steal the highlight from the keyboard.
  const onPointerMove = (e: ReactPointerEvent) => {
    const prev = lastPointer.current;
    lastPointer.current = { x: e.clientX, y: e.clientY };
    if (prev && prev.x === e.clientX && prev.y === e.clientY) return;
    const cell = (e.target as Element).closest<HTMLElement>("[data-idx]");
    if (!cell) return;
    const idx = Number(cell.dataset.idx);
    if (idx !== active) {
      setActive(idx);
      setNavigating(true);
    }
  };

  const onScroll = () => {
    const el = scrollRef.current;
    if (el) setVp((v) => (v.top === el.scrollTop ? v : { ...v, top: el.scrollTop }));
  };

  /* ---------------------------------------------------------------- render */

  const { rows, cells, headerRow, total } = layout;

  // The window: rows overlapping the viewport plus the overscan, and the highlighted row wherever it
  // is, so aria-activedescendant always points at an element that exists.
  const from = rowAt(rows, vp.top - OVERSCAN);
  let to = from;
  while (to < rows.length && rows[to].top < vp.top + vp.h + OVERSCAN) to++;
  const activeNav = active >= 0 ? layout.navOfCell[active] : undefined;
  const activeRow = activeNav !== undefined ? layout.nav[activeNav].row : -1;
  const windowRows: number[] = [];
  for (let r = from; r < to; r++) windowRows.push(r);
  if (activeRow >= 0 && (activeRow < from || activeRow >= to)) windowRows.push(activeRow);

  // The section at the top of the view: drives the pinned header, and the tab bar while searching.
  const topRow = rows[Math.min(rowAt(rows, vp.top), rows.length - 1)];
  const topSection = topRow ? topRow.si : 0;
  const pinSection = sections[topSection];
  const pinHeader = pinSection?.header && headerRow[topSection] >= 0 && rows[headerRow[topSection]].top < vp.top;
  const nextHeader = headerRow.slice(topSection + 1).find((r) => r >= 0);
  // The next section's header pushes the pinned one up as it arrives, like a sticky header would.
  const pinShift = nextHeader !== undefined ? Math.min(0, rows[nextHeader].top - vp.top - HEADER_H) : 0;

  const selectedTab: ShapeLibraryTab | null = searching ? (pinSection?.tab ?? null) : tab;
  const activeCell = active >= 0 ? cells[active] : undefined;
  const iconTotal = iconData?.names.length;

  const headerLabel = (s: Section) => (
    <>
      <span className={s.lead ? "text-acc-ink" : undefined}>{s.lead ? "Brand logos" : s.label}</span>
      {searching && !s.status && (
        <span className="ml-1 font-normal text-ink3">· {number(s.cells.length)}</span>
      )}
    </>
  );

  const renderRow = (r: number) => {
    const row = rows[r];
    const s = sections[row.si];
    const style = { top: row.top, height: row.h };
    if (row.kind === "header") {
      return (
        <div
          key={`h-${s.key}`}
          role="presentation"
          style={style}
          className="absolute inset-x-0 flex items-end px-3 pb-1 text-[11px] font-medium text-ink2"
        >
          {headerLabel(s)}
        </div>
      );
    }
    if (row.kind === "note") {
      return (
        <p
          key={`n-${s.key}`}
          role="presentation"
          style={style}
          className="absolute inset-x-0 flex items-center px-3 text-[11px] leading-4 text-ink2"
        >
          Search covers {iconTotal ? `all ${number(iconTotal)} Lucide icons` : "every Lucide icon"} and{" "}
          {LOGO_CELLS.length} brand logos — try “insta” or “money”.
        </p>
      );
    }
    if (row.kind === "status") {
      return s.status === "error" ? (
        <div
          key={`e-${s.key}`}
          role="alert"
          style={style}
          className="absolute inset-x-0 flex flex-col items-center justify-center px-6 text-center"
        >
          <p className="text-xs font-medium text-ink">The icon set didn’t load.</p>
          <p className="mt-0.5 text-[11px] text-ink2">Shapes and logos still work.</p>
          <button
            type="button"
            onClick={retry}
            className="rn-btn rn-btn-sm mt-2"
          >
            <RotateCw aria-hidden /> Try again
          </button>
        </div>
      ) : (
        <div
          key={`l-${s.key}`}
          role="status"
          style={style}
          className="absolute inset-x-1.5 grid grid-cols-8 content-start gap-0.5"
        >
          <span className="sr-only">Loading icons…</span>
          {Array.from({ length: 24 }, (_, i) => (
            <span key={i} aria-hidden className="flex h-[38px] items-center justify-center">
              <span className="h-5 w-5 animate-pulse rounded-md bg-raise motion-reduce:animate-none" />
            </span>
          ))}
        </div>
      );
    }
    if (row.kind !== "cells") return null;
    const { cols } = GEOMETRY[s.tab];
    return (
      <div
        key={`r-${s.key}-${row.start}`}
        role="presentation"
        style={{ ...style, gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
        className="absolute inset-x-1.5 grid gap-0.5 pb-0.5"
      >
        {cells.slice(row.start, row.start + row.count).map((c, k) => {
          const idx = row.start + k;
          const on = idx === active;
          const current = c.type === "shape" && c.shape === activeShape;
          return (
            <button
              key={c.id}
              type="button"
              id={optionId(idx)}
              role="option"
              aria-selected={on}
              // Say what it is: search mixes shapes, line icons and logos, often with the same name.
              aria-label={`${c.type === "logo" ? `${c.label} logo` : c.type === "shape" ? `${c.label} shape` : c.label}${
                current ? " (current)" : ""
              }`}
              aria-setsize={cells.length}
              aria-posinset={idx + 1}
              title={c.label}
              tabIndex={-1}
              data-idx={idx}
              onClick={() => pick(c)}
              className={`flex min-w-0 flex-col items-center justify-center gap-1 rounded-md ${
                on ? "bg-tint text-ink ring-1 ring-inset ring-acc" : current ? "text-ink ring-1 ring-inset ring-line2" : "text-ink2"
              }`}
            >
              <CellGlyph cell={c} icons={icons} size="cell" />
              {c.type === "shape" && (
                <span className="max-w-full truncate px-0.5 text-[11px] leading-none">
                  {c.label}
                </span>
              )}
            </button>
          );
        })}
      </div>
    );
  };

  const loadingIcons = sections.some((s) => s.status);
  const emptySearch = searching && cells.length === 0 && !loadingIcons;

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-label="Shape library: shapes, icons and logos"
      onKeyDown={(e) => {
        // Letters typed here are not board shortcuts (T, R, S…); ⌘/Ctrl combos still reach the app.
        if (!e.metaKey && !e.ctrlKey) e.stopPropagation();
      }}
      className={`nokey nodrag nopan nowheel flex h-[480px] max-h-[calc(100dvh-24px)] w-[360px] origin-left flex-col overflow-hidden rounded-[10px] border border-line2 bg-panel text-ink shadow-[var(--shadow)] transition duration-150 ease-out motion-reduce:transition-none ${
        shown ? "scale-100 opacity-100" : "scale-[0.97] opacity-0"
      } ${className ?? ""}`}
    >
      {/* search */}
      <div className="shrink-0 px-2.5 pt-2.5">
        <div className="relative">
          <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink3" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => onNavKey(e, true)}
            placeholder={
              iconTotal ? `Search ${number(iconTotal)} icons, shapes, logos…` : "Search icons, shapes, logos…"
            }
            spellCheck={false}
            autoComplete="off"
            role="combobox"
            aria-expanded
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={active >= 0 ? optionId(active) : undefined}
            aria-label="Search shapes, icons and logos"
            className="rn-in !pr-8 !pl-8"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                inputRef.current?.focus();
              }}
              title="Clear search"
              aria-label="Clear search"
              className="absolute top-1/2 right-1 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-ink2 hover:bg-line hover:text-ink"
            >
              <X aria-hidden className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* tabs */}
      <div
        role="tablist"
        aria-label="Library sections"
        className="mx-2.5 mt-2 grid shrink-0 grid-cols-3 gap-0.5 rounded-lg bg-line p-[3px]"
        onKeyDown={(e) => {
          if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
          e.preventDefault();
          // Step from the tab that has focus (the selected one can be whichever section is scrolled
          // to the top), and over tabs a search left empty — they cannot be selected.
          const from = (e.target as HTMLElement).closest<HTMLElement>("[data-tab]")?.dataset.tab ?? selectedTab ?? tab;
          const step = e.key === "ArrowRight" ? 1 : TABS.length - 1;
          let i = TABS.findIndex((t) => t.key === from);
          for (let n = 0; n < TABS.length; n++) {
            i = (i + step) % TABS.length;
            const btn = e.currentTarget.querySelector<HTMLButtonElement>(`[data-tab="${TABS[i].key}"]`);
            if (btn && btn.getAttribute("aria-disabled") !== "true") {
              btn.focus();
              btn.click();
              break;
            }
          }
        }}
      >
        {TABS.map((t) => {
          const isSel = selectedTab === t.key;
          const count = counts[t.key];
          const disabled = searching && count === 0;
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              data-tab={t.key}
              aria-selected={isSel}
              aria-controls={listId}
              aria-disabled={disabled || undefined}
              tabIndex={isSel || (!selectedTab && t.key === tab) ? 0 : -1}
              onClick={() => {
                if (disabled) return;
                setTab(t.key);
                if (searching) scrollToTab(t.key);
              }}
              className={`flex h-7 items-center justify-center gap-1.5 rounded-md text-xs ${
                isSel ? "bg-panel font-medium text-acc-ink" : disabled ? "cursor-default text-ink2 opacity-60" : "text-ink2 hover:text-ink"
              }`}
            >
              {t.label}
              {count !== null &&
                (searching ? (
                  count > 0 && (
                    <span className="text-[11px] font-medium text-acc-ink tabular-nums">
                      {number(count)}
                    </span>
                  )
                ) : (
                  <span className="text-[11px] font-normal text-ink2 tabular-nums">
                    {number(count)}
                  </span>
                ))}
            </button>
          );
        })}
      </div>

      <span className="sr-only" aria-live="polite">
        {searching && (matchCount ? `${number(matchCount)} results` : loadingIcons ? "" : "No results")}
      </span>

      {/* grid */}
      <div className="relative mt-1.5 min-h-0 flex-1">
        {pinHeader && pinSection && (
          <div
            aria-hidden
            style={{ transform: `translateY(${pinShift}px)`, height: HEADER_H }}
            className="pointer-events-none absolute inset-x-0 top-0 z-[1] flex items-end bg-panel px-3 pb-1 text-[11px] font-medium text-ink2"
          >
            {headerLabel(pinSection)}
          </div>
        )}
        <div
          ref={scrollRef}
          id={listId}
          role="listbox"
          aria-label={searching ? `Results for ${q}` : (TABS.find((t) => t.key === tab)?.label ?? "")}
          aria-activedescendant={active >= 0 ? optionId(active) : undefined}
          aria-busy={sections.some((s) => s.status === "loading") || undefined}
          tabIndex={cells.length ? 0 : -1}
          onKeyDown={(e) => onNavKey(e, false)}
          onFocus={onGridFocus}
          onScroll={onScroll}
          onPointerMove={onPointerMove}
          // An outline, not the ring the other controls use: it is drawn over the pinned section
          // header, where an inset shadow would be hidden. (No `outline-none` base: in Tailwind 4 it
          // sets the outline style to none, which the focus-visible outline would inherit.)
          className="h-full overflow-y-auto overscroll-contain focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc"
        >
          {emptySearch ? (
            <div className="flex h-full flex-col items-center justify-center px-6 text-center">
              <p className="text-xs font-medium text-ink">Nothing matches “{q}”</p>
              <p className="mt-1 text-xs text-ink2">
                Try one word — like arrow, money, chart or linkedin.
              </p>
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  inputRef.current?.focus();
                }}
                className="rn-btn mt-3"
              >
                Clear search
              </button>
            </div>
          ) : (
            <div className="relative" style={{ height: total }}>
              {windowRows.map(renderRow)}
            </div>
          )}
        </div>
      </div>

      {/* footer: what Enter would pick */}
      <div className="flex h-10 shrink-0 items-center gap-2 border-t border-line px-3">
        {activeCell ? (
          <>
            <span className="flex h-6 min-w-6 shrink-0 items-center justify-center text-ink2">
              <CellGlyph cell={activeCell} icons={icons} size="footer" />
            </span>
            <span className="min-w-0 truncate text-xs font-medium text-ink">
              {activeCell.label}
              {activeCell.type === "logo" && <span className="ml-1 font-normal text-ink2">logo</span>}
            </span>
            <span className="ml-auto shrink-0 text-[11px] text-ink2">
              <kbd className="rounded border border-line2 px-1 font-sans">↵</kbd> to add
            </span>
          </>
        ) : (
          <span className="truncate text-[11px] text-ink2">
            Arrows to move · <kbd className="rounded border border-line2 px-1 font-sans">↵</kbd> to add ·{" "}
            <kbd className="rounded border border-line2 px-1 font-sans">Esc</kbd> to close
          </span>
        )}
      </div>
    </div>
  );
}
