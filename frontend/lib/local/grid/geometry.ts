/**
 * Where a grid's points go, and what DataForSEO is asked at each. Client-safe.
 *
 * Square: N × N points, `radiusKm` from the centre to each side, rows from the north. Circle: the same
 * number of points on rings (ring k has 8k points, which is how many a square's k-th ring has), so a
 * circle of size N costs what an N × N square does. Distances are on the ground: a kilometre east is
 * the same kilometre at every latitude.
 */

import { GRID_DEPTH, GRID_SIZES, GRID_ZOOM, MAX_RADIUS_KM, type GridPoint, type GridShape } from "./types";

const KM_PER_DEG_LAT = 111.32;

/** Seven decimals, as DataForSEO accepts them (about a centimetre). */
const fix = (n: number): number => Math.round(n * 1e7) / 1e7;

/** A point `eastKm` east and `northKm` north of a centre. */
export function offset(center: { lat: number; lng: number }, eastKm: number, northKm: number): { lat: number; lng: number } {
  const lat = center.lat + northKm / KM_PER_DEG_LAT;
  const lng = center.lng + eastKm / (KM_PER_DEG_LAT * Math.cos((center.lat * Math.PI) / 180));
  return { lat: fix(lat), lng: fix(((lng + 540) % 360) - 180) };
}

export const isGridSize = (n: unknown): n is (typeof GRID_SIZES)[number] => typeof n === "number" && (GRID_SIZES as readonly number[]).includes(n);

export const clampRadius = (km: number): number => Math.min(MAX_RADIUS_KM, Math.max(0.2, Math.round(km * 100) / 100));

/** The grid's points, centre first then ring by ring outwards (the order they're sent and animated in). */
export function gridPoints(center: { lat: number; lng: number }, size: number, radiusKm: number, shape: GridShape): GridPoint[] {
  const n = Math.max(1, Math.floor(size) | 1);
  const half = (n - 1) / 2;
  const points: GridPoint[] = [];
  if (shape === "circle") {
    points.push({ key: "c", row: 0, col: 1, ring: 0, ...offset(center, 0, 0) });
    for (let ring = 1; ring <= half; ring++) {
      const r = (radiusKm * ring) / half;
      const count = 8 * ring;
      for (let i = 0; i < count; i++) {
        const angle = (2 * Math.PI * i) / count; // 0 = north, clockwise
        points.push({ key: `g${ring}p${i + 1}`, row: ring, col: i + 1, ring, ...offset(center, r * Math.sin(angle), r * Math.cos(angle)) });
      }
    }
    return points;
  }
  const step = half ? radiusKm / half : 0;
  for (let row = 1; row <= n; row++) {
    for (let col = 1; col <= n; col++) {
      const dx = col - 1 - half, dy = half - (row - 1);
      points.push({ key: `r${row}c${col}`, row, col, ring: Math.max(Math.abs(dx), Math.abs(dy)), ...offset(center, dx * step, dy * step) });
    }
  }
  return points.sort((a, b) => a.ring - b.ring || a.row - b.row || a.col - b.col);
}

/** "Row 2, column 4", "Ring 2, point 5" or "Centre": how a point is named on screen and to screen readers. */
export function pointName(p: Pick<GridPoint, "key" | "row" | "col" | "ring">, shape: GridShape): string {
  if (shape === "circle") return p.ring === 0 ? "Centre" : `Ring ${p.row}, point ${p.col}`;
  return `Row ${p.row}, column ${p.col}`;
}

/** The DataForSEO Maps task for one point. */
export function mapsPayload(input: { keyword: string; lat: number; lng: number; languageCode: string; tag?: string | null; zoom?: number }): Record<string, unknown> {
  return {
    keyword: input.keyword,
    location_coordinate: `${fix(input.lat)},${fix(input.lng)},${input.zoom ?? GRID_ZOOM}z`,
    language_code: input.languageCode,
    device: "mobile",
    os: "android",
    depth: GRID_DEPTH,
    // A generic term ("dentist") should list places, not jump to one place that happens to match it.
    search_places: false,
    ...(input.tag ? { tag: input.tag } : {}),
  };
}

/** Compass direction from the centre: "N", "NE" … ("" at the centre). */
export function directionOf(center: { lat: number; lng: number }, p: { lat: number; lng: number }): string {
  const north = p.lat - center.lat;
  const east = (p.lng - center.lng) * Math.cos((center.lat * Math.PI) / 180);
  if (Math.abs(north) < 1e-6 && Math.abs(east) < 1e-6) return "";
  const deg = (Math.atan2(east, north) * 180) / Math.PI;
  return ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(((deg + 360) % 360) / 45) % 8];
}
