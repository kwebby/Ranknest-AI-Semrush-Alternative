/**
 * A made-up Google Map Tiles API (tile.googleapis.com), for the Local maps in demo mode (lib/local/tiles.ts).
 * It answers the made-up Maps key only (`${SAMPLE_KEY}-maps`, sample/setup.ts), with the documented shapes:
 *
 *  - `POST /v1/createSession?key=` `{ mapType: "roadmap", language, region, styles? }` → `{ session, expiry,
 *    tileWidth, tileHeight, imageFormat }`. Styles whose base colour is dark give the dark map. The session
 *    holds its own settings, so it still works after the server restarts; it ends after two weeks, as Google's do.
 *  - `GET /v1/2dtiles/{z}/{x}/{y}?session=&key=[&orientation=]` → one 256 × 256 tile. These are SVG pictures
 *    (the real API sends PNG or JPEG; the app checks only that it's a picture). They look like Google's roadmap:
 *    pale grey land, white streets with light grey edges, yellow main roads, light blue water, soft green parks,
 *    and small grey names from zoom 13. Cache-Control and an ETag, with 304 for a copy that's still good.
 *  - `GET /tile/v1/viewport?session=&key=&zoom=&north=&south=&east=&west=` → `{ copyright, maxZoomRects }`.
 *
 * The streets, parks and water are the made-up Overpass's (./osm.ts, through its `answer`), so tiles line up with
 * each other and with the street layer the app already draws. Every name and line is made up, and the copyright
 * says so: nothing here is Google's map data, and no request ever leaves this computer.
 */
import { allCities, km } from "./dataforseo/local-world";
import { answer } from "./osm";
import { json } from "../reply";
import { SAMPLE_KEY, seeded } from "../world";
import type { SampleRequest, SampleService } from "../types";

export const SAMPLE_MAPS_KEY = `${SAMPLE_KEY}-maps`;
export const SAMPLE_COPYRIGHT = () => `Map data ©${new Date().getFullYear()} made-up sample (not Google)`;
const TWO_WEEKS = 14 * 86_400;
const VERSION = 1;

/* ───────────────────────────── Google's error shape ───────────────────────────── */

const fail = (code: number, status: string, message: string, reason?: string) =>
  json({ error: { code, message, status, ...(reason ? { details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason, domain: "googleapis.com", metadata: { service: "tile.googleapis.com" } }] } : {}) } }, code);

function keyProblem(url: URL): Response | null {
  const key = url.searchParams.get("key");
  if (!key) return fail(403, "PERMISSION_DENIED", "Method doesn't allow unregistered callers (callers without established identity). Please use API Key or other form of API consumer identity to call this API.");
  if (key !== SAMPLE_MAPS_KEY) return fail(400, "INVALID_ARGUMENT", "API key not valid. Please pass a valid API key.", "API_KEY_INVALID");
  return null;
}

/* ───────────────────────────── sessions ───────────────────────────── */

type Theme = "light" | "dark";
interface Session { theme: Theme; language: string; region: string; expiry: number }

const encode = (s: Session) => `sample-${Buffer.from(JSON.stringify([s.theme, s.language, s.region, s.expiry])).toString("base64url")}`;
function decode(token: string | null): Session | null {
  if (!token?.startsWith("sample-") || token.length > 400) return null;
  try {
    const [theme, language, region, expiry] = JSON.parse(Buffer.from(token.slice(7), "base64url").toString("utf8")) as unknown[];
    if ((theme !== "light" && theme !== "dark") || typeof language !== "string" || typeof region !== "string" || typeof expiry !== "number") return null;
    return { theme, language, region, expiry };
  } catch {
    return null;
  }
}

/** A session, or Google's answer for a missing, unknown or old one. */
function sessionOf(url: URL): Session | Response {
  const token = url.searchParams.get("session");
  if (!token) return fail(400, "INVALID_ARGUMENT", "A session token is required. Create one with createSession.");
  const s = decode(token);
  if (!s) return fail(400, "INVALID_ARGUMENT", "Invalid session token.");
  if (s.expiry * 1000 <= Date.now()) return fail(400, "INVALID_ARGUMENT", "The session token has expired. Create a new session.");
  return s;
}

/** Dark when the base geometry colour the styles ask for is dark, or they invert lightness. */
export function themeOfStyles(styles: unknown): Theme {
  if (!Array.isArray(styles)) return "light";
  for (const rule of styles as { featureType?: unknown; elementType?: unknown; stylers?: unknown }[]) {
    const stylers = Array.isArray(rule?.stylers) ? (rule.stylers as Record<string, unknown>[]) : [];
    if (stylers.some((s) => s?.invert_lightness === true)) return "dark";
    const base = (rule?.featureType === undefined || rule.featureType === "all") && (rule?.elementType === undefined || rule.elementType === "geometry" || rule.elementType === "all");
    const color = stylers.map((s) => s?.color).find((c): c is string => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c));
    if (base && color) {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16) / 255);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.4 ? "dark" : "light";
    }
  }
  return "light";
}

async function createSession(req: SampleRequest): Promise<Response> {
  if (req.method !== "POST") return fail(405, "INVALID_ARGUMENT", "createSession takes a POST.");
  const bad = keyProblem(req.url);
  if (bad) return bad;
  let body: Record<string, unknown>;
  try {
    body = JSON.parse((await req.text()) || "{}") as Record<string, unknown>;
  } catch {
    return fail(400, "INVALID_ARGUMENT", "Invalid JSON payload received.");
  }
  if (body.mapType !== "roadmap") {
    return ["satellite", "terrain", "streetview"].includes(String(body.mapType))
      ? fail(400, "INVALID_ARGUMENT", `This sample has roadmap tiles only, not ${String(body.mapType)}.`)
      : fail(400, "INVALID_ARGUMENT", "Invalid value at 'map_type'. mapType is required: roadmap, satellite, terrain or streetview.");
  }
  if (typeof body.language !== "string" || !/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(body.language)) return fail(400, "INVALID_ARGUMENT", "language is required, as an IETF language tag such as en-US.");
  if (typeof body.region !== "string" || !/^[A-Za-z]{2}$/.test(body.region)) return fail(400, "INVALID_ARGUMENT", "region is required, as a two-letter CLDR region such as US.");
  if (body.styles !== undefined && !Array.isArray(body.styles)) return fail(400, "INVALID_ARGUMENT", "styles must be an array of style rules.");
  const session: Session = { theme: themeOfStyles(body.styles), language: body.language, region: body.region.toUpperCase(), expiry: Math.floor(Date.now() / 1000) + TWO_WEEKS };
  // imageFormat is one of the documented values; the made-up tiles themselves are SVG (see the top of this file).
  return json({ session: encode(session), expiry: String(session.expiry), tileWidth: 256, tileHeight: 256, imageFormat: "png" });
}

/* ───────────────────────────── the map's look ───────────────────────────── */

/** "major" is a primary road picked out as one of the big ones (about a third, by name): yellow, as Google draws its main arterials. */
type RoadKind = "major" | "primary" | "secondary" | "tertiary" | "residential";
const MINOR_FIRST: RoadKind[] = ["residential", "tertiary", "secondary", "primary", "major"];
const isMajor = (name: string | undefined) => seeded(`major-road|${name ?? ""}`) < 0.35;

/** `thin` colours a road too thin for an edge of its own, so it still shows on the land. */
interface Palette { land: string; urban: string; park: string; water: string; fill: Record<RoadKind, string>; casing: Record<RoadKind, string>; thin: Record<RoadKind, string>; label: string; halo: string; waterLabel: string; parkLabel: string; city: string; area: string }
/** Google's light roadmap, near enough to read as one. */
const LIGHT: Palette = {
  land: "#f5f3ef", urban: "#eeebe6", park: "#c5e8bf", water: "#aadaff",
  fill: { major: "#fde293", primary: "#ffffff", secondary: "#ffffff", tertiary: "#ffffff", residential: "#ffffff" },
  casing: { major: "#f0c24f", primary: "#cfcac2", secondary: "#d3cfc8", tertiary: "#d9d5cf", residential: "#dedad4" },
  thin: { major: "#f0c24f", primary: "#cfcac2", secondary: "#d3cfc8", tertiary: "#d9d5cf", residential: "#dedad4" },
  label: "#5f6368", halo: "#ffffff", waterLabel: "#4a7fba", parkLabel: "#3b7d43", city: "#3c4043", area: "#80868b",
};
/** The dark style lib/local/tiles.ts asks Google for, in the app's dark greys. */
const DARK: Palette = {
  land: "#202124", urban: "#26272a", park: "#1d3226", water: "#17263c",
  fill: { major: "#6e6347", primary: "#4d5054", secondary: "#45484c", tertiary: "#3c4043", residential: "#3c4043" },
  casing: { major: "#4a4330", primary: "#2a2b2e", secondary: "#2a2b2e", tertiary: "#2a2b2e", residential: "#2a2b2e" },
  thin: { major: "#6e6347", primary: "#4d5054", secondary: "#45484c", tertiary: "#3c4043", residential: "#393c40" },
  label: "#9aa0a6", halo: "#202124", waterLabel: "#6f93bf", parkLabel: "#6fa07c", city: "#c4c7c5", area: "#8a8f94",
};

/** Line widths in pixels by zoom: none below the first stop, smooth (exponential) between stops. */
const ROAD_WIDTH: Record<RoadKind, [number, number][]> = {
  major: [[10, 1.2], [12, 2.4], [13, 3.4], [14, 5], [15, 7], [16, 10], [17, 15], [18, 22], [20, 60], [22, 200]],
  primary: [[11, 0.8], [12, 1.6], [13, 2.8], [14, 4.5], [15, 6.5], [16, 9], [17, 14], [18, 20], [20, 55], [22, 185]],
  secondary: [[11, 0.9], [12, 1.5], [13, 2.4], [14, 4], [15, 6], [16, 8.5], [17, 13], [18, 19], [20, 50], [22, 170]],
  tertiary: [[12, 0.8], [13, 1.4], [14, 2.8], [15, 4.5], [16, 7], [17, 11], [18, 16], [20, 42], [22, 150]],
  residential: [[13, 0.6], [14, 1.2], [15, 2.6], [16, 4.5], [17, 8], [18, 13], [20, 36], [22, 130]],
};
const RIVER_WIDTH: [number, number][] = [[10, 1.2], [12, 2], [13, 3], [14, 4.5], [15, 6.5], [16, 9], [17, 13], [18, 18], [20, 50], [22, 150]];

function widthAt(stops: [number, number][], z: number): number {
  if (z < stops[0][0]) return 0;
  for (let i = 1; i < stops.length; i += 1) {
    const [z0, w0] = stops[i - 1], [z1, w1] = stops[i];
    if (z <= z1) return w0 * (w1 / w0) ** ((z - z0) / (z1 - z0));
  }
  return stops[stops.length - 1][1];
}

/** What each zoom shows, and the biggest box (km corner to corner) the made-up Overpass gives that detail for. */
function detailOf(z: number): { roads: RoadKind[]; parks: boolean; limitKm: number } | null {
  if (z < 10) return null;
  if (z >= 13) return { roads: MINOR_FIRST, parks: true, limitKm: 4.4 };
  if (z === 12) return { roads: ["secondary", "primary", "major"], parks: true, limitKm: 15.5 };
  if (z === 11) return { roads: ["major"], parks: false, limitKm: 118 };
  return { roads: ["major"], parks: false, limitKm: 118 };
}

/* ───────────────────────────── Web Mercator ───────────────────────────── */

const R = 6378137, WORLD = 2 * Math.PI * R;
const X = (lng: number) => (R * lng * Math.PI) / 180;
const Y = (lat: number) => R * Math.log(Math.tan(Math.PI / 4 + (Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 360));
const lngOf = (x: number) => (x / R) * (180 / Math.PI);
const latOf = (y: number) => (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * (180 / Math.PI);

/** A tile's edges in Mercator metres (y grows north) and its width. */
export function tileBounds(z: number, x: number, y: number) {
  const m = WORLD / 2 ** z, x0 = -WORLD / 2 + x * m, y1 = WORLD / 2 - y * m;
  return { x0, x1: x0 + m, y0: y1 - m, y1, m };
}

/* ───────────────────────────── the features in a tile ───────────────────────────── */

type Pt = [number, number];
interface Feature { id: number; kind: RoadKind | "park" | "lake" | "river"; name?: string; pts: Pt[] }

const ROAD_KINDS = new Set<string>(MINOR_FIRST);
/** The made-up Overpass's ways around a tile, in Mercator metres: asked in boxes small enough for the detail wanted. */
function featuresNear(b: ReturnType<typeof tileBounds>, z: number, pad: number): Feature[] {
  const want = detailOf(z);
  if (!want) return [];
  const qx0 = b.x0 - pad, qx1 = b.x1 + pad, qy0 = b.y0 - pad, qy1 = b.y1 + pad;
  const diag = km({ lat: latOf(qy0), lng: lngOf(qx0) }, { lat: latOf(qy1), lng: lngOf(qx1) });
  const parts = Math.max(1, Math.ceil(diag / want.limitKm));
  const found = new Map<number, Feature>();
  const fix = (n: number) => n.toFixed(7);
  for (let i = 0; i < parts; i += 1) {
    for (let j = 0; j < parts; j += 1) {
      const sx0 = qx0 + ((qx1 - qx0) * i) / parts, sx1 = qx0 + ((qx1 - qx0) * (i + 1)) / parts;
      const sy0 = qy0 + ((qy1 - qy0) * j) / parts, sy1 = qy0 + ((qy1 - qy0) * (j + 1)) / parts;
      const s = Math.max(-85, latOf(sy0)), n = Math.min(85, latOf(sy1)), w = Math.max(-180, lngOf(sx0)), e = Math.min(180, lngOf(sx1));
      if (!(s < n && w < e)) continue;
      const got = answer(`[out:json];way(${fix(s)},${fix(w)},${fix(n)},${fix(e)});out geom;`);
      if ("error" in got) continue;
      for (const el of got.elements as { id: number; tags?: Record<string, string>; geometry?: { lat: number; lon: number }[] }[]) {
        if (found.has(el.id) || !el.geometry?.length) continue;
        const tags = el.tags ?? {};
        const kind: Feature["kind"] | null = tags.highway === "primary" && isMajor(tags.name) ? "major" : tags.highway && ROAD_KINDS.has(tags.highway) ? (tags.highway as RoadKind)
          : tags.leisure === "park" ? "park" : tags.natural === "water" ? "lake" : tags.waterway === "river" ? "river" : null;
        if (!kind) continue;
        if ((ROAD_KINDS.has(kind) && !want.roads.includes(kind as RoadKind)) || (kind === "park" && !want.parks)) continue;
        found.set(el.id, { id: el.id, kind, name: tags.name, pts: el.geometry.map((p) => [X(p.lon), Y(p.lat)]) });
      }
    }
  }
  return [...found.values()].sort((a, b2) => a.id - b2.id);
}

/** Where a city's built-up area reaches, as osm.ts's "city" (dense streets) does: wobbly, the same every time. */
function urbanRing(c: { id: string; lat: number; lng: number; suburb: boolean }): { cx: number; cy: number; rMin: number; rMax: number; at: (a: number) => number } {
  const rKm = c.suburb ? 6 : 14, sec = 1 / Math.cos((c.lat * Math.PI) / 180), r = rKm * 1000 * sec;
  const ph = [1, 2, 3].map((k) => seeded(`urban|${c.id}|${k}`) * 2 * Math.PI);
  const at = (a: number) => r * (0.93 + 0.07 * (0.5 * Math.sin(3 * a + ph[0]) + 0.3 * Math.sin(5 * a + ph[1]) + 0.2 * Math.sin(9 * a + ph[2])));
  return { cx: X(c.lng), cy: Y(c.lat), rMin: r * 0.86, rMax: r * 1.0, at };
}

/* ───────────────────────────── labels ───────────────────────────── */

const FONT = "Arial, Helvetica, sans-serif";
/** About how wide Arial sets a text, in pixels. */
function textWidth(text: string, size: number): number {
  let w = 0;
  for (const ch of text) w += ch === " " ? 0.28 : /[iljt.,'’:;|!]/.test(ch) ? 0.28 : /[mwMW]/.test(ch) ? 0.83 : /[A-Z]/.test(ch) ? 0.67 : /[0-9]/.test(ch) ? 0.556 : 0.52;
  return w * size;
}

interface Placed { x0: number; y0: number; x1: number; y1: number; text: string; cx: number; cy: number }
const overlaps = (a: Placed, b: Placed, gap = 3) => a.x0 < b.x1 + gap && b.x0 < a.x1 + gap && a.y0 < b.y1 + gap && b.y0 < a.y1 + gap;

/** City and neighbourhood names at a zoom, placed once for the whole world (so a name across two tiles is drawn the same in both). In world pixels. */
const pointLabelCache = new Map<string, { text: string; x: number; y: number; size: number; weight: number; kind: "city" | "area" }[]>();
function pointLabels(z: number) {
  const cities = allCities(), key = `${z}|${cities.length}`;
  const known = pointLabelCache.get(key);
  if (known) return known;
  const scale = (256 * 2 ** z) / WORLD, out: { text: string; x: number; y: number; size: number; weight: number; kind: "city" | "area" }[] = [], taken: Placed[] = [];
  const add = (text: string, lat: number, lng: number, size: number, weight: number, kind: "city" | "area") => {
    const x = (X(lng) + WORLD / 2) * scale, y = (WORLD / 2 - Y(lat)) * scale, hw = textWidth(text, size) / 2 + 2, hh = size * 0.7;
    const box = { x0: x - hw, x1: x + hw, y0: y - hh, y1: y + hh, text, cx: x, cy: y };
    if (taken.some((t) => overlaps(t, box, 6))) return;
    taken.push(box);
    out.push({ text, x, y, size, weight, kind });
  };
  if (z >= 6 && z <= 12) for (const c of [...cities].sort((a, b) => Number(a.suburb) - Number(b.suburb) || a.index - b.index)) if (!c.suburb || z >= 9) add(c.name, c.lat, c.lng, z <= 9 ? 13 : 14, 600, "city");
  if (z >= 13 && z <= 15) for (const c of cities) for (const a of c.areas) add(a.name, a.lat, a.lng, 12, 400, "area");
  if (pointLabelCache.size > 40) pointLabelCache.clear();
  pointLabelCache.set(key, out);
  return out;
}

/** The point `s` pixels along a line, and the line's length. */
function along(pts: Pt[], s: number): Pt {
  let left = s;
  for (let i = 1; i < pts.length; i += 1) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i], d = Math.hypot(bx - ax, by - ay);
    if (left <= d || i === pts.length - 1) {
      const t = d ? Math.min(1, left / d) : 0;
      return [ax + (bx - ax) * t, ay + (by - ay) * t];
    }
    left -= d;
  }
  return pts[pts.length - 1];
}
const lengthOf = (pts: Pt[]) => pts.reduce((n, p, i) => (i ? n + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0), 0);

/* ───────────────────────────── drawing ───────────────────────────── */

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const f = (n: number) => String(Math.round(n * 10) / 10);

/**
 * Zoomed out, the made-up roads' small wiggles (a few pixels long) would look like zig-zags: a moving average over
 * `half` metres each way takes them out. It narrows towards the ends, which stay where they are, so one piece of a
 * road still meets the next.
 */
function smooth(pts: Pt[], half: number): Pt[] {
  if (pts.length < 3) return pts;
  const at = [0];
  for (let i = 1; i < pts.length; i += 1) at.push(at[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const end = at[at.length - 1];
  return pts.map((p, i) => {
    const h = Math.min(half, at[i], end - at[i]);
    if (h <= 0) return p;
    let sx = 0, sy = 0, n = 0;
    for (let j = i; j >= 0 && at[i] - at[j] <= h; j -= 1) { sx += pts[j][0]; sy += pts[j][1]; n += 1; }
    for (let j = i + 1; j < pts.length && at[j] - at[i] <= h; j += 1) { sx += pts[j][0]; sy += pts[j][1]; n += 1; }
    return [sx / n, sy / n] as Pt;
  });
}

/** A feature's line zoomed out: each piece of road straight at zoom 11 and below, smoothed at 12; as it is closer in. */
function lowZoomShape(ft: Feature, z: number, metresPerPixel: number): Pt[] {
  if (z > 12 || ft.kind === "park" || ft.kind === "lake") return ft.pts;
  if (z <= 11 && ft.kind !== "river") return [ft.pts[0], ft.pts[ft.pts.length - 1]];
  return smooth(ft.pts, Math.max(650, 10 * metresPerPixel));
}

/** Douglas–Peucker: drops points that move the line less than `tolerance` pixels. Ends are kept. */
function simplify(pts: Pt[], tolerance: number): Pt[] {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [ax, ay] = pts[a], [bx, by] = pts[b], dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy);
    let far = -1, worst = tolerance;
    for (let i = a + 1; i < b; i += 1) {
      const d = len ? Math.abs(dy * pts[i][0] - dx * pts[i][1] + bx * ay - by * ax) / len : Math.hypot(pts[i][0] - ax, pts[i][1] - ay);
      if (d > worst) {
        worst = d;
        far = i;
      }
    }
    if (far >= 0) {
      keep[far] = 1;
      stack.push([a, far], [far, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

/** Only the parts of a line near the tile, as path data. */
function linePath(pts: Pt[], lo: number, hi: number): string {
  let d = "", open = false;
  for (let i = 1; i < pts.length; i += 1) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
    if (Math.max(ax, bx) < lo || Math.min(ax, bx) > hi || Math.max(ay, by) < lo || Math.min(ay, by) > hi) {
      open = false;
      continue;
    }
    if (!open) d += `M${f(ax)} ${f(ay)}`;
    d += `L${f(bx)} ${f(by)}`;
    open = true;
  }
  return d;
}
function shapePath(pts: Pt[], lo: number, hi: number): string {
  if (pts.every(([x]) => x < lo) || pts.every(([x]) => x > hi) || pts.every(([, y]) => y < lo) || pts.every(([, y]) => y > hi)) return "";
  return `M${pts.map(([x, y]) => `${f(x)} ${f(y)}`).join("L")}Z`;
}

/** One tile as an SVG picture. The same z, x, y and theme always give the same picture. */
export function renderTile(z: number, x: number, y: number, theme: Theme, orientation = 0): string {
  const P = theme === "dark" ? DARK : LIGHT, b = tileBounds(z, x, y), px = 256 / b.m;
  const at = ([mx, my]: Pt): Pt => [(mx - b.x0) * px, (b.y1 - my) * px];
  const widest = Math.max(widthAt(ROAD_WIDTH.major, z), widthAt(RIVER_WIDTH, z));
  const lo = -(widest / 2 + 4), hi = 256 + widest / 2 + 4;
  const parts: string[] = [`<rect width="256" height="256" fill="${P.land}"/>`];

  // Built-up areas: slightly darker land, as Google shades towns.
  let urban = "";
  for (const c of allCities()) {
    const u = urbanRing(c);
    const far = Math.max(Math.abs(u.cx - (b.x0 + b.x1) / 2), Math.abs(u.cy - (b.y0 + b.y1) / 2)) - b.m / 2;
    if (far > u.rMax) continue;
    const corners: Pt[] = [[b.x0, b.y0], [b.x1, b.y0], [b.x0, b.y1], [b.x1, b.y1]];
    if (corners.every(([cx, cy]) => Math.hypot(cx - u.cx, cy - u.cy) < u.rMin)) {
      urban = "all";
      break;
    }
    const ring: Pt[] = [];
    for (let k = 0; k < 96; k += 1) {
      const a = (k / 96) * 2 * Math.PI, r = u.at(a);
      ring.push(at([u.cx + r * Math.cos(a), u.cy + r * Math.sin(a)]));
    }
    urban += shapePath(ring, lo, hi);
  }
  if (urban === "all") parts.push(`<rect width="256" height="256" fill="${P.urban}"/>`);
  else if (urban) parts.push(`<path d="${urban}" fill="${P.urban}"/>`);

  const features = featuresNear(b, z, widest / px / 2 + 24 / px).map((ft) => ({ ...ft, px: simplify(lowZoomShape(ft, z, b.m / 256).map(at), 0.4) }));
  const shapes = (kind: Feature["kind"]) => features.filter((ft) => ft.kind === kind).map((ft) => shapePath(ft.px, lo, hi)).join("");
  const parks = shapes("park"), lakes = shapes("lake");
  if (parks) parts.push(`<path d="${parks}" fill="${P.park}"/>`);
  if (lakes) parts.push(`<path d="${lakes}" fill="${P.water}"/>`);
  const riverWidth = widthAt(RIVER_WIDTH, z);
  const rivers = riverWidth ? features.filter((ft) => ft.kind === "river").map((ft) => linePath(ft.px, lo, hi)).join("") : "";
  if (rivers) parts.push(`<path d="${rivers}" fill="none" stroke="${P.water}" stroke-width="${f(riverWidth)}" stroke-linecap="round" stroke-linejoin="round"/>`);

  // Roads: every edge first, then every fill, smallest first, so crossings join as Google's do.
  const roadPaths = MINOR_FIRST.map((kind) => ({ kind, w: widthAt(ROAD_WIDTH[kind], z), d: features.filter((ft) => ft.kind === kind).map((ft) => linePath(ft.px, lo, hi)).join("") }));
  for (const { kind, w, d } of roadPaths) {
    if (d && w >= 2) parts.push(`<path d="${d}" fill="none" stroke="${P.casing[kind]}" stroke-width="${f(w + (w < 4 ? 1.2 : 1.8))}" stroke-linecap="round" stroke-linejoin="round"/>`);
  }
  for (const { kind, w, d } of roadPaths) {
    // Thin lines take the palette's `thin` colour, so they still show on the land.
    if (d && w > 0) parts.push(`<path d="${d}" fill="none" stroke="${w >= 2 ? P.fill[kind] : P.thin[kind]}" stroke-width="${f(w)}" stroke-linecap="round" stroke-linejoin="round"/>`);
  }

  // Names. Place and neighbourhood names are placed for the whole world, so one across an edge is drawn the same
  // in both tiles. Street, river and park names are drawn only where they fit inside this tile.
  const texts: string[] = [], placed: Placed[] = [];
  const ox = x * 256, oy = y * 256;
  for (const l of pointLabels(z)) {
    const lx = l.x - ox, ly = l.y - oy, hw = textWidth(l.text, l.size) / 2 + 2, hh = l.size * 0.7;
    const box = { x0: lx - hw, x1: lx + hw, y0: ly - hh, y1: ly + hh, text: l.text, cx: lx, cy: ly };
    if (box.x1 < 0 || box.x0 > 256 || box.y1 < 0 || box.y0 > 256) continue;
    placed.push(box);
    texts.push(`<text x="${f(lx)}" y="${f(ly)}" dy="0.35em" font-size="${l.size}"${l.weight !== 400 ? ` font-weight="${l.weight}"` : ""} fill="${l.kind === "city" ? P.city : P.area}">${esc(l.text)}</text>`);
  }
  const fits = (box: Placed) => box.x0 >= 2 && box.y0 >= 2 && box.x1 <= 254 && box.y1 <= 254 && !placed.some((p) => overlaps(p, box) || (p.text === box.text && Math.hypot(p.cx - box.cx, p.cy - box.cy) < 200));
  const lineLabels = (kinds: Feature["kind"][], fromZoom: Record<string, number>, fill: string) => {
    for (const kind of kinds) {
      if (z < fromZoom[kind]) continue;
      for (const ft of features) {
        if (ft.kind !== kind || !ft.name) continue;
        const size = z >= 17 ? 12 : 11, w = textWidth(ft.name, size), length = lengthOf(ft.px), count = Math.max(1, Math.floor(length / 320));
        // Evenly along the whole way, which is the same in every tile, so a name never moves between tiles.
        for (let k = 0; k < count; k += 1) {
          const s = (length * (k + 0.5)) / count;
          if (s - w / 2 - 4 < 0 || s + w / 2 + 4 > length) continue;
          const [ax, ay] = along(ft.px, s - w / 2), [bx, by] = along(ft.px, s + w / 2);
          if (Math.hypot(bx - ax, by - ay) < w * 0.97) continue; // too bendy here
          let angle = (Math.atan2(by - ay, bx - ax) * 180) / Math.PI;
          if (angle > 90) angle -= 180;
          else if (angle < -90) angle += 180;
          const cx = (ax + bx) / 2, cy = (ay + by) / 2, rad = (angle * Math.PI) / 180, hh = size * 0.7;
          const ex = Math.abs(Math.cos(rad)) * (w / 2 + 2) + Math.abs(Math.sin(rad)) * hh, ey = Math.abs(Math.sin(rad)) * (w / 2 + 2) + Math.abs(Math.cos(rad)) * hh;
          const box = { x0: cx - ex, x1: cx + ex, y0: cy - ey, y1: cy + ey, text: ft.name, cx, cy };
          if (!fits(box)) continue;
          placed.push(box);
          texts.push(`<text x="${f(cx)}" y="${f(cy)}" dy="0.35em"${size !== 11 ? ` font-size="${size}"` : ""} fill="${fill}"${Math.abs(angle) > 0.5 ? ` transform="rotate(${f(angle)} ${f(cx)} ${f(cy)})"` : ""}>${esc(ft.name)}</text>`);
        }
      }
    }
  };
  const areaLabels = (kind: "park" | "lake", from: number, fill: string) => {
    if (z < from) return;
    for (const ft of features) {
      if (ft.kind !== kind || !ft.name) continue;
      const ring = ft.px.slice(0, -1), cx = ring.reduce((n, p) => n + p[0], 0) / ring.length, cy = ring.reduce((n, p) => n + p[1], 0) / ring.length;
      const w = textWidth(ft.name, 11), spanX = Math.max(...ring.map((p) => p[0])) - Math.min(...ring.map((p) => p[0]));
      if (spanX < w * 0.8) continue;
      const box = { x0: cx - w / 2 - 2, x1: cx + w / 2 + 2, y0: cy - 8, y1: cy + 8, text: ft.name, cx, cy };
      if (!fits(box)) continue;
      placed.push(box);
      texts.push(`<text x="${f(cx)}" y="${f(cy)}" dy="0.35em" fill="${fill}">${esc(ft.name)}</text>`);
    }
  };
  lineLabels(["major", "primary", "secondary"], { major: 13, primary: 13, secondary: 14 }, P.label);
  lineLabels(["river"], { river: 12 }, P.waterLabel);
  areaLabels("park", 14, P.parkLabel);
  areaLabels("lake", 13, P.waterLabel);
  lineLabels(["tertiary", "residential"], { tertiary: 15, residential: 16 }, P.label);
  if (texts.length) {
    parts.push(`<g font-family="${FONT}" font-size="11" text-anchor="middle" stroke="${P.halo}" stroke-width="3" stroke-linejoin="round" paint-order="stroke">${texts.join("")}</g>`);
  }

  const body = parts.join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">${orientation ? `<g transform="rotate(${-orientation} 128 128)">${body}</g>` : body}</svg>`;
}

/* ───────────────────────────── the service ───────────────────────────── */

const cache = new Map<string, string>();
function tileSvg(z: number, x: number, y: number, theme: Theme, orientation: number, world: number): string {
  const key = `${world}|${theme}|${orientation}|${z}/${x}/${y}`;
  const kept = cache.get(key);
  if (kept) {
    cache.delete(key);
    cache.set(key, kept);
    return kept;
  }
  const svg = renderTile(z, x, y, theme, orientation);
  cache.set(key, svg);
  if (cache.size > 400) cache.delete(cache.keys().next().value!);
  return svg;
}

function tile(req: SampleRequest, m: RegExpExecArray): Response {
  if (req.method !== "GET" && req.method !== "HEAD") return fail(405, "INVALID_ARGUMENT", "Tiles take a GET.");
  const bad = keyProblem(req.url);
  if (bad) return bad;
  const session = sessionOf(req.url);
  if (session instanceof Response) return session;
  const [z, x, y] = [m[1], m[2], m[3]].map(Number);
  if (z > 22 || x >= 2 ** z || y >= 2 ** z) return fail(400, "INVALID_ARGUMENT", "Tile coordinates are out of range for this zoom level.");
  const orientation = Number(req.url.searchParams.get("orientation") ?? 0);
  if (![0, 90, 180, 270].includes(orientation)) return fail(400, "INVALID_ARGUMENT", "orientation must be 0, 90, 180 or 270.");
  const world = allCities().length;
  const etag = `"rn-sample-${VERSION}-${world}-${session.theme}-${orientation}-${z}-${x}-${y}"`;
  const headers = { "cache-control": "private, max-age=86400", etag };
  if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
  return new Response(tileSvg(z, x, y, session.theme, orientation, world), { headers: { ...headers, "content-type": "image/svg+xml" } });
}

function viewport(req: SampleRequest): Response {
  if (req.method !== "GET") return fail(405, "INVALID_ARGUMENT", "viewport takes a GET.");
  const bad = keyProblem(req.url);
  if (bad) return bad;
  const session = sessionOf(req.url);
  if (session instanceof Response) return session;
  const q = req.url.searchParams, v: Record<string, number> = {};
  for (const name of ["zoom", "north", "south", "east", "west"]) {
    const raw = q.get(name);
    if (raw === null || raw === "") return fail(400, "INVALID_ARGUMENT", `Missing required parameter: ${name}.`);
    v[name] = Number(raw);
    if (!Number.isFinite(v[name])) return fail(400, "INVALID_ARGUMENT", `Invalid value for ${name}: ${raw.slice(0, 40)}.`);
  }
  if (!Number.isInteger(v.zoom) || v.zoom < 0 || v.zoom > 22) return fail(400, "INVALID_ARGUMENT", "zoom must be from 0 to 22.");
  if ([v.north, v.south].some((n) => n <= -90 || n >= 90)) return fail(400, "INVALID_ARGUMENT", "north and south must be in the range (-90, 90).");
  if ([v.east, v.west].some((n) => n <= -180 || n >= 180)) return fail(400, "INVALID_ARGUMENT", "east and west must be in the range (-180, 180).");
  return json({ copyright: SAMPLE_COPYRIGHT(), maxZoomRects: [{ maxZoom: 21, north: v.north, south: v.south, east: v.east, west: v.west }] });
}

export async function handle(req: SampleRequest): Promise<Response | undefined> {
  const path = req.url.pathname;
  if (path === "/v1/createSession") return createSession(req);
  if (path === "/tile/v1/viewport") return viewport(req);
  const m = /^\/v1\/2dtiles\/(\d{1,2})\/(\d{1,8})\/(\d{1,8})$/.exec(path);
  if (m) return tile(req, m);
  return undefined;
}

/** The made-up Map Tiles API. sample/hosts/index.ts lists it. */
export const services: SampleService[] = [{ name: "Google Map Tiles", match: (host) => host === "tile.googleapis.com", handle }];
