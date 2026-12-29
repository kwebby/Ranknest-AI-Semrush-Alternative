// The made-up Overpass API (sample/hosts/osm.ts), asked directly through its handle(). The same place always gives the
// same ways, and neighbouring boxes line up.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import "../../ai/__tests__/setup";
import { handle, services } from "../../osm";
import type { SampleRequest } from "../../../types";

type Way = { type: string; id: number; bounds: { minlat: number; minlon: number; maxlat: number; maxlon: number }; nodes: number[]; geometry: { lat: number; lon: number }[]; tags: Record<string, string> };
type Reply = { version: number; generator: string; osm3s: { copyright: string }; elements: Way[]; remark?: string };

function request(body: string, method = "POST", contentType = "application/x-www-form-urlencoded"): SampleRequest {
  const url = new URL(method === "GET" ? `https://overpass-api.de/api/interpreter?${body}` : "https://overpass-api.de/api/interpreter");
  return { url, method, headers: new Headers({ "content-type": contentType }), text: async () => (method === "GET" ? "" : body), bytes: async () => new TextEncoder().encode(body), json: async <T,>() => ({}) as T, form: async () => null };
}
/** A box `km` wide, centred on a point, as (south,west,north,east). */
const box = (lat: number, lng: number, km: number): number[] => { const dLat = km / 2 / 110.574, dLng = km / 2 / (111.32 * Math.cos((lat * Math.PI) / 180)); return [lat - dLat, lng - dLng, lat + dLat, lng + dLng].map((n) => Math.round(n * 1e5) / 1e5); };
const query = (b: number[]) => [
  "[out:json][timeout:25];", "(",
  `  way["highway"~"^(primary|secondary|tertiary|residential)$"](${b.join(",")});`,
  `  way["leisure"~"^(park|garden)$"](${b.join(",")});`, `  way["natural"~"^(water|wood)$"](${b.join(",")});`, `  way["waterway"~"^(river|canal|stream)$"](${b.join(",")});`,
  ");", "out geom;",
].join("\n");
async function ask(q: string, method = "POST"): Promise<Reply> {
  const res = await handle(request(new URLSearchParams({ data: q }).toString(), method));
  assert.ok(res && res.status === 200, `status ${res?.status}`);
  return (await res!.json()) as Reply;
}
const points = (r: Reply) => r.elements.reduce((n, e) => n + e.geometry.length, 0);

describe("the made-up Overpass", () => {
  it("answers overpass-api.de's interpreter in Overpass's JSON", async () => {
    assert.ok(services[0].match("overpass-api.de", new URL("https://overpass-api.de/api/interpreter")));
    const r = await ask(query(box(30.2672, -97.7431, 10)));
    assert.deepEqual([r.version, typeof r.generator, /openstreetmap\.org/.test(r.osm3s.copyright)], [0.6, "string", true]);
    const kinds = new Set(r.elements.map((e) => e.tags.highway ?? e.tags.leisure ?? e.tags.natural ?? e.tags.waterway));
    for (const k of ["primary", "secondary", "tertiary", "park", "river"]) assert.ok(kinds.has(k), k);
    for (const e of r.elements) {
      assert.equal(e.type, "way");
      assert.ok(Number.isSafeInteger(e.id) && e.id > 0 && e.geometry.length >= 2 && e.nodes.length === e.geometry.length);
      assert.ok(e.geometry.every((p) => p.lat >= e.bounds.minlat && p.lat <= e.bounds.maxlat && p.lon >= e.bounds.minlon && p.lon <= e.bounds.maxlon));
      if (e.tags.highway) assert.ok(e.tags.name, "roads have names");
    }
    assert.ok(r.elements.filter((e) => e.tags.leisure === "park").every((e) => e.geometry[0].lat === e.geometry[e.geometry.length - 1].lat && e.geometry[0].lon === e.geometry[e.geometry.length - 1].lon), "parks are closed rings");
    assert.equal(new Set(r.elements.map((e) => e.id)).size, r.elements.length);
  });

  it("keeps a 10 km box to a few thousand points, and gives a small box its residential streets", async () => {
    for (const [lat, lng] of [[30.2672, -97.7431], [51.5074, -0.1278], [-33.8688, 151.2093], [43.6532, -79.3832]]) {
      const r = await ask(query(box(lat, lng, 10)));
      assert.ok(points(r) > 800 && points(r) < 5000, `${lat},${lng}: ${points(r)}`);
    }
    const small = await ask(query(box(30.3075, -97.7335, 3)));
    assert.ok(small.elements.filter((e) => e.tags.highway === "residential").length > 40);
    const country = await ask(query(box(31.5, -99.5, 10)));
    assert.ok(country.elements.every((e) => e.tags.highway !== "residential" && e.tags.highway !== "tertiary"), "the countryside has main roads only");
  });

  it("gives the same place the same ways every time, by GET or POST", async () => {
    const q = query(box(51.5074, -0.1278, 6));
    assert.deepEqual(await ask(q), await ask(q));
    assert.deepEqual((await ask(q, "GET")).elements, (await ask(q)).elements);
  });

  it("lines up across neighbouring boxes", async () => {
    const [s, w, n, e] = box(30.2672, -97.7431, 6), west = await ask(query([s, w, n, e])), east = await ask(query([s, e, n, e + (e - w)]));
    const byId = new Map(east.elements.map((x) => [x.id, x]));
    const both = west.elements.filter((x) => byId.has(x.id));
    assert.ok(both.length >= 5, `ways in both boxes: ${both.length}`);
    for (const x of both) assert.deepEqual(byId.get(x.id), x, "a way is the same in both");
    // A road that crosses the shared edge is in both answers, whole.
    assert.ok(both.some((x) => x.tags.highway && x.geometry.some((p) => p.lon < e) && x.geometry.some((p) => p.lon > e)), "roads cross the edge");
    // And the same street, asked for in a box around it, keeps its shape.
    const one = both.find((x) => x.tags.highway)!, mid = one.geometry[Math.floor(one.geometry.length / 2)];
    assert.deepEqual((await ask(query(box(mid.lat, mid.lon, 1)))).elements.find((x) => x.id === one.id), one);
  });

  it("follows the query's tag filters and output, and refuses what Overpass refuses", async () => {
    const b = box(30.2672, -97.7431, 4).join(",");
    const roads = await ask(`[out:json];way["highway"="primary"](${b});out geom;`);
    assert.ok(roads.elements.length > 0 && roads.elements.every((x) => x.tags.highway === "primary"));
    const global = await ask(`[out:json][bbox:${b}];way["leisure"="park"];out geom;`);
    assert.ok(global.elements.length > 0 && global.elements.every((x) => x.tags.leisure === "park"));
    const caseless = await ask(`[out:json];way["highway"~"PRIMARY",i](${b});out geom;`);
    assert.equal(caseless.elements.length, roads.elements.length);
    const ids = await ask(`[out:json];way["highway"="primary"](${b});out ids;`);
    assert.ok(ids.elements.every((x) => !x.geometry && !x.tags && x.nodes.length));
    const xml = await handle(request(new URLSearchParams({ data: `way["highway"="primary"](${b});out geom;` }).toString()));
    assert.ok(xml && /^<\?xml/.test(await xml.text()) && /osm3s\+xml/.test(xml.headers.get("content-type") ?? ""), "XML without [out:json]");
    for (const bad of ["", `[out:json];way["highway"](30.3,-97.7,30.2);out geom;`, `[out:json];way["highway"];out geom;`]) {
      const res = await handle(request(new URLSearchParams({ data: bad }).toString()));
      assert.equal(res?.status, 400, bad);
    }
    const huge = await ask(`[out:json];way["highway"](20,-110,40,-80);out geom;`);
    assert.ok(huge.remark && huge.elements.length === 0, "a huge box times out, as Overpass does");
    assert.equal(await handle({ ...request(""), url: new URL("https://overpass-api.de/api/status") }), undefined);
  });
});
