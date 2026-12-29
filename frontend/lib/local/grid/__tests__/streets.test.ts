// The street layer: Overpass's `out geom` answer → roads by class, parks and water, simplified; cached in
// SEOFY_DATA_DIR/local-streets (never the app folder); an empty layer, not an error, when Overpass can't
// be reached. A made-up fetch: nothing reaches the network.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { CENTER } from "./fixtures";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-local-streets-"));
process.env.SEOFY_DATA_DIR = scratch;
after(() => rmSync(scratch, { recursive: true, force: true }));

const streets = await import("../../streets");

const line = (n: number, lat: number) => Array.from({ length: n }, (_, i) => ({ lat, lon: CENTER.lng - 0.02 + (i * 0.04) / (n - 1) }));
const ring = (lat: number, lng: number, r: number) => {
  const pts = Array.from({ length: 12 }, (_, i) => ({ lat: lat + r * Math.sin((i / 12) * 2 * Math.PI), lon: lng + r * Math.cos((i / 12) * 2 * Math.PI) }));
  return [...pts, pts[0]];
};

const overpass = {
  elements: [
    { type: "way", id: 1, tags: { highway: "primary", name: "Congress Avenue" }, geometry: line(50, CENTER.lat) },
    { type: "way", id: 2, tags: { highway: "residential" }, geometry: line(3, CENTER.lat + 0.01) },
    { type: "way", id: 3, tags: { highway: "footway" }, geometry: line(3, CENTER.lat + 0.02) },
    { type: "way", id: 4, tags: { leisure: "park", name: "Zilker" }, geometry: ring(CENTER.lat - 0.01, CENTER.lng, 0.004) },
    { type: "way", id: 5, tags: { natural: "water" }, geometry: ring(CENTER.lat - 0.02, CENTER.lng, 0.003) },
    { type: "way", id: 6, tags: { waterway: "river", name: "Colorado River" }, geometry: line(10, CENTER.lat - 0.015) },
    { type: "node", id: 7, lat: 1, lon: 2 },
    { type: "way", id: 8, tags: { highway: "primary" }, geometry: [{ lat: "x", lon: 1 }] },
  ],
};

describe("street layer", () => {
  it("asks for the box with a bbox and out geom, fewer road classes for a bigger box", () => {
    const { bbox, km } = streets.boxOf(CENTER.lat, CENTER.lng, 3.2);
    assert.equal(km, 3.5);
    assert.ok(bbox[0] < CENTER.lat && bbox[2] > CENTER.lat && bbox[1] < CENTER.lng && bbox[3] > CENTER.lng);
    const small = streets.overpassQuery(bbox, 2), big = streets.overpassQuery(bbox, 20);
    assert.match(small, /out geom;/);
    assert.match(small, new RegExp(`\\(${bbox.join(",").replace(/\./g, "\\.")}\\)`));
    assert.match(small, /residential/);
    assert.doesNotMatch(big, /residential/);
    assert.match(big, /motorway/);
    assert.equal(streets.OVERPASS_URL, "https://overpass-api.de/api/interpreter");
  });

  it("keeps roads by class with names, parks and water as shapes, rivers as lines; drops the rest", () => {
    const { bbox, km } = streets.boxOf(CENTER.lat, CENTER.lng, 3);
    const layer = streets.layerOf(overpass, bbox, km);
    assert.equal(layer.source, "osm");
    assert.equal(layer.attribution, "© OpenStreetMap contributors");
    assert.deepEqual(layer.roads.map((r) => r.c), [3, 1], "small roads first, big ones drawn last");
    const congress = layer.roads.find((r) => r.n === "Congress Avenue")!;
    assert.equal(congress.p.length, 4, "a straight road keeps only its two ends");
    assert.equal(layer.parks.length, 1);
    assert.ok(layer.parks[0].p.length >= 6);
    assert.equal(layer.water.filter((w) => w.line).length, 1);
    assert.equal(layer.water.filter((w) => !w.line).length, 1);
    assert.deepEqual(streets.layerOf({ nope: 1 }, bbox, km).roads, []);
  });

  it("caches under SEOFY_DATA_DIR/local-streets and asks Overpass once", async () => {
    let calls = 0;
    streets.setStreetsFetch((async (url: string, init: RequestInit) => {
      calls++;
      assert.equal(url, streets.OVERPASS_URL);
      assert.equal(init.method, "POST");
      assert.match(String(init.body), /^data=/);
      return new Response(JSON.stringify(overpass), { status: 200 });
    }) as never);
    const [a, b] = await Promise.all([streets.streetsAround(CENTER.lat, CENTER.lng, 3), streets.streetsAround(CENTER.lat, CENTER.lng, 3)]);
    assert.equal(calls, 1, "two identical asks share one request");
    assert.equal(a.roads.length, 2);
    assert.deepEqual(a, b);
    const dir = path.join(scratch, "local-streets");
    assert.ok(existsSync(dir));
    assert.equal(readdirSync(dir).filter((f) => f.endsWith(".json")).length, 1);
    await streets.streetsAround(CENTER.lat + 0.0005, CENTER.lng, 3);
    assert.equal(calls, 1, "a nearby ask is served from the cache");
  });

  it("an unreachable Overpass gives an empty layer that says why, and isn't cached", async () => {
    let calls = 0;
    streets.setStreetsFetch((async () => {
      calls++;
      throw new Error("getaddrinfo ENOTFOUND overpass-api.de");
    }) as never);
    const layer = await streets.streetsAround(51.5072, -0.1276, 2);
    assert.equal(layer.source, "none");
    assert.deepEqual([layer.roads, layer.parks, layer.water], [[], [], []]);
    assert.match(layer.note!, /couldn't be loaded/);
    await streets.streetsAround(51.5072, -0.1276, 2);
    assert.equal(calls, 2, "a failure is asked again next time");
    streets.setStreetsFetch(async () => new Response("busy", { status: 429 }));
    assert.match((await streets.streetsAround(51.5072, -0.1276, 2)).note!, /429/);
    streets.setStreetsFetch(null);
  });

  const ok = async () => new Response(JSON.stringify(overpass), { status: 200 });
  const boxes = (dir: string) => readdirSync(dir).filter((n) => /^[0-9a-f]{20}\.json$/.test(n));

  it("deletes an expired box when it's read, even when a fresh one can't be had", async () => {
    const dir = path.join(scratch, "local-streets");
    streets.setStreetsFetch(ok as never);
    const before = new Set(boxes(dir));
    await streets.streetsAround(40.7128, -74.006, 3);
    const [file] = boxes(dir).filter((n) => !before.has(n));
    assert.ok(file, "the box was cached");
    const old = Date.now() / 1000 - (streets.STREETS_CACHE_DAYS + 1) * 86_400;
    utimesSync(path.join(dir, file), old, old);
    let calls = 0;
    streets.setStreetsFetch((async () => {
      calls++;
      throw new Error("offline");
    }) as never);
    const layer = await streets.streetsAround(40.7128, -74.006, 3);
    assert.equal(calls, 1, "an expired box is asked for again");
    assert.equal(layer.source, "none");
    assert.equal(existsSync(path.join(dir, file)), false, "and the expired file is gone");
    streets.setStreetsFetch(null);
  });

  it("keeps at most STREETS_CACHE_FILES boxes, oldest removed first, and leaves other files alone", async () => {
    const dir = path.join(scratch, "local-streets");
    mkdirSync(dir, { recursive: true });
    const base = Date.now() / 1000 - 10 * 86_400;
    const names = Array.from({ length: streets.STREETS_CACHE_FILES + 5 }, (_, i) => `${i.toString(16).padStart(20, "0")}.json`);
    names.forEach((n, i) => {
      writeFileSync(path.join(dir, n), "{}");
      utimesSync(path.join(dir, n), base + i, base + i);
    });
    writeFileSync(path.join(dir, "notes.txt"), "not a box");
    const before = new Set(boxes(dir));
    streets.setStreetsFetch(ok as never);
    await streets.streetsAround(-37.8136, 144.9631, 3);
    streets.setStreetsFetch(null);
    const left = boxes(dir);
    assert.equal(left.length, streets.STREETS_CACHE_FILES);
    assert.ok(!left.includes(names[0]), "the oldest went first");
    assert.ok(left.includes(names[names.length - 1]), "newer ones stay");
    assert.ok(left.some((n) => !before.has(n)), "the box just fetched stays");
    assert.ok(existsSync(path.join(dir, "notes.txt")), "only cached boxes are removed");
  });
});
