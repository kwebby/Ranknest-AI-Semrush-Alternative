// Google vs Bing's numbers (components/reports/engines/compute): Bing's share and how it moved, the
// merged totals taken as the server sent them (CTR and position never averaged here), positions to one
// decimal, the quadrants (the same corners QuadrantScatter draws), the only-on lists, the pages' lean and
// the "What stands out" sentences, with no Bing, Bing-only queries and zero impressions.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { quadrantOf } from "@/components/charts/engines/math";
import {
  PAGE_ONE,
  QUADRANT_CORNER,
  QUADRANT_IDS,
  compareQueries,
  comparePages,
  dailySplit,
  enginesBrief,
  onlyOn,
  quadrantCounts,
  quadrantFor,
  rankedOnBoth,
  shareOf,
  standouts,
  topQueries,
  totalsOf,
} from "../engines/compute";
import { metricsOf, pageRow, part, splitOf } from "./engineFixtures";

describe("totals", () => {
  it("each engine's numbers, the merged ones as sent, and Bing's share with its change in points", () => {
    const t = totalsOf(metricsOf());
    assert.equal(t.google?.now.clicks, 18420);
    assert.equal(t.bing?.now.clicks, 1320);
    assert.equal(t.merged.now.clicks, 19740);
    assert.equal(t.merged.now.position, 13.9, "the server's weighted position, not an average of 14.2 and 10.6");
    assert.equal(t.merged.now.ctr, 19740 / 707682);
    assert.equal(+t.share.clicks!.toFixed(2), 6.69);
    assert.equal(+t.share.previousClicks!.toFixed(2), 6.68);
    assert.equal(+t.share.change!.toFixed(3), +(t.share.clicks! - t.share.previousClicks!).toFixed(3));
    assert.equal(t.google?.label, "Google: 28 days to 2 Dec");
  });

  it("without Bing there is no share, not a share of 0", () => {
    const t = totalsOf(metricsOf({ bing: null }));
    assert.equal(t.bing, null);
    assert.equal(t.share.clicks, null);
    assert.equal(t.share.change, null);
  });

  it("shares never divide by zero", () => {
    assert.equal(shareOf(0, 0), null);
    assert.equal(shareOf(null, undefined), null);
    assert.equal(shareOf(0, 5), 100);
    assert.equal(shareOf(3, 1), 25);
  });

  it("days keep a missing engine as null, never 0", () => {
    const days = dailySplit(metricsOf().daily, "clicks");
    assert.deepEqual(days, [
      { date: "2026-11-30", google: 650, bing: 50 },
      { date: "2026-12-01", google: 640, bing: null },
    ]);
    assert.equal(dailySplit(metricsOf().daily, "impressions")[0].bing, 2000);
  });
});

describe("queries and quadrants", () => {
  const split = splitOf({
    "tents": [part(100, 4000, 12.34), part(20, 600, 2)],
    "boots": [part(300, 5000, 2.4), part(1, 300, 14)],
    "both good": [part(50, 1000, 4), part(5, 100, 6)],
    "both weak": [part(2, 900, 25), part(0, 80, 31)],
    "on the line": [part(9, 300, 10), part(1, 40, 10)],
    "bing only": [null, part(4, 120, 3)],
    "google only": [part(7, 2000, 8), null],
    "seen nowhere": [part(0, 0, null), null],
    "no impressions": [part(3, 0, 5), part(0, 0, 4)],
  });
  const queries = compareQueries(split);

  it("every query either engine has, most impressions first, positions to one decimal and the gap", () => {
    assert.deepEqual(queries.map((q) => q.key).slice(0, 3), ["boots", "tents", "google only"]);
    const tents = queries.find((q) => q.key === "tents")!;
    assert.equal(tents.googlePosition, 12.3);
    assert.equal(tents.bingPosition, 2);
    assert.equal(tents.gap, 10.3, "Google's position minus Bing's: Bing ranks it 10.3 places better");
    assert.equal(tents.impressions, 4600);
    assert.ok(!queries.some((q) => q.key === "seen nowhere"), "a query neither engine showed is left out");
  });

  it("a part with zero impressions has no position", () => {
    const q = queries.find((x) => x.key === "no impressions")!;
    assert.equal(q.googlePosition, null);
    assert.equal(q.bing, null, "0 clicks and 0 impressions is no part at all");
    assert.equal(q.quadrant, null);
  });

  it("names each query's corner the way QuadrantScatter draws it, a position on the line counting as page one", () => {
    assert.equal(queries.find((q) => q.key === "tents")!.quadrant, "bing");
    assert.equal(queries.find((q) => q.key === "boots")!.quadrant, "google");
    assert.equal(queries.find((q) => q.key === "both good")!.quadrant, "both");
    assert.equal(queries.find((q) => q.key === "both weak")!.quadrant, "neither");
    assert.equal(queries.find((q) => q.key === "on the line")!.quadrant, "both");
    const split2 = { xSplit: PAGE_ONE, ySplit: PAGE_ONE, xReversed: true, yReversed: true };
    for (const [g, b] of [[1, 1], [10, 10], [10.1, 3], [3, 10.1], [40, 40], [9.9, 10]]) {
      assert.equal(QUADRANT_CORNER[quadrantFor(g, b)], quadrantOf({ x: g, y: b }, split2), `${g}, ${b}`);
    }
    const counts = quadrantCounts(rankedOnBoth(queries));
    assert.deepEqual(counts, { both: 2, bing: 1, google: 1, neither: 1 });
    assert.equal(QUADRANT_IDS.reduce((s, id) => s + counts[id], 0), rankedOnBoth(queries).length);
  });

  it("the dumbbell takes the top queries by combined impressions", () => {
    assert.deepEqual(topQueries(queries, 2).map((q) => q.key), ["boots", "tents"]);
    assert.equal(topQueries(queries).length, queries.length, "fewer than 50: all of them");
  });

  it("only on one engine: queries and pages, most impressions first", () => {
    const pages = comparePages([pageRow("https://example.com/a", "example.com/a", part(10, 100, 3), null), pageRow("https://example.com/b", "example.com/b", null, part(4, 50, 2))], null);
    const only = onlyOn(queries, pages);
    assert.deepEqual(only.queries.google.map((q) => q.key), ["google only", "no impressions"], "3 clicks and no impressions is still Google's");
    assert.deepEqual(only.queries.bing.map((q) => q.key), ["bing only"]);
    assert.deepEqual(only.pages.google.map((p) => p.key), ["example.com/a"]);
    assert.deepEqual(only.pages.bing.map((p) => p.key), ["example.com/b"]);
  });

  it("without a split, the metrics' top queries are compared", () => {
    const m = metricsOf({
      queries: [
        { query: "Tents", key: "tents", clicks: 120, impressions: 4600, ctr: 0, position: 11, page: "https://example.com/tents", parts: { google: part(100, 4000, 12), bing: part(20, 600, 2) }, previous: { clicks: 0, impressions: 0, google: 0, bing: 0 } },
      ],
    });
    const rows = compareQueries(null, m);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].query, "Tents", "written as the top queries write it");
    assert.equal(rows[0].page, "https://example.com/tents");
  });
});

describe("pages", () => {
  it("clicks per engine, the page's Bing share and how far it is from the site's", () => {
    const pages = comparePages(
      [
        pageRow("https://example.com/", "example.com", part(1689, 5080, 3.4), part(80, 636, 4)),
        pageRow("https://example.com/guides/tents", "example.com/guides/tents", part(60, 900, 5), part(40, 300, 3)),
        pageRow("https://example.com/none", "example.com/none", part(0, 0, null), null),
      ],
      6.7,
    );
    assert.equal(pages.length, 2, "a page neither engine has is left out");
    assert.equal(pages[0].key, "example.com");
    assert.equal(+pages[0].bingShare!.toFixed(2), 4.52);
    assert.equal(+pages[1].lean!.toFixed(1), 33.3, "40% from Bing against 6.7% for the site");
    assert.equal(comparePages(pages.map((p) => pageRow(p.page, p.key, p.google, p.bing)), null)[0].lean, null);
  });
});

describe("what stands out", () => {
  const split = splitOf({
    "tents": [part(100, 4000, 12.34), part(20, 600, 2)],
    "stoves": [part(30, 3000, 15), part(10, 400, 3)],
    "boots": [part(300, 5000, 2.4), part(1, 300, 14)],
    "bing only": [null, part(4, 120, 3)],
  });
  const m = metricsOf();
  const totals = totalsOf(m);
  const queries = compareQueries(split, m);
  const pages = comparePages([pageRow("https://example.com/guides/tents", "example.com/guides/tents", part(60, 900, 5), part(40, 300, 3))], totals.share.clicks);
  const said = standouts({ totals, queries, pages });

  it("says Bing's share first, then where the engines disagree, each pointing at its rows", () => {
    assert.ok(said.length >= 3 && said.length <= 6, `${said.length} sentences`);
    assert.equal(said[0].id, "share");
    assert.equal(said[0].text, "Bing brought 1,320 of 19,740 search clicks (6.7%), the same share as the 28 days before.");
    const top3 = said.find((s) => s.id === "bing_top3")!;
    assert.equal(top3.text, "2 queries rank in Bing's top 3 but below 10 on Google: Bing likes these pages; check what Google is missing.");
    assert.equal(top3.section, "quadrants");
    assert.deepEqual(top3.keys.sort(), ["stoves", "tents"]);
    const google = said.find((s) => s.id === "google_top3")!;
    assert.match(google.text, /^1 query ranks in Google's top 3 but below 10 on Bing: check that Bing has crawled and indexed its page\.$/);
    const only = said.find((s) => s.id === "only_bing")!;
    assert.equal(only.text, "1 search shows the site on Bing but not in Google's data (120 impressions on Bing): see whether Google ranks a page for it at all.");
    assert.deepEqual(only.keys, ["bing only"]);
    assert.equal(only.section, "only");
    const lean = said.find((s) => s.id === "page_lean")!;
    assert.equal(lean.text, "/guides/tents gets 40% of its clicks from Bing, against 6.7% for the whole site.");
    assert.deepEqual(lean.keys, ["example.com/guides/tents"]);
  });

  it("no more than asked for, most telling first", () => {
    assert.deepEqual(standouts({ totals, queries, pages }, 2).map((s) => s.id), ["share", "bing_top3"]);
    assert.deepEqual(standouts({ totals, queries, pages }, 0), []);
  });

  it("nothing at all without Bing", () => {
    const noBing = metricsOf({ bing: null });
    assert.deepEqual(standouts({ totals: totalsOf(noBing), queries: compareQueries(splitOf({ a: [part(1, 10, 3), null] }), noBing), pages: [] }), []);
  });

  it("Bing with nothing to show says so instead of a share", () => {
    const quiet = totalsOf(metricsOf({ bing: { now: part(0, 0, null), before: part(0, 0, null), delta: 0 } }));
    const s = standouts({ totals: quiet, queries: [], pages: [] });
    assert.deepEqual(s.map((x) => x.id), ["no_bing_traffic"]);
    const seen = totalsOf(metricsOf({ google: { now: part(0, 0, null), before: part(0, 0, null), delta: 0 }, bing: { now: part(0, 400, 9), before: part(0, 0, null), delta: 0 } }));
    assert.equal(standouts({ totals: seen, queries: [], pages: [] })[0].text, "Bing showed the site 400 times but sent no clicks in the last 28 days.");
  });

  it("a share that moved says by how many points; growth and click rates that differ are said too", () => {
    const moved = totalsOf(
      metricsOf({
        google: { now: part(1000, 50000, 8), before: part(1100, 50000, 8), delta: -9.1 },
        bing: { now: part(200, 4000, 6), before: part(100, 4000, 6), delta: 100 },
      }),
    );
    const s = standouts({ totals: moved, queries: [], pages: [] });
    assert.equal(s[0].text, "Bing brought 200 of 1,200 search clicks (16.7%), up 8.3 points on the 28 days before.");
    assert.equal(s.find((x) => x.id === "growth")?.text, "Clicks from Bing rose 100% on the 28 days before, while Google's fell 9.1%.");
    assert.equal(s.find((x) => x.id === "ctr")?.text, "Bing's click rate is 5.00% against Google's 2.00%: the site's results win more of the clicks there.");
  });

  it("no NaN or Infinity in any sentence, even with zero impressions everywhere", () => {
    const zero = totalsOf(metricsOf({ google: { now: part(0, 0, null), before: part(0, 0, null), delta: 0 }, bing: { now: part(0, 0, null), before: part(0, 0, null), delta: 0 } }));
    const rows = compareQueries(splitOf({ a: [part(0, 0, 3), part(0, 0, 2)] }));
    for (const s of standouts({ totals: zero, queries: rows, pages: [] })) assert.doesNotMatch(s.text, /NaN|Infinity|undefined/);
  });
});

describe("the client report's brief", () => {
  it("each engine's clicks and impressions, Bing's share, the window and three sentences", () => {
    const split = splitOf({ "tents": [part(100, 4000, 12.34), part(20, 600, 2)], "bing only": [null, part(4, 120, 3)], "boots": [part(300, 5000, 2.4), part(1, 300, 14)] });
    const brief = enginesBrief(metricsOf(), split)!;
    assert.deepEqual(brief.google, { clicks: 18420, impressions: 642900 });
    assert.deepEqual(brief.bing, { clicks: 1320, impressions: 64782 });
    assert.equal(+brief.bingShare!.toFixed(1), 6.7);
    assert.equal(brief.window, "Google: 28 days to 2 Dec · Bing: 4 weeks to 27 Nov");
    assert.equal(brief.sentences.length, 3);
    assert.match(brief.sentences[0], /^Bing brought 1,320 of 19,740 search clicks/);
  });

  it("nothing without Bing, or with Bing in another state", () => {
    assert.equal(enginesBrief(metricsOf({ bing: null }), null), null);
    assert.equal(enginesBrief(metricsOf({ state: "no_site" }), null), null);
  });
});
