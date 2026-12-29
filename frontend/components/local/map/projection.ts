/**
 * Web Mercator for the Local maps, and the view's arithmetic (pan, zoom, fit). Client-safe, no DOM.
 *
 * A view is the Mercator point at the middle of the map (metres) and how many pixels a Mercator metre
 * takes. North is up. A ground kilometre is 1000 / cos(latitude) Mercator metres.
 */

export const EARTH = 6378137;
export const mercX = (lng: number): number => (EARTH * lng * Math.PI) / 180;
export const mercY = (lat: number): number => EARTH * Math.log(Math.tan(Math.PI / 4 + (Math.max(-85, Math.min(85, lat)) * Math.PI) / 360));

export interface View {
  cx: number;
  cy: number;
  /** Pixels per Mercator metre. */
  k: number;
}
export interface Box {
  width: number;
  height: number;
}

export const secOf = (lat: number): number => 1 / Math.cos((lat * Math.PI) / 180);

export function toScreen(view: View, box: Box, lat: number, lng: number): [number, number] {
  return [(mercX(lng) - view.cx) * view.k + box.width / 2, (view.cy - mercY(lat)) * view.k + box.height / 2];
}

/** Pixels per ground kilometre near `lat`. */
export const pxPerKm = (view: View, lat: number): number => view.k * 1000 * secOf(lat);

/** How far a map should show from its centre: the same each way, or east–west (x) and north–south (y). */
export type Span = number | { x: number; y: number };

/**
 * The view that shows `span` around the centre, with `pad` pixels to spare, below `top` pixels kept
 * clear for the map's own controls and above `bottom` pixels kept for its scale bar, logo and credits.
 */
export function fitView(center: { lat: number; lng: number }, span: Span, box: Box, pad = 24, top = 0, bottom = 0): View {
  const sx = Math.max(0.05, typeof span === "number" ? span : span.x), sy = Math.max(0.05, typeof span === "number" ? span : span.y);
  const perKm = 1000 * secOf(center.lat);
  const k = Math.min(Math.max(40, box.width / 2 - pad) / (sx * perKm), Math.max(40, (box.height - top - bottom) / 2 - pad) / (sy * perKm));
  return { cx: mercX(center.lng), cy: mercY(center.lat) + (top - bottom) / (2 * k), k };
}

/**
 * The view that fits a set of places (their bounding box, not a circle around one of them), with `pad`
 * pixels to spare around it and `top` pixels kept clear for the map's controls. A box smaller than
 * `minKm` across is widened to it, so a few close places aren't zoomed in to street level.
 */
export function fitPoints(points: readonly { lat: number; lng: number }[], box: Box, pad = 32, top = 0, minKm = 1.5, bottom = 0): View | null {
  if (!points.length) return null;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of points) {
    const x = mercX(p.lng), y = mercY(p.lat);
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const cyMid = (minY + maxY) / 2;
  const floor = minKm * 1000 * secOf((Math.atan(Math.sinh(cyMid / EARTH)) * 180) / Math.PI);
  const w = Math.max(80, box.width - 2 * pad), h = Math.max(80, box.height - top - bottom - 2 * pad);
  const k = Math.min(w / Math.max(floor, maxX - minX), h / Math.max(floor, maxY - minY));
  return { cx: (minX + maxX) / 2, cy: cyMid + (top - bottom) / (2 * k), k };
}

/** The place under a screen point. */
export function toLatLng(view: View, box: Box, x: number, y: number): { lat: number; lng: number } {
  const mx = view.cx + (x - box.width / 2) / view.k;
  const my = view.cy - (y - box.height / 2) / view.k;
  return { lat: (Math.atan(Math.sinh(my / EARTH)) * 180) / Math.PI, lng: (mx / EARTH) * (180 / Math.PI) };
}

export const panBy = (view: View, dx: number, dy: number): View => ({ cx: view.cx - dx / view.k, cy: view.cy + dy / view.k, k: view.k });

/** Zooms by `factor`, keeping the point under (px, py) where it is. `fit` bounds how far out and in it goes. */
export function zoomAt(view: View, box: Box, factor: number, px: number, py: number, fit: View): View {
  const k = Math.min(fit.k * 12, Math.max(fit.k / 4, view.k * factor));
  const mx = view.cx + (px - box.width / 2) / view.k;
  const my = view.cy - (py - box.height / 2) / view.k;
  return { k, cx: mx - (px - box.width / 2) / k, cy: my + (py - box.height / 2) / k };
}

/** A round distance for the scale bar, about `targetPx` long. */
export function scaleBar(pxKm: number, targetPx = 90): { km: number; px: number; label: string } {
  const steps = [0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 2.5, 5, 10, 20, 25, 50, 100];
  const want = targetPx / pxKm;
  const km = steps.reduce((best, s) => (Math.abs(s - want) < Math.abs(best - want) ? s : best), steps[0]);
  return { km, px: km * pxKm, label: km < 1 ? `${Math.round(km * 1000)} m` : `${km} km` };
}
