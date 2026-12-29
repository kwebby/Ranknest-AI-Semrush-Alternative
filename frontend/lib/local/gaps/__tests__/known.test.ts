// Reading what earlier runs know: the map grid's saved data (GridRunData: per point the cids in
// Google's order, `null` until the point is collected, and a `places` map), the nearby-businesses run's
// places, the competitors that follow from them, and the keywords where the map pack is someone else's.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { competitorOptions, gridOf, latestGridRuns, mapPackGaps, placesIn, rankPlaces } from "../known";

const place = (cid: string, name: string, domain: string | null) => ({
  cid, placeId: null, name, category: "Dentist", categories: ["Dentist"], address: null, city: "Austin", region: "TX", countryCode: "US", lat: 30.27, lng: -97.74,
  rating: 4.5, reviews: 100, phone: null, url: domain ? `https://www.${domain}/` : null, domain, claimed: true, photos: 3, priceLevel: null, openNow: null,
});

const YOU = "111";
const places = {
  [YOU]: place(YOU, "Bright Smile Dental", "brightsmiledental.example"),
  "222": place("222", "Lone Star Smiles", "lonestarsmiles.example"),
  "333": place("333", "Capitol Family Dentistry", "capitolfamilydentistry.example"),
  "444": place("444", "Dr. Kim's Dental Studio", null),
};

/** As lib/local/grid/types.ts GridRunData saves it. */
const gridData = (keyword: string, orders: (string[] | null)[]) => ({
  v: 1, keyword, size: 3, radiusKm: 2, shape: "square", queue: "standard", zoom: 14, languageCode: "en", center: { lat: 30.27, lng: -97.74 }, cid: YOU,
  points: orders.map((cids, i) => ({ key: `r${i}`, row: 1, col: i + 1, ring: 1, lat: 30.27, lng: -97.74, tag: null, taskId: null, status: cids ? "done" : "posted", cids, cost: 0.0006, note: null, postedAt: null })),
  places,
  approved: 0.01,
});

const run = (keyword: string, orders: (string[] | null)[]) => ({ id: `run-${keyword}`, label: keyword, createdAt: "2026-12-05T10:00:00Z", data: gridData(keyword, orders) });

describe("reading a grid scan", () => {
  it("keeps the collected points in order and skips the ones not collected", () => {
    const g = gridOf(run("dentist", [[YOU, "222", "333"], null, ["222", "333", YOU]]))!;
    assert.equal(g.keyword, "dentist");
    assert.deepEqual(g.points, [[YOU, "222", "333"], ["222", "333", YOU]]);
    assert.equal(g.places.get("222")?.name, "Lone Star Smiles");
  });

  it("gives nothing for a run with no collected point, or data it can't read", () => {
    assert.equal(gridOf(run("dentist", [null, null])), null);
    assert.equal(gridOf({ id: "x", label: "x", createdAt: "", data: "nonsense" }), null);
    assert.equal(gridOf({ id: "x", label: "x", createdAt: "", data: { points: [{ status: "failed" }] } }), null);
  });

  it("reads 20 deep at most", () => {
    const long = Array.from({ length: 30 }, (_, i) => String(1000 + i));
    assert.equal(gridOf(run("dentist", [long]))!.points[0].length, 20);
  });
});

describe("places from other runs", () => {
  it("reads a nearby-businesses run's places, and only real places", () => {
    const got = placesIn({ radiusKm: 2, category: "Dentist", total: 3, places: [places["222"], { cid: "", name: "no id" }, { name: "no cid" }, null, places["333"]] });
    assert.deepEqual(got.map((p) => p.cid), ["222", "333"]);
  });
});

describe("competitors to compare", () => {
  const grids = [
    gridOf(run("dentist", [["222", YOU, "333"], ["222", "333", "444"], ["333", "222", YOU]]))!,
    gridOf(run("emergency dentist", [["333", "222"], ["222", "444", "333"]]))!,
  ];

  it("ranks by top-3 share, then average rank with not found as 21, and leaves the business out", () => {
    const ranked = rankPlaces(grids, YOU);
    assert.deepEqual(ranked.map((r) => r.place.cid), ["222", "333", "444"]);
    assert.equal(ranked[0].top3, 1);
    // 444: 3rd and 2nd at two of five points, not found at three: (3 + 2 + 3 × 21) / 5
    assert.equal(ranked[2].atrp, (3 + 2 + 63) / 5);
    assert.deepEqual(ranked[0].keywords.sort(), ["dentist", "emergency dentist"]);
  });

  it("offers websites only, best on the map first, then watched ones, then typed ones, each once", () => {
    const options = competitorOptions({
      grids, ownCid: YOU, ownDomain: "brightsmiledental.example", watched: ["555", "222"],
      places: [place("555", "Westlake Dental", "westlakedental.example")],
      typed: ["https://www.LoneStarSmiles.example/about", "brightsmiledental.example", "newcomer.example"],
    });
    assert.deepEqual(options.map((o) => [o.domain, o.from]), [
      ["lonestarsmiles.example", "map"],
      ["capitolfamilydentistry.example", "map"],
      ["westlakedental.example", "watched"],
      ["newcomer.example", "typed"],
    ]);
    assert.equal(options[2].top3, null);
  });
});

describe("map-pack gaps", () => {
  it("lists a keyword where you're outside the top 3 at most points, with who holds it", () => {
    const grids = [
      gridOf(run("dentist", [[YOU, "222"], ["222", "333", "444", YOU], ["333", "222", "444"]]))!,
      gridOf(run("teeth whitening", [[YOU], [YOU, "222"], ["222", YOU]]))!,
    ];
    const gaps = mapPackGaps(grids, YOU);
    assert.equal(gaps.length, 1);
    assert.equal(gaps[0].keyword, "dentist");
    assert.equal(gaps[0].outside, 2);
    assert.equal(Math.round(gaps[0].solv * 100), 33);
    assert.deepEqual(gaps[0].holders.map((h) => [h.cid, h.points]), [["222", 2], ["333", 2], ["444", 2]]);
  });
});

describe("which grid runs count", () => {
  it("takes the newest finished scan of each keyword", () => {
    const runs = [
      { id: "a", kind: "grid", label: "Dentist", status: "running" },
      { id: "b", kind: "grid", label: "dentist", status: "done" },
      { id: "c", kind: "gaps", label: "dentist", status: "done" },
      { id: "d", kind: "grid", label: "Dentist ", status: "done" },
      { id: "e", kind: "grid", label: "emergency dentist", status: "done" },
    ];
    assert.deepEqual(latestGridRuns(runs).map((r) => r.id), ["b", "e"]);
  });
});
