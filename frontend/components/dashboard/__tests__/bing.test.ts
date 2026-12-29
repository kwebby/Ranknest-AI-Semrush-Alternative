// The Bing page's sums (components/dashboard/bing/bing.ts) and Performance's Bing and Both numbers
// (components/dashboard/engineMetrics.ts), on answers shaped like the API's (lib/bing/types): the window cut,
// Bing's share of search clicks, the dumbbell's rows and the quadrant's points, crawl errors by type,
// suggested and pasted URLs, the quota after a batch and the confirmation's words, AI Performance's
// intents and cited pages, what a route's answer is (data, a Bing state, a problem), and the tiles.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  bingShare,
  change,
  chosenUrls,
  citedPages,
  crawlSummary,
  daysIn,
  engineClicks,
  errorDays,
  ERROR_TYPES,
  fileSize,
  intentItems,
  positionRows,
  quadrantQueries,
  queriesCsv,
  quotaAfter,
  readAnswer,
  readUrlList,
  shareDays,
  submitBlock,
  submitConfirmText,
  suggestUrls,
  QUADRANT_NAMES,
} from "../bing/bing";
import { asDaily, asTopQueries, bingMissing, engineDayPoints, engineTiles, metricsUrl } from "../engineMetrics";
import { AI, BING_SITE, SITE, bingMetrics, crawlDay, searchBing, searchBoth, searchBothWithoutBing } from "./bingFixtures";

describe("the window", () => {
  it("keeps only the period's days, oldest first", () => {
    const b = bingMetrics();
    const days = daysIn(b.daily, b.window.cur);
    assert.equal(days.length, 28, "16 months in, 28 days out");
    assert.equal(days[0].date, "2026-11-05");
    assert.equal(days[27].date, "2026-12-02");
  });
});

describe("Bing's share of search clicks", () => {
  it("is Bing's clicks over both engines' (never an average of shares)", () => {
    const clicks = engineClicks(searchBoth());
    assert.deepEqual(clicks, { google: 18420, bing: 1320 });
    assert.equal(bingShare(clicks)!.toFixed(4), (1320 / 19740).toFixed(4));
  });

  it("is null without one engine, or without clicks", () => {
    assert.equal(bingShare(engineClicks(null)), null);
    assert.equal(bingShare(engineClicks(searchBothWithoutBing("no_site", "x"))), null);
    assert.equal(bingShare({ google: 0, bing: 0 }), null);
  });

  it("gives each day both engines' clicks, a gap where one has none", () => {
    const days = shareDays(searchBoth().daily);
    assert.equal(days.length, 28);
    assert.deepEqual(days[0], { date: "2026-11-05", google: 600, bing: 40 });
    assert.equal(shareDays(searchBothWithoutBing("no_site", "x").daily)[0].bing, null);
  });
});

describe("one query on both engines", () => {
  it("dumbbell rows: most clicks first, each engine's position, null where one doesn't rank it", () => {
    const rows = positionRows(searchBoth().queries);
    assert.deepEqual(
      rows.map((r) => [r.label, r.google, r.bing]),
      [
        ["best trail running shoes", 4.19, 3],
        ["ultralight backpack", 6.8, null],
        ["waterproof tent", 14.5, 12],
      ],
    );
    assert.equal(positionRows(searchBoth().queries, 1).length, 1);
  });

  it("quadrant points only for queries both engines rank, and counts the rest", () => {
    const q = quadrantQueries(searchBoth().queries);
    assert.deepEqual(q.points.map((p) => [p.label, p.x, p.y, p.size]), [
      ["best trail running shoes", 4.19, 3, 34450],
      ["waterproof tent", 14.5, 12, 9900],
    ]);
    assert.equal(q.onlyGoogle, 1);
    assert.equal(q.onlyBing, 0);
    assert.deepEqual(QUADRANT_NAMES, { topRight: "Strong on both", topLeft: "Better on Bing", bottomRight: "Better on Google", bottomLeft: "Weak on both" });
  });
});

describe("crawl", () => {
  it("errors by type, in a fixed order, from each day", () => {
    assert.deepEqual(ERROR_TYPES.map((t) => t.key), ["code4xx", "code5xx", "blockedByRobots", "dnsFailures", "timeouts"]);
    assert.deepEqual(errorDays([crawlDay("2026-12-01", { code4xx: 3, code5xx: 1, timeouts: 2 })])[0], { date: "2026-12-01", code4xx: 3, code5xx: 1, blockedByRobots: 2, dnsFailures: 0, timeouts: 2 });
  });

  it("the latest day, the last 28 days, and the index's move over six months", () => {
    const days = Array.from({ length: 40 }, (_, i) => crawlDay(new Date(Date.UTC(2026, 9, 25 + i)).toISOString().slice(0, 10), { inIndex: 300 + i, errors: i < 12 ? 100 : 1 }));
    const s = crawlSummary([...days].reverse());
    assert.equal(s.latest!.date, days[39].date);
    assert.equal(s.recent.days, 28);
    assert.equal(s.recent.errors, 28, "only the last 28 days");
    assert.deepEqual([s.indexFrom, s.indexTo], [300, 339]);
    assert.equal(crawlSummary([]).latest, null);
  });

  it("writes sizes and changes in words", () => {
    assert.equal(fileSize(20700), "20.2 KB");
    assert.equal(fileSize(0), "—");
    assert.deepEqual(change(75, 63), { text: "+12 (+19.0%)", dir: "up", percent: (12 / 63) * 100 });
    assert.equal(change(20, 25).text, "−5 (−20.0%)");
    assert.equal(change(5, 0).text, "New");
    assert.equal(change(4, 4).text, "No change");
  });
});

describe("submit to Bing", () => {
  it("suggests pages Google shows that Bing doesn't, then ones Bing shows far less, then linked ones missing from its top pages", () => {
    const b = bingMetrics({
      links: { totalPages: 2, pages: [{ url: "https://example.com/", count: 640 }, { url: "https://example.com/blog/tent-pegs", count: 30 }, { url: "https://example.com/gear/stoves", count: 90 }] },
    });
    const s = suggestUrls(searchBoth(), b);
    assert.deepEqual(
      s.map((x) => [x.url, x.why]),
      [
        ["https://example.com/gear/ultralight-backpacks", "not_on_bing"],
        ["https://example.com/blog/down-vs-synthetic", "not_on_bing"],
        ["https://example.com/gear/stoves", "linked"],
        ["https://example.com/blog/tent-pegs", "linked"],
      ],
      "most Google impressions first; shop.example.com, and pages Bing already has, are left out",
    );
    assert.equal(s[0].impressions, 27610);
    assert.equal(s[0].reason, "Not in Bing's results");
    assert.equal(s[2].reason, "90 links in, not in Bing's top pages");
    assert.deepEqual(suggestUrls(null, bingMetrics({ links: null })), []);
    assert.equal(suggestUrls(searchBoth(), b, 1).length, 1, "at most `limit`");
  });

  it("a page Bing shows far less than the rest of the site is suggested, with how much less", () => {
    const both = searchBoth();
    // Bing is 64,782 of 707,682 impressions site-wide (9.2%); this page gets 0.5% of its impressions from Bing.
    both.pages = [{ ...both.pages[0], page: "https://example.com/guides/tent-stakes-sizes", key: "example.com/guides/tent-stakes-sizes", parts: { google: { clicks: 20, impressions: 7410, ctr: 0, position: 6 }, bing: { clicks: 0, impressions: 37, ctr: 0, position: 9 } } }];
    const s = suggestUrls(both, bingMetrics({ links: null }));
    assert.deepEqual(s.map((x) => x.why), ["weak_on_bing"]);
    assert.equal(s[0].reason, "Bing shows it 18× less than the rest of the site");
  });

  it("reads a pasted list: each URL once, and the ones not on the site apart", () => {
    const r = readUrlList("https://example.com/a\nhttps://www.example.com/a/\n https://example.com/b, shop.example.com/x  not-a-url", BING_SITE);
    assert.deepEqual(r.urls, ["https://example.com/a", "https://example.com/b"]);
    assert.deepEqual(r.invalid, ["shop.example.com/x", "not-a-url"]);
    assert.deepEqual(readUrlList("   ", BING_SITE), { urls: [], invalid: [] });
    assert.deepEqual(chosenUrls(["https://example.com/a"], ["https://example.com/a/", "https://example.com/c"]), ["https://example.com/a", "https://example.com/c"]);
  });

  it("blocks a batch that's empty, has bad URLs, is too big or over the quota", () => {
    const quota = { daily: 3, monthly: 1300 };
    assert.equal(submitBlock(0, 0, quota), "empty");
    assert.equal(submitBlock(2, 1, quota), "invalid");
    assert.equal(submitBlock(501, 0, null), "too_many");
    assert.equal(submitBlock(4, 0, quota), "over_quota");
    assert.equal(submitBlock(1, 0, { daily: 0, monthly: 10 }), "no_quota");
    assert.equal(submitBlock(3, 0, quota), "none");
    assert.equal(submitBlock(3, 0, null), "none", "without a quota the server decides");
  });

  it("names how many URLs and what's left after them", () => {
    assert.deepEqual(quotaAfter({ daily: 100, monthly: 1300 }, 3), { daily: 97, monthly: 1297 });
    assert.deepEqual(quotaAfter({ daily: 2, monthly: 2 }, 3), { daily: 0, monthly: 0 });
    const w = submitConfirmText(3, BING_SITE, { daily: 100, monthly: 1300 });
    assert.equal(w.title, "Submit 3 URLs to Bing?");
    assert.equal(w.confirm, "Submit 3 URLs");
    assert.match(w.detail, /these 3 pages of example\.com/);
    assert.match(w.detail, /leaving 97 today and 1,297 this month/);
    assert.match(w.detail, /can't be taken back/);
    assert.equal(submitConfirmText(1, BING_SITE, null).title, "Submit 1 URL to Bing?");
    assert.match(submitConfirmText(1, BING_SITE, null).detail, /quota couldn't be read/);
  });
});

describe("AI Performance", () => {
  it("citations by intent, and each cited page's share", () => {
    assert.deepEqual(intentItems(AI), [
      { label: "Learn and Solve", value: 330 },
      { label: "Commercial", value: 207 },
    ]);
    assert.deepEqual(intentItems(null), []);
    const pages = citedPages(AI);
    assert.equal(pages[0].page, "https://example.com/guides/trail-running-shoes");
    assert.equal(pages[0].share.toFixed(3), (120 / 180).toFixed(3));
    assert.deepEqual(citedPages(null), []);
  });
});

describe("what a route answered", () => {
  it("data, a Bing state (with its own words), or a problem", () => {
    assert.ok("data" in readAnswer(true, { state: "ok", bingSite: BING_SITE }));
    const s = readAnswer(true, { state: "no_site", error: "no_site", message: "blog.example.com isn't …", match: { reason: "not_in_bing" } });
    assert.ok("state" in s && s.state.state === "no_site" && s.state.match?.reason === "not_in_bing");
    const nc = readAnswer(false, { state: "not_connected", error: "not_connected", message: "m" });
    assert.ok("state" in nc && nc.state.state === "not_connected");
    const google = readAnswer(false, { error: "not_connected", message: "Search Console isn't connected" });
    assert.ok("problem" in google && google.problem.code === "not_connected", "Search Console's errors have no state");
    assert.ok("problem" in readAnswer(false, null));
    assert.ok("problem" in readAnswer(true, { error: "x" }));
  });
});

describe("CSV", () => {
  it("each Bing query with Google's clicks and position beside it", () => {
    const c = queriesCsv(bingMetrics(), searchBoth());
    assert.equal(c.headers[0], "Query");
    assert.deepEqual(c.rows[0], ["best trail running shoes", 75, 2550, "2.94%", "3", "2", 63, 1284, 4.2]);
    assert.deepEqual(c.rows[2].slice(-2), ["", ""], "a query Google doesn't have");
  });
});

describe("Performance with Bing or Both", () => {
  it("Google keeps its own route; Bing and Both read the engine route", () => {
    assert.equal(metricsUrl("google", SITE), "/api/gsc/metrics?property=sc-domain%3Aexample.com");
    assert.equal(metricsUrl("both", SITE), "/api/search/metrics?property=sc-domain%3Aexample.com&engine=both");
    assert.equal(metricsUrl("bing", SITE), "/api/search/metrics?property=sc-domain%3Aexample.com&engine=bing");
  });

  it("Both: merged numbers with each engine's part; CTR and position as merged, not averaged", () => {
    const [clicks, impressions, ctr, position] = engineTiles(searchBoth());
    assert.equal(clicks.text, "19,740");
    assert.deepEqual(clicks.split, { google: 18420, bing: 1320 });
    assert.ok(clicks.adds);
    assert.equal(clicks.deltaWords, "Google up 12.4% · Bing up 12.5%");
    assert.deepEqual(impressions.split, { google: 642900, bing: 64782 });
    assert.equal(ctr.text, "2.79%", "19,740 ÷ 707,682");
    assert.notEqual(ctr.text, `${(((18420 / 642900 + 1320 / 64782) / 2) * 100).toFixed(2)}%`, "not the average of the two CTRs");
    assert.equal(ctr.adds, false);
    assert.equal(position.text, "13.9");
    assert.deepEqual(position.split, { google: 14.2, bing: 10.6 });
    assert.ok(position.lowerIsBetter);
    assert.equal(position.deltaWords, "Google improved 8.4% · Bing worsened 1.1%");
  });

  it("Bing alone: Bing's numbers, no split", () => {
    const tiles = engineTiles(searchBing());
    assert.equal(tiles[0].text, "1,320");
    assert.ok(tiles.every((t) => t.split === null && t.deltaWords === null));
    assert.equal(tiles[3].text, "10.6");
  });

  it("the map and the calendar take the merged rows; Bing missing is noticed", () => {
    assert.equal(asTopQueries(searchBoth().queries).length, 3);
    assert.equal(asTopQueries([{ ...searchBoth().queries[0], position: null }]).length, 0);
    assert.deepEqual(asDaily(searchBoth().daily)[0], { date: "2026-11-05", clicks: 640, impressions: 23000 });
    assert.deepEqual(engineDayPoints(searchBoth().daily, "impressions")[0], { date: "2026-11-05", google: 21000, bing: 2000 });
    assert.equal(bingMissing(searchBoth()), false);
    assert.equal(bingMissing(searchBothWithoutBing("not_connected", "m")), true);
    assert.equal(bingMissing(searchBing()), false);
  });
});
