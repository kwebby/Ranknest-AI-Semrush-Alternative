/**
 * Google map tiles under the Local maps (Map Tiles API, 2D roadmap), on the user's own Google Maps
 * Platform key. Server-only: the key never reaches the page, a log or an answer.
 *
 * How Google's API works (developers.google.com/maps/documentation/tile, read 2026-12-06):
 *  - `POST /v1/createSession?key=` with `{ mapType: "roadmap", language, region, styles? }` gives a session
 *    token that's good for about two weeks (its `expiry`, in seconds). One is kept in memory for each
 *    theme and language until shortly before then, and shared by every map.
 *  - `GET /v1/2dtiles/{z}/{x}/{y}?session=&key=` is one 256 × 256 tile. **Each tile is billed**: 100,000 a
 *    month are free, then $0.60 per 1,000 (SKU "Map Tiles API: 2D Map Tiles"). Google allows 6,000 a minute
 *    and 15,000 a day for a project.
 *  - `GET /tile/v1/viewport?session=&key=&zoom=&north=&south=&east=&west=` gives the `copyright` the map must
 *    show, and `maxZoomRects`. Session and viewport requests don't count against the daily quota.
 *  - Policies: show "Google Maps" (the logo where there's room) and that copyright, never covered; honour
 *    Cache-Control and ETag; never pre-fetch, store or cache tiles beyond what the headers allow. So tiles are
 *    fetched only when a page asks for one, passed on with Google's own Cache-Control, and never kept here.
 *
 * Errors come back as TileError with a plain reason (no key, key refused, API not enabled, billing off,
 * quota used up, Google unreachable). After a refusal the same answer is given for a minute without asking
 * Google again, so a map of 30 tiles with a bad key doesn't send 30 refused requests.
 */

import { createHash } from "node:crypto";
import { envValue } from "@/lib/env-file";
import { pictureType } from "@/lib/pictures/type";

export const TILE_API = "https://tile.googleapis.com";
/** The key Settings → API keys saves (lib/env-keys: `googleMaps`). */
export const MAPS_KEY_ENV = "GOOGLE_MAPS_API_KEY";
export const MAX_ZOOM = 22;
export const TILE_SIZE = 256;
export const TILE_THEMES = ["light", "dark"] as const;
export type TileTheme = (typeof TILE_THEMES)[number];

export type TileProblem = "no_key" | "key_refused" | "not_enabled" | "billing" | "quota" | "unavailable" | "bad_answer";

const REASONS: Record<TileProblem, string> = {
  no_key: "No Google Maps Platform key is saved. Add one in Settings → API keys to show Google Maps under the Local maps.",
  key_refused: "Google refused the Maps key. Check it in Settings → API keys, and that the key may call the Map Tiles API from this computer.",
  not_enabled: "The Map Tiles API isn't enabled in the Google Cloud project this key belongs to.",
  billing: "Billing isn't turned on in the Google Cloud project this key belongs to. The Map Tiles API needs it, even within the free allowance.",
  quota: "Google's limit for map tiles has been reached for now (6,000 a minute, 15,000 a day). The drawn map shows meanwhile.",
  unavailable: "Google Maps couldn't be reached.",
  bad_answer: "Google Maps sent an answer the app couldn't read.",
};

export class TileError extends Error {
  constructor(
    readonly problem: TileProblem,
    /** Google's own words, with the key taken out, when it gave any. */
    readonly detail?: string,
  ) {
    super(REASONS[problem]);
    this.name = "TileError";
  }
}

/* ───────────────────────────── language and styles ───────────────────────────── */

/** An IETF tag such as "en-US" or "en-GB"; anything else is "en-US". Region is its country part, or US. */
export function languageOf(raw: string | null | undefined): { language: string; region: string } {
  const m = /^([a-z]{2,3})(?:-([A-Z]{2}))?$/.exec((raw ?? "").trim());
  if (!m) return { language: "en-US", region: "US" };
  return { language: m[0], region: m[2] ?? "US" };
}

/**
 * Google's own business pins are hidden in both themes: the Local maps put the user's business and its
 * competitors on top as our own pins, and two sets of pins for the same places would only confuse.
 * Parks, schools, hospitals, transit and every label stay. Remove this rule to show them again.
 */
const HIDE_BUSINESSES = [{ featureType: "poi.business", stylers: [{ visibility: "off" }] }];

/** A dark roadmap in the app's dark greys, close to sample/hosts/google-tiles.ts's dark palette. */
const DARK = [
  { elementType: "geometry", stylers: [{ color: "#202124" }] },
  { elementType: "labels.text.fill", stylers: [{ color: "#9aa0a6" }] },
  { elementType: "labels.text.stroke", stylers: [{ color: "#202124" }] },
  { featureType: "administrative", elementType: "geometry.stroke", stylers: [{ color: "#5f6368" }] },
  { featureType: "landscape.man_made", elementType: "geometry", stylers: [{ color: "#26272a" }] },
  { featureType: "poi", elementType: "geometry", stylers: [{ color: "#26272a" }] },
  { featureType: "poi.park", elementType: "geometry", stylers: [{ color: "#1d3226" }] },
  { featureType: "poi.park", elementType: "labels.text.fill", stylers: [{ color: "#6fa07c" }] },
  { featureType: "road", elementType: "geometry.fill", stylers: [{ color: "#3c4043" }] },
  { featureType: "road", elementType: "geometry.stroke", stylers: [{ color: "#2a2b2e" }] },
  { featureType: "road.highway", elementType: "geometry.fill", stylers: [{ color: "#6e6347" }] },
  { featureType: "road.highway", elementType: "geometry.stroke", stylers: [{ color: "#4a4330" }] },
  { featureType: "transit", elementType: "geometry", stylers: [{ color: "#2f3034" }] },
  { featureType: "water", elementType: "geometry", stylers: [{ color: "#17263c" }] },
  { featureType: "water", elementType: "labels.text.fill", stylers: [{ color: "#6f93bf" }] },
];

/** The createSession body for a theme and language. */
export function sessionBody(theme: TileTheme, lang: { language: string; region: string }) {
  return { mapType: "roadmap", language: lang.language, region: lang.region, styles: theme === "dark" ? [...DARK, ...HIDE_BUSINESSES] : HIDE_BUSINESSES };
}

/* ───────────────────────────── state, kept in memory only ───────────────────────────── */

interface Session { token: string; expiresAt: number }
interface Holder {
  fetcher: typeof fetch | null;
  clock: (() => number) | null;
  sessions: Map<string, Session>;
  making: Map<string, Promise<Session>>;
  /** A recent refusal, given again without asking Google until `until`. */
  refused: Map<string, { error: TileError; until: number }>;
  /** Tile requests sent to Google today (this server, since it started). */
  day: string;
  sent: number;
}
const holder = ((globalThis as { __localTiles?: Holder }).__localTiles ??= {
  fetcher: null,
  clock: null,
  sessions: new Map(),
  making: new Map(),
  refused: new Map(),
  day: "",
  sent: 0,
});

/** Tests pass a made-up fetch; null puts the real one back. */
export function setTilesFetch(f: typeof fetch | null): void {
  holder.fetcher = f;
}
/** Tests move time; null is the real clock. */
export function setTilesClock(now: (() => number) | null): void {
  holder.clock = now;
}
/** Forgets every session, refusal and count (tests, and a changed key needs nothing: it has its own). */
export function resetTiles(): void {
  holder.sessions.clear();
  holder.making.clear();
  holder.refused.clear();
  holder.day = "";
  holder.sent = 0;
}

const now = () => (holder.clock ?? Date.now)();
const doFetch: typeof fetch = (input, init) => (holder.fetcher ?? fetch)(input, init);

/** A session is renewed this long before Google says it ends. */
const RENEW_BEFORE = 60 * 60_000;
/** How long a refusal is remembered. */
const REFUSED_FOR = 60_000;
/** At most this many sessions are kept (one per theme and language, so a handful in practice). */
const MAX_SESSIONS = 16;
const TIMEOUT = 10_000;
const MAX_TILE_BYTES = 2_000_000;

/** The key's fingerprint, so sessions made with an old key aren't used with a new one. Never the key. */
const fingerprint = (key: string) => createHash("sha256").update(key).digest("hex").slice(0, 16);

/** Google's message, with the key taken out wherever it appears, and short. */
function scrub(text: string, key: string): string {
  let out = text;
  if (key) out = out.split(key).join("[key]");
  return out.replace(/([?&]key=)[^&\s"']+/gi, "$1[key]").replace(/AIza[0-9A-Za-z_-]{20,}/g, "[key]").slice(0, 300);
}

/** What went wrong, from Google's error answer. */
async function problemOf(res: Response, key: string): Promise<TileError> {
  type GoogleError = { error?: { message?: unknown; status?: unknown; details?: { reason?: unknown }[]; errors?: { reason?: unknown }[] } };
  let body: GoogleError | null = null;
  try {
    body = (await res.json()) as GoogleError;
  } catch {
    /* not JSON */
  }
  const err = body?.error ?? {};
  const message = typeof err.message === "string" ? err.message : "";
  const words = [message, String(err.status ?? ""), ...(err.details ?? []).map((d) => String(d?.reason ?? "")), ...(err.errors ?? []).map((e) => String(e?.reason ?? ""))].join(" ");
  const detail = message ? scrub(message, key) : undefined;
  if (res.status === 429 || /RESOURCE_EXHAUSTED|RATE_LIMIT|quota/i.test(words)) return new TileError("quota", detail);
  if (/BILLING_DISABLED|billing/i.test(words)) return new TileError("billing", detail);
  if (/SERVICE_DISABLED|has not been used in project|is disabled|not been enabled|API_NOT_ACTIVATED/i.test(words)) return new TileError("not_enabled", detail);
  if (res.status === 400 || res.status === 401 || res.status === 403) return new TileError("key_refused", detail);
  if (res.status >= 500) return new TileError("unavailable", detail);
  return new TileError("bad_answer", detail);
}

const isSessionTrouble = (e: TileError) => /session/i.test(e.detail ?? "");

/** The saved key, or a no_key error. */
async function keyOrThrow(): Promise<string> {
  const key = (await envValue(MAPS_KEY_ENV))?.trim();
  if (!key) throw new TileError("no_key");
  return key;
}

/** Whether a key is saved (no call to Google). */
export async function hasMapsKey(): Promise<boolean> {
  return !!(await envValue(MAPS_KEY_ENV))?.trim();
}

function refusedNow(id: string): TileError | null {
  const r = holder.refused.get(id);
  if (!r) return null;
  if (r.until > now()) return r.error;
  holder.refused.delete(id);
  return null;
}

function remember(id: string, error: TileError): TileError {
  if (error.problem !== "unavailable" && error.problem !== "bad_answer") holder.refused.set(id, { error, until: now() + REFUSED_FOR });
  return error;
}

/** A session for this theme and language: the kept one, or a new one (asks running at once share one). */
async function sessionFor(key: string, theme: TileTheme, lang: { language: string; region: string }): Promise<Session> {
  const print = fingerprint(key);
  const id = `${print}|${theme}|${lang.language}|${lang.region}`;
  const kept = holder.sessions.get(id);
  if (kept && kept.expiresAt - RENEW_BEFORE > now()) return kept;
  const refused = refusedNow(print) ?? refusedNow(id);
  if (refused) throw refused;
  const was = holder.making.get(id);
  if (was) return was;
  const making = (async (): Promise<Session> => {
    let res: Response;
    try {
      res = await doFetch(`${TILE_API}/v1/createSession?key=${encodeURIComponent(key)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(sessionBody(theme, lang)),
        signal: AbortSignal.timeout(TIMEOUT),
        cache: "no-store",
        redirect: "error",
      });
    } catch {
      throw new TileError("unavailable");
    }
    if (!res.ok) {
      const error = await problemOf(res, key);
      // A key problem is the same for every theme and language.
      throw remember(error.problem === "quota" ? id : print, error);
    }
    let body: { session?: unknown; expiry?: unknown } = {};
    try {
      body = (await res.json()) as typeof body;
    } catch {
      throw new TileError("bad_answer");
    }
    if (typeof body.session !== "string" || !body.session || body.session.length > 2048) throw new TileError("bad_answer");
    const seconds = Number(body.expiry);
    // Google says about two weeks; when it doesn't say, an hour past the renewal margin.
    const expiresAt = Number.isFinite(seconds) && seconds * 1000 > now() ? seconds * 1000 : now() + RENEW_BEFORE + 60 * 60_000;
    const session = { token: body.session, expiresAt };
    if (holder.sessions.size >= MAX_SESSIONS) holder.sessions.delete(holder.sessions.keys().next().value!);
    holder.sessions.set(id, session);
    return session;
  })().finally(() => holder.making.delete(id));
  holder.making.set(id, making);
  return making;
}

function dropSession(key: string, theme: TileTheme, lang: { language: string; region: string }) {
  holder.sessions.delete(`${fingerprint(key)}|${theme}|${lang.language}|${lang.region}`);
}

/** True when z, x and y name a tile that exists. */
export function validTile(z: number, x: number, y: number): boolean {
  if (![z, x, y].every(Number.isInteger) || z < 0 || z > MAX_ZOOM) return false;
  const n = 2 ** z;
  return x >= 0 && x < n && y >= 0 && y < n;
}

/** Tile requests this server has sent Google today. In memory: it starts again at 0 with the app. */
export function tilesSentToday(): number {
  const day = new Date(now()).toDateString();
  if (holder.day !== day) {
    holder.day = day;
    holder.sent = 0;
  }
  return holder.sent;
}

/**
 * The pictures a tile may be: what Google sends (PNG or JPEG; WebP too, should it start to). An SVG could run
 * script if it were opened by itself at the app's address, so it's taken only from the made-up service in
 * demo mode (sample/hosts/google-tiles.ts draws its tiles as SVG).
 */
const tileTypes = () => new Set(["image/png", "image/jpeg", "image/webp", ...(process.env.RANKNEST_SAMPLE === "1" ? ["image/svg+xml"] : [])]);

export interface TileAnswer {
  /** 200 with bytes, 304 (the page's copy is still good), or 404 (Google has no tile there). */
  status: 200 | 304 | 404;
  bytes: Uint8Array | null;
  type: string | null;
  /** Google's own, passed on as it is. Null when it sent none: then the page mustn't keep it. */
  cacheControl: string | null;
  etag: string | null;
}

/**
 * One tile, fetched now from Google (billed as one 2D tile request, unless Google answers 304). The
 * bytes are checked to be a picture and handed straight back: nothing here keeps them.
 */
export async function fetchTile(
  z: number,
  x: number,
  y: number,
  theme: TileTheme,
  opts: { lang?: string | null; ifNoneMatch?: string | null; signal?: AbortSignal | null } = {},
): Promise<TileAnswer> {
  if (!validTile(z, x, y)) throw new RangeError("No such tile");
  const key = await keyOrThrow();
  const lang = languageOf(opts.lang);
  for (let attempt = 0; ; attempt += 1) {
    const session = await sessionFor(key, theme, lang);
    const refused = refusedNow(fingerprint(key)) ?? refusedNow(`${fingerprint(key)}|tiles`);
    if (refused) throw refused;
    tilesSentToday();
    holder.sent += 1;
    let res: Response;
    try {
      const signals = [AbortSignal.timeout(TIMEOUT), ...(opts.signal ? [opts.signal] : [])];
      res = await doFetch(`${TILE_API}/v1/2dtiles/${z}/${x}/${y}?session=${encodeURIComponent(session.token)}&key=${encodeURIComponent(key)}`, {
        headers: opts.ifNoneMatch ? { "If-None-Match": opts.ifNoneMatch.slice(0, 200) } : {},
        signal: AbortSignal.any(signals),
        cache: "no-store",
        redirect: "error",
      });
    } catch {
      throw new TileError("unavailable");
    }
    const cacheControl = res.headers.get("cache-control"), etag = res.headers.get("etag");
    if (res.status === 304) return { status: 304, bytes: null, type: null, cacheControl, etag };
    if (res.status === 404) return { status: 404, bytes: null, type: null, cacheControl, etag: null };
    if (!res.ok) {
      const error = await problemOf(res, key);
      if (attempt === 0 && isSessionTrouble(error)) {
        dropSession(key, theme, lang);
        continue;
      }
      if (error.problem === "quota") remember(`${fingerprint(key)}|tiles`, error);
      else if (error.problem !== "unavailable" && error.problem !== "bad_answer") remember(fingerprint(key), error);
      throw error;
    }
    const buf = Buffer.from(await res.arrayBuffer());
    const type = buf.length <= MAX_TILE_BYTES ? pictureType(buf) : null;
    if (!type || !tileTypes().has(type)) throw new TileError("bad_answer");
    return { status: 200, bytes: new Uint8Array(buf), type, cacheControl, etag };
  }
}

export interface ViewportBox {
  zoom: number;
  north: number;
  south: number;
  east: number;
  west: number;
}

/** True when the box is one Google's viewport request accepts (west > east crosses the date line). */
export function validViewport(v: ViewportBox): boolean {
  return (
    Number.isInteger(v.zoom) && v.zoom >= 0 && v.zoom <= MAX_ZOOM &&
    [v.north, v.south, v.east, v.west].every(Number.isFinite) &&
    v.north > -90 && v.north < 90 && v.south > -90 && v.south < 90 && v.north > v.south &&
    v.east > -180 && v.east < 180 && v.west > -180 && v.west < 180
  );
}

/**
 * The attribution Google asks the map to show for a viewport, and the highest zoom it has tiles for at the
 * viewport's middle. Not billed and not counted against the daily quota.
 */
export async function viewportInfo(v: ViewportBox, theme: TileTheme, lang?: string | null): Promise<{ copyright: string; maxZoom: number }> {
  if (!validViewport(v)) throw new RangeError("Bad viewport");
  const key = await keyOrThrow();
  const lng = languageOf(lang);
  for (let attempt = 0; ; attempt += 1) {
    const session = await sessionFor(key, theme, lng);
    const q = new URLSearchParams({ session: session.token, zoom: String(v.zoom), north: String(v.north), south: String(v.south), east: String(v.east), west: String(v.west) });
    let res: Response;
    try {
      res = await doFetch(`${TILE_API}/tile/v1/viewport?${q}&key=${encodeURIComponent(key)}`, { signal: AbortSignal.timeout(TIMEOUT), cache: "no-store", redirect: "error" });
    } catch {
      throw new TileError("unavailable");
    }
    if (!res.ok) {
      const error = await problemOf(res, key);
      if (attempt === 0 && isSessionTrouble(error)) {
        dropSession(key, theme, lng);
        continue;
      }
      throw error;
    }
    let body: { copyright?: unknown; maxZoomRects?: unknown } = {};
    try {
      body = (await res.json()) as typeof body;
    } catch {
      throw new TileError("bad_answer");
    }
    const copyright = typeof body.copyright === "string" ? body.copyright.slice(0, 500) : "";
    return { copyright, maxZoom: maxZoomAt(body.maxZoomRects, (v.north + v.south) / 2, middleLng(v)) };
  }
}

const middleLng = (v: ViewportBox) => {
  const span = v.west <= v.east ? v.east - v.west : v.east + 360 - v.west;
  const mid = v.west + span / 2;
  return mid > 180 ? mid - 360 : mid;
};

/** The best max zoom of the rectangles that hold a point; the lowest of them all when none does. */
export function maxZoomAt(rects: unknown, lat: number, lng: number): number {
  if (!Array.isArray(rects) || !rects.length) return MAX_ZOOM;
  let holding = -1, lowest = MAX_ZOOM;
  for (const r of rects as Record<string, unknown>[]) {
    const z = Number(r?.maxZoom), n = Number(r?.north), s = Number(r?.south), e = Number(r?.east), w = Number(r?.west);
    if (!Number.isInteger(z) || z < 0) continue;
    lowest = Math.min(lowest, z);
    const inLng = w <= e ? lng >= w && lng <= e : lng >= w || lng <= e;
    if (lat <= n && lat >= s && inLng) holding = Math.max(holding, z);
  }
  return Math.min(MAX_ZOOM, holding >= 0 ? holding : lowest);
}

export type TileStatus =
  | { available: true; maxZoom: number; tilesToday: number }
  | { available: false; problem: TileProblem; reason: string; detail?: string; maxZoom: number; tilesToday: number };

/**
 * Whether Google tiles can be shown: a key is saved and Google gives a session for it. That asks Google
 * for a session (POST createSession), which isn't billed and isn't counted against the daily quota; no
 * tile is fetched. Without a key, Google isn't asked at all.
 */
export async function tileStatus(theme: TileTheme = "light", lang?: string | null): Promise<TileStatus> {
  const tilesToday = tilesSentToday();
  try {
    const key = await keyOrThrow();
    await sessionFor(key, theme, languageOf(lang));
    const paused = refusedNow(`${fingerprint(key)}|tiles`) ?? refusedNow(fingerprint(key));
    if (paused) throw paused;
    return { available: true, maxZoom: MAX_ZOOM, tilesToday };
  } catch (err) {
    const e = err instanceof TileError ? err : new TileError("unavailable");
    return { available: false, problem: e.problem, reason: e.message, ...(e.detail ? { detail: e.detail } : {}), maxZoom: MAX_ZOOM, tilesToday };
  }
}
