// The dashboard headline (buildMetrics) on the same basis as /reports and /api/overview: the
// property's own totals when the sync fetched them, the query×page rows only for older datasets.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isPublicAddress, publicHttpUrl } from "../../http/publicUrl";
import { buildMetrics } from "../reports";
import type { GscDataset, QueryPageRow } from "../types";

const row = (query: string, clicks: number, impressions: number, position: number): QueryPageRow =>
  ({ query, page: "https://example.com/", clicks, impressions, ctr: impressions ? clicks / impressions : 0, position }) as QueryPageRow;

const base: GscDataset = {
  current: [row("a", 500, 10_000, 4), row("b", 295, 5_000, 8)],
  previous: [row("a", 400, 9_000, 5)],
  daily: [],
  windowDays: 28,
};

describe("buildMetrics: totals basis", () => {
  it("uses the property totals when the dataset has them", () => {
    const m = buildMetrics({
      ...base,
      totals: {
        current: { clicks: 1364, impressions: 40_000, ctr: 1364 / 40_000, position: 9.2 },
        previous: { clicks: 1100, impressions: 38_000, ctr: 1100 / 38_000, position: 9.8 },
      },
    });
    assert.equal(m.clicks, 1364);
    assert.equal(m.impressions, 40_000);
    assert.equal(m.position, 9.2);
    assert.ok(m.delta.clicks > 0, "the delta compares property total with property total");
    assert.equal(m.topQueries[0].query, "a", "keyword lists still come from the query×page rows");
  });

  it("falls back to the query×page rows for a dataset with no property totals", () => {
    const m = buildMetrics(base);
    assert.equal(m.clicks, 795);
    assert.equal(m.impressions, 15_000);
  });
});

describe("isPublicAddress: proxy and tailnet ranges", () => {
  it("lets fake-IP DNS answers (198.18.0.0/15) through", () => {
    assert.equal(isPublicAddress("198.18.0.12"), true);
    assert.equal(isPublicAddress("198.19.255.1"), true);
  });
  it("refuses private network names by their ending (the only clue behind a fake-IP proxy)", () => {
    for (const u of ["http://router.lan/", "http://nas.corp/", "http://wiki.intranet/", "http://printer.home.arpa/", "http://foo.local/", "http://x.internal/", "http://nas/"]) {
      assert.equal(publicHttpUrl(u), null, u);
    }
    assert.ok(publicHttpUrl("https://example.com/"));
    assert.ok(publicHttpUrl("https://lan.example.com/"), "a public name that merely contains the word");
  });
  it("still refuses carrier-grade NAT / tailnet addresses and private ranges", () => {
    assert.equal(isPublicAddress("100.64.0.1"), false);
    assert.equal(isPublicAddress("100.101.102.103"), false);
    assert.equal(isPublicAddress("10.0.0.1"), false);
    assert.equal(isPublicAddress("169.254.169.254"), false);
  });
});
