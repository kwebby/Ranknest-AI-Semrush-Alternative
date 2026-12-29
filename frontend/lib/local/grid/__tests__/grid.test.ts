// Grid geometry, the DataForSEO payload, reading Maps / Business Listings / My Business Info answers,
// and the metrics (ARP, ATRP, SoLV). Pure functions, no network.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CENTER, YOU, businessInfoResult, listingsResult, mapsResult } from "./fixtures";

const { gridPoints, mapsPayload, pointName, directionOf, offset } = await import("../geometry");
const { metricsFor, competitorStats, rankAt, sameGrid, summaryOf } = await import("../metrics");
const { parseMaps, parseListings, parseBusinessInfo, categoryIdOf, attributeWords } = await import("../parse");
const { kmBetween } = await import("../../place");

describe("grid geometry", () => {
  it("makes N × N square points, centre first, rows from the north", () => {
    for (const n of [3, 5, 7, 9, 11, 13]) {
      const pts = gridPoints(CENTER, n, 5, "square");
      assert.equal(pts.length, n * n);
      assert.equal(new Set(pts.map((p) => p.key)).size, n * n);
      assert.equal(pts[0].ring, 0);
      assert.deepEqual([pts[0].lat, pts[0].lng], [CENTER.lat, CENTER.lng]);
      // ring by ring: never goes back in
      for (let i = 1; i < pts.length; i++) assert.ok(pts[i].ring >= pts[i - 1].ring);
    }
    const pts = gridPoints(CENTER, 3, 2, "square");
    const nw = pts.find((p) => p.key === "r1c1")!, se = pts.find((p) => p.key === "r3c3")!;
    assert.ok(nw.lat > CENTER.lat && nw.lng < CENTER.lng, "row 1, column 1 is north-west");
    assert.ok(se.lat < CENTER.lat && se.lng > CENTER.lng, "the last row and column is south-east");
    // corners are radius away on each axis
    assert.ok(Math.abs(kmBetween(CENTER, { lat: nw.lat, lng: CENTER.lng }) - 2) < 0.01);
    assert.ok(Math.abs(kmBetween(CENTER, { lat: CENTER.lat, lng: nw.lng }) - 2) < 0.01);
  });

  it("makes circles with as many points as the square (8 per ring step), each ring at its radius", () => {
    for (const n of [3, 5, 7, 13]) assert.equal(gridPoints(CENTER, n, 4, "circle").length, n * n);
    const pts = gridPoints(CENTER, 7, 6, "circle");
    for (const p of pts.filter((q) => q.ring > 0)) assert.ok(Math.abs(kmBetween(CENTER, p) - (6 * p.ring) / 3) < 0.02, `${p.key} sits on ring ${p.ring}`);
    const north = pts.find((p) => p.key === "g1p1")!;
    assert.ok(north.lat > CENTER.lat && Math.abs(north.lng - CENTER.lng) < 1e-6, "point 1 of a ring is due north");
    assert.equal(pointName(pts[0], "circle"), "Centre");
    assert.equal(pointName(north, "circle"), "Ring 1, point 1");
    assert.equal(pointName({ key: "r2c4", row: 2, col: 4, ring: 1 }, "square"), "Row 2, column 4");
  });

  it("asks DataForSEO the documented way: lat,lng,14z, mobile, depth 20, a tag", () => {
    const p = mapsPayload({ keyword: "dentist", lat: 30.123456789, lng: -97.987654321, languageCode: "en", tag: "rnlg:x:r1c1" });
    assert.equal(p.location_coordinate, "30.1234568,-97.9876543,14z");
    assert.equal(p.device, "mobile");
    assert.equal(p.depth, 20);
    assert.equal(p.tag, "rnlg:x:r1c1");
    assert.equal(p.keyword, "dentist");
    assert.equal("tag" in mapsPayload({ keyword: "k", lat: 1, lng: 2, languageCode: "en" }), false);
  });

  it("names directions and moves on the ground", () => {
    assert.equal(directionOf(CENTER, offset(CENTER, 0, 3)), "N");
    assert.equal(directionOf(CENTER, offset(CENTER, 3, -3)), "SE");
    assert.equal(directionOf(CENTER, CENTER), "");
  });
});

describe("reading DataForSEO answers", () => {
  it("reads a Maps answer in rank order, without paid items, each place once, at most 20", () => {
    const { cids, places } = parseMaps(mapsResult(CENTER.lat, CENTER.lng));
    assert.equal(cids.length, 20);
    assert.ok(!cids.includes("99999999999999999999"), "the paid ad isn't a rank");
    assert.equal(cids[0], YOU, "the business ranks first at its own door");
    assert.equal(places[0].name, "Bright Smile Dental");
    assert.equal(places[0].domain, "brightsmile.example");
    assert.equal(places[0].rating !== null && places[0].reviews !== null, true);
    // the result array or its first object both work, and junk gives nothing
    assert.deepEqual(parseMaps(mapsResult(CENTER.lat, CENTER.lng)[0]).cids, cids);
    assert.deepEqual(parseMaps(null), { cids: [], places: [] });
    assert.deepEqual(parseMaps([{ items: [{ type: "maps_search", title: "No cid" }] }]).cids, []);
  });

  it("sorts by rank_group, not by where items sit in the list", () => {
    const shuffled = [{ items: [{ type: "maps_search", rank_group: 2, cid: "b", title: "B" }, { type: "maps_search", rank_group: 1, cid: "a", title: "A" }] }];
    assert.deepEqual(parseMaps(shuffled).cids, ["a", "b"]);
  });

  it("keeps each item's own rank: a place without a cid, or listed twice, moves nobody up", () => {
    const item = (rank: number, cid: string) => ({ type: "maps_search", rank_group: rank, cid, title: `Place ${cid}` });
    const r = parseMaps([{ items: [item(1, "a"), { type: "maps_search", rank_group: 2, title: "No id" }, item(3, "b"), item(4, "a"), item(5, "c")] }]);
    assert.deepEqual(r.cids, ["a", "", "b", "", "c"]);
    assert.equal(rankAt(r, "c"), 5, "c stays 5th");
    assert.equal(rankAt(r, "b"), 3);
    assert.equal(rankAt(r, "a"), 1, "a place listed twice keeps its first rank");
    assert.equal(rankAt(r, ""), null, "an empty slot is nobody's rank");
    assert.deepEqual(r.places.map((p) => p.cid), ["a", "b", "c"]);
    assert.deepEqual(competitorStats({ points: [{ cids: r.cids }] as never, places: {} }).map((s) => s.cid).sort(), ["a", "b", "c"]);
    // Without rank_group, an item's place in the list counts, skipped items included.
    assert.deepEqual(parseMaps([{ items: [{ type: "maps_search", title: "No id" }, { type: "maps_search", cid: "x", title: "X" }] }]).cids, ["", "x"]);
    // Past 20 is not found.
    assert.deepEqual(parseMaps([{ items: [item(21, "z")] }]).cids, []);
  });

  it("reads Business Listings: places with a cid, and the total", () => {
    const { total, places } = parseListings(listingsResult());
    assert.equal(total, 241);
    assert.deepEqual(places.map((p) => p.name), ["Lakeside Family Dentistry", "Bright Smile Dental", "Riverside Orthodontics"]);
    assert.equal(categoryIdOf("Pizza restaurant"), "pizza_restaurant");
    assert.equal(categoryIdOf("Dentist"), "dentist");
    assert.equal(categoryIdOf("Café & Bar"), "cafe_bar");
  });

  it("reads My Business Info into the card's details", () => {
    const d = parseBusinessInfo(businessInfoResult())!;
    assert.equal(d.place.name, "Lakeside Family Dentistry");
    assert.deepEqual(d.ratingDistribution, { "1": 4, "2": 3, "3": 8, "4": 40, "5": 155 });
    assert.deepEqual(d.topics, [{ name: "friendly staff", count: 54 }, { name: "cleaning", count: 31 }]);
    assert.deepEqual(d.attributes.find((a) => a.group === "Accessibility")?.has, ["Wheelchair accessible entrance"]);
    assert.deepEqual(d.attributes.find((a) => a.group === "Amenities")?.lacks, ["Wi fi"]);
    assert.deepEqual(d.hours?.monday, [{ open: "08:00", close: "17:30" }]);
    assert.deepEqual(d.hours?.sunday, [], "null hours on a day is closed that day");
    assert.deepEqual(d.popular?.monday, [{ hour: 9, value: 42 }, { hour: 10, value: 100 }], "busyness is kept within 0–100");
    assert.deepEqual(d.peopleAlsoSearch.map((p) => p.name), ["Congress Ave Dental"]);
    assert.equal(d.lastUpdated, "2026-11-30 08:15:00 +00:00");
    assert.equal(parseBusinessInfo([{ items: [] }]), null);
    assert.equal(attributeWords("pay_credit_card"), "Pay credit card");
  });
});

describe("metrics", () => {
  const pts = [{ cids: ["a", "b", "c"] }, { cids: ["b", "a"] }, { cids: ["c", "d", "e", "a"] }, { cids: [] }, { cids: null }];

  it("rank is the 1-based position; not found is null; no result is undefined", () => {
    assert.equal(rankAt(pts[0], "a"), 1);
    assert.equal(rankAt(pts[2], "a"), 4);
    assert.equal(rankAt(pts[3], "a"), null);
    assert.equal(rankAt(pts[4], "a"), undefined);
    const deep = { cids: Array.from({ length: 30 }, (_, i) => `x${i}`) };
    assert.equal(rankAt(deep, "x19"), 20);
    assert.equal(rankAt(deep, "x20"), null, "past the top 20 counts as not found");
  });

  it("ARP over found points, ATRP with not found as 21, SoLV = share in the top 3", () => {
    const a = metricsFor(pts, "a");
    assert.equal(a.points, 4, "the point with no result counts for nobody");
    assert.equal(a.found, 3);
    assert.equal(a.arp, Math.round(((1 + 2 + 4) / 3) * 100) / 100);
    assert.equal(a.atrp, (1 + 2 + 4 + 21) / 4);
    assert.equal(a.solv, 2 / 4);
    assert.equal(a.top3, 2);
    assert.equal(a.top1, 1, "#1 at one point");
    const none = metricsFor(pts, "zzz");
    assert.deepEqual([none.arp, none.atrp, none.solv, none.found], [null, 21, 0, 0]);
    assert.deepEqual(metricsFor([{ cids: null }], "a"), { points: 0, found: 0, arp: null, atrp: null, solv: null, top3: 0, top1: 0 });
  });

  it("lists every place seen, best ATRP first, and summarises a run", () => {
    const stats = competitorStats({ points: pts as never, places: {} });
    assert.deepEqual(stats.map((s) => s.cid).slice(0, 2), ["a", "b"]);
    assert.equal(stats.length, 5);
    const data = { keyword: "dentist", size: 3, radiusKm: 2, shape: "square", queue: "live", cid: "a", points: pts, places: {} } as never;
    assert.deepEqual(summaryOf(data), { keyword: "dentist", size: 3, radiusKm: 2, shape: "square", queue: "live", points: 4, found: 3, arp: 2.33, atrp: 7, solv: 0.5 });
    const g = { size: 5, radiusKm: 3, shape: "square" as const, center: CENTER };
    assert.ok(sameGrid(g, { ...g }));
    assert.ok(!sameGrid(g, { ...g, radiusKm: 4 }));
  });
});
