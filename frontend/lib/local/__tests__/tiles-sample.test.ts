// The made-up Map Tiles API (sample/hosts/google-tiles.ts), asked directly through its
// handle(). Checks: the documented requests and Google's error shapes; the same tile every time;
// neighbouring tiles meet exactly; the roads sit where the made-up Overpass (the app's street layer) has them;
// Google's light and dark looks. No network: everything is worked out here.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-local-tiles-sample-"));
process.env.SEOFY_DATA_DIR = scratch;
after(() => rmSync(scratch, { recursive: true, force: true }));

const host = await import("@/sample/hosts/google-tiles");
const { answer } = await import("@/sample/hosts/osm");
const { sessionBody } = await import("../tiles");
const { SAMPLE_MAPS_KEY, handle, renderTile, services, themeOfStyles, tileBounds } = host;

const ask = async (pathAndQuery: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}) => {
  const url = new URL(`https://tile.googleapis.com${pathAndQuery}`), body = init.body ?? "";
  return handle({ url, method: init.method ?? "GET", headers: new Headers(init.headers), text: async () => body, bytes: async () => new TextEncoder().encode(body), json: async <T,>() => JSON.parse(body || "{}") as T, form: async () => null });
};
async function session(theme: "light" | "dark" = "light"): Promise<string> {
  const res = await ask(`/v1/createSession?key=${SAMPLE_MAPS_KEY}`, { method: "POST", body: JSON.stringify(sessionBody(theme, { language: "en-US", region: "US" })) });
  assert.equal(res?.status, 200);
  return ((await res!.json()) as { session: string }).session;
}
const tileOf = (lat: number, lng: number, z: number): [number, number] => {
  const n = 2 ** z, r = (lat * Math.PI) / 180;
  return [Math.floor(((lng + 180) / 360) * n), Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)];
};
const AUSTIN = { lat: 30.2672, lng: -97.7431 }, LONDON = { lat: 51.5072, lng: -0.1276 };

/** The stroked paths of a tile: their colour and width, and each straight piece. */
type Seg = [number, number, number, number];
function strokes(svg: string): Map<string, Seg[]> {
  const out = new Map<string, Seg[]>();
  for (const m of svg.matchAll(/<path d="([^"]+)" fill="none" stroke="(#[0-9a-f]{6})" stroke-width="([\d.]+)"/g)) {
    const segs = out.get(`${m[2]}|${m[3]}`) ?? [];
    let last: [number, number] | null = null;
    for (const t of m[1].matchAll(/([ML])(-?[\d.]+) (-?[\d.]+)/g)) {
      const p: [number, number] = [Number(t[2]), Number(t[3])];
      if (t[1] === "L" && last) segs.push([last[0], last[1], p[0], p[1]]);
      last = p;
    }
    out.set(`${m[2]}|${m[3]}`, segs);
  }
  return out;
}
/** Where the pieces cross the line x = at (or y = at), along the other axis, sorted. */
function crossings(segs: Seg[], axis: "x" | "y", at: number): number[] {
  const out: number[] = [];
  for (const [x1, y1, x2, y2] of segs) {
    const [a1, b1, a2, b2] = axis === "x" ? [x1, y1, x2, y2] : [y1, x1, y2, x2];
    if ((a1 < at && a2 >= at) || (a2 < at && a1 >= at)) out.push(b1 + ((at - a1) / (a2 - a1)) * (b2 - b1));
  }
  return out.sort((p, q) => p - q);
}
const near = (a: number[], b: number[], tolerance: number) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= tolerance);

describe("the made-up Map Tiles API", () => {
  it("answers tile.googleapis.com only, and nothing it doesn't know", async () => {
    assert.ok(services[0].match("tile.googleapis.com", new URL("https://tile.googleapis.com/v1/createSession")));
    assert.ok(!services[0].match("maps.googleapis.com", new URL("https://maps.googleapis.com/")));
    assert.equal(await ask(`/v1/3dtiles/root.json?key=${SAMPLE_MAPS_KEY}`), undefined);
  });

  it("makes a session as documented, and refuses a bad body", async () => {
    const res = await ask(`/v1/createSession?key=${SAMPLE_MAPS_KEY}`, { method: "POST", body: JSON.stringify({ mapType: "roadmap", language: "en-US", region: "US" }) });
    const body = (await res!.json()) as { session: string; expiry: string; tileWidth: number; tileHeight: number; imageFormat: string };
    assert.equal(typeof body.session, "string");
    assert.ok(Number(body.expiry) * 1000 > Date.now() + 13 * 86_400_000, "about two weeks");
    assert.deepEqual([body.tileWidth, body.tileHeight, body.imageFormat], [256, 256, "png"]);
    for (const bad of [{ language: "en-US", region: "US" }, { mapType: "satellite", language: "en-US", region: "US" }, { mapType: "roadmap", region: "US" }, { mapType: "roadmap", language: "en-US" }, { mapType: "roadmap", language: "en-US", region: "US", styles: "dark" }]) {
      const r = await ask(`/v1/createSession?key=${SAMPLE_MAPS_KEY}`, { method: "POST", body: JSON.stringify(bad) });
      assert.equal(r!.status, 400, JSON.stringify(bad));
      assert.equal(((await r!.json()) as { error: { status: string } }).error.status, "INVALID_ARGUMENT");
    }
    assert.equal((await ask(`/v1/createSession?key=${SAMPLE_MAPS_KEY}`, { method: "POST", body: "{" }))!.status, 400);
  });

  it("answers only the made-up key, in Google's error shape", async () => {
    const wrong = await ask("/v1/createSession?key=another-key", { method: "POST", body: JSON.stringify({ mapType: "roadmap", language: "en-US", region: "US" }) });
    assert.equal(wrong!.status, 400);
    const err = ((await wrong!.json()) as { error: { message: string; details: { reason: string }[] } }).error;
    assert.equal(err.details[0].reason, "API_KEY_INVALID");
    assert.match(err.message, /API key not valid/);
    assert.equal((await ask("/v1/2dtiles/1/0/0?session=x"))!.status, 403, "no key at all");
    const s = await session();
    assert.equal((await ask(`/v1/2dtiles/1/0/0?session=${s}&key=nope`))!.status, 400);
    assert.equal((await ask(`/tile/v1/viewport?session=${s}&key=nope&zoom=1&north=1&south=0&east=1&west=0`))!.status, 400);
  });

  it("needs a good session for tiles and the viewport, and says when one has ended", async () => {
    const old = `sample-${Buffer.from(JSON.stringify(["light", "en-US", "US", 1000])).toString("base64url")}`;
    for (const [q, words] of [["", /session token is required/i], ["&session=nonsense", /Invalid session/], [`&session=${old}`, /session token has expired/]] as const) {
      const r = await ask(`/v1/2dtiles/1/0/0?key=${SAMPLE_MAPS_KEY}${q}`);
      assert.equal(r!.status, 400);
      assert.match(((await r!.json()) as { error: { message: string } }).error.message, words);
    }
    const s = await session();
    for (const t of ["/v1/2dtiles/1/2/0", "/v1/2dtiles/1/0/2", "/v1/2dtiles/23/0/0"]) assert.equal((await ask(`${t}?session=${s}&key=${SAMPLE_MAPS_KEY}`))!.status, 400, t);
    assert.equal((await ask(`/v1/2dtiles/1/0/0?session=${s}&key=${SAMPLE_MAPS_KEY}&orientation=45`))!.status, 400);
  });

  it("gives a viewport's copyright, saying it's made up, and needs every parameter", async () => {
    const s = await session();
    const r = await ask(`/tile/v1/viewport?session=${s}&key=${SAMPLE_MAPS_KEY}&zoom=14&north=30.3&south=30.2&east=-97.7&west=-97.8`);
    const body = (await r!.json()) as { copyright: string; maxZoomRects: { maxZoom: number; north: number }[] };
    assert.match(body.copyright, /made-up sample \(not Google\)/);
    assert.deepEqual([body.maxZoomRects[0].maxZoom, body.maxZoomRects[0].north], [21, 30.3]);
    assert.equal((await ask(`/tile/v1/viewport?session=${s}&key=${SAMPLE_MAPS_KEY}&zoom=14&north=30.3&south=30.2&east=-97.7`))!.status, 400);
    assert.equal((await ask(`/tile/v1/viewport?session=${s}&key=${SAMPLE_MAPS_KEY}&zoom=14&north=95&south=30.2&east=-97.7&west=-97.8`))!.status, 400);
  });

  it("sends an SVG picture with Cache-Control and an ETag, and 304 for a copy that's still good", async () => {
    const s = await session(), [x, y] = tileOf(AUSTIN.lat, AUSTIN.lng, 15);
    const r = await ask(`/v1/2dtiles/15/${x}/${y}?session=${s}&key=${SAMPLE_MAPS_KEY}`);
    assert.equal(r!.status, 200);
    assert.equal(r!.headers.get("content-type"), "image/svg+xml");
    assert.equal(r!.headers.get("cache-control"), "private, max-age=86400");
    const etag = r!.headers.get("etag")!;
    assert.match(etag, /^"rn-sample-/);
    const svg = await r!.text();
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="256" height="256" viewBox="0 0 256 256">/);
    assert.doesNotMatch(svg, /<script|href=|url\(|on\w+=/i, "nothing that runs or loads");
    const again = await ask(`/v1/2dtiles/15/${x}/${y}?session=${s}&key=${SAMPLE_MAPS_KEY}`, { headers: { "if-none-match": etag } });
    assert.equal(again!.status, 304);
  });
});

describe("the made-up tiles' pictures", () => {
  it("are the same every time", async () => {
    const [x, y] = tileOf(AUSTIN.lat, AUSTIN.lng, 14);
    assert.equal(renderTile(14, x, y, "light"), renderTile(14, x, y, "light"));
    const s = await session();
    const a = await (await ask(`/v1/2dtiles/14/${x}/${y}?session=${s}&key=${SAMPLE_MAPS_KEY}`))!.text();
    const b = await (await ask(`/v1/2dtiles/14/${x}/${y}?session=${await session()}&key=${SAMPLE_MAPS_KEY}`))!.text();
    assert.equal(a, b);
    assert.notEqual(renderTile(14, x, y, "light"), renderTile(14, x + 1, y, "light"));
  });

  it("meet their neighbours exactly: every road and river crossing an edge goes on in the next tile", () => {
    let checked = 0;
    for (const [place, z] of [[AUSTIN, 11], [AUSTIN, 12], [AUSTIN, 13], [AUSTIN, 15], [AUSTIN, 17], [LONDON, 14]] as const) {
      const [x, y] = tileOf(place.lat, place.lng, z);
      const here = strokes(renderTile(z, x, y, "light")), east = strokes(renderTile(z, x + 1, y, "light")), south = strokes(renderTile(z, x, y + 1, "light"));
      for (const style of new Set([...here.keys(), ...east.keys(), ...south.keys()])) {
        const segs = here.get(style) ?? [];
        const e = crossings(segs, "x", 256), e2 = crossings(east.get(style) ?? [], "x", 0);
        assert.ok(near(e, e2, 0.25), `z${z} ${style} east edge: ${e.map((n) => n.toFixed(1))} vs ${e2.map((n) => n.toFixed(1))}`);
        const s = crossings(segs, "y", 256), s2 = crossings(south.get(style) ?? [], "y", 0);
        assert.ok(near(s, s2, 0.25), `z${z} ${style} south edge: ${s.map((n) => n.toFixed(1))} vs ${s2.map((n) => n.toFixed(1))}`);
        checked += e.length + s.length;
      }
    }
    assert.ok(checked > 100, `${checked} crossings checked`);
  });

  it("put the roads where the made-up Overpass has them, so they line up with the street layer", () => {
    const z = 16, [x, y] = tileOf(AUSTIN.lat, AUSTIN.lng, z), b = tileBounds(z, x, y), px = 256 / b.m;
    const lat = (my: number) => (2 * Math.atan(Math.exp(my / 6378137)) - Math.PI / 2) * (180 / Math.PI), lng = (mx: number) => (mx / 6378137) * (180 / Math.PI);
    const got = answer(`[out:json];way["highway"](${lat(b.y0).toFixed(7)},${lng(b.x0).toFixed(7)},${lat(b.y1).toFixed(7)},${lng(b.x1).toFixed(7)});out geom;`);
    assert.ok(!("error" in got));
    const all = [...strokes(renderTile(z, x, y, "light")).values()].flat();
    let points = 0;
    for (const way of (got as unknown as { elements: { geometry: { lat: number; lon: number }[] }[] }).elements) {
      for (const p of way.geometry) {
        const X = (6378137 * p.lon * Math.PI) / 180, Y = 6378137 * Math.log(Math.tan(Math.PI / 4 + (p.lat * Math.PI) / 360));
        const sx = (X - b.x0) * px, sy = (b.y1 - Y) * px;
        if (sx < 4 || sx > 252 || sy < 4 || sy > 252) continue;
        const d = Math.min(...all.map(([x1, y1, x2, y2]) => {
          const dx = x2 - x1, dy = y2 - y1, t = Math.max(0, Math.min(1, ((sx - x1) * dx + (sy - y1) * dy) / (dx * dx + dy * dy || 1)));
          return Math.hypot(x1 + t * dx - sx, y1 + t * dy - sy);
        }));
        assert.ok(d <= 0.6, `a road point at (${sx.toFixed(1)}, ${sy.toFixed(1)}) is ${d.toFixed(2)} px from the drawn road`);
        points += 1;
      }
    }
    assert.ok(points > 5, `${points} road points checked`);
  });

  it("look like Google's roadmap: pale land, white streets with grey edges, yellow main roads, blue water, names", () => {
    const [x, y] = tileOf(AUSTIN.lat, AUSTIN.lng, 15);
    const light = renderTile(15, x, y, "light");
    assert.match(light, /fill="#(f5f3ef|eeebe6)"/, "land");
    assert.match(light, /stroke="#ffffff"/, "white streets");
    assert.match(light, /stroke="#d[0-9a-f]{5}"/, "light grey edges");
    const [x13, y13] = tileOf(AUSTIN.lat, AUSTIN.lng, 13);
    const wide = [0, 1, 2].map((i) => renderTile(13, x13 + i - 1, y13, "light")).join("");
    assert.match(wide, /stroke="#fde293"/, "yellow main roads");
    assert.match(wide, /fill="#aadaff"|stroke="#aadaff"/, "light blue water");
    assert.match(wide, /fill="#c5e8bf"/, "soft green parks");
    assert.match(wide, /<text [^>]*fill="#5f6368"[^>]*>[A-Z][a-z]+ (Road|Boulevard|Street|Avenue)</, "small grey street names");
    const [x16, y16] = tileOf(LONDON.lat, LONDON.lng, 16);
    assert.match([0, 1].map((i) => renderTile(16, x16 + i, y16, "light")).join(""), /<text [^>]*>[A-Z][a-z]+ (Road|Street|Lane|Avenue|Close|Gardens|Crescent|Mews|Way|Grove)</, "British names in London");
    const dark = renderTile(15, x, y, "dark");
    assert.match(dark, /fill="#(202124|26272a)"/, "dark land");
    assert.doesNotMatch(dark, /#ffffff/, "no white in the dark map");
    assert.equal(themeOfStyles(sessionBody("dark", { language: "en-US", region: "US" }).styles), "dark");
    assert.equal(themeOfStyles(sessionBody("light", { language: "en-US", region: "US" }).styles), "light");
    assert.equal(themeOfStyles([{ stylers: [{ invert_lightness: true }] }]), "dark");
  });

  it("draw every zoom from 0 to 22 quickly, and stay small", () => {
    for (let z = 0; z <= 22; z += 1) {
      const [x, y] = tileOf(AUSTIN.lat, AUSTIN.lng, z);
      const t = Date.now(), svg = renderTile(z, x, y, "light");
      assert.ok(Date.now() - t < 2000, `z${z} took ${Date.now() - t} ms`);
      assert.ok(svg.length < 120_000, `z${z} is ${svg.length} bytes`);
      assert.match(svg, /<\/svg>$/);
    }
    assert.match(renderTile(1, 0, 0, "light", 90), /rotate\(-90 128 128\)/, "orientation turns the picture");
  });
});
