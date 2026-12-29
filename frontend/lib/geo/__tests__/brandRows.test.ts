// Brand Performance must never show one brand's numbers as another's.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AI_NAME_MAX, comparisonRows, competitorNames, matchBrand, sameBrand, sameName, scoresByName } from "@/lib/geo/brandRows";

describe("sameBrand", () => {
  for (const [a, b] of [
    ["Harbor Lane", "harborlane"],
    ["Harbor Lane", "Harbor Lane Eyewear"],
    ["Example", "example.com"],
    ["Acme", "ACME, Inc."],
    ["The North Face", "North Face"],
    ["Levi's", "Levi’s"],
    ["Nestlé", "Nestle"],
    ["Apple", "Apple Online Store"],
    ["हिमालय", "हिमालय"],
  ]) it(`${a} and ${b} are one brand`, () => assert.ok(sameBrand(a, b) && sameBrand(b, a)));

  for (const [a, b] of [
    ["Trail", "Trail Review"],
    ["example", "trailreview.example"],
    ["example", "peakgear.example"],
    ["Gap", "Gap Fitness"],
    ["On", "Salomon"],
    ["On", "Amazon"],
    ["Disney", "Disney+"],
    ["C", "C++"],
    ["Optical", "Optical Center"],
    ["Store", "Shop"],
    ["हिम", "हिमालय"],
    ["", "Acme"],
    ["", ""],
    ["—", "!"],
  ]) it(`“${a}” and “${b}” aren't`, () => assert.ok(!sameBrand(a, b) && !sameBrand(b, a)));
});

describe("sameName", () => {
  it("ignores only case and outer spaces", () => {
    assert.ok(sameName(" Trail ", "trail"));
    for (const other of ["Trail Inc", "Trail.com", "Tra il", "Trails"]) assert.ok(!sameName("Trail", other), other);
  });
});

describe("competitorNames", () => {
  it("trims, and leaves out empty names, repeats and the user's own brand", () => {
    assert.deepEqual(competitorNames([" Hill Runner ", "", "  ", "trail", "HILL RUNNER", "Peak Gear"], "Trail"), ["Hill Runner", "Peak Gear"]);
  });
  it("keeps a similar name the user typed", () => {
    assert.deepEqual(competitorNames(["Trail Review", "Trail Inc"], "Trail"), ["Trail Review", "Trail Inc"]);
  });
});

describe("matchBrand", () => {
  it("prefers the exact name, in any case, over a similar one", () => {
    assert.equal(matchBrand("trail review", ["Trail Review Inc", "Trail Review"]), "Trail Review");
  });
  it("accepts one clear variant", () => assert.equal(matchBrand("Peak Gear Official", ["Hill Runner", "PeakGear"]), "PeakGear"));
  it("matches a long name the answer cut short, even in the middle of a space", () => {
    const long = "The Very Long Outdoor Equipment Brand Name Of Somewhere";
    assert.equal(matchBrand(long.slice(0, AI_NAME_MAX), ["Hill Runner", long]), long);
    const gap = `${"A".repeat(AI_NAME_MAX - 1)} Brand`;
    assert.equal(matchBrand(gap.slice(0, AI_NAME_MAX), ["Hill Runner", gap]), gap);
  });
  it("is null when it could be two brands, or none", () => {
    assert.equal(matchBrand("Acme", ["Acme Inc", "Acme Store"]), null);
    assert.equal(matchBrand("Trail", ["Trail Review", "Trail Maps"]), null);
    for (const empty of ["", "  ", "—"]) assert.equal(matchBrand(empty, ["Acme", ""]), null);
  });
  it("is null when two long names were cut to the same text", () => {
    const start = "A Brand Name That Goes On For Forty Letters";
    assert.equal(matchBrand(start.slice(0, AI_NAME_MAX), [`${start} One`, `${start} Two`]), null);
    // Even when one of them is exactly the cut text.
    assert.equal(matchBrand(start.slice(0, AI_NAME_MAX), [start.slice(0, AI_NAME_MAX), start]), null);
  });
});

describe("scoresByName", () => {
  it("puts each score under its competitor, once, and leaves out the rest", () => {
    const scores = [
      { brand: "peakgear", sentiment: 64 },
      { brand: "Trail", sentiment: 99 },
      { brand: "Peak Gear Inc", sentiment: 1 },
      { brand: "Trail Review", sentiment: 72 },
    ];
    const byName = Object.fromEntries(scoresByName(scores, ["Trail Review", "Peak Gear"])!.map((s) => [s.brand, s.sentiment]));
    assert.deepEqual(byName, { "Peak Gear": 64, "Trail Review": 72 });
  });
  it("takes the exact name's score, even when a similar name comes first", () => {
    const scores = [{ brand: "Acme Store", sentiment: 5 }, { brand: "acme", sentiment: 90 }];
    assert.deepEqual(scoresByName(scores, ["Acme"]), [{ brand: "Acme", sentiment: 90 }]);
  });
  it("keeps null, for when the AI didn't answer", () => assert.equal(scoresByName(null, ["Acme"]), null));
});

describe("comparisonRows", () => {
  it("never shows a bigger competitor's share, place or score as the user's", () => {
    const { rows, sov, rank } = comparisonRows([["Trail", { mentions: 20 }], ["Trail Review", { mentions: 80 }]], "Trail", 75, [{ brand: "Trail Review", sentiment: 40 }]);
    assert.deepEqual(rows.map((r) => [r.brand, r.sov, r.sentiment, r.isYou]), [["Trail Review", 80, 40, false], ["Trail", 20, 75, true]]);
    assert.deepEqual({ sov, rank }, { sov: 20, rank: 2 });
  });
  it("marks one row as the user's, for a brand called “example” among .example sites", () => {
    const { rows } = comparisonRows([["trailreview.example", { mentions: 5 }], ["Example", { mentions: 3 }], ["peakgear.example", { mentions: 2 }]], "example", 75, null);
    assert.deepEqual(rows.filter((r) => r.isYou).map((r) => r.brand), ["Example"]);
  });
  it("gives no share or place to a user with no row", () => {
    const { sov, rank } = comparisonRows([["Trail Review", { mentions: 4 }]], "Trail", 75, null);
    assert.deepEqual({ sov, rank }, { sov: 0, rank: 0 });
  });
  it("works with no mentions at all", () => assert.equal(comparisonRows([["Trail", { mentions: 0 }]], "Trail", 75, null).sov, 0));
});
