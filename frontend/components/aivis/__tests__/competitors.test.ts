// The Competitors page's extra views use the same rows and rules as its tables: the board has every gap
// exactly once and finds what the server's search finds, the platform bars add up to the total, and
// your place counts only the sites that are really ahead.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { DomainShare, GapRow, VisPlatform } from "@/lib/geo/visibility/types";
import { queryGaps } from "@/lib/geo/visibility/views";
import { filterGaps, gapId, gapLanes, gapsByPlatform, leaders, placeOn, roundTop } from "../track/competitors";

const PLATFORMS: VisPlatform[] = ["ai_mode", "chatgpt"];
const gap = (key: string, platform: VisPlatform, ...sites: string[]): GapRow => ({ key, keyword: key, platform, impressions: 10, position: 3, competitors: sites.map((d, i) => ({ d, p: i + 1, u: `https://${d}/x` })) });

describe("gapLanes", () => {
  const gaps = [
    gap("tents", "ai_mode", "a.example", "b.example"),
    gap("tents", "chatgpt", "b.example"),
    gap("boots", "ai_mode", "b.example", "a.example"),
    gap("socks", "chatgpt", "c.example"),
    gap("hats", "chatgpt", "d.example"),
    gap("maps", "ai_mode", "e.example"),
  ];

  it("puts each gap in one lane: the site cited first", () => {
    const lanes = gapLanes(gaps);
    assert.deepEqual(lanes.map((l) => [l.domain, l.gaps.length]), [["b.example", 2], ["a.example", 1], ["c.example", 1], ["d.example", 1], ["e.example", 1]]);
    assert.deepEqual(lanes.flatMap((l) => l.gaps).map(gapId).sort(), gaps.map(gapId).sort());
  });

  it("puts the smaller sites in one last lane, and still has every gap once", () => {
    const lanes = gapLanes(gaps, 2);
    assert.deepEqual(lanes.map((l) => [l.domain, l.sites, l.gaps.map((g) => g.key)]), [
      ["b.example", 1, ["tents", "boots"]],
      ["a.example", 1, ["tents"]],
      [null, 3, ["socks", "hats", "maps"]],
    ]);
    assert.equal(lanes.reduce((n, l) => n + l.gaps.length, 0), gaps.length);
  });

  it("doesn't make a shared lane for one site", () => {
    assert.ok(gapLanes(gaps, 4).every((l) => l.domain));
  });
});

describe("filterGaps", () => {
  const gaps = [gap("best tents", "ai_mode", "a.example"), gap("best boots", "chatgpt", "b.example", "tents.example"), gap("hats", "chatgpt", "c.example")];
  it("finds exactly what the server's gap list finds", () => {
    const built = { gaps } as Parameters<typeof queryGaps>[0];
    for (const platform of ["", "ai_mode", "chatgpt", "gemini"])
      for (const search of ["", "tents", " TENTS ", "b.example", "nothing"])
        assert.deepEqual(filterGaps(gaps, platform, search), queryGaps(built, { platform, search }), `${platform} ${search}`);
  });
  it("and the platform bars add up to the total", () => {
    const bars = gapsByPlatform(gaps, PLATFORMS);
    assert.deepEqual(bars, [{ platform: "ai_mode", count: 1 }, { platform: "chatgpt", count: 2 }]);
    assert.equal(bars.reduce((n, b) => n + b.count, 0), gaps.length);
  });
});

const site = (domain: string, ai_mode: number, chatgpt: number, isYou = false): DomainShare => ({ domain, citations: ai_mode + chatgpt, keywords: 1, share: 0.1, byPlatform: { ai_mode, chatgpt }, isYou });

describe("placeOn", () => {
  const domains = [site("a.example", 9, 1), site("b.example", 5, 4), site("example.com", 5, 6, true), site("c.example", 0, 0)];
  it("counts only the sites ahead of you: a tie isn't ahead", () => {
    assert.deepEqual(placeOn(domains, "ai_mode"), { platform: "ai_mode", you: 5, ahead: 1, rival: { domain: "a.example", citations: 9 } });
    assert.deepEqual(placeOn(domains, "chatgpt"), { platform: "chatgpt", you: 6, ahead: 0, rival: { domain: "b.example", citations: 4 } });
  });
  it("handles a platform where nobody, or only you, is cited", () => {
    assert.deepEqual(placeOn(domains, "gemini"), { platform: "gemini", you: 0, ahead: 0, rival: null });
    assert.deepEqual(placeOn([site("example.com", 2, 0, true)], "ai_mode"), { platform: "ai_mode", you: 2, ahead: 0, rival: null });
    assert.equal(placeOn([site("a.example", 2, 0)], "ai_mode").you, 0);
  });
});

describe("leaders and roundTop", () => {
  it("always include you", () => {
    const domains = [site("a.example", 9, 1), site("b.example", 5, 4), site("example.com", 1, 0, true)];
    assert.deepEqual(leaders(domains, 2).map((d) => d.domain), ["a.example", "b.example", "example.com"]);
    assert.equal(leaders(domains, 3).length, 3, "and only once");
  });
  it("give a scale no bar is longer than", () => {
    assert.deepEqual([0, 1, 2, 3, 32, 50, 51, 999, 1000].map(roundTop), [1, 1, 2, 5, 50, 50, 100, 1000, 1000]);
    for (let n = 1; n < 3000; n += 7) assert.ok(roundTop(n) >= n, String(n));
  });
});
