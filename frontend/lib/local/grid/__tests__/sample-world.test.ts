// The map grid's readers against the made-up local DataForSEO (sample/hosts/dataforseo/local.ts):
// the payloads it sends are accepted, and what comes back parses into ranks that look like a real grid
// (strong near the business, weaker far out, competitors owning their own corners). In-process, no
// network: the made-up handler is called directly with a scratch data folder.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-local-world-"));
process.env.SEOFY_DATA_DIR = scratch;
after(() => rmSync(scratch, { recursive: true, force: true }));

const world = await import("../../../../sample/hosts/dataforseo/local");
const { gridPoints, mapsPayload } = await import("../geometry");
const { parseMaps, parseListings, parseBusinessInfo, categoryIdOf } = await import("../parse");
const { metricsFor, competitorStats } = await import("../metrics");

const osm = await import("../../../../sample/hosts/osm");
const streets = await import("../../streets");

const MAPS = ["serp", "google", "maps", "live", "advanced"];

describe("against the made-up local world", () => {
  it("finds Bright Smile Dental, scans a 7 × 7 grid around it, and the ranks look like a real grid", () => {
    const found = world.local(MAPS, { keyword: "Bright Smile Dental Austin", location_name: "United States", language_code: "en", device: "desktop", depth: 20 }, "live");
    assert.equal(found?.code, 20000, found?.message);
    const you = parseMaps(found!.result).places.find((p) => p.name === "Bright Smile Dental");
    assert.ok(you && you.lat !== null && you.lng !== null, "Bright Smile Dental is in Austin with a location");
    assert.equal(you.category, "Dentist");

    const points = gridPoints({ lat: you.lat!, lng: you.lng! }, 7, 5, "square").map((p) => {
      const task = world.local(MAPS, mapsPayload({ keyword: "dentist", lat: p.lat, lng: p.lng, languageCode: "en", tag: `t:${p.key}` }), "live");
      assert.equal(task?.code, 20000, `${p.key}: ${task?.message}`);
      const { cids, places } = parseMaps(task!.result);
      assert.ok(cids.length >= 10, `${p.key} lists places`);
      return { ...p, cids, places };
    });
    const m = metricsFor(points, you.cid);
    const centre = points.find((p) => p.ring === 0)!;
    const centreRank = centre.cids.indexOf(you.cid) + 1;
    assert.ok(centreRank >= 1 && centreRank <= 5, `near the top at its own door (was ${centreRank})`);
    const near = metricsFor(points.filter((p) => p.ring <= 1), you.cid), far = metricsFor(points.filter((p) => p.ring === 3), you.cid);
    assert.ok((near.atrp ?? 21) < (far.atrp ?? 21), `stronger near than far (${near.atrp} vs ${far.atrp})`);
    assert.ok(m.points === 49 && m.found > 0);
    const places = Object.fromEntries(points.flatMap((p) => p.places.map((x) => [x.cid, x])));
    const stats = competitorStats({ points: points as never, places });
    assert.ok(stats.filter((s) => s.solv && s.solv > 0).length >= 3, "several businesses own some of the grid");
  });

  it("answers the queued Maps payload the runner sends", () => {
    const p = mapsPayload({ keyword: "emergency dentist", lat: 30.2672, lng: -97.7431, languageCode: "en", tag: "rnlg:run:r1c1" });
    assert.equal(world.localProblem("serp/google/maps", p), null);
    assert.ok(world.localPrice("serp/google/maps", p) > 0);
  });

  it("Business Listings search by category id within a radius", () => {
    const task = world.local(["business_data", "business_listings", "search", "live"], { categories: [categoryIdOf("Dentist")], location_coordinate: "30.2672,-97.7431,5", limit: 50, order_by: ["rating.votes_count,desc"] }, "live");
    assert.equal(task?.code, 20000, task?.message);
    const { total, places } = parseListings(task!.result);
    assert.ok(places.length > 0 && places.length <= 50);
    assert.ok(total !== null && total >= places.length);
    assert.ok(places.every((p) => p.cid && p.lat !== null));
  });

  it("My Business Info by cid gives the card's details", () => {
    const found = world.local(MAPS, { keyword: "dentist", location_coordinate: "30.2672,-97.7431,14z", language_code: "en", depth: 20 }, "live");
    const other = parseMaps(found!.result).places.find((p) => p.name !== "Bright Smile Dental")!;
    const task = world.local(["business_data", "google", "my_business_info", "live"], { keyword: `cid:${other.cid}`, location_name: "United States", language_code: "en" }, "live");
    assert.equal(task?.code, 20000, task?.message);
    const d = parseBusinessInfo(task!.result);
    assert.ok(d, "a profile");
    assert.equal(d!.place.cid, other.cid);
    assert.ok(d!.ratingDistribution && Object.values(d!.ratingDistribution).some((n) => n > 0), "reviews per star");
    assert.ok(d!.hours !== null, "opening hours");
  });

  it("draws the made-up Overpass streets: our query is understood, roads by class, and it's the same twice", async () => {
    // Sydney: streets.test.ts caches Austin, and test files share one process.
    const { bbox, km } = streets.boxOf(-33.8688, 151.2093, 3);
    const answer = osm.answer(streets.overpassQuery(bbox, km));
    assert.ok(!("error" in answer), "error" in answer ? answer.error : "");
    const layer = streets.layerOf(answer, bbox, km);
    assert.ok(layer.roads.length > 20, `streets in Sydney (${layer.roads.length})`);
    assert.ok(new Set(layer.roads.map((r) => r.c)).size >= 2, "more than one road class");
    assert.ok(layer.roads.every((r) => r.p.length >= 4 && r.p.length % 2 === 0));
    const big = streets.boxOf(-33.8688, 151.2093, 20);
    const wide = osm.answer(streets.overpassQuery(big.bbox, big.km));
    assert.ok(!("error" in wide));
    const wideLayer = streets.layerOf(wide, big.bbox, big.km);
    assert.ok(wideLayer.roads.every((r) => r.c <= 1), "a 20 km box asks only for big roads");
    // the request the app sends (a form field `data`), answered by the made-up host
    const body = new URLSearchParams({ data: streets.overpassQuery(bbox, km) }).toString();
    const res = await osm.handle({ method: "POST", url: new URL(streets.OVERPASS_URL), headers: new Headers({ "Content-Type": "application/x-www-form-urlencoded" }), text: async () => body, form: async () => null, bytes: async () => new Uint8Array(), json: async () => ({}) } as never);
    assert.equal(res?.status, 200);
    const a = streets.layerOf(await res!.json(), bbox, km);
    assert.equal(a.source, "osm");
    assert.deepEqual(a.roads, layer.roads, "the same place gives the same streets");
  });
});

