// Google map tiles on the server (lib/local/tiles.ts) and its two routes (/api/local/tile, /api/local/tiles),
// against the made-up Map Tiles API (sample/hosts/google-tiles.ts) answered in this process, or a scripted
// Google for the errors. Checks: no key → 204 and no request; the picture key is required; z/x/y are checked;
// one session per theme and language, reused until shortly before it ends; refusals are remembered for a minute;
// Google's caching headers pass through; the key is never in an answer or a log. The made-up key is set inside
// each describe() and removed after it.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-local-tiles-"));
process.env.SEOFY_DATA_DIR = scratch;
delete process.env.SEOFY_CONFIG_PATH;
delete process.env.GOOGLE_MAPS_API_KEY;
after(() => rmSync(scratch, { recursive: true, force: true }));

const { NextRequest } = await import("next/server");
const tiles = await import("../tiles");
const tileRoute = await import("../../../app/api/local/tile/route");
const statusRoute = await import("../../../app/api/local/tiles/route");
const { services, SAMPLE_MAPS_KEY } = await import("@/sample/hosts/google-tiles");
const { isMisusedAsFile } = await import("@/lib/http/sameOrigin");

const ORIGIN = "http://localhost:7171";
const PICTURE_KEY = "ab".repeat(16);
const COOKIE = `rn_picture_key_7171=${PICTURE_KEY}`;

interface Call { url: URL; method: string; body: string; headers: Headers }

/** A fetch that answers from the made-up Map Tiles API and refuses everything else. */
function madeUpGoogle(calls: Call[]): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers), method = (init?.method ?? "GET").toUpperCase(), body = typeof init?.body === "string" ? init.body : "";
    calls.push({ url, method, body, headers });
    const service = services.find((s) => s.match(url.hostname, url));
    const res = service && (await service.handle({ url, method, headers, text: async () => body, bytes: async () => new TextEncoder().encode(body), json: async <T,>() => JSON.parse(body || "{}") as T, form: async () => null }));
    if (!res) throw new TypeError(`no made-up answer for ${url.hostname}${url.pathname}`);
    return res;
  }) as typeof fetch;
}

/** A Google that answers as `answer` says, for the error cases. */
function scripted(calls: Call[], answer: (url: URL, n: number) => Response): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url, method: (init?.method ?? "GET").toUpperCase(), body: typeof init?.body === "string" ? init.body : "", headers: new Headers(init?.headers) });
    return answer(url, calls.length);
  }) as typeof fetch;
}

const googleError = (code: number, status: string, message: string, reason?: string) =>
  Response.json({ error: { code, message, status, ...(reason ? { details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason }] } : {}) } }, { status: code });
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 1, 0]);
const okSession = (expiry = Math.floor(Date.now() / 1000) + 14 * 86400) => Response.json({ session: "scripted-session", expiry: String(expiry), tileWidth: 256, tileHeight: 256, imageFormat: "png" });

const tileReq = (params: Record<string, string>, opts: { key?: string | null; cookie?: string | null; headers?: Record<string, string> } = {}) => {
  const k = opts.key === undefined ? PICTURE_KEY : opts.key;
  const q = new URLSearchParams({ ...params, ...(k ? { k } : {}) });
  const cookie = opts.cookie === undefined ? COOKIE : opts.cookie;
  return new NextRequest(`${ORIGIN}/api/local/tile?${q}`, { headers: { host: "localhost:7171", "sec-fetch-site": "same-origin", "sec-fetch-dest": "image", ...(cookie ? { cookie } : {}), ...(opts.headers ?? {}) } });
};
const statusReq = (params: Record<string, string> = {}, headers: Record<string, string> = {}) =>
  new NextRequest(`${ORIGIN}/api/local/tiles?${new URLSearchParams(params)}`, { headers: { host: "localhost:7171", "sec-fetch-site": "same-origin", ...headers } });

/** Everything a response shows: status, headers and body. */
async function shown(res: Response): Promise<string> {
  const headers = [...res.headers.entries()].map(([k, v]) => `${k}: ${v}`).join("\n");
  return `${res.status}\n${headers}\n${await res.clone().text()}`;
}

/** Everything written to the console while `run` runs. */
async function consoleOf<T>(run: () => Promise<T>): Promise<{ result: T; logged: string }> {
  const keep = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  let logged = "";
  const note = (...args: unknown[]) => { logged += `${args.map(String).join(" ")}\n`; };
  Object.assign(console, { log: note, warn: note, error: note, info: note });
  try {
    return { result: await run(), logged };
  } finally {
    Object.assign(console, keep);
  }
}

describe("tiles without a Maps key", () => {
  const calls: Call[] = [];
  before(() => tiles.setTilesFetch(madeUpGoogle(calls)));
  after(() => tiles.setTilesFetch(null));
  beforeEach(() => {
    tiles.resetTiles();
    calls.length = 0;
  });

  it("answers a tile with 204, no body and no-store, and asks Google nothing", async () => {
    const res = await tileRoute.GET(tileReq({ z: "14", x: "3755", y: "6770" }));
    assert.equal(res.status, 204);
    assert.equal(await res.text(), "");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(calls.length, 0);
  });

  it("says why in the status, without asking Google", async () => {
    const res = await statusRoute.GET(statusReq());
    const body = (await res.json()) as { available: boolean; problem: string; reason: string; maxZoom: number };
    assert.deepEqual([body.available, body.problem, body.maxZoom], [false, "no_key", 22]);
    assert.match(body.reason, /Settings → API keys/);
    assert.equal(calls.length, 0);
    const vp = (await (await statusRoute.GET(statusReq({ viewport: "1", zoom: "14", north: "30.3", south: "30.2", east: "-97.7", west: "-97.8" }))).json()) as { copyright: null; problem: string };
    assert.deepEqual([vp.copyright, vp.problem], [null, "no_key"]);
    assert.equal(calls.length, 0);
  });
});

describe("the picture key and the tile's address", () => {
  before(() => tiles.setTilesFetch(madeUpGoogle([])));
  after(() => tiles.setTilesFetch(null));

  it("refuses a tile without this browser's key, with a wrong one, or with another port's cookie", async () => {
    for (const opts of [
      { key: null },
      { cookie: null },
      { key: "f".repeat(32) },
      { cookie: `rn_picture_key_7172=${PICTURE_KEY}` },
      { key: PICTURE_KEY.toUpperCase(), cookie: `rn_picture_key_7171=${PICTURE_KEY.toUpperCase()}` },
    ]) {
      const res = await tileRoute.GET(tileReq({ z: "1", x: "0", y: "0" }, opts));
      assert.equal(res.status, 403, JSON.stringify(opts));
      assert.equal(await res.text(), "");
    }
  });

  it("refuses a page on another site", async () => {
    const res = await tileRoute.GET(tileReq({ z: "1", x: "0", y: "0" }, { headers: { "sec-fetch-site": "cross-site" } }));
    assert.equal(res.status, 403);
    const s = await statusRoute.GET(statusReq({}, { "sec-fetch-site": "cross-site" }));
    assert.equal(s.status, 403);
  });

  it("checks z (0–22), x and y (0 to 2^z − 1) and the theme", async () => {
    const bad: Record<string, string>[] = [
      { z: "23", x: "0", y: "0" }, { z: "-1", x: "0", y: "0" }, { z: "1e1", x: "0", y: "0" }, { z: "", x: "0", y: "0" }, { x: "0", y: "0" },
      { z: "0", x: "1", y: "0" }, { z: "0", x: "0", y: "1" }, { z: "3", x: "8", y: "0" }, { z: "3", x: "0", y: "8" }, { z: "3", x: "-1", y: "0" },
      { z: "3", x: "0x2", y: "0" }, { z: "3", x: "1.5", y: "0" }, { z: "3", x: "1", y: "1", theme: "blue" }, { z: "22", x: String(2 ** 22), y: "0" },
    ];
    for (const params of bad) assert.equal((await tileRoute.GET(tileReq(params))).status, 400, JSON.stringify(params));
    assert.equal(tiles.validTile(22, 2 ** 22 - 1, 2 ** 22 - 1), true);
    assert.equal(tiles.validTile(0, 0, 0), true);
  });

  it("is the only Local route a picture tag may load", () => {
    const asImage = (p: string) => new Request(`${ORIGIN}${p}`, { headers: { "sec-fetch-dest": "image" } });
    assert.equal(isMisusedAsFile(asImage("/api/local/tile?z=1&x=0&y=0")), false);
    assert.equal(isMisusedAsFile(asImage("/api/local/tiles")), true);
    assert.equal(isMisusedAsFile(asImage("/api/local/tile/../tiles")), true);
  });
});

describe("tiles with the made-up Maps key", () => {
  const calls: Call[] = [];
  const sessions = () => calls.filter((c) => c.url.pathname === "/v1/createSession");
  const tileCalls = () => calls.filter((c) => c.url.pathname.startsWith("/v1/2dtiles/"));
  const wasSample = process.env.RANKNEST_SAMPLE;
  before(() => {
    process.env.GOOGLE_MAPS_API_KEY = SAMPLE_MAPS_KEY;
    // The made-up tiles are SVG, which the app takes only in demo mode.
    process.env.RANKNEST_SAMPLE = "1";
    tiles.setTilesFetch(madeUpGoogle(calls));
  });
  after(() => {
    delete process.env.GOOGLE_MAPS_API_KEY;
    if (wasSample === undefined) delete process.env.RANKNEST_SAMPLE;
    else process.env.RANKNEST_SAMPLE = wasSample;
    tiles.setTilesFetch(null);
    tiles.setTilesClock(null);
    tiles.resetTiles();
  });
  beforeEach(() => {
    tiles.resetTiles();
    tiles.setTilesClock(null);
    calls.length = 0;
  });

  it("streams a tile with Google's type, Cache-Control and ETag, and answers 304 for a copy that's still good", async () => {
    const res = await tileRoute.GET(tileReq({ z: "14", x: "3755", y: "6770" }));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/svg+xml");
    assert.equal(res.headers.get("cache-control"), "private, max-age=86400");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    const etag = res.headers.get("etag");
    assert.ok(etag);
    assert.match(await res.text(), /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="256" height="256"/);
    const again = await tileRoute.GET(tileReq({ z: "14", x: "3755", y: "6770" }, { headers: { "if-none-match": etag! } }));
    assert.equal(again.status, 304);
    assert.equal(await again.text(), "");
    assert.equal(again.headers.get("etag"), etag);
    assert.equal(tileCalls()[1].headers.get("if-none-match"), etag);
    // The session was asked with the documented body.
    assert.equal(sessions().length, 1);
    assert.deepEqual(JSON.parse(sessions()[0].body), tiles.sessionBody("light", { language: "en-US", region: "US" }));
    assert.equal(JSON.parse(sessions()[0].body).mapType, "roadmap");
  });

  it("makes one session per theme and language and reuses it", async () => {
    for (const [x, y] of [[3755, 6770], [3756, 6770], [3755, 6771]]) assert.equal((await tileRoute.GET(tileReq({ z: "14", x: String(x), y: String(y) }))).status, 200);
    await statusRoute.GET(statusReq());
    await statusRoute.GET(statusReq({ viewport: "1", zoom: "14", north: "30.3", south: "30.2", east: "-97.7", west: "-97.8" }));
    assert.equal(sessions().length, 1, "one light session for every tile, the status and the viewport");
    assert.equal(tileCalls().length, 3);
    assert.equal(new Set(tileCalls().map((c) => c.url.searchParams.get("session"))).size, 1);
    const dark = await tileRoute.GET(tileReq({ z: "14", x: "3755", y: "6770", theme: "dark" }));
    assert.equal(dark.status, 200);
    assert.match(await dark.text(), /fill="#202124"/, "the dark style's land");
    assert.equal(sessions().length, 2);
    assert.ok(JSON.parse(sessions()[1].body).styles.length > 5, "the dark session asks for the dark styles");
    await tileRoute.GET(tileReq({ z: "14", x: "3755", y: "6770", lang: "en-GB" }));
    assert.equal(sessions().length, 3);
    assert.deepEqual([JSON.parse(sessions()[2].body).language, JSON.parse(sessions()[2].body).region], ["en-GB", "GB"]);
    await tileRoute.GET(tileReq({ z: "14", x: "3756", y: "6770", lang: "en-GB" }));
    await tileRoute.GET(tileReq({ z: "14", x: "3756", y: "6770", theme: "dark" }));
    assert.equal(sessions().length, 3);
  });

  it("asks for a new session an hour before the old one ends", async () => {
    await tiles.fetchTile(14, 3755, 6770, "light");
    assert.equal(sessions().length, 1);
    const ends = Number(JSON.parse(await (await madeUpGoogle([])(`https://tile.googleapis.com/v1/createSession?key=${SAMPLE_MAPS_KEY}`, { method: "POST", body: JSON.stringify({ mapType: "roadmap", language: "en-US", region: "US" }) })).text()).expiry) * 1000;
    tiles.setTilesClock(() => ends - 61 * 60_000);
    await tiles.fetchTile(14, 3755, 6770, "light");
    assert.equal(sessions().length, 1, "still more than an hour left");
    tiles.setTilesClock(() => ends - 59 * 60_000);
    await tiles.fetchTile(14, 3755, 6770, "light");
    assert.equal(sessions().length, 2, "renewed within the last hour");
  });

  it("shares one session between tiles asked for at once", async () => {
    await Promise.all([0, 1, 2, 3, 4, 5].map((i) => tiles.fetchTile(15, 7510 + i, 13540, "light")));
    assert.equal(sessions().length, 1);
    assert.equal(tileCalls().length, 6);
  });

  it("says tiles are available after asking for a session only, and counts the tiles sent today", async () => {
    const res = await statusRoute.GET(statusReq());
    assert.equal(res.headers.get("cache-control"), "no-store");
    const body = (await res.json()) as { available: boolean; maxZoom: number; tilesToday: number };
    assert.deepEqual([body.available, body.maxZoom], [true, 22]);
    assert.equal(sessions().length, 1);
    assert.equal(tileCalls().length, 0, "no tile is fetched to check");
    await tiles.fetchTile(14, 3755, 6770, "light");
    await tiles.fetchTile(14, 3756, 6770, "light");
    assert.equal(((await (await statusRoute.GET(statusReq())).json()) as { tilesToday: number }).tilesToday, 2);
  });

  it("gives the viewport's copyright and max zoom, and checks the box", async () => {
    const res = await statusRoute.GET(statusReq({ viewport: "1", zoom: "13", north: "30.31", south: "30.22", east: "-97.69", west: "-97.8" }));
    const body = (await res.json()) as { copyright: string; maxZoom: number };
    assert.match(body.copyright, /^Map data ©\d{4} made-up sample \(not Google\)$/);
    assert.equal(body.maxZoom, 21);
    const vp = calls.find((c) => c.url.pathname === "/tile/v1/viewport")!;
    assert.deepEqual(["zoom", "north", "south", "east", "west"].map((k) => vp.url.searchParams.get(k)), ["13", "30.31", "30.22", "-97.69", "-97.8"]);
    const bads: Record<string, string>[] = [
      { zoom: "23", north: "1", south: "0", east: "1", west: "0" }, { zoom: "3", north: "90", south: "0", east: "1", west: "0" }, { zoom: "3", north: "1", south: "2", east: "1", west: "0" },
      { zoom: "3", north: "1", south: "0", east: "180", west: "0" }, { zoom: "3", north: "1", south: "0", east: "1" }, { zoom: "3", north: "1e1", south: "0", east: "1", west: "0" },
    ];
    for (const bad of bads) assert.equal((await statusRoute.GET(statusReq({ viewport: "1", ...bad }))).status, 400, JSON.stringify(bad));
    // Across the date line (west > east) is allowed.
    assert.equal((await statusRoute.GET(statusReq({ viewport: "1", zoom: "3", north: "10", south: "-10", east: "-170", west: "170" }))).status, 200);
  });

  it("never puts the key in an answer, a header or the console", async () => {
    const { result, logged } = await consoleOf(async () => {
      const out: string[] = [];
      out.push(await shown(await tileRoute.GET(tileReq({ z: "14", x: "3755", y: "6770" }))));
      out.push(await shown(await statusRoute.GET(statusReq())));
      out.push(await shown(await statusRoute.GET(statusReq({ viewport: "1", zoom: "13", north: "30.31", south: "30.22", east: "-97.69", west: "-97.8" }))));
      out.push(await shown(await tileRoute.GET(tileReq({ z: "3", x: "9", y: "0" }))));
      return out.join("\n");
    });
    assert.ok(calls.some((c) => c.url.searchParams.get("key") === SAMPLE_MAPS_KEY), "the key did go to Google");
    assert.ok(!result.includes(SAMPLE_MAPS_KEY) && !result.includes("SAMPLE-not-a-real-key"), "not in any answer");
    assert.ok(!logged.includes(SAMPLE_MAPS_KEY), "not in the console");
  });
});

describe("Google's refusals", () => {
  const calls: Call[] = [];
  const KEY = `${["AI", "za"].join("")}TESTnotARealKey${"0".repeat(21)}`; // Google's shape, put together here so that secret scanners don't stop at it
  before(() => {
    process.env.GOOGLE_MAPS_API_KEY = KEY;
  });
  after(() => {
    delete process.env.GOOGLE_MAPS_API_KEY;
    tiles.setTilesFetch(null);
    tiles.setTilesClock(null);
    tiles.resetTiles();
  });
  beforeEach(() => {
    tiles.resetTiles();
    calls.length = 0;
  });
  afterEach(() => tiles.setTilesClock(null));

  it("names each problem from Google's own error answer, with the key taken out", async () => {
    const cases: [Response, string, number][] = [
      [googleError(400, "INVALID_ARGUMENT", "API key not valid. Please pass a valid API key.", "API_KEY_INVALID"), "key_refused", 502],
      [googleError(403, "PERMISSION_DENIED", "Requests from referer <empty> are blocked.", "API_KEY_HTTP_REFERRER_BLOCKED"), "key_refused", 502],
      [googleError(403, "PERMISSION_DENIED", "Map Tiles API has not been used in project 123 before or it is disabled.", "SERVICE_DISABLED"), "not_enabled", 502],
      [googleError(403, "PERMISSION_DENIED", "This API method requires billing to be enabled.", "BILLING_DISABLED"), "billing", 502],
      [googleError(429, "RESOURCE_EXHAUSTED", "Quota exceeded for quota metric 'Tiles' per day.", "RATE_LIMIT_EXCEEDED"), "quota", 429],
      [googleError(500, "INTERNAL", `Internal error for https://tile.googleapis.com/v1/createSession?key=${KEY}`), "unavailable", 503],
    ];
    for (const [answer, problem, status] of cases) {
      tiles.resetTiles();
      tiles.setTilesFetch(scripted(calls, () => answer.clone()));
      const s = (await (await statusRoute.GET(statusReq())).json()) as { available: boolean; problem: string; reason: string; detail?: string };
      assert.deepEqual([s.available, s.problem], [false, problem]);
      assert.ok(s.reason.length > 20);
      assert.ok(!JSON.stringify(s).includes(KEY), "the key is taken out of Google's words");
      tiles.resetTiles();
      const res = await tileRoute.GET(tileReq({ z: "14", x: "3755", y: "6770" }));
      assert.equal(res.status, status, problem);
      assert.equal(res.headers.get("x-tile-problem"), problem);
      assert.ok(!(await shown(res)).includes(KEY));
    }
  });

  it("remembers a refused key for a minute, so a map of tiles doesn't send a refused request each", async () => {
    let now = Date.now();
    tiles.setTilesClock(() => now);
    tiles.setTilesFetch(scripted(calls, () => googleError(400, "INVALID_ARGUMENT", "API key not valid. Please pass a valid API key.", "API_KEY_INVALID")));
    for (let i = 0; i < 20; i += 1) assert.equal((await tileRoute.GET(tileReq({ z: "14", x: String(3740 + i), y: "6770" }))).status, 502);
    assert.equal(calls.length, 1);
    assert.equal((await tileRoute.GET(tileReq({ z: "14", x: "3755", y: "6770", theme: "dark" }))).status, 502);
    assert.equal(calls.length, 1, "the same for the other theme");
    now += 61_000;
    await tileRoute.GET(tileReq({ z: "14", x: "3755", y: "6770" }));
    assert.equal(calls.length, 2, "asked again after a minute");
  });

  it("pauses tiles for a minute when the quota is used up", async () => {
    let now = Date.now();
    tiles.setTilesClock(() => now);
    tiles.setTilesFetch(scripted(calls, (url) => (url.pathname === "/v1/createSession" ? okSession() : googleError(429, "RESOURCE_EXHAUSTED", "Quota exceeded."))));
    assert.equal((await tileRoute.GET(tileReq({ z: "14", x: "3755", y: "6770" }))).status, 429);
    assert.equal((await tileRoute.GET(tileReq({ z: "14", x: "3756", y: "6770" }))).status, 429);
    assert.equal(calls.filter((c) => c.url.pathname.startsWith("/v1/2dtiles/")).length, 1);
    now += 61_000;
    await tileRoute.GET(tileReq({ z: "14", x: "3756", y: "6770" }));
    assert.equal(calls.filter((c) => c.url.pathname.startsWith("/v1/2dtiles/")).length, 2);
  });

  it("makes a new session once when Google says the session is no good, then gives the tile", async () => {
    let refused = 0;
    tiles.setTilesFetch(scripted(calls, (url) => {
      if (url.pathname === "/v1/createSession") return okSession();
      if (refused++ === 0) return googleError(400, "INVALID_ARGUMENT", "Invalid session token.");
      return new Response(PNG, { headers: { "content-type": "image/png", "cache-control": "public, max-age=3600" } });
    }));
    const res = await tileRoute.GET(tileReq({ z: "14", x: "3755", y: "6770" }));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/png");
    assert.equal(res.headers.get("cache-control"), "public, max-age=3600");
    assert.equal(calls.filter((c) => c.url.pathname === "/v1/createSession").length, 2);
  });

  it("keeps nothing Google didn't allow: no Cache-Control from Google is no-store, and a non-picture is refused", async () => {
    tiles.setTilesFetch(scripted(calls, (url) => (url.pathname === "/v1/createSession" ? okSession() : new Response(PNG, { headers: { "content-type": "image/png" } }))));
    const res = await tileRoute.GET(tileReq({ z: "14", x: "3755", y: "6770" }));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    tiles.setTilesFetch(scripted(calls, (url) => (url.pathname === "/v1/createSession" ? okSession() : new Response("<html><script>alert(1)</script></html>", { headers: { "content-type": "image/png" } }))));
    const html = await tileRoute.GET(tileReq({ z: "14", x: "3755", y: "6770" }));
    assert.equal(html.status, 502);
    assert.equal(html.headers.get("x-tile-problem"), "bad_answer");
    tiles.setTilesFetch(scripted(calls, (url) => (url.pathname === "/v1/createSession" ? okSession() : new Response(null, { status: 404 }))));
    assert.equal((await tileRoute.GET(tileReq({ z: "22", x: "1", y: "1" }))).status, 404, "where Google has no tile");
    // Outside demo mode an SVG is refused: opened by itself at the app's address, it could run script.
    assert.notEqual(process.env.RANKNEST_SAMPLE, "1");
    tiles.setTilesFetch(scripted(calls, (url) => (url.pathname === "/v1/createSession" ? okSession() : new Response('<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"></svg>', { headers: { "content-type": "image/svg+xml" } }))));
    const svg = await tileRoute.GET(tileReq({ z: "14", x: "3755", y: "6770" }));
    assert.deepEqual([svg.status, svg.headers.get("x-tile-problem")], [502, "bad_answer"]);
  });
});

describe("small helpers", () => {
  it("reads a language tag, and the max zoom at the viewport's middle", () => {
    assert.deepEqual(tiles.languageOf("en-GB"), { language: "en-GB", region: "GB" });
    assert.deepEqual(tiles.languageOf("fr"), { language: "fr", region: "US" });
    for (const bad of [null, "", "english", "en_GB", "en-gb", "<script>"]) assert.deepEqual(tiles.languageOf(bad), { language: "en-US", region: "US" });
    const rects = [{ maxZoom: 19, north: 40, south: 0, east: 10, west: -10 }, { maxZoom: 21, north: 10, south: -10, east: 10, west: -10 }];
    assert.equal(tiles.maxZoomAt(rects, 0, 0), 21);
    assert.equal(tiles.maxZoomAt(rects, 30, 0), 19);
    assert.equal(tiles.maxZoomAt(rects, 60, 60), 19, "none holds it: the lowest");
    assert.equal(tiles.maxZoomAt([], 0, 0), 22);
    assert.equal(tiles.maxZoomAt([{ maxZoom: 18, north: 10, south: -10, east: -170, west: 170 }], 0, 179), 18, "across the date line");
  });
});
