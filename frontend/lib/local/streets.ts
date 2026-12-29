/**
 * Streets, parks and water around a place, for the Local maps we draw ourselves. Server-only.
 *
 * Asks an Overpass API (OpenStreetMap data, ODbL: pages show "© OpenStreetMap contributors") for the
 * ways in a box, keeps their shape simplified, and caches the answer under SEOFY_DATA_DIR/local-streets
 * (never public/ or the app folder). A bigger box keeps only bigger roads, so the answer stays small.
 * When Overpass can't be reached the layer comes back empty and the map still works.
 *
 * Overpass is contacted only when there is no Google Maps key. Its usage rules
 * are kept: the app names itself (no user details), at most two requests at a time (Overpass's per-user
 * slots), a minute's pause after it says it's busy (429), answers cached for 60 days, and only the box a map
 * shows is ever asked for.
 */

import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

export const OVERPASS_URL = "https://overpass-api.de/api/interpreter";
/** How the app names itself to Overpass: the app, never the user. */
export const OVERPASS_AGENT = "RanknestAI (self-hosted; street layer for local maps)";
/** Overpass gives each user two slots; more at once only gets "too many requests". */
const OVERPASS_SLOTS = 2;
/** After a 429, ask again only after this long. */
const OVERPASS_BUSY_MS = 60_000;
export const OSM_ATTRIBUTION = "© OpenStreetMap contributors";

/** Road classes, biggest first: 0 motorway/trunk, 1 primary, 2 secondary/tertiary, 3 residential and the like, 4 service and paths. */
export type RoadClass = 0 | 1 | 2 | 3 | 4;

export interface StreetLayer {
  /** south, west, north, east */
  bbox: [number, number, number, number];
  /** Flat [lat, lng, lat, lng …] lists, five decimals. */
  roads: { c: RoadClass; n?: string; p: number[] }[];
  /** Closed shapes. */
  parks: { p: number[] }[];
  water: { p: number[]; line?: true }[];
  source: "osm" | "none";
  attribution: string | null;
  /** Why the layer is empty, when it is. */
  note?: string;
}

const ROAD_CLASS: Record<string, RoadClass> = {
  motorway: 0, trunk: 0, motorway_link: 0, trunk_link: 0,
  primary: 1, primary_link: 1,
  secondary: 2, secondary_link: 2, tertiary: 2, tertiary_link: 2,
  residential: 3, unclassified: 3, living_street: 3, road: 3,
  service: 4, pedestrian: 4,
};

const roadsFor = (km: number): string[] => {
  const all = Object.keys(ROAD_CLASS);
  if (km > 12) return all.filter((h) => ROAD_CLASS[h] <= 1);
  if (km > 6) return all.filter((h) => ROAD_CLASS[h] <= 2);
  if (km > 2.5) return all.filter((h) => ROAD_CLASS[h] <= 3);
  return all;
};

/** The box: `km` from the centre each way, rounded so nearby asks share a cache entry. */
export function boxOf(lat: number, lng: number, km: number): { bbox: StreetLayer["bbox"]; km: number } {
  const half = Math.min(30, Math.max(0.5, Math.ceil(km * 2) / 2));
  const la = Math.round(lat * 500) / 500, ln = Math.round(lng * 500) / 500; // ~200 m steps
  const dLat = half / 111.32, dLng = half / (111.32 * Math.cos((la * Math.PI) / 180));
  const r = (n: number) => Math.round(n * 1e5) / 1e5;
  return { bbox: [r(la - dLat), r(ln - dLng), r(la + dLat), r(ln + dLng)], km: half };
}

export function overpassQuery(bbox: StreetLayer["bbox"], km: number): string {
  const b = bbox.join(",");
  const roads = roadsFor(km).join("|");
  return [
    "[out:json][timeout:25];",
    "(",
    `  way["highway"~"^(${roads})$"](${b});`,
    `  way["leisure"~"^(park|garden|playground|pitch|golf_course|nature_reserve|recreation_ground)$"](${b});`,
    `  way["landuse"~"^(grass|forest|recreation_ground|cemetery)$"](${b});`,
    `  way["natural"~"^(water|wood)$"](${b});`,
    `  way["waterway"~"^(river|canal|stream|riverbank)$"](${b});`,
    ");",
    "out geom;",
  ].join("\n");
}

type Pt = { lat: number; lon: number };

/** Douglas–Peucker on a flat projection, tolerance in degrees of latitude. */
function simplify(points: Pt[], tolerance: number, cos: number): Pt[] {
  if (points.length <= 2) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  const x = (p: Pt) => p.lon * cos;
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const ax = x(points[a]), ay = points[a].lat, bx = x(points[b]), by = points[b].lat;
    const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy);
    let worst = -1, at = -1;
    for (let i = a + 1; i < b; i++) {
      // A closed ring starts and ends at one point: measure from that point instead of a line.
      const d = len < 1e-12 ? Math.hypot(x(points[i]) - ax, points[i].lat - ay) : Math.abs(dy * x(points[i]) - dx * points[i].lat + bx * ay - by * ax) / len;
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (worst > tolerance && at > 0) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

const flat = (pts: Pt[]): number[] => pts.flatMap((p) => [Math.round(p.lat * 1e5) / 1e5, Math.round(p.lon * 1e5) / 1e5]);

/** Overpass's answer → the compact layer. Ways without a usable shape are left out. */
export function layerOf(json: unknown, bbox: StreetLayer["bbox"], km: number): StreetLayer {
  const elements = (json && typeof json === "object" && Array.isArray((json as { elements?: unknown }).elements) ? (json as { elements: unknown[] }).elements : []) as Record<string, unknown>[];
  const cos = Math.cos((((bbox[0] + bbox[2]) / 2) * Math.PI) / 180);
  const tolerance = (km * 2) / 111.32 / 900; // about a pixel on a 900 px map of the box
  const layer: StreetLayer = { bbox, roads: [], parks: [], water: [], source: "osm", attribution: OSM_ATTRIBUTION };
  for (const el of elements) {
    if (el?.type !== "way" || !Array.isArray(el.geometry)) continue;
    const pts = (el.geometry as unknown[])
      .map((g) => g as Partial<Pt>)
      .filter((g): g is Pt => typeof g?.lat === "number" && typeof g?.lon === "number" && Number.isFinite(g.lat) && Number.isFinite(g.lon));
    if (pts.length < 2) continue;
    const tags = (el.tags && typeof el.tags === "object" ? el.tags : {}) as Record<string, unknown>;
    const closed = pts.length > 3 && pts[0].lat === pts[pts.length - 1].lat && pts[0].lon === pts[pts.length - 1].lon;
    const shape = simplify(pts, tolerance, cos);
    if (shape.length < 2) continue;
    const highway = typeof tags.highway === "string" ? tags.highway : null;
    if (highway && highway in ROAD_CLASS) {
      const name = typeof tags.name === "string" && tags.name.trim() ? tags.name.trim().slice(0, 80) : undefined;
      layer.roads.push({ c: ROAD_CLASS[highway], ...(name ? { n: name } : {}), p: flat(shape) });
    } else if (tags.natural === "water" || tags.waterway === "riverbank") {
      if (closed && shape.length >= 3) layer.water.push({ p: flat(shape) });
    } else if (typeof tags.waterway === "string") {
      layer.water.push({ p: flat(shape), line: true });
    } else if ((tags.leisure || tags.landuse || tags.natural === "wood") && closed && shape.length >= 3) {
      layer.parks.push({ p: flat(shape) });
    }
  }
  // Big roads last, so they're drawn over the small ones.
  layer.roads.sort((a, b) => b.c - a.c);
  return layer;
}

const cacheDir = (): string => path.join(process.env.SEOFY_DATA_DIR || path.join(os.homedir(), ".ranknestai-dev"), "local-streets");
export const STREETS_CACHE_DAYS = 60;
/** The cache keeps at most this many boxes; the oldest go first. */
export const STREETS_CACHE_FILES = 200;
/** Only files this module wrote are ever removed. */
const CACHED = /^[0-9a-f]{20}\.json$/;

/** Removes the oldest cached boxes past STREETS_CACHE_FILES. A file that can't be read or removed is skipped. */
async function prune(dir: string): Promise<void> {
  let names: string[];
  try {
    names = (await fs.readdir(dir)).filter((n) => CACHED.test(n));
  } catch {
    return;
  }
  if (names.length <= STREETS_CACHE_FILES) return;
  const aged = await Promise.all(names.map(async (n) => ({ n, at: await fs.stat(path.join(dir, n)).then((st) => st.mtimeMs, () => 0) })));
  aged.sort((a, b) => a.at - b.at || a.n.localeCompare(b.n));
  for (const { n } of aged.slice(0, aged.length - STREETS_CACHE_FILES)) await fs.rm(path.join(dir, n), { force: true }).catch(() => undefined);
}

type Holder = { inFlight: Map<string, Promise<StreetLayer>>; fetcher: typeof fetch | null };
const holder = ((globalThis as { __localStreets?: Holder }).__localStreets ??= { inFlight: new Map(), fetcher: null });

/** Tests pass a made-up fetch; null puts the real one back. */
export function setStreetsFetch(f: typeof fetch | null): void {
  holder.fetcher = f;
  overpassBusyUntil = 0;
}

const empty = (bbox: StreetLayer["bbox"], note: string): StreetLayer => ({ bbox, roads: [], parks: [], water: [], source: "none", attribution: null, note });

let overpassBusyUntil = 0;
let overpassActive = 0;
const overpassWaiting: (() => void)[] = [];

/** Runs `ask` in one of Overpass's two slots, waiting for a free one. */
async function inSlot<T>(ask: () => Promise<T>): Promise<T> {
  if (overpassActive >= OVERPASS_SLOTS) await new Promise<void>((r) => overpassWaiting.push(r));
  overpassActive++;
  try {
    return await ask();
  } finally {
    overpassActive--;
    overpassWaiting.shift()?.();
  }
}

/** The layer for a box around a point: from the cache, or asked for once (identical asks share one request). */
export async function streetsAround(lat: number, lng: number, km: number): Promise<StreetLayer> {
  const { bbox, km: half } = boxOf(lat, lng, km);
  const key = createHash("sha1").update(`v1|${bbox.join(",")}|${half}`).digest("hex").slice(0, 20);
  const file = path.join(cacheDir(), `${key}.json`);
  try {
    const stat = await fs.stat(file);
    if (Date.now() - stat.mtimeMs < STREETS_CACHE_DAYS * 86_400_000) return JSON.parse(await fs.readFile(file, "utf8")) as StreetLayer;
    // Too old: gone now, whether or not a fresh one can be had.
    await fs.rm(file, { force: true });
  } catch {
    /* not cached yet, or unreadable: asked for again */
  }
  const was = holder.inFlight.get(key);
  if (was) return was;
  const asking = (async (): Promise<StreetLayer> => {
    let json: unknown;
    try {
      if (Date.now() < overpassBusyUntil) return empty(bbox, "The street map service is busy (429). It's asked again in a minute.");
      const res = await inSlot(() =>
        (holder.fetcher ?? fetch)(OVERPASS_URL, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", "User-Agent": OVERPASS_AGENT },
          body: new URLSearchParams({ data: overpassQuery(bbox, half) }).toString(),
          signal: AbortSignal.timeout(30_000),
        }),
      );
      if (res.status === 429) {
        overpassBusyUntil = Date.now() + OVERPASS_BUSY_MS;
        return empty(bbox, "The street map service answered 429 (busy). It's asked again in a minute.");
      }
      if (!res.ok) return empty(bbox, `The street map service answered ${res.status}.`);
      const body = await res.text();
      if (body.length > 25_000_000) return empty(bbox, "The street map was too big to draw.");
      json = JSON.parse(body);
    } catch (err) {
      return empty(bbox, `The street map couldn't be loaded (${String((err as Error)?.message ?? err).slice(0, 80)}).`);
    }
    const layer = layerOf(json, bbox, half);
    if (layer.roads.length || layer.parks.length || layer.water.length) {
      try {
        await fs.mkdir(cacheDir(), { recursive: true });
        const temp = `${file}.${process.pid}.tmp`;
        await fs.writeFile(temp, JSON.stringify(layer));
        await fs.rename(temp, file);
        await prune(cacheDir());
      } catch {
        /* drawn this time, asked again next time */
      }
    }
    return layer;
  })().finally(() => holder.inFlight.delete(key));
  holder.inFlight.set(key, asking);
  return asking;
}
