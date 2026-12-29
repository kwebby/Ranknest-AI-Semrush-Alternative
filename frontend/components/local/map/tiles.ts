/**
 * Google Maps tiles under the Local maps: the client side of lib/local/tiles, for LocalMap.
 *
 * THE CONTRACT
 *  - `useTiles()` → null while it loads, then `{ available, reason?, problem?, maxZoom, tilesToday }` from
 *    GET /api/local/tiles. Shared by every map; "available" is kept for the page's life, anything else is asked
 *    again when the next map opens (`refreshTiles()` asks again now).
 *    `available: false` means draw the map as now (streets from /api/local/streets) and say nothing loud:
 *    `reason` is a plain sentence for a tooltip or the attribution corner ("No Google Maps Platform key …").
 *  - `useTileTheme()` → "dark" when the app is in its dark theme (html.dark), else "light". Tiles of each theme
 *    are separate images, so switching themes swaps them.
 *  - `tilesFor(view, box, { theme, maxZoom })` → `{ z, tiles }`: every tile that covers the map, each with its
 *    screen rectangle (`left`, `top`, `width`, `height` in whole pixels, so neighbours never leave a seam) and
 *    `src`. Draw them first, under everything, e.g. in LocalMap's <svg>:
 *        {tiles.map((t) => t.src && <image key={t.key} href={t.src} x={t.left} y={t.top} width={t.width} height={t.height} preserveAspectRatio="none" />)}
 *    An SVG <image> that fails (204 with no key, a refusal, no network) shows nothing, so the drawn streets can
 *    stay underneath as the fallback, or be hidden once tiles show. `src` is null during server rendering:
 *    skip those. The z follows the view's zoom (rounded), and stops at `maxZoom` (tiles then grow).
 *  - `tileSrc(z, x, y, theme)` → the address of one tile, with this browser's picture key (lib/pictures/key.ts),
 *    or null on the server. Never write a tile address by hand: without the key the server refuses it.
 *  - `useCopyright(map, theme, on)` → the data attribution Google asks for the current view ("Map data ©2026
 *    Google"), or null. `map` is anything with `{ view, box }` (LocalMap's MapApi). Asked 400 ms after the view
 *    stops changing; free (not billed). `attributionOf(copyright)` gives the text to show.
 *  - **Attribution (Google's policy):** whenever tiles show, show "Google Maps" plus that copyright at the
 *    bottom right, on the map, never covered by a pin, card or control, and with no other logo overlapping it.
 *    Google's outlined Google Maps logo (its attribution assets, in public/brand-icons/google-maps-logo-*.svg)
 *    sits bottom left with its clear space; the copyright sits bottom right. Keep "© OpenStreetMap contributors" only while OSM streets show.
 *  - Billing: every tile the browser loads is one billed Map Tiles request on the user's key (100,000 a
 *    month free, then $0.60 per 1,000). Don't pre-load tiles outside the view, and don't add a cache: the
 *    browser keeps them as long as Google's Cache-Control allows, which is all the policy permits.
 */

import { useEffect, useState, useSyncExternalStore } from "react";
import { withKey } from "@/lib/pictures/key";
import { EARTH, type Box, type View } from "./projection";

export type TileTheme = "light" | "dark";
export const TILE_SIZE = 256;
export const TILE_MAX_ZOOM = 22;
/** Shown with Google's copyright whenever its tiles are on the map. */
export const GOOGLE_ATTRIBUTION = "Google Maps";

/** The whole world's width in Web Mercator metres; tile z covers WORLD / 2^z of it. */
const WORLD = 2 * Math.PI * EARTH;

/** One tile's address, with this browser's picture key; null on the server. */
export function tileSrc(z: number, x: number, y: number, theme: TileTheme = "light"): string | null {
  return withKey(`/api/local/tile?z=${z}&x=${x}&y=${y}&theme=${theme}`);
}

/** The map's zoom as Google counts it (fractional): at zoom z the world is 256 × 2^z pixels wide. */
export const zoomOf = (view: View): number => Math.log2((view.k * WORLD) / TILE_SIZE);

export interface ScreenTile {
  key: string;
  z: number;
  x: number;
  y: number;
  left: number;
  top: number;
  /** Whole pixels; a tile's width and height can differ by one, so its edges meet its neighbours' exactly. */
  width: number;
  height: number;
  src: string | null;
}

/** Every tile that covers the map now, with where it goes on screen. At most `limit` (a safety net). */
export function tilesFor(view: View, box: Box, opts: { theme?: TileTheme; maxZoom?: number; limit?: number } = {}): { z: number; tiles: ScreenTile[] } {
  const theme = opts.theme ?? "light", limit = opts.limit ?? 150;
  const z = Math.max(0, Math.min(opts.maxZoom ?? TILE_MAX_ZOOM, TILE_MAX_ZOOM, Math.round(zoomOf(view))));
  const n = 2 ** z, span = WORLD / n;
  // Screen pixel of a Mercator x / y. Edges are rounded the same way for every tile, so they meet exactly.
  const sx = (mx: number) => Math.round((mx - view.cx) * view.k + box.width / 2);
  const sy = (my: number) => Math.round((view.cy - my) * view.k + box.height / 2);
  const left = view.cx - box.width / 2 / view.k, right = view.cx + box.width / 2 / view.k;
  const top = view.cy + box.height / 2 / view.k, bottom = view.cy - box.height / 2 / view.k;
  const x0 = Math.floor((left + WORLD / 2) / span), x1 = Math.floor((right + WORLD / 2) / span);
  const y0 = Math.max(0, Math.floor((WORLD / 2 - top) / span)), y1 = Math.min(n - 1, Math.floor((WORLD / 2 - bottom) / span));
  const tiles: ScreenTile[] = [];
  for (let ty = y0; ty <= y1; ty += 1) {
    for (let i = x0; i <= x1; i += 1) {
      if (tiles.length >= limit) return { z, tiles };
      // Across the date line the same tiles repeat.
      const tx = ((i % n) + n) % n;
      const mx = -WORLD / 2 + i * span, my = WORLD / 2 - ty * span;
      const l = sx(mx), t = sy(my);
      tiles.push({ key: `${z}/${i}/${ty}/${theme}`, z, x: tx, y: ty, left: l, top: t, width: sx(mx + span) - l, height: sy(my - span) - t, src: tileSrc(z, tx, ty, theme) });
    }
  }
  return { z, tiles };
}

/** The view's edges in degrees and its zoom, as Google's viewport request takes them. */
export function viewportOf(view: View, box: Box): { zoom: number; north: number; south: number; east: number; west: number } {
  const lat = (my: number) => Math.max(-85, Math.min(85, (Math.atan(Math.sinh(my / EARTH)) * 180) / Math.PI));
  const lng = (mx: number) => {
    const d = (mx / EARTH) * (180 / Math.PI);
    return ((((d + 180) % 360) + 360) % 360) - 180;
  };
  const halfW = box.width / 2 / view.k, halfH = box.height / 2 / view.k;
  const round = (n: number) => Math.round(n * 1e6) / 1e6;
  // Google wants east and west strictly inside ±180.
  const edge = (n: number) => Math.max(-179.999999, Math.min(179.999999, round(n)));
  return {
    zoom: Math.max(0, Math.min(TILE_MAX_ZOOM, Math.round(zoomOf(view)))),
    north: round(lat(view.cy + halfH)),
    south: round(lat(view.cy - halfH)),
    east: edge(halfW * 2 >= WORLD ? 180 : lng(view.cx + halfW)),
    west: edge(halfW * 2 >= WORLD ? -180 : lng(view.cx - halfW)),
  };
}

/* ───────────────────────────── status ───────────────────────────── */

export type TilesStatus =
  | { available: true; maxZoom: number; tilesToday: number }
  | { available: false; problem: string; reason: string; detail?: string; maxZoom: number; tilesToday: number };

let status: Promise<TilesStatus> | null = null;
const listeners = new Set<() => void>();

/**
 * "Available" is kept for the page's life. Anything else is asked again by the next map that opens, so a key
 * saved in Settings works as soon as the user comes back to a map (the server remembers a refusal for a
 * minute, so asking again costs Google nothing).
 */
function readStatus(): Promise<TilesStatus> {
  if (status) return status;
  const asking: Promise<TilesStatus> = fetch("/api/local/tiles", { cache: "no-store" })
    .then((r) => (r.ok ? (r.json() as Promise<TilesStatus>) : Promise.reject(new Error(String(r.status)))))
    .catch(() => ({ available: false, problem: "unavailable", reason: "Couldn't check whether Google Maps can be shown.", maxZoom: TILE_MAX_ZOOM, tilesToday: 0 }) as TilesStatus);
  status = asking;
  void asking.then((s) => {
    if (!s.available && status === asking) status = null;
  });
  return asking;
}

/** Reads the status again (after a key is saved, say) and tells every map. */
export function refreshTiles(): void {
  status = null;
  for (const on of listeners) on();
}

/** Whether Google tiles can be shown. Null while it loads. Shared by every map (see readStatus). */
export function useTiles(on = true): TilesStatus | null {
  const [state, setState] = useState<TilesStatus | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    const again = () => setRound((n) => n + 1);
    listeners.add(again);
    return () => {
      listeners.delete(again);
    };
  }, []);
  useEffect(() => {
    if (!on) return;
    let live = true;
    void readStatus().then((s) => {
      if (live) setState(s);
    });
    return () => {
      live = false;
    };
  }, [on, round]);
  return on ? state : null;
}

/* ───────────────────────────── theme ───────────────────────────── */

function onThemeChange(done: () => void): () => void {
  const watch = new MutationObserver(done);
  watch.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => watch.disconnect();
}

/** The tiles' theme: the app's own (html.dark), so the map follows the theme switch. */
export function useTileTheme(): TileTheme {
  return useSyncExternalStore(
    onThemeChange,
    () => (document.documentElement.classList.contains("dark") ? "dark" : "light"),
    () => "light",
  );
}

/* ───────────────────────────── attribution ───────────────────────────── */

/** What to show at the bottom right while Google tiles are on the map. */
export const attributionOf = (copyright: string | null): string => (copyright ? `${GOOGLE_ATTRIBUTION} · ${copyright}` : GOOGLE_ATTRIBUTION);

/**
 * Google's data attribution for the current view (free: not billed), asked once the view has been still for
 * `wait` ms. Null until it's known, when `on` is false, or when it can't be had (show "Google Maps" alone then).
 */
export function useCopyright(map: { view: View; box: Box } | null, theme: TileTheme = "light", on = true, wait = 400): string | null {
  const [copyright, setCopyright] = useState<{ key: string; text: string | null } | null>(null);
  const v = map && on ? viewportOf(map.view, map.box) : null;
  // Three decimals (about 100 m), so a small drag doesn't ask again; kept inside Google's ranges.
  const d3 = (n: number, max: number) => Math.max(-max, Math.min(max, n)).toFixed(3);
  const key = v ? `${theme}|${v.zoom}|${d3(v.north, 89.999)}|${d3(v.south, 89.999)}|${d3(v.east, 179.999)}|${d3(v.west, 179.999)}` : "";
  useEffect(() => {
    if (!key) return;
    const [, zoom, north, south, east, west] = key.split("|");
    const asking = new AbortController();
    const timer = setTimeout(() => {
      const q = new URLSearchParams({ viewport: "1", zoom, north, south, east, west, theme });
      fetch(`/api/local/tiles?${q}`, { signal: asking.signal, cache: "no-store" })
        .then((r) => (r.ok ? (r.json() as Promise<{ copyright?: string | null }>) : null))
        .then((body) => setCopyright((was) => ({ key, text: typeof body?.copyright === "string" ? body.copyright : (was?.text ?? null) })))
        .catch(() => undefined);
    }, wait);
    return () => {
      clearTimeout(timer);
      asking.abort();
    };
  }, [key, theme, wait]);
  // The last one known stays shown while the next is asked for, as Google's own maps do.
  return key ? (copyright?.text ?? null) : null;
}
