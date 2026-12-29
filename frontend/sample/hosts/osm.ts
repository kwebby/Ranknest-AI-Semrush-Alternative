/**
 * A made-up Overpass API (overpass-api.de), for the Local section's maps. It answers
 * `POST /api/interpreter` (and GET) with an Overpass QL query in the form field `data`: the ways inside its
 * `(south,west,north,east)` box or `[bbox:…]`, with the tag filters it asks for, as `[out:json]` or as XML.
 *
 * The streets, parks, lakes and rivers are worked out from world coordinates alone, so the same place always looks
 * the same and features line up across neighbouring boxes: a way is a fixed piece of a road (between two crossings
 * of a coarser grid), returned whole whenever it touches the box, exactly as Overpass returns whole ways. Cities in
 * ./dataforseo/local-world.ts get dense streets; the countryside gets main roads only. Nothing here is real map
 * data, and no request ever leaves this computer.
 */
import { seeded } from "../world";
import { allCities, km } from "./dataforseo/local-world";
import type { SampleRequest, SampleService } from "../types";

type Tags = Record<string, string>;
interface Way { id: number; tags: Tags; points: [x: number, y: number][] }
interface Box { s: number; w: number; n: number; e: number }

/* ───────────────────────────── Web Mercator, in metres ───────────────────────────── */

const R = 6378137;
const X = (lng: number) => (R * lng * Math.PI) / 180;
const Y = (lat: number) => R * Math.log(Math.tan(Math.PI / 4 + (Math.max(-85, Math.min(85, lat)) * Math.PI) / 360));
const lngOf = (x: number) => (x / R) * (180 / Math.PI);
const latOf = (y: number) => (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * (180 / Math.PI);
const r7 = (n: number) => Math.round(n * 1e7) / 1e7;

/** One number per kind of feature, so every way's id is fixed by what and where it is. */
const KIND = { primaryV: 1, primaryH: 2, secondaryV: 3, secondaryH: 4, tertiaryV: 5, tertiaryH: 6, residential: 7, park: 8, lake: 9, river: 10, cityRiver: 11 } as const;
const idOf = (kind: number, i: number, j: number) => kind * 2 ** 42 + (i + 2 ** 20) * 2 ** 21 + (j + 2 ** 20);

/* ───────────────────────────── where the town is ───────────────────────────── */

type Urban = "city" | "suburb" | "country";
const urbanCache = new Map<string, Urban>();
/** How built up a place is: by its distance from the nearest city in the local world. */
function urbanity(x: number, y: number): Urban {
  const key = `${Math.round(x / 800)}|${Math.round(y / 800)}`, known = urbanCache.get(key);
  if (known) return known;
  const p = { lat: latOf(y), lng: lngOf(x) };
  let best = Infinity, suburb = false;
  for (const c of allCities()) { const d = km(p, c); if (d < best) { best = d; suburb = c.suburb; } }
  const u: Urban = best < (suburb ? 6 : 14) ? "city" : best < 35 ? "suburb" : "country";
  if (urbanCache.size > 200_000) urbanCache.clear();
  urbanCache.set(key, u);
  return u;
}

/* ───────────────────────────── names ───────────────────────────── */

const TREES = ["Oak", "Cedar", "Maple", "Elm", "Pine", "Willow", "Birch", "Ash", "Hickory", "Magnolia", "Pecan", "Walnut", "Chestnut", "Sycamore", "Laurel", "Poplar", "Cypress", "Juniper", "Linden", "Hawthorn", "Holly", "Alder", "Spruce", "Redwood"];
const PLACES = ["Franklin", "Lincoln", "Madison", "Jefferson", "Riverside", "Lakeview", "Highland", "Fairmount", "Grand", "Union", "Church", "Mill", "Station", "Market", "Bridge", "Spring", "Valley", "Ridge", "Sunset", "Meadow", "Prospect", "Summit", "Harbor", "Orchard", "Clifton", "Belmont", "Kingston", "Avondale", "Westfield", "Brookside"];
const BRITISH = ["Albert", "Victoria", "Queens", "Kings", "Station", "Church", "Mill", "Park", "Manor", "Grange", "Elm", "Oak", "Beech", "Chestnut", "Cedar", "Holly", "Ash", "Willow", "Rose", "Primrose", "Clarence", "Granville", "Stanley", "Wellington", "Nelson", "Gladstone", "Hampton", "Richmond", "Lansdowne", "Belgrave"];
const PARKS = ["Riverside", "Memorial", "Heritage", "Oak Grove", "Willow", "Meadowbrook", "Cedar Hill", "Sunset", "Bluebird", "Harmony", "Pioneer", "Fairview", "Greenway", "Stonebridge", "Hilltop", "Orchard", "Kestrel", "Foxglove", "Bramble", "Lark"];
const LAKES = ["Mirror", "Clear", "Heron", "Swan", "Willow", "Crystal", "Silver", "Long", "Round", "Hidden", "Kingfisher", "Reed"];
const RIVERS = ["Willow", "Stone", "Clear", "Elk", "Fox", "Bear", "Cedar", "Sandy", "Rocky", "Otter", "Mill", "Pine"];
const pick = <T,>(list: readonly T[], n: number): T => list[((n % list.length) + list.length) % list.length];
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;

/** British-style names east of the Atlantic, American-style west of it. */
function roadName(kind: "primary" | "secondary" | "tertiary" | "residential", vertical: boolean, i: number, x: number): string {
  const british = lngOf(x) > -30, r = seeded(`road-name|${kind}|${vertical}|${i}`), n = Math.floor(r * 1000);
  if (british) {
    if (kind === "primary") return `${pick(BRITISH, n)} Road`;
    if (kind === "secondary") return `${pick(BRITISH, n)} Street`;
    if (kind === "tertiary") return `${pick(BRITISH, n)} ${r < 0.5 ? "Lane" : "Avenue"}`;
    return `${pick(BRITISH, n)} ${pick(["Close", "Gardens", "Crescent", "Mews", "Way", "Grove"], n >> 3)}`;
  }
  if (kind === "primary") return vertical ? `${pick(PLACES, n)} Boulevard` : `${pick(PLACES, n)} Road`;
  if (kind === "secondary") return vertical ? `${pick(TREES, n)} Avenue` : `${ordinal(((i % 90) + 90) % 90 + 1)} Street`;
  if (kind === "tertiary") return `${pick(TREES, n)} ${r < 0.5 ? "Drive" : "Lane"}`;
  return `${pick([...TREES, ...PLACES], n)} ${pick(["Court", "Lane", "Way", "Place", "Circle", "Trail"], n >> 3)}`;
}

/* ───────────────────────────── roads on a wavy grid ───────────────────────────── */

interface Lines { kind: "primary" | "secondary" | "tertiary"; v: number; h: number; spacing: number; offset: number; jitter: number; waves: [amp: number, period: number][]; step: number; segment: number; presence: Record<Urban, number> }
const LINES: Lines[] = [
  { kind: "primary", v: KIND.primaryV, h: KIND.primaryH, spacing: 3200, offset: 0, jitter: 600, waves: [[170, 4100], [60, 1300]], step: 160, segment: 3200, presence: { city: 1, suburb: 1, country: 0.6 } },
  { kind: "secondary", v: KIND.secondaryV, h: KIND.secondaryH, spacing: 3200, offset: 1600, jitter: 400, waves: [[100, 2700], [30, 900]], step: 200, segment: 1600, presence: { city: 0.85, suburb: 0.5, country: 0 } },
  { kind: "tertiary", v: KIND.tertiaryV, h: KIND.tertiaryH, spacing: 1600, offset: 800, jitter: 220, waves: [[40, 1900]], step: 400, segment: 800, presence: { city: 0.6, suburb: 0.25, country: 0 } },
];

/** The ways of one family of roads that could touch a box: vertical ones run along y, horizontal ones along x. */
function lineWays(L: Lines, vertical: boolean, b: { x0: number; x1: number; y0: number; y1: number }): Way[] {
  const out: Way[] = [], dev = L.jitter / 2 + L.waves.reduce((n, [a]) => n + a, 0) + 1;
  const [a0, a1] = vertical ? [b.x0, b.x1] : [b.y0, b.y1], [p0, p1] = vertical ? [b.y0, b.y1] : [b.x0, b.x1];
  const axis = vertical ? "v" : "h";
  for (let i = Math.floor((a0 - L.offset - dev) / L.spacing); i <= Math.ceil((a1 - L.offset + dev) / L.spacing); i += 1) {
    const base = i * L.spacing + L.offset + (seeded(`${L.kind}|${axis}|base|${i}`) - 0.5) * L.jitter;
    const phases = L.waves.map((_, k) => seeded(`${L.kind}|${axis}|phase|${i}|${k}`) * 2 * Math.PI);
    const across = (t: number) => base + L.waves.reduce((n, [amp, period], k) => n + amp * Math.sin((2 * Math.PI * t) / period + phases[k]), 0);
    for (let j = Math.floor(p0 / L.segment); j <= Math.floor(p1 / L.segment); j += 1) {
      const from = j * L.segment, to = from + L.segment, mid = (from + to) / 2;
      const u = vertical ? urbanity(across(mid), mid) : urbanity(mid, across(mid));
      if (seeded(`${L.kind}|${axis}|seg|${i}|${j}`) >= L.presence[u]) continue;
      const points: [number, number][] = [];
      for (let t = from; t <= to + 1e-6; t += L.step) points.push(vertical ? [across(t), t] : [t, across(t)]);
      out.push({ id: idOf(vertical ? L.v : L.h, i, j), tags: { highway: L.kind, name: roadName(L.kind, vertical, i, vertical ? base : mid) }, points });
    }
  }
  return out;
}

const CELL = 800;
const parkIn = (ci: number, cj: number): boolean => seeded(`park|${ci}|${cj}`) < 0.1 && urbanity((ci + 0.5) * CELL, (cj + 0.5) * CELL) !== "country";

/** Short residential streets inside each small cell of town, on a grid of their own that's often turned a little. */
function residential(b: { x0: number; x1: number; y0: number; y1: number }): Way[] {
  const out: Way[] = [];
  for (let ci = Math.floor(b.x0 / CELL); ci <= Math.floor(b.x1 / CELL); ci += 1) {
    for (let cj = Math.floor(b.y0 / CELL); cj <= Math.floor(b.y1 / CELL); cj += 1) {
      const cx = (ci + 0.5) * CELL, cy = (cj + 0.5) * CELL, u = urbanity(cx, cy);
      if (u === "country" || (u === "suburb" && seeded(`res-suburb|${ci}|${cj}`) < 0.5) || parkIn(ci, cj)) continue;
      const turn = seeded(`res-turn|${ci}|${cj}`) < 0.3 ? 0 : (seeded(`res-angle|${ci}|${cj}`) - 0.5) * (50 * Math.PI) / 180, gap = 170 + seeded(`res-gap|${ci}|${cj}`) * 60;
      const lo = [ci * CELL + 25, cj * CELL + 25], hi = [(ci + 1) * CELL - 25, (cj + 1) * CELL - 25];
      for (const o of [0, 1]) {
        const a = turn + (o * Math.PI) / 2, ux = Math.cos(a), uy = Math.sin(a), nx = -uy, ny = ux, shift = seeded(`res-shift|${ci}|${cj}|${o}`) * gap;
        for (let s = -5; s <= 5; s += 1) {
          if (seeded(`res-skip|${ci}|${cj}|${o}|${s}`) < 0.15) continue;
          const px = cx + (s * gap + shift - gap / 2) * nx, py = cy + (s * gap + shift - gap / 2) * ny;
          // Where the line through (px, py) along u enters and leaves the cell.
          let t0 = -Infinity, t1 = Infinity;
          for (const [p, d, min, max] of [[px, ux, lo[0], hi[0]], [py, uy, lo[1], hi[1]]] as const) {
            if (Math.abs(d) < 1e-9) { if (p < min || p > max) { t0 = 1; t1 = 0; } continue; }
            const ta = (min - p) / d, tb = (max - p) / d;
            t0 = Math.max(t0, Math.min(ta, tb)); t1 = Math.min(t1, Math.max(ta, tb));
          }
          if (t1 - t0 < 60) continue;
          out.push({ id: idOf(KIND.residential, ci, cj * 32 + o * 16 + s + 8), tags: { highway: "residential", name: roadName("residential", o === 0, ci * 7919 + cj * 31 + o * 13 + s, cx) }, points: [[px + t0 * ux, py + t0 * uy], [px + t1 * ux, py + t1 * uy]] });
        }
      }
    }
  }
  return out;
}

/** A closed ring around a centre, a little uneven, as parks and lakes are. */
function ring(cx: number, cy: number, rx: number, ry: number, turn: number, count: number, key: string): [number, number][] {
  const points: [number, number][] = [];
  for (let k = 0; k < count; k += 1) {
    const a = (k / count) * 2 * Math.PI, wobble = 0.88 + seeded(`${key}|${k}`) * 0.24, x = Math.cos(a) * rx * wobble, y = Math.sin(a) * ry * wobble;
    points.push([cx + x * Math.cos(turn) - y * Math.sin(turn), cy + x * Math.sin(turn) + y * Math.cos(turn)]);
  }
  points.push(points[0]);
  return points;
}

function parks(b: { x0: number; x1: number; y0: number; y1: number }): Way[] {
  const out: Way[] = [];
  for (let ci = Math.floor(b.x0 / CELL) - 1; ci <= Math.floor(b.x1 / CELL) + 1; ci += 1) {
    for (let cj = Math.floor(b.y0 / CELL) - 1; cj <= Math.floor(b.y1 / CELL) + 1; cj += 1) {
      if (!parkIn(ci, cj)) continue;
      const k = `${ci}|${cj}`, cx = (ci + 0.5) * CELL + (seeded(`park-x|${k}`) - 0.5) * 300, cy = (cj + 0.5) * CELL + (seeded(`park-y|${k}`) - 0.5) * 300;
      out.push({ id: idOf(KIND.park, ci, cj), tags: { leisure: "park", name: `${pick(PARKS, Math.floor(seeded(`park-name|${k}`) * 1000))} Park` }, points: ring(cx, cy, 140 + seeded(`park-rx|${k}`) * 190, 140 + seeded(`park-ry|${k}`) * 190, seeded(`park-turn|${k}`) * Math.PI, 12, `park-ring|${k}`) });
    }
  }
  return out;
}

const BIG = 3200;
function lakes(b: { x0: number; x1: number; y0: number; y1: number }): Way[] {
  const out: Way[] = [];
  for (let ci = Math.floor(b.x0 / BIG) - 1; ci <= Math.floor(b.x1 / BIG) + 1; ci += 1) {
    for (let cj = Math.floor(b.y0 / BIG) - 1; cj <= Math.floor(b.y1 / BIG) + 1; cj += 1) {
      const k = `${ci}|${cj}`;
      if (seeded(`lake|${k}`) >= 0.06) continue;
      const cx = (ci + 0.3 + seeded(`lake-x|${k}`) * 0.4) * BIG, cy = (cj + 0.3 + seeded(`lake-y|${k}`) * 0.4) * BIG, named = seeded(`lake-named|${k}`) < 0.7;
      out.push({ id: idOf(KIND.lake, ci, cj), tags: { natural: "water", ...(named ? { name: `${pick(LAKES, Math.floor(seeded(`lake-name|${k}`) * 1000))} ${seeded(`lake-kind|${k}`) < 0.6 ? "Lake" : "Pond"}` } : {}) }, points: ring(cx, cy, 250 + seeded(`lake-rx|${k}`) * 450, 200 + seeded(`lake-ry|${k}`) * 350, seeded(`lake-turn|${k}`) * Math.PI, 16, `lake-ring|${k}`) });
    }
  }
  return out;
}

/** Rivers that wander across the map from north to south, about every 19 km. */
function rivers(b: { x0: number; x1: number; y0: number; y1: number }): Way[] {
  const out: Way[] = [], spacing = 19200, segment = 4800, step = 160;
  for (let i = Math.floor((b.x0 - 3000) / spacing); i <= Math.ceil((b.x1 + 3000) / spacing); i += 1) {
    const base = i * spacing + spacing / 2 + (seeded(`river-base|${i}`) - 0.5) * 6000, f = seeded(`river-f|${i}`) * 6.3, g = seeded(`river-g|${i}`) * 6.3;
    const across = (y: number) => base + 900 * Math.sin((2 * Math.PI * y) / 9000 + f) + 350 * Math.sin((2 * Math.PI * y) / 3100 + g);
    for (let j = Math.floor(b.y0 / segment); j <= Math.floor(b.y1 / segment); j += 1) {
      const points: [number, number][] = [];
      for (let y = j * segment; y <= (j + 1) * segment + 1e-6; y += step) points.push([across(y), y]);
      out.push({ id: idOf(KIND.river, i, j), tags: { waterway: "river", name: `${pick(RIVERS, Math.floor(seeded(`river-name|${i}`) * 1000))} River` }, points });
    }
  }
  return out;
}

/** A river through each of the main cities, where one runs in real life (its course here is made up). */
const CITY_RIVERS: [city: string, name: string, lat: number, lng: number, degrees: number, amp: number][] = [
  ["austin", "Colorado River", 30.262, -97.745, -10, 700], ["london", "River Thames", 51.506, -0.1, 0, 1300], ["sydney", "Parramatta River", -33.845, 151.15, 10, 500], ["toronto", "Don River", 43.67, -79.355, 80, 500],
  ["denver", "South Platte River", 39.75, -105.01, 50, 600], ["manchester", "River Irwell", 53.48, -2.258, 80, 500], ["melbourne", "Yarra River", -37.82, 144.97, -5, 900], ["vancouver", "Fraser River", 49.2, -123.1, -5, 500],
];
function cityRivers(b: { x0: number; x1: number; y0: number; y1: number }): Way[] {
  const out: Way[] = [], segment = 4000, step = 160, reach = 40_000;
  CITY_RIVERS.forEach(([, name, lat, lng, degrees, amp], index) => {
    const ox = X(lng), oy = Y(lat), a = (degrees * Math.PI) / 180, ux = Math.cos(a), uy = Math.sin(a);
    if (ox + reach < b.x0 - 2000 || ox - reach > b.x1 + 2000 || oy + reach < b.y0 - 2000 || oy - reach > b.y1 + 2000) return;
    const at = (s: number): [number, number] => { const off = amp * Math.sin((2 * Math.PI * s) / 5200 + index) + amp * 0.35 * Math.sin((2 * Math.PI * s) / 1700); return [ox + s * ux - off * uy, oy + s * uy + off * ux]; };
    for (let j = -reach / segment; j < reach / segment; j += 1) {
      const points: [number, number][] = [];
      for (let s = j * segment; s <= (j + 1) * segment + 1e-6; s += step) points.push(at(s));
      out.push({ id: idOf(KIND.cityRiver, index, j), tags: { waterway: "river", name }, points });
    }
  });
  return out;
}

/** Every way that touches a box. Smaller boxes get more detail, so a big one stays a sensible size. */
function waysIn(box: Box): Way[] {
  const b = { x0: X(box.w), x1: X(box.e), y0: Y(box.s), y1: Y(box.n) };
  const diag = km({ lat: box.s, lng: box.w }, { lat: box.n, lng: box.e });
  if (diag > 120) return [];
  const all: Way[] = [...lineWays(LINES[0], true, b), ...lineWays(LINES[0], false, b), ...rivers(b), ...cityRivers(b), ...lakes(b)];
  if (diag <= 40) all.push(...lineWays(LINES[1], true, b), ...lineWays(LINES[1], false, b));
  if (diag <= 16) all.push(...lineWays(LINES[2], true, b), ...lineWays(LINES[2], false, b), ...parks(b));
  if (diag <= 4.5) all.push(...residential(b));
  return all.filter((way) => way.points.some(([x, y]) => x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1) || crosses(way, b));
}

/** Whether a way passes through a box without a point inside it (a long straight piece). */
function crosses(way: Way, b: { x0: number; x1: number; y0: number; y1: number }): boolean {
  for (let k = 1; k < way.points.length; k += 1) {
    const [ax, ay] = way.points[k - 1], [bx, by] = way.points[k];
    if (Math.max(ax, bx) < b.x0 || Math.min(ax, bx) > b.x1 || Math.max(ay, by) < b.y0 || Math.min(ay, by) > b.y1) continue;
    return true;
  }
  return false;
}

/* ───────────────────────────── the query ───────────────────────────── */

interface Filter { key: string; op: "has" | "not" | "=" | "!=" | "~" | "!~"; value: string; flags: string }
interface Statement { filters: Filter[]; box: Box | null }

const NUM = "(-?\\d+(?:\\.\\d+)?)";
const BOX = new RegExp(`^\\s*${NUM}\\s*,\\s*${NUM}\\s*,\\s*${NUM}\\s*,\\s*${NUM}\\s*$`);
const toBox = (text: string): Box | null => {
  const m = BOX.exec(text);
  if (!m) return null;
  const [s, w, n, e] = m.slice(1, 5).map(Number);
  return s < n && w < e && Math.abs(s) <= 90 && Math.abs(n) <= 90 && Math.abs(w) <= 180 && Math.abs(e) <= 180 ? { s, w, n, e } : null;
};

/** The way statements in a query, each with its tag filters and box. Node-only statements ask for nothing here. */
export function readQuery(query: string): { statements: Statement[]; json: boolean; geom: boolean; tags: boolean } | { error: string } {
  const global = /\[\s*bbox\s*:\s*([^\]]+)\]/i.exec(query), globalBox = global ? toBox(global[1]) : null;
  if (global && !globalBox) return { error: "line 1: parse error: bbox requires four numbers: south, west, north, east" };
  const statements: Statement[] = [];
  const re = /\b(way|nwr|nw|wr)\s*((?:\[[^\]]*\]\s*)*)(?:\(([^)]*)\))?/gi;
  for (let m = re.exec(query); m; m = re.exec(query)) {
    const filters: Filter[] = [];
    for (const f of (m[2] ?? "").matchAll(/\[\s*(!?)\s*"?([\w:]+)"?\s*(?:(=|!=|~|!~)\s*"((?:[^"\\]|\\.)*)"\s*(,\s*i)?)?\s*\]/g)) {
      filters.push({ key: f[2], op: f[1] ? "not" : ((f[3] as Filter["op"] | undefined) ?? "has"), value: (f[4] ?? "").replace(/\\(.)/g, "$1"), flags: f[5] ? "i" : "" });
    }
    const inside = m[3]?.trim();
    const box = inside ? toBox(inside) : globalBox;
    if (inside && !box) return { error: `line 1: parse error: unknown or unsupported bbox "${inside.slice(0, 60)}"` };
    statements.push({ filters, box });
  }
  return { statements, json: /\[\s*out\s*:\s*json\s*\]/i.test(query), geom: /\bout\b[^;]*\bgeom\b/i.test(query), tags: !/\bout\b[^;]*\b(ids|skel)\b/i.test(query) };
}

function passes(tags: Tags, filters: Filter[]): boolean {
  return filters.every((f) => {
    const have = tags[f.key];
    if (f.op === "has") return have !== undefined;
    if (f.op === "not") return have === undefined;
    if (have === undefined) return f.op === "!=" || f.op === "!~";
    if (f.op === "=") return have === f.value;
    if (f.op === "!=") return have !== f.value;
    let hit = false;
    try { hit = new RegExp(f.value, f.flags).test(have); } catch { hit = false; }
    return f.op === "~" ? hit : !hit;
  });
}

const nodeId = (lat: number, lon: number) => 1_000_000_000 + Math.floor(seeded(`node|${lat}|${lon}`) * 9_000_000_000);

/** Overpass's answer to a query: the ways, or an error message. */
export function answer(query: string): { elements: Record<string, unknown>[]; json: boolean; remark?: string } | { error: string } {
  const q = readQuery(query);
  if ("error" in q) return q;
  if (!q.statements.length) return { elements: [], json: q.json };
  if (q.statements.some((s) => !s.box)) return { error: "runtime error: this sample Overpass needs a bounding box, (south,west,north,east) or [bbox:…]" };
  const found = new Map<number, Way>();
  let remark: string | undefined;
  for (const s of q.statements) {
    const box = s.box!;
    if (km({ lat: box.s, lng: box.w }, { lat: box.n, lng: box.e }) > 120) { remark = 'runtime error: Query timed out in "query" at line 1 after 25 seconds.'; continue; }
    for (const way of waysIn(box)) if (!found.has(way.id) && passes(way.tags, s.filters)) found.set(way.id, way);
  }
  const elements = [...found.values()].sort((a, b) => a.id - b.id).map((way) => {
    const geometry = way.points.map(([x, y]) => ({ lat: r7(latOf(y)), lon: r7(lngOf(x)) }));
    const lats = geometry.map((p) => p.lat), lons = geometry.map((p) => p.lon);
    return {
      type: "way", id: way.id,
      ...(q.geom ? { bounds: { minlat: Math.min(...lats), minlon: Math.min(...lons), maxlat: Math.max(...lats), maxlon: Math.max(...lons) } } : {}),
      nodes: geometry.map((p) => nodeId(p.lat, p.lon)),
      ...(q.geom ? { geometry } : {}),
      ...(q.tags ? { tags: way.tags } : {}),
    };
  });
  return { elements, json: q.json, ...(remark ? { remark } : {}) };
}

/* ───────────────────────────── the service ───────────────────────────── */

const GENERATOR = "Overpass API 0.7.62.7 375dc00a";
const COPYRIGHT = "The data included in this document is from www.openstreetmap.org. The data is made available under ODbL.";
const baseTime = () => `${new Date().toISOString().slice(0, 10)}T00:00:00Z`;
const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function asXml(elements: Record<string, unknown>[], remark?: string): string {
  const ways = elements.map((e) => {
    const b = e.bounds as Record<string, number> | undefined, geometry = e.geometry as { lat: number; lon: number }[] | undefined, nodes = e.nodes as number[], tags = (e.tags ?? {}) as Tags;
    return [`  <way id="${e.id}">`, ...(b ? [`    <bounds minlat="${b.minlat}" minlon="${b.minlon}" maxlat="${b.maxlat}" maxlon="${b.maxlon}"/>`] : []),
      ...nodes.map((n, k) => (geometry ? `    <nd ref="${n}" lat="${geometry[k].lat}" lon="${geometry[k].lon}"/>` : `    <nd ref="${n}"/>`)),
      ...Object.entries(tags).map(([k, v]) => `    <tag k="${escape(k)}" v="${escape(v)}"/>`), "  </way>"].join("\n");
  });
  return [`<?xml version="1.0" encoding="UTF-8"?>`, `<osm version="0.6" generator="${GENERATOR}">`, `<note>${COPYRIGHT}</note>`, `<meta osm_base="${baseTime()}"/>`, ...(remark ? [`<remark>${escape(remark)}</remark>`] : []), ...ways, `</osm>`, ""].join("\n");
}

const errorPage = (message: string) => new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html><head><title>OSM3S Response</title></head><body>\n<p><strong style="color:#FF0000">Error</strong>: ${escape(message)} </p>\n</body></html>\n`, { status: 400, headers: { "content-type": "text/html; charset=utf-8" } });

async function queryOf(req: SampleRequest): Promise<string> {
  if (req.method === "GET") return req.url.searchParams.get("data") ?? "";
  const form = await req.form();
  if (form) return String(form.get("data") ?? "");
  const text = await req.text();
  return /^\s*data=/.test(text) || text.includes("&data=") ? (new URLSearchParams(text).get("data") ?? "") : text;
}

export async function handle(req: SampleRequest): Promise<Response | undefined> {
  if (req.url.pathname !== "/api/interpreter") return undefined;
  if (req.method !== "GET" && req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const query = (await queryOf(req)).trim();
  if (!query) return errorPage("line 1: parse error: Key expected - '' found.");
  const result = answer(query);
  if ("error" in result) return errorPage(result.error);
  if (!result.json) return new Response(asXml(result.elements, result.remark), { headers: { "content-type": "application/osm3s+xml" } });
  return Response.json({ version: 0.6, generator: GENERATOR, osm3s: { timestamp_osm_base: baseTime(), copyright: COPYRIGHT }, ...(result.remark ? { remark: result.remark } : {}), elements: result.elements });
}

/** The made-up Overpass. sample/hosts/index.ts lists it. */
export const services: SampleService[] = [{ name: "OpenStreetMap Overpass", match: (host) => host === "overpass-api.de" || host.endsWith(".overpass-api.de"), handle }];
