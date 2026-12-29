"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Clock, Loader2, Search, X } from "lucide-react";
import { BRANDS, BRAND_CATEGORIES, BrandLogo, type Brand } from "@/components/icons/brands";
import { STICKER_ICONS } from "@/components/flow/shapes";
import { LucideGlyph, lucideLabel, searchLucideNames, useLucideIcons, type LucideMap } from "@/components/icons/lucideCatalog";
import { lucideSynonyms } from "@/components/icons/lucideTags";
import { EMOJI_FONT, EMOJI_STICKERS, STAMP_STICKERS, STICKER_CATEGORIES, searchScore, stampInk } from "./stickers";

/**
 * The planner's sticker picker: emoji, rubber stamps, brand logos and line icons in one popover.
 *
 * Search sits on top and covers every tab at once — "linkedin" finds the logo from the Stickers
 * tab, "done" finds both the ✅ and the DONE stamp — with each tab's matches in its own section,
 * the strongest section first, and match counts on the tab bar. Browsing is by tab, and within Stickers and Logos
 * by category chips that jump to their section (the grid is one scroll, so nothing is hidden
 * behind a chip).
 *
 * Keyboard: focus stays in the search box while the arrows move a highlight through the grid
 * (aria-activedescendant), Enter adds the highlighted item — or the best match straight after
 * typing — and Escape closes. Left/Right keep moving the caret until the highlight is in use.
 *
 * Icons: the Icons tab holds every Lucide icon (~1,750). The set is a lazy chunk (lucideCatalog),
 * fetched the first time the Icons tab or a search needs it; until then the tab shows AI Flow's
 * 27 built-in icons, which stay first as "Popular". Sections that long draw only the rows in view
 * (WindowedRows), so opening the tab mounts about a hundred cells, not 1,750.
 *
 * Picking does not close the picker; the parent unmounts it (it decides whether the next click
 * places the sticker or it lands where a menu was opened).
 */

export type PickedSticker =
  | { kind: "sticker"; emoji: string }
  | { kind: "sticker"; stamp: { label: string; color: string } }
  | { kind: "logo"; brand: string }
  | { kind: "icon"; icon: string };

type Tab = "stickers" | "stamps" | "logos" | "icons";

const TABS: { key: Tab; label: string }[] = [
  { key: "stickers", label: "Stickers" },
  { key: "stamps", label: "Stamps" },
  { key: "logos", label: "Logos" },
  { key: "icons", label: "Icons" },
];

const TAB_KEY = "seofy.planner.stickerTab";
const RECENT_KEY = "seofy.planner.stickerRecent";
const RECENT_KEEP = 16;
const RECENT_SHOW = 8;

/* ------------------------------------------------------------------ catalogue */

type Item = { id: string; tab: Tab; name: string; keywords: readonly string[] } & (
  | { type: "emoji"; emoji: string }
  | { type: "stamp"; label: string; color: string }
  | { type: "logo"; brand: Brand }
  | { type: "icon"; icon: string }
);

// Names and search words for AI Flow's line icons (components/flow/shapes.tsx STICKER_ICONS).
// An icon added there later still appears, named from its component name.
const ICON_META: Record<string, [name: string, words: string]> = {
  Star: ["Star", "favourite favorite rating important"],
  Heart: ["Heart", "love like favourite"],
  Check: ["Check", "tick done yes ok"],
  CheckCircle2: ["Check circle", "done complete tick approved"],
  ArrowRight: ["Arrow right", "next forward direction"],
  Zap: ["Lightning", "zap fast energy power quick"],
  Sparkles: ["Sparkles", "new magic ai shiny"],
  Flame: ["Flame", "fire hot trending streak"],
  ThumbsUp: ["Thumbs up", "like approve good yes"],
  Smile: ["Smile", "happy face"],
  Bell: ["Bell", "reminder notification alert"],
  Flag: ["Flag", "milestone goal mark"],
  MapPin: ["Map pin", "location place marker"],
  Tag: ["Tag", "label price category"],
  Award: ["Award", "medal badge prize winner"],
  Target: ["Target", "goal aim focus objective"],
  Lightbulb: ["Lightbulb", "idea insight tip"],
  Rocket: ["Rocket", "launch ship growth"],
  Crown: ["Crown", "best vip premium"],
  Gift: ["Gift", "present giveaway bonus"],
  Music: ["Music", "song audio"],
  Camera: ["Camera", "photo picture shoot"],
  Sun: ["Sun", "day morning bright"],
  Moon: ["Moon", "night evening"],
  Cloud: ["Cloud", "weather storage"],
  AlertTriangle: ["Warning", "alert caution risk triangle"],
  Quote: ["Quote", "testimonial citation"],
};

const words = (s: string) => s.toLowerCase().split(/\s+/).filter(Boolean);

const splitCamel = (s: string) =>
  s
    .replace(/([a-z])([A-Z0-9])/g, "$1 $2")
    .toLowerCase()
    .replace(/^./, (c) => c.toUpperCase());

const EMOJI_ITEMS: Item[] = EMOJI_STICKERS.map((s) => ({
  id: s.id,
  tab: "stickers",
  type: "emoji",
  emoji: s.emoji ?? "",
  name: s.name,
  keywords: s.keywords,
}));

const EMOJI_BY_CATEGORY = new Map(
  STICKER_CATEGORIES.map((c) => [c.key, EMOJI_ITEMS.filter((_, i) => EMOJI_STICKERS[i].category === c.key)]),
);

const STAMP_ITEMS: Item[] = STAMP_STICKERS.map((s) => ({
  id: s.id,
  tab: "stamps",
  type: "stamp",
  label: s.stamp?.label ?? s.name,
  color: s.stamp?.color ?? "#ef4444",
  name: s.name,
  keywords: [...s.keywords, "stamp", "label"],
}));

const LOGO_ITEMS: Item[] = BRANDS.map((b) => ({
  id: `logo-${b.key}`,
  tab: "logos",
  type: "logo",
  brand: b,
  name: b.name,
  keywords: [...b.keywords, b.category, "logo"],
}));

const ICON_ITEMS: Item[] = Object.keys(STICKER_ICONS).map((key) => {
  const [name, extra] = ICON_META[key] ?? [splitCamel(key), ""];
  return { id: `icon-${key}`, tab: "icons", type: "icon", icon: key, name, keywords: [...words(extra), "icon"] };
});

const ITEMS_BY_TAB: Record<Tab, Item[]> = {
  stickers: EMOJI_ITEMS,
  stamps: STAMP_ITEMS,
  logos: LOGO_ITEMS,
  icons: ICON_ITEMS,
};

const ITEM_BY_ID = new Map(Object.values(ITEMS_BY_TAB).flatMap((list) => list.map((it) => [it.id, it] as const)));

/* The rest of Lucide, once its chunk has loaded. Named from the component name ("ChartNoAxesColumn"
   → "Chart No Axes Column"); an icon that is one of the 27 keeps its curated item, so it is listed
   once, under Popular, with its friendlier name and search words. */

const CURATED_BY_NAME = new Map(Object.keys(STICKER_ICONS).map((key, i) => [key, ICON_ITEMS[i]] as const));
const LUCIDE_ID = /^icon-[A-Z][A-Za-z0-9]*$/;
const iconItemCache = new Map<string, Item>();

/** The picker item for any Lucide icon name: the curated one when there is one. */
function iconItem(name: string): Item {
  const curated = CURATED_BY_NAME.get(name);
  if (curated) return curated;
  let it = iconItemCache.get(name);
  if (!it) {
    it = { id: `icon-${name}`, tab: "icons", type: "icon", icon: name, name: lucideLabel(name), keywords: [] };
    iconItemCache.set(name, it);
  }
  return it;
}

interface LucideItems {
  names: string[];
  /** Every icon that is not one of the curated 27, in Lucide's order. */
  rest: Item[];
  byName: Map<string, Item>;
}

let lucideItemsMemo: { map: LucideMap; value: LucideItems } | null = null;

function lucideItems(map: LucideMap): LucideItems {
  if (lucideItemsMemo?.map === map) return lucideItemsMemo.value;
  // Matched by component as well as by name: Lucide 1.x renamed two of the curated ones
  // (CheckCircle2 is CircleCheck now, AlertTriangle is TriangleAlert), and the new name must not
  // list the same glyph a second time under "All icons".
  const curatedByIcon = new Map(Object.entries(STICKER_ICONS).map(([key, Icon]) => [Icon, CURATED_BY_NAME.get(key)] as const));
  const names = Object.keys(map);
  const rest: Item[] = [];
  const byName = new Map<string, Item>();
  for (const name of names) {
    const curated = CURATED_BY_NAME.get(name) ?? curatedByIcon.get(map[name]);
    const it = curated ?? iconItem(name);
    if (!curated) rest.push(it);
    byName.set(name, it);
  }
  const value = { names, rest, byName };
  lucideItemsMemo = { map, value };
  return value;
}

/** A remembered pick: one of the built-in items, or any Lucide icon (checked against the set once it is in). */
function itemById(id: string, lucide: LucideItems | null): Item | undefined {
  const known = ITEM_BY_ID.get(id);
  if (known || !LUCIDE_ID.test(id)) return known;
  const name = id.slice("icon-".length);
  return !lucide || lucide.byName.has(name) ? iconItem(name) : undefined;
}

/** Grid columns per tab: emoji and icons are small squares, logos a little larger, stamps wide. */
const COLS: Record<Tab, number> = { stickers: 8, stamps: 2, logos: 6, icons: 8 };

/** Cell height per tab: the class draws it, the number lets a windowed section place its rows. */
const CELL: Record<Tab, { cls: string; px: number }> = {
  stickers: { cls: "h-10", px: 40 },
  stamps: { cls: "h-12", px: 48 },
  logos: { cls: "h-[52px]", px: 52 },
  icons: { cls: "h-10", px: 40 },
};

interface Section {
  key: string;
  tab: Tab;
  label: string;
  cols: number;
  items: Item[];
}

function browseSections(tab: Tab, recent: Item[], lucide: LucideItems | null): Section[] {
  if (tab === "stickers") {
    const out: Section[] = [];
    if (recent.length) out.push({ key: "recent", tab, label: "Recently used", cols: COLS.stickers, items: recent });
    for (const c of STICKER_CATEGORIES) {
      out.push({ key: c.key, tab, label: c.label, cols: COLS.stickers, items: EMOJI_BY_CATEGORY.get(c.key) ?? [] });
    }
    return out;
  }
  if (tab === "logos") {
    return BRAND_CATEGORIES.map((c) => ({
      key: `logos-${c.key}`,
      tab,
      label: c.label,
      cols: COLS.logos,
      items: LOGO_ITEMS.filter((it) => it.type === "logo" && it.brand.category === c.key),
    }));
  }
  if (tab === "icons") {
    const out: Section[] = [{ key: "icons-popular", tab, label: "Popular", cols: COLS.icons, items: ICON_ITEMS }];
    if (lucide) out.push({ key: "icons-all", tab, label: "All icons", cols: COLS.icons, items: lucide.rest });
    return out;
  }
  return [{ key: tab, tab, label: "Stamps", cols: COLS[tab], items: ITEMS_BY_TAB[tab] }];
}

type Matches = { items: Item[]; best: number };

function searchTab(t: Tab, query: string): Matches {
  const scored = ITEMS_BY_TAB[t]
    .map((it, i) => ({ it, i, score: searchScore(query, it.name, it.keywords, it.type === "emoji" ? it.emoji : undefined) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i);
  return { items: scored.map((x) => x.it), best: scored[0]?.score ?? 0 };
}

/**
 * Icons: the curated 27 by their names and search words ("launch" finds Rocket), and — once it has
 * loaded — all of Lucide, found by searchLucideNames, plus the plain words its names do not say
 * ("money" → Banknote), from the synonyms the shape library searches too. All are scored on the
 * same scale as the other tabs so the sections still order by their best match: a synonym counts
 * as a keyword (18 for the whole word, 12 for a prefix), and an icon only Lucide's matcher finds
 * ("circlecheck") scores 1 and keeps that matcher's order. "cat" leads with Cat, not with Tag's "category".
 */
function searchIcons(query: string, lucide: LucideItems | null): Matches {
  const hits = new Map<string, { it: Item; score: number; order: number }>();
  ICON_ITEMS.forEach((it, i) => {
    const score = searchScore(query, it.name, it.keywords);
    if (score > 0) hits.set(it.id, { it, score, order: i });
  });
  if (lucide) {
    searchLucideNames(lucide.names, query).forEach((name, rank) => {
      const it = lucide.byName.get(name);
      if (!it) return;
      const score = Math.max(1, searchScore(query, it.name, it.keywords));
      const had = hits.get(it.id);
      if (had) had.score = Math.max(had.score, score);
      else hits.set(it.id, { it, score, order: ICON_ITEMS.length + rank });
    });
    const { exact, related } = lucideSynonyms(query);
    [...exact, ...related].forEach((name, rank) => {
      const it = lucide.byName.get(name);
      if (!it) return;
      const score = rank < exact.length ? 18 : 12;
      const had = hits.get(it.id);
      if (had) had.score = Math.max(had.score, score);
      else hits.set(it.id, { it, score, order: ICON_ITEMS.length + lucide.names.length + rank });
    });
  }
  const sorted = [...hits.values()].sort((a, b) => b.score - a.score || a.order - b.order);
  return { items: sorted.map((h) => h.it), best: sorted[0]?.score ?? 0 };
}

/**
 * Every tab's matches, best first within each tab. Sections are ordered by their best match, so
 * "star" leads with ⭐ even from the Logos tab (whose best is Trustpilot's "stars" keyword); the tab
 * the search started on wins ties, then the tab bar's order.
 */
function searchSections(query: string, lead: Tab, lucide: LucideItems | null): Section[] {
  const out: (Section & { best: number; order: number })[] = [];
  TABS.forEach(({ key: t, label }, order) => {
    const { items, best } = t === "icons" ? searchIcons(query, lucide) : searchTab(t, query);
    if (items.length) out.push({ key: `search-${t}`, tab: t, label, cols: COLS[t], items, best, order });
  });
  return out.sort((a, b) => b.best - a.best || Number(b.tab === lead) - Number(a.tab === lead) || a.order - b.order);
}

function toPicked(it: Item): PickedSticker {
  switch (it.type) {
    case "emoji":
      return { kind: "sticker", emoji: it.emoji };
    case "stamp":
      return { kind: "sticker", stamp: { label: it.label, color: it.color } };
    case "logo":
      return { kind: "logo", brand: it.brand.key };
    case "icon":
      return { kind: "icon", icon: it.icon };
  }
}

/* ------------------------------------------------------------------ storage (per user, best effort) */

function readTab(): Tab {
  try {
    const v = window.localStorage.getItem(TAB_KEY);
    return TABS.some((t) => t.key === v) ? (v as Tab) : "stickers";
  } catch {
    return "stickers";
  }
}

function readRecent(): string[] {
  try {
    const v = JSON.parse(window.localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && (ITEM_BY_ID.has(x) || LUCIDE_ID.test(x))) : [];
  } catch {
    return [];
  }
}

function write(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* private window or storage full: the picker still works, it just forgets */
  }
}

/* ------------------------------------------------------------------ cells */

const KBD = "rounded-[4px] border border-line2 px-1 font-sans";

/** The picker's small stamp: the board's rubber-stamp look in plain CSS, cheap enough for a grid. */
function MiniStamp({ label, color }: { label: string; color: string }) {
  const ink = stampInk(color);
  return (
    <span
      style={{ "--stamp-ink": ink.light, "--stamp-ink-dark": ink.dark } as CSSProperties}
      className="inline-flex -rotate-3 items-center justify-center whitespace-nowrap rounded-md border-2 border-current px-2.5 py-1 text-[13px] font-semibold leading-none tracking-[0.05em] opacity-90 outline outline-1 outline-offset-[-5px] outline-current [color:var(--stamp-ink)] dark:[color:var(--stamp-ink-dark)]"
    >
      {label.toUpperCase()}
    </span>
  );
}

function ItemGlyph({ item, size }: { item: Item; size: "cell" | "logo" | "footer" }) {
  switch (item.type) {
    case "emoji":
      return (
        <span style={{ fontFamily: EMOJI_FONT }} className={size === "footer" ? "text-[20px] leading-none" : "text-[25px] leading-none"}>
          {item.emoji}
        </span>
      );
    case "stamp":
      return <MiniStamp label={item.label} color={item.color} />;
    case "logo":
      return <BrandLogo brand={item.brand.key} size={size === "logo" ? 30 : size === "footer" ? 20 : 24} />;
    case "icon": {
      const px = size === "footer" ? 18 : 22;
      return (
        <LucideGlyph name={item.icon} style={{ width: px, height: px }} strokeWidth={2} className="text-ink2" />
      );
    }
  }
}

/* ------------------------------------------------------------------ long sections */

/** gap-0.5 between cells, in px. */
const GAP = 2;
/** Sections longer than this draw only the rows in view (All icons, a broad icon search). */
const WINDOW_MIN = 120;
/** Rows drawn above and below the view, so a quick scroll does not show blank rows. */
const OVERSCAN = 3;
/** The picker's height, for the first frame and for environments that report no layout. */
const VIEW_FALLBACK = 460;

/**
 * A long section's grid, drawn a row at a time: each row is positioned at its own offset inside a
 * box as tall as the whole section, so the scrollbar, the sticky header and the section spy see
 * the real length. The highlighted row is always drawn, even out of view, so aria-activedescendant
 * points at a real element and the keyboard can walk the whole list (the parent then scrolls it in).
 */
function WindowedRows({
  items,
  start,
  cols,
  cellPx,
  active,
  scrollRef,
  renderCell,
}: {
  items: Item[];
  /** Flat index of the first item. */
  start: number;
  cols: number;
  cellPx: number;
  active: number;
  scrollRef: RefObject<HTMLDivElement | null>;
  renderCell: (it: Item, idx: number, pos: number) => ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const pitch = cellPx + GAP;
  const rowCount = Math.ceil(items.length / cols);
  const [range, setRange] = useState(() => ({ first: 0, last: Math.min(rowCount, Math.ceil(VIEW_FALLBACK / pitch) + OVERSCAN) }));

  // Re-measured on scroll, on resize, and whenever the items change: a new search can move this
  // section up or down the list without changing its length.
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    const el = ref.current;
    if (!scroller || !el) return;
    const measure = () => {
      const top = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
      const from = scroller.scrollTop - top;
      const view = scroller.clientHeight || VIEW_FALLBACK;
      const first = Math.max(0, Math.min(rowCount, Math.floor(from / pitch) - OVERSCAN));
      const last = Math.max(first, Math.min(rowCount, Math.ceil((from + view) / pitch) + OVERSCAN));
      setRange((r) => (r.first === first && r.last === last ? r : { first, last }));
    };
    measure();
    scroller.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    return () => {
      scroller.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
    };
  }, [scrollRef, items, rowCount, pitch]);

  // Clamped here too: a narrower search renders once with the old range before it is re-measured.
  const rows: number[] = [];
  for (let r = range.first; r < Math.min(range.last, rowCount); r++) rows.push(r);
  const activeRow = active >= start && active < start + items.length ? Math.floor((active - start) / cols) : -1;
  if (activeRow >= 0 && (activeRow < range.first || activeRow >= range.last)) {
    rows.push(activeRow);
    rows.sort((a, b) => a - b);
  }

  return (
    <div ref={ref} className="relative" style={{ height: rowCount * pitch - GAP }}>
      {rows.map((r) => (
        <div
          key={r}
          className="absolute inset-x-0 grid gap-0.5"
          style={{ top: r * pitch, gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
        >
          {items.slice(r * cols, r * cols + cols).map((it, k) => renderCell(it, start + r * cols + k, r * cols + k))}
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ the picker */

export function StickerPicker({
  onPick,
  onClose,
  anchor = "left",
}: {
  onPick: (s: PickedSticker) => void;
  onClose: () => void;
  anchor?: "left" | "bottom";
}) {
  const uid = useId().replace(/[^A-Za-z0-9_-]/g, "");
  const listId = `${uid}-list`;
  const optionId = (i: number) => `${uid}-o${i}`;

  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const lastPointer = useRef<{ x: number; y: number } | null>(null);

  const [tab, setTabState] = useState<Tab>(readTab);
  // The tab a search favours on ties: the one open when it started, so clicking a tab mid-search
  // only scrolls to that tab's matches instead of reordering the results under the pointer.
  const [lead, setLead] = useState<Tab>(readTab);
  // Read once per opening: a pick while the picker stays open must not reshuffle the grid under the pointer.
  const [recentIds] = useState<string[]>(readRecent);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(-1);
  /** Whether the highlight is in use (arrows or pointer) — until then Left/Right move the caret. */
  const [navigating, setNavigating] = useState(false);
  const [spy, setSpy] = useState<string>("");
  const [shown, setShown] = useState(false);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const q = query.trim();
  const searching = q.length > 0;

  // The full icon set is fetched only when something here needs it: the Icons tab, or a search
  // (which covers every tab). Once in, it stays for the session.
  const needIcons = searching || tab === "icons";
  const { icons, error: iconsFailed, retry: retryIcons } = useLucideIcons(needIcons);
  const lucide = useMemo(() => (icons ? lucideItems(icons) : null), [icons]);
  const iconsPending = needIcons && !lucide;
  // "Loading all icons…" only when the load is slow enough to notice: from the app's own server
  // it usually lands before a spinner would have been seen.
  const [iconsSlow, setIconsSlow] = useState(false);
  useEffect(() => {
    setIconsSlow(false);
    if (!iconsPending || iconsFailed) return;
    const t = window.setTimeout(() => setIconsSlow(true), 250);
    return () => window.clearTimeout(t);
  }, [iconsPending, iconsFailed]);

  const recent = useMemo(
    () =>
      recentIds
        .map((id) => itemById(id, lucide))
        .filter((it): it is Item => !!it && it.type !== "stamp")
        .slice(0, RECENT_SHOW),
    [recentIds, lucide],
  );

  // Kept apart so a tab click mid-search (which changes `tab`) leaves the result sections untouched.
  const results = useMemo(() => (searching ? searchSections(q, lead, lucide) : null), [searching, q, lead, lucide]);
  const browse = useMemo(() => browseSections(tab, recent, lucide), [tab, recent, lucide]);
  const sections = results ?? browse;

  // One flat index across every section, plus the rows the arrow keys walk.
  const { flat, rows, rowOf, sectionStart } = useMemo(() => {
    const flat: Item[] = [];
    const rows: { start: number; count: number }[] = [];
    const rowOf: number[] = [];
    const sectionStart: number[] = [];
    for (const s of sections) {
      sectionStart.push(flat.length);
      for (let i = 0; i < s.items.length; i += s.cols) {
        const count = Math.min(s.cols, s.items.length - i);
        for (let k = 0; k < count; k++) rowOf.push(rows.length);
        rows.push({ start: flat.length + i, count });
      }
      flat.push(...s.items);
    }
    return { flat, rows, rowOf, sectionStart };
  }, [sections]);

  const counts = useMemo(() => {
    const c: Partial<Record<Tab, number>> = {};
    if (searching) for (const s of sections) c[s.tab] = s.items.length;
    return c;
  }, [searching, sections]);

  /* ---------------------------------------------------------------- lifecycle */

  // Entrance: a short scale-and-fade from the side it opens from (skipped under reduced motion).
  useEffect(() => {
    const raf = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(raf);
  }, []);

  // Focus the search on open; hand focus back to whatever opened the picker when it goes away.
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

  // Click outside closes. `click`, not pointerdown, so pressing the toolbar button that toggles the
  // picker closes it once instead of closing and reopening; the timestamp skips the very click that
  // opened it; composedPath still holds a button that a re-render has since removed from the DOM.
  useEffect(() => {
    const openedAt = performance.now();
    const onClick = (e: MouseEvent) => {
      if (e.timeStamp < openedAt) return;
      const root = rootRef.current;
      if (root && !e.composedPath().includes(root)) onCloseRef.current();
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  // Escape closes the picker and nothing else: caught before the board's own Escape handling.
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

  // A new search starts at the top with its best match highlighted, so Enter adds it.
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
    setActive(searching ? 0 : -1);
    setNavigating(false);
  }, [q, searching]);

  // Browsing a new tab starts at its top, and the next search leads with it.
  useEffect(() => {
    if (searching) return;
    setLead(tab);
    scrollRef.current?.scrollTo({ top: 0 });
    setActive(-1);
    setNavigating(false);
  }, [tab, searching]);

  useEffect(() => {
    setSpy(sections[0]?.key ?? "");
  }, [sections]);

  // Keep the highlight in view, clear of the sticky section header.
  useEffect(() => {
    const scroller = scrollRef.current;
    if (active < 0 || !scroller) return;
    const el = scroller.querySelector<HTMLElement>(`[data-idx="${active}"]`);
    if (!el) return;
    const box = scroller.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const top = r.top - box.top + scroller.scrollTop;
    const header = 28;
    if (top - header < scroller.scrollTop) scroller.scrollTop = Math.max(0, top - header - 4);
    else if (top + r.height > scroller.scrollTop + scroller.clientHeight) {
      scroller.scrollTop = top + r.height - scroller.clientHeight + 6;
    }
  }, [active]);

  /* ---------------------------------------------------------------- actions */

  const setTab = useCallback((t: Tab) => {
    setTabState(t);
    write(TAB_KEY, t);
  }, []);

  const pick = useCallback(
    (it: Item) => {
      if (it.type !== "stamp") {
        const next = [it.id, ...readRecent().filter((id) => id !== it.id)].slice(0, RECENT_KEEP);
        write(RECENT_KEY, JSON.stringify(next));
      }
      onPick(toPicked(it));
    },
    [onPick],
  );

  const scrollToSection = useCallback((key: string) => {
    const scroller = scrollRef.current;
    const el = scroller?.querySelector<HTMLElement>(`[data-section="${key}"]`);
    if (!scroller || !el) return;
    const top = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    scroller.scrollTo({ top: Math.max(0, top) });
    setSpy(key);
  }, []);

  // Which section is at the top of the scroll: drives the highlighted chip (and tab, while searching).
  const onScroll = useCallback(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const els = Array.from(scroller.querySelectorAll<HTMLElement>("[data-section]"));
    if (!els.length) return;
    const atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
    let current = els[0];
    if (atBottom) current = els[els.length - 1];
    else {
      const base = scroller.getBoundingClientRect().top - scroller.scrollTop;
      for (const el of els) {
        if (el.getBoundingClientRect().top - base <= scroller.scrollTop + 1) current = el;
        else break;
      }
    }
    setSpy(current.dataset.section ?? "");
  }, []);

  const move = useCallback(
    (from: number, dir: -1 | 1): number => {
      if (!flat.length) return -1;
      if (from < 0 || from >= flat.length) return dir > 0 ? 0 : -1;
      const r = rowOf[from];
      const col = from - rows[r].start;
      const next = r + dir;
      if (next < 0) return -1;
      if (next >= rows.length) return from;
      return rows[next].start + Math.min(col, rows[next].count - 1);
    },
    [flat.length, rowOf, rows],
  );

  const onNavKey = (e: ReactKeyboardEvent, fromInput: boolean) => {
    if (e.nativeEvent.isComposing) return;
    const last = flat.length - 1;
    switch (e.key) {
      case "ArrowDown": {
        e.preventDefault();
        setNavigating(true);
        setActive((a) => move(a, 1));
        break;
      }
      case "ArrowUp": {
        e.preventDefault();
        setNavigating(true);
        const next = move(active, -1);
        setActive(next);
        if (next < 0 && !fromInput) inputRef.current?.focus();
        break;
      }
      case "ArrowRight":
      case "ArrowLeft": {
        if (fromInput && (!navigating || active < 0)) return;
        e.preventDefault();
        const step = e.key === "ArrowRight" ? 1 : -1;
        setActive((a) => (a < 0 ? 0 : Math.min(last, Math.max(0, a + step))));
        break;
      }
      case "Home":
      case "End": {
        if (fromInput || last < 0) return;
        e.preventDefault();
        setActive(e.key === "Home" ? 0 : last);
        break;
      }
      case "Enter": {
        const idx = active >= 0 ? active : searching ? 0 : -1;
        if (idx < 0 || !flat[idx]) return;
        e.preventDefault();
        pick(flat[idx]);
        break;
      }
    }
  };

  // Tabbing into the grid highlights the first item in view, so there is something to see and
  // Enter adds it straight away — without it, focus landed on the grid with nothing lit up.
  // Only keyboard focus: a click on the grid's gaps leaves the highlight to the pointer.
  const onGridFocus = (e: ReactFocusEvent<HTMLDivElement>) => {
    const scroller = e.currentTarget;
    if (e.target !== scroller || active >= 0 || !flat.length || !scroller.matches(":focus-visible")) return;
    // The first item whose middle is below the sticky section header (28, as the scroll-into-view
    // effect above reckons it); the one the list is scrolled to, not the top of the tab.
    const top = scroller.getBoundingClientRect().top + 28;
    let first = 0;
    for (const el of scroller.querySelectorAll<HTMLElement>("[data-idx]")) {
      const r = el.getBoundingClientRect();
      if (r.top + r.height / 2 >= top) {
        first = Number(el.dataset.idx);
        break;
      }
    }
    setActive(first);
    setNavigating(true);
  };

  // Hover moves the highlight, but only for a real pointer move: scrolling under a still mouse
  // must not steal the highlight from the keyboard.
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

  /* ---------------------------------------------------------------- render */

  const spySection = sections.find((s) => s.key === spy) ?? sections[0];
  const selectedTab: Tab | null = searching ? (spySection?.tab ?? null) : tab;
  const activeItem = active >= 0 ? flat[active] : undefined;

  const chips: { key: string; label: string; glyph?: string; icon?: "recent" }[] = searching
    ? []
    : tab === "stickers"
      ? [
          ...(recent.length ? [{ key: "recent", label: "Recently used", icon: "recent" as const }] : []),
          ...STICKER_CATEGORIES.map((c) => ({ key: c.key, label: c.label, glyph: c.icon })),
        ]
      : tab === "logos"
        ? BRAND_CATEGORIES.map((c) => ({ key: `logos-${c.key}`, label: c.label }))
        : [];

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-label="Stickers, stamps, logos and icons"
      onKeyDown={(e) => {
        // Letters typed here are not board shortcuts (V, N, P…); ⌘/Ctrl combos still reach the app.
        if (!e.metaKey && !e.ctrlKey) e.stopPropagation();
      }}
      className={`nodrag nopan nowheel flex h-[460px] max-h-[calc(100dvh-76px)] w-[360px] flex-col overflow-hidden rounded-[14px] border border-line2 bg-panel text-ink shadow-[var(--shadow)] transition duration-150 ease-out motion-reduce:transition-none ${
        anchor === "left" ? "origin-top-left" : "origin-bottom"
      } ${shown ? "scale-100 opacity-100" : "scale-[0.97] opacity-0"}`}
    >
      {/* search */}
      <div className="shrink-0 px-2.5 pt-2.5">
        <div className="relative">
          <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 h-[15px] w-[15px] -translate-y-1/2 text-ink3" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => onNavKey(e, true)}
            placeholder="Search stickers, logos, icons…"
            spellCheck={false}
            autoComplete="off"
            role="combobox"
            aria-expanded
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={active >= 0 ? optionId(active) : undefined}
            aria-label="Search stickers, stamps, logos and icons"
            className="rn-in h-9 pl-8 pr-9"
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
              className="rn-btn rn-btn-sm rn-btn-icon rn-btn-quiet absolute right-1 top-1 hover:bg-line"
            >
              <X aria-hidden />
            </button>
          )}
        </div>
      </div>

      {/* tabs */}
      <div
        role="tablist"
        aria-label="Sticker kinds"
        className="mx-2.5 mt-2 grid shrink-0 grid-cols-4 gap-0.5 rounded-lg bg-line p-[3px]"
        onKeyDown={(e) => {
          if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
          e.preventDefault();
          const i = TABS.findIndex((t) => t.key === (selectedTab ?? tab));
          const next = TABS[(i + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length].key;
          const btn = e.currentTarget.querySelector<HTMLButtonElement>(`[data-tab="${next}"]`);
          btn?.focus();
          btn?.click();
        }}
      >
        {TABS.map((t) => {
          const isSel = selectedTab === t.key;
          const count = counts[t.key] ?? 0;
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
                if (searching) scrollToSection(`search-${t.key}`);
              }}
              className={`flex h-[26px] items-center justify-center gap-1 rounded-md text-xs transition-colors focus-visible:outline-2 focus-visible:outline-acc motion-reduce:transition-none ${
                isSel ? "bg-panel text-acc-ink" : disabled ? "cursor-default text-ink2 opacity-50" : "text-ink2 hover:text-ink"
              }`}
            >
              {t.label}
              {searching && count > 0 && (
                <span className="text-[11px] text-ink2">{count}</span>
              )}
            </button>
          );
        })}
      </div>

      {/* category chips */}
      {chips.length > 0 && (
        <div
          className={`mx-2.5 mt-1.5 flex shrink-0 items-center gap-0.5 ${tab === "stickers" ? "justify-between" : ""}`}
          role="toolbar"
          aria-label="Jump to a category"
        >
          {chips.map((c) => {
            const on = spy === c.key;
            return (
              <button
                key={c.key}
                type="button"
                onClick={() => scrollToSection(c.key)}
                title={c.label}
                aria-label={c.label}
                aria-pressed={on}
                className={`flex h-7 shrink-0 items-center justify-center rounded-[7px] transition-colors focus-visible:outline-2 focus-visible:outline-acc motion-reduce:transition-none ${
                  c.glyph || c.icon ? "w-7" : "px-2 text-xs font-medium"
                } ${on ? "bg-tint text-acc-ink" : "text-ink2 hover:bg-line hover:text-ink"}`}
              >
                {c.icon === "recent" ? (
                  <Clock className="h-4 w-4" />
                ) : c.glyph ? (
                  <span style={{ fontFamily: EMOJI_FONT }} className="text-[16px] leading-none">
                    {c.glyph}
                  </span>
                ) : (
                  c.label
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* grid */}
      <div
        ref={scrollRef}
        id={listId}
        role="listbox"
        aria-label={searching ? `Results for ${q}` : `${TABS.find((t) => t.key === tab)?.label ?? ""}`}
        aria-activedescendant={active >= 0 ? optionId(active) : undefined}
        tabIndex={flat.length ? 0 : -1}
        onKeyDown={(e) => onNavKey(e, false)}
        onFocus={onGridFocus}
        onScroll={onScroll}
        onPointerMove={onPointerMove}
        // An outline, not the ring the other controls use: it is drawn over the sticky section
        // headers, where an inset shadow would be hidden. (No `outline-none` base: in Tailwind 4
        // it sets the outline style to none, which the focus-visible outline would inherit.)
        className="relative mt-1.5 min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 pb-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc"
      >
        {searching && flat.length === 0 && iconsPending && !iconsFailed ? (
          // Nothing yet, but the full icon set is still on its way: not "no match" until it is in.
          <div role="status" className="flex h-full items-center justify-center px-6 text-center text-xs text-ink2">
            Searching all icons…
          </div>
        ) : searching && flat.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center px-6 text-center">
            <p className="max-w-full text-[13px] font-medium text-ink [overflow-wrap:anywhere]">No stickers match “{q}”</p>
            <p className="mt-1 text-xs leading-snug text-ink2">Try one word, like launch, deadline, idea or linkedin.</p>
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
          sections.map((s, si) => {
            const headerId = `${uid}-h-${s.key}`;
            const start = sectionStart[si];
            const cell = CELL[s.tab];
            const renderCell = (it: Item, idx: number, pos: number) => {
              const on = idx === active;
              return (
                <button
                  key={it.id}
                  type="button"
                  id={optionId(idx)}
                  role="option"
                  aria-selected={on}
                  aria-label={it.type === "stamp" ? `${it.label} stamp` : it.name}
                  // A windowed section has only some of its options in the DOM: say where this one sits.
                  aria-setsize={s.items.length}
                  aria-posinset={pos + 1}
                  title={it.name}
                  tabIndex={-1}
                  data-idx={idx}
                  onClick={() => pick(it)}
                  className={`flex ${cell.cls} min-w-0 items-center justify-center rounded-[8px] transition-colors motion-reduce:transition-none ${
                    on ? "bg-tint ring-1 ring-inset ring-acc" : ""
                  }`}
                >
                  <ItemGlyph item={it} size={s.tab === "logos" ? "logo" : "cell"} />
                </button>
              );
            };
            return (
              <div key={s.key} role="group" aria-labelledby={headerId} data-section={s.key}>
                <div
                  id={headerId}
                  className="sticky top-0 z-[1] bg-panel px-1.5 pb-1 pt-1.5 text-[11px] font-medium text-ink3"
                >
                  {s.label}
                  {searching && ` (${s.items.length})`}
                </div>
                {s.items.length > WINDOW_MIN ? (
                  <WindowedRows
                    items={s.items}
                    start={start}
                    cols={s.cols}
                    cellPx={cell.px}
                    active={active}
                    scrollRef={scrollRef}
                    renderCell={renderCell}
                  />
                ) : (
                  <div className="grid gap-0.5" style={{ gridTemplateColumns: `repeat(${s.cols}, minmax(0, 1fr))` }}>
                    {s.items.map((it, k) => renderCell(it, start + k, k))}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* the full icon set: loading (when slow) or failed — outside the listbox, so Retry is a plain button */}
      {iconsPending && (iconsFailed || iconsSlow) && (
        <div
          role="status"
          className="flex h-9 shrink-0 items-center gap-2 border-t border-line pl-3 pr-1.5 text-[11px] text-ink2"
        >
          {iconsFailed ? (
            <>
              <span className="min-w-0 truncate">Could not load all icons. The popular ones still work.</span>
              <button
                type="button"
                onClick={retryIcons}
                className="rn-btn rn-btn-sm rn-btn-quiet ml-auto px-2"
              >
                Retry
              </button>
            </>
          ) : (
            <>
              <Loader2 aria-hidden className="h-3.5 w-3.5 shrink-0 animate-spin text-acc motion-reduce:animate-none" />
              <span className="truncate">Loading all icons…</span>
            </>
          )}
        </div>
      )}

      {/* footer: what Enter would add */}
      <div className="flex h-10 shrink-0 items-center gap-2 border-t border-line px-3">
        {activeItem ? (
          <>
            <span className="flex h-6 min-w-6 shrink-0 items-center justify-center">
              <ItemGlyph item={activeItem} size="footer" />
            </span>
            <span className="min-w-0 truncate text-xs font-medium text-ink">
              {activeItem.type === "stamp" ? "Stamp" : activeItem.name}
            </span>
            <span className="ml-auto shrink-0 text-[11px] text-ink2">
              <kbd className={KBD}>↵</kbd> to add
            </span>
          </>
        ) : (
          <span className="truncate text-[11px] text-ink2">
            Arrows to move, <kbd className={KBD}>↵</kbd> to add, <kbd className={KBD}>Esc</kbd> to close
          </span>
        )}
      </div>
    </div>
  );
}
