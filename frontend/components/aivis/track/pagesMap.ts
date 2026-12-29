import type { CitedPageRow, VisPlatform } from "@/lib/geo/visibility/types";

/**
 * The map from your pages to the platforms that cite them, and where each box goes. Pure, so it's
 * tested (__tests__/pages-map.test.ts). Every citation is on the map once: pages past the most it
 * draws share one box, so the pages, the platforms and the links all add up to the same total.
 */

export interface MapPage {
  /** The page's address, or "rest" for the box the other pages share. */
  id: string;
  url: string | null;
  label: string;
  citations: number;
  /** Null for the shared box: two pages can be cited for the same keyword, so theirs can't be added up. */
  keywords: number | null;
  /** How many pages the box stands for. */
  pages: number;
  by: Partial<Record<VisPlatform, number>>;
}

export interface MapPlatform {
  platform: VisPlatform;
  citations: number;
  /** How many of your pages it cites. */
  pages: number;
}

export interface MapLink {
  page: string;
  platform: VisPlatform;
  citations: number;
}

export interface PagesMapModel {
  pages: MapPage[];
  platforms: MapPlatform[];
  links: MapLink[];
  total: number;
}

export const REST = "rest";

/** "/blog/tents", "/ (home)", or the whole address without https:// when it's on another host. */
export function pageLabel(url: string, site: string): string {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, "");
    const path = `${u.pathname}${u.search}`;
    if (host !== site.replace(/^www\./, "")) return `${host}${path === "/" ? "" : path}`;
    return path === "/" ? "/ (home)" : path;
  } catch {
    return url;
  }
}

export function pagesMap(rows: readonly CitedPageRow[], platforms: readonly VisPlatform[], site: string, most: number): PagesMapModel {
  // A shared box for a single page would only hide its name.
  const cut = rows.length > most + 1 ? most : rows.length;
  const rest = rows.slice(cut);
  const pages: MapPage[] = rows.slice(0, cut).map((r) => ({ id: r.url, url: r.url, label: pageLabel(r.url, site), citations: r.citations, keywords: r.keywords, pages: 1, by: r.byPlatform }));
  if (rest.length) {
    const by: MapPage["by"] = {};
    for (const r of rest) for (const p of platforms) if (r.byPlatform[p]) by[p] = (by[p] ?? 0) + r.byPlatform[p]!;
    pages.push({ id: REST, url: null, label: `${rest.length.toLocaleString("en-US")} more pages`, citations: rest.reduce((n, r) => n + r.citations, 0), keywords: null, pages: rest.length, by });
  }
  return {
    pages,
    platforms: platforms.map((platform) => ({
      platform,
      citations: rows.reduce((n, r) => n + (r.byPlatform[platform] ?? 0), 0),
      pages: rows.filter((r) => r.byPlatform[platform]).length,
    })),
    links: pages.flatMap((page) => platforms.flatMap((platform) => (page.by[platform] ? [{ page: page.id, platform, citations: page.by[platform]! }] : []))),
    total: rows.reduce((n, r) => n + r.citations, 0),
  };
}

/** Where a column of `count` boxes starts: as tall as they need, centred in `height`. */
export function stack(count: number, box: number, gap: number, height: number): (i: number) => number {
  const tall = count * box + Math.max(0, count - 1) * gap;
  const start = Math.max(0, (height - tall) / 2);
  return (i) => start + i * (box + gap);
}

/** Boxes spread over the whole height, the first at the top and the last at the bottom. One box is in the middle. */
export function spread(count: number, box: number, height: number): (i: number) => number {
  if (count < 2) return () => Math.max(0, (height - box) / 2);
  const step = (height - box) / (count - 1);
  return (i) => i * step;
}

/**
 * A link's width in px: thicker for more citations, and always thick enough to see. One citation is
 * always thin, and when no link has more than a few, none is drawn as if it had many.
 */
export const linkWidth = (citations: number, most: number, widest: number): number => {
  const thin = 1.5;
  return thin + (widest - thin) * Math.min(1, Math.max(0, citations - 1) / Math.max(9, most - 1));
};

/** A curve from one box's side to another's. */
export const curve = (x1: number, y1: number, x2: number, y2: number): string => {
  const mid = (x1 + x2) / 2;
  return `M${x1} ${y1.toFixed(1)}C${mid} ${y1.toFixed(1)} ${mid} ${y2.toFixed(1)} ${x2} ${y2.toFixed(1)}`;
};

/* ── the Map view's window on the map ── */

export interface MapWindow {
  x: number;
  y: number;
  zoom: number;
}

export interface Size {
  width: number;
  height: number;
}

/** The space kept clear around the map, and above it for the zoom buttons. */
export const EDGE = 16;
export const TOP_ROOM = 52;
export const ZOOM = { least: 0.3, most: 2 } as const;

function placed(map: Size, box: Size, zoom: number): MapWindow {
  return {
    zoom,
    x: Math.max(EDGE, (box.width - map.width * zoom) / 2),
    y: Math.max(TOP_ROOM, (box.height + TOP_ROOM - EDGE - map.height * zoom) / 2),
  };
}

/**
 * How the Map view opens: at full size, so its 11 px text is 11 px. When the map is bigger than the
 * window, it starts at the top and the user moves it. It never opens smaller to fit.
 */
export const openAt = (map: Size, box: Size): MapWindow => placed(map, box, 1);

/** The whole map at once, however small that makes it. The Fit button does this, never the page itself. */
export function fitAll(map: Size, box: Size): MapWindow {
  const zoom = Math.min(1, (box.width - EDGE * 2) / map.width, (box.height - TOP_ROOM - EDGE) / map.height);
  return placed(map, box, Math.max(ZOOM.least, zoom));
}

/** Zooms by `factor`, keeping the point at (cx, cy) where it is. */
export function zoomBy(at: MapWindow, factor: number, cx: number, cy: number): MapWindow {
  const zoom = Math.max(ZOOM.least, Math.min(ZOOM.most, at.zoom * factor));
  return { zoom, x: cx - ((cx - at.x) * zoom) / at.zoom, y: cy - ((cy - at.y) * zoom) / at.zoom };
}
