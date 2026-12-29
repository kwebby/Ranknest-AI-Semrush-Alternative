// The insights maths (lib/gsc/insights/compute): ticker selection and its tie-breaks, the cause
// labels, "new" with a truncated previous window and with first-seen history, anonymized-query
// pages, the new-page-not-indexed selection, and the inspection budget against the shared counter.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { IndexationPage } from "@/lib/gsc/types";
import {
  ROW_CAP,
  addToTally,
  aggregate,
  aggregatePageRows,
  classifyNew,
  countEntries,
  coverageOf,
  datasetThrough,
  expectedDataThrough,
  firstDayWithImpressions,
  inspectCandidates,
  inspectionBudget,
  isSightingBurst,
  keepForTopUp,
  lastmodTrust,
  moveCause,
  newZeroImpressionUrls,
  pickMovers,
  pickNew,
  seenKeys,
  seenRowsFor,
  shiftCounts,
  sitemapHostAllowed,
  tallyToday,
  urlMatchKey,
  windowsEndingOn,
  type NotIndexedEntry,
  type Side,
} from "../compute";
import { ANONYMIZED_CUR, BASE, currentRows, pageRows, previousRows, row } from "./fixtures";

const side = (clicks: number, impressions: number, position: number | null): Side => ({
  clicks,
  impressions,
  position,
  ctr: impressions ? clicks / impressions : 0,
});

describe("windows and data-through", () => {
  it("lays the two windows out exactly as buildDataset does", () => {
    const w = windowsEndingOn("2026-10-03");
    assert.deepEqual(w, { prevStart: "2026-08-09", prevEnd: "2026-09-05", curStart: "2026-09-06", curEnd: "2026-10-03" });
  });

  it("measures 'a newer day' 3 days back, and reads a dataset's day off its generatedAt", () => {
    assert.equal(expectedDataThrough(Date.parse("2026-10-06T23:59:00Z")), "2026-10-03");
    assert.equal(expectedDataThrough(Date.parse("2026-03-02T00:10:00Z")), "2026-02-27");
    assert.equal(datasetThrough("2026-10-06T08:00:00.000Z"), "2026-10-03");
  });
});

describe("movers", () => {
  const { declining, increasing } = pickMovers(currentRows(), previousRows());

  it("ranks declines by clicks lost: 79 → 6 first, 3 → 0 last", () => {
    assert.deepEqual(
      declining.map((m) => `${m.query} ${m.prev.clicks}→${m.cur.clicks}`),
      [
        "best seo tools 79→6",
        "keyword research guide 49→5",
        "meta description length 33→10",
        "tie alpha 20→10",
        "tie beta 15→5",
        "tie gamma 15→5",
        "seo checklist 3→0",
      ],
    );
  });

  it("breaks ties on the bigger base, then impressions, then the text — never by percentage", () => {
    const ties = declining.filter((m) => m.delta === -10).map((m) => m.query);
    assert.deepEqual(ties, ["tie alpha", "tie beta", "tie gamma"], "alpha lost 10 of 20; beta and gamma 10 of 15, same impressions → by text");
  });

  it("ranks rises by clicks gained; a tie goes to the bigger current clicks", () => {
    assert.deepEqual(
      increasing.map((m) => `${m.query} +${m.delta}`),
      ["ai seo tools +43", "seo audit free +17", "llms txt generator +17"],
    );
  });

  it("leaves out unchanged queries and those under 3 clicks in both windows", () => {
    const all = [...declining, ...increasing].map((m) => m.query);
    assert.ok(!all.includes("steady keyword"));
    assert.ok(!all.includes("new topic alpha"), "0 → 2 clicks is noise");
    assert.ok(!all.includes("long tail one"));
  });

  it("aggregates a query across pages: clicks add up, position is impression-weighted, the top page is kept", () => {
    const ai = increasing[0];
    assert.equal(ai.cur.clicks, 48);
    assert.equal(ai.cur.impressions, 1100);
    assert.ok(Math.abs((ai.cur.position ?? 0) - (4 * 900 + 6 * 200) / 1100) < 1e-9);
    assert.equal(ai.page, `${BASE}/blog/ai-seo`);
  });

  it("labels the cause from the numbers", () => {
    const cause = Object.fromEntries([...declining, ...increasing].map((m) => [m.query, m.cause]));
    assert.equal(cause["best seo tools"], "ranking", "pos 3.1 → 7.4");
    assert.equal(cause["keyword research guide"], "demand", "steady position, impressions −60%");
    assert.equal(cause["meta description length"], "ctr", "steady position and impressions, CTR down");
    assert.equal(cause["seo checklist"], "mixed", "no position now: cannot tell");
    assert.equal(cause["ai seo tools"], "ranking", "pos 12 → 4.4");
    assert.equal(cause["seo audit free"], "demand", "impressions +120% at a steady position");
    assert.equal(cause["llms txt generator"], "mixed", "no previous position");
  });

  it("moveCause edge rules", () => {
    // A ranking loss that also lost impressions is still a ranking loss.
    assert.equal(moveCause(side(50, 1000, 3), side(10, 400, 8)), "ranking");
    // Position improved by more than a place while clicks fell: not one clear cause.
    assert.equal(moveCause(side(50, 1000, 8), side(10, 300, 4)), "mixed");
    // Small moves on every side: mixed.
    assert.equal(moveCause(side(50, 1000, 5), side(45, 900, 5.2)), "mixed");
    // CTR up at a steady position and demand.
    assert.equal(moveCause(side(10, 1000, 5), side(30, 1050, 5.3)), "ctr");
    assert.equal(moveCause(side(0, 0, null), side(10, 100, 3)), "mixed");
  });
});

describe("new keywords and pages", () => {
  it("picks queries absent before with ≥10 impressions, ranked by impressions", () => {
    const pick = pickNew(aggregate(currentRows(), "query"), aggregate(previousRows(), "query"), coverageOf(previousRows()));
    assert.deepEqual(pick.items.map((a) => `${a.key} ${a.impressions}`), ["llms txt generator 500", "new topic alpha 120", "new topic beta 40"]);
    assert.equal(pick.untrusted, 0);
  });

  it("only trusts 'absent' from a previous window cut at 25k rows when the impressions beat its smallest row", () => {
    const prev = previousRows();
    const filler = Array.from({ length: ROW_CAP - prev.length }, (_, i) => row(`filler ${i}`, "/f", 0, 12, 40));
    const previous = [...prev, ...filler];
    assert.equal(previous.length, ROW_CAP);
    const cov = coverageOf(previous);
    assert.deepEqual(cov, { truncated: true, floor: 12 });
    const current = [...currentRows(), row("maybe cut off", "/m", 0, 11, 30), row("clearly new", "/c", 1, 300, 9)];
    const pick = pickNew(aggregate(current, "query"), aggregate(previous, "query"), cov);
    assert.deepEqual(pick.items.map((a) => a.key), ["llms txt generator", "clearly new", "new topic alpha", "new topic beta"]);
    assert.equal(pick.untrusted, 1, "11 impressions is not above the 12 the cut-off window still returned");
    // The same query with a complete previous window is trusted.
    const complete = pickNew(aggregate(current, "query"), aggregate(prev, "query"), coverageOf(prev));
    assert.ok(complete.items.some((a) => a.key === "maybe cut off"));
  });

  it("drops a key first seen before the comparison started: it is back, not new", () => {
    const pick = pickNew(aggregate(currentRows(), "query"), aggregate(previousRows(), "query"), coverageOf(previousRows()), {
      seenBefore: (k) => k === "new topic alpha",
    });
    assert.deepEqual(pick.items.map((a) => a.key), ["llms txt generator", "new topic beta"]);
    assert.equal(pick.returning, 1);
  });

  it("judges a truncated window's floor per row: a keyword whose every row sat under it may have been cut", () => {
    // 25,000 rows, the smallest one 11 impressions: Google cut everything below.
    const prevRows = Array.from({ length: ROW_CAP }, (_, i) => row(`q${i}`, `/p${i % 50}`, 0, 11 + (i % 3), 9));
    const cov = coverageOf(prevRows);
    assert.deepEqual(cov, { truncated: true, floor: 11 });
    const prev = aggregate(prevRows, "query");
    // 10 pages × 10 impressions: 100 in all, yet no single row beat the floor.
    const spread = aggregate(Array.from({ length: 10 }, (_, i) => row("cut off keyword", `/c${i}`, 0, 10, 8)), "query");
    const pick = pickNew(spread, prev, cov);
    assert.deepEqual([pick.items.length, pick.untrusted], [0, 1]);
    assert.equal(spread.get("cut off keyword")?.rowMax, 10);
    // One row above the floor could not have been cut: new.
    const strong = aggregate([row("strong keyword", "/s", 0, 40, 6), row("strong keyword", "/t", 0, 5, 9)], "query");
    assert.deepEqual(pickNew(strong, prev, cov).items.map((a) => a.key), ["strong keyword"]);
  });

  it("counts a page fed only by anonymized queries as new when the ['page'] call is used", () => {
    const curPages = aggregatePageRows(pageRows(currentRows(), ANONYMIZED_CUR));
    const prevPages = aggregatePageRows(pageRows(previousRows()));
    const pick = pickNew(curPages, prevPages, coverageOf(pageRows(previousRows())));
    assert.deepEqual(
      pick.items.map((a) => `${a.key.replace(BASE, "")} ${a.impressions}`),
      ["/blog/llms-txt 500", "/tools/ai 200", "/blog/alpha 120", "/landing/only-anon 60", "/blog/beta 40"],
    );
    // From query×page rows alone the anonymized page does not exist.
    const fromRows = pickNew(aggregate(currentRows(), "page"), aggregate(previousRows(), "page"), coverageOf(previousRows()));
    assert.ok(!fromRows.items.some((a) => a.key.endsWith("/landing/only-anon")));
  });
});

describe("first seen", () => {
  const w = windowsEndingOn("2026-10-03");

  it("a first pass records 'on or before' dates, marked -baseline", () => {
    const rows = seenRowsFor(["a", "b"], ["b", "c"], w, { baseline: true, lastThrough: null });
    const by = Object.fromEntries(rows.map((r) => [r.key, r]));
    assert.deepEqual(by.a, { key: "a", firstSeen: w.curStart, lastSeen: w.curEnd, source: "gsc-baseline" });
    assert.deepEqual(by.b, { key: "b", firstSeen: w.prevStart, lastSeen: w.curEnd, source: "gsc-baseline" });
    assert.deepEqual(by.c, { key: "c", firstSeen: w.prevStart, lastSeen: w.prevEnd, source: "gsc-baseline" });
  });

  it("a later pass dates a newly seen key to the first day the last pass had not covered", () => {
    const rows = seenRowsFor(["a"], [], w, { baseline: false, lastThrough: "2026-10-01" });
    assert.deepEqual(rows[0], { key: "a", firstSeen: "2026-10-02", lastSeen: "2026-10-03", source: "gsc" });
    // A last pass from long ago: no earlier than the window's start.
    assert.equal(seenRowsFor(["a"], [], w, { baseline: false, lastThrough: "2026-01-01" })[0].firstSeen, w.curStart);
    // A re-run of the same day: the day itself.
    assert.equal(seenRowsFor(["a"], [], w, { baseline: false, lastThrough: "2026-10-03" })[0].firstSeen, "2026-10-03");
  });

  it("records only queries with a few impressions in either window, not the one-off long tail", () => {
    const cur = aggregate([row("steady", "/a", 2, 40, 3), row("one-off now", "/b", 0, 1, 40), row("back again", "/c", 0, 5, 20)], "query");
    const prev = aggregate([row("steady", "/a", 3, 50, 3), row("one-off then", "/d", 0, 2, 45), row("back again", "/c", 0, 1, 30)], "query");
    const keys = seenKeys(cur, prev);
    assert.deepEqual(keys.cur.sort(), ["back again", "steady"]);
    assert.deepEqual(keys.prev.sort(), ["back again", "steady"], "kept in both windows once either window has 3 impressions");
  });

  it("takes a burst of first sightings in one pass as the list read more fully, not as new pages", () => {
    assert.equal(isSightingBurst(12, 100), false, "a dozen new posts on a 100-page site are new");
    assert.equal(isSightingBurst(24, 30), false, "under 25 is never a burst");
    assert.equal(isSightingBurst(32, 35), true, "a child sitemap that failed last time and answered now");
    assert.equal(isSightingBurst(150, 1000), true);
    assert.equal(isSightingBurst(150, 2000), false, "under a tenth of a big list: a busy day of publishing");
  });

  it("reads the first day with impressions off a 56-day series", () => {
    const series = Array.from({ length: 56 }, (_, i) => (i >= 40 ? 3 : 0));
    assert.equal(firstDayWithImpressions(series, w.prevStart), "2026-09-18");
    assert.equal(firstDayWithImpressions(series.map(() => 0), w.prevStart), null);
  });
});

describe("new pages not indexed", () => {
  const now = Date.parse("2026-10-06T12:00:00Z");
  const day = (n: number) => now - n * 86_400_000;
  const universe = [
    { url: `${BASE}/blog/new-a`, lastmod: day(2), firstSeen: null, trusted: false },
    { url: `${BASE}/blog/new-b`, lastmod: day(5), firstSeen: null, trusted: false },
    { url: `${BASE}/blog/seo-tools`, lastmod: day(1), firstSeen: null, trusted: false },
    { url: `${BASE}/old`, lastmod: Date.parse("2025-01-01"), firstSeen: null, trusted: false },
    { url: `${BASE}/no-lastmod-baseline`, lastmod: null, firstSeen: "2026-10-05", trusted: false },
    { url: `${BASE}/no-lastmod-seen`, lastmod: null, firstSeen: "2026-10-04", trusted: true },
    { url: `${BASE}/future`, lastmod: now + 30 * 86_400_000, firstSeen: null, trusted: false },
  ];
  const impressions = new Map([[urlMatchKey(`http://www.example.com/blog/seo-tools/`), 80]]);

  it("keeps recent pages (lastmod or a real first sighting ≤ 14 days) with no impressions, newest first", () => {
    const fresh = newZeroImpressionUrls(universe, (u) => impressions.get(urlMatchKey(u)) ?? 0, now);
    assert.deepEqual(
      fresh.map((f) => f.url.replace(BASE, "")),
      ["/future", "/blog/new-a", "/no-lastmod-seen", "/blog/new-b"],
      "a future lastmod counts as today; a baseline first sighting is not 'new'; www/http/slash do not hide impressions",
    );
  });

  it("classifies by Google's answer and picks never-inspected pages first, then stale 'not indexed'", () => {
    const fresh = newZeroImpressionUrls(universe, (u) => impressions.get(urlMatchKey(u)) ?? 0, now);
    const page = (url: string, coverageState: string, inspectedAt: string): IndexationPage => ({
      url,
      inSitemap: true,
      impressions: 0,
      clicks: 0,
      status: "unknown",
      coverageState,
      inspectedAt,
    });
    const inspections = new Map<string, IndexationPage>([
      [`${BASE}/blog/new-a`, page(`${BASE}/blog/new-a`, "Discovered - currently not indexed", new Date(day(10)).toISOString())],
      [`${BASE}/blog/new-b`, page(`${BASE}/blog/new-b`, "Submitted and indexed", new Date(day(1)).toISOString())],
    ]);
    const entries = classifyNew(fresh, inspections);
    assert.deepEqual(
      entries.map((e) => `${e.url.replace(BASE, "")} ${e.status}`),
      ["/future pending", "/blog/new-a not_indexed", "/no-lastmod-seen pending", "/blog/new-b indexed"],
    );
    assert.equal(entries[1].coverageState, "Discovered - currently not indexed");
    assert.deepEqual(
      inspectCandidates(entries, now).map((u) => u.replace(BASE, "")),
      ["/future", "/no-lastmod-seen", "/blog/new-a"],
      "new-a was checked 10 days ago: due again after the pending ones; new-b is indexed",
    );
  });

  it("matches URLs across www, scheme, trailing slash and fragment only", () => {
    assert.equal(urlMatchKey("http://WWW.Example.com/a/"), urlMatchKey("https://example.com/a#x"));
    assert.notEqual(urlMatchKey("https://example.com/a"), urlMatchKey("https://example.com/b"));
    assert.equal(urlMatchKey("https://example.com/"), "example.com");
  });

  it("matches a sitemap's lower-case percent-escapes with Google's upper-case ones (and the raw form)", () => {
    const raw = urlMatchKey("https://example.com/café?q=caf%c3%a9");
    assert.equal(urlMatchKey("https://example.com/caf%C3%A9?q=caf%C3%A9"), raw);
    assert.equal(urlMatchKey("https://example.com/caf%c3%a9?q=caf%c3%a9"), raw);
    assert.notEqual(urlMatchKey("https://example.com/caf%C3%A8"), raw);
  });

  it("does not trust <lastmod> when the sitemap stamps it: every URL 'modified' now, or at build time", () => {
    const at = (n: number) => now - n * 86_400_000;
    // spatie/laravel-sitemap's now(), Next's new Date(): 400 years-old URLs all stamped this minute.
    const flood = lastmodTrust(Array.from({ length: 400 }, () => now - 1000), now);
    assert.deepEqual([flood.trusted, flood.reason, flood.recent, flood.total], [false, "recent", 400, 400]);
    assert.equal(lastmodTrust(Array.from({ length: 400 }, () => Date.parse(new Date(now).toISOString().slice(0, 10))), now).trusted, false, "today's date, no time");
    // A static build three days ago: one stamp on every page of a small site.
    const build = Date.parse("2026-10-03T14:22:07Z");
    assert.deepEqual(lastmodTrust([...Array(8).fill(build), at(400), at(500)], now), { trusted: false, recent: 8, total: 10, reason: "stamped", stamped: 8 });
    assert.equal(lastmodTrust(Array.from({ length: 12 }, () => now + 60_000), now).reason, "stamped", "a small site stamped as served");
    // Honest dates stay trusted: a news site at 100 a day over a 5,000-URL list read newest first…
    const news = Array.from({ length: 5000 }, (_, i) => (i < 1400 ? at(i / 100) : at(14 + i / 100)));
    assert.equal(lastmodTrust(news, now).trusted, true);
    // …a shop that added 15 products yesterday, and a handful of fresh pages on a tiny site.
    assert.equal(lastmodTrust([...Array(15).fill(Date.parse(new Date(at(1)).toISOString().slice(0, 10))), null], now).trusted, true);
    assert.equal(lastmodTrust([now - 1000, now - 2000, now - 3000, at(300), at(301), null], now).trusted, true, "three is too few to call a stamp");
    assert.equal(lastmodTrust([], now).trusted, true);
  });

  it("with <lastmod> not trusted, finds new pages from real first sightings only (5,000 URLs stamped now: none)", () => {
    const stamped = Array.from({ length: 5000 }, (_, i) => ({ url: `${BASE}/p/${i}`, lastmod: now, firstSeen: "2024-01-01", trusted: false }));
    const trust = lastmodTrust(stamped.map((u) => u.lastmod), now);
    assert.equal(trust.trusted, false);
    assert.equal(newZeroImpressionUrls(stamped, () => 0, now, { lastmod: trust.trusted }).length, 0);
    assert.equal(newZeroImpressionUrls(stamped, () => 0, now).length, 0, "the same check by default");
    const fresh = newZeroImpressionUrls(universe, (u) => impressions.get(urlMatchKey(u)) ?? 0, now, { lastmod: false });
    assert.deepEqual(fresh.map((f) => f.url.replace(BASE, "")), ["/no-lastmod-seen"]);
  });

  it("says what made each page new: a real first sighting, or <lastmod> alone", () => {
    const fresh = newZeroImpressionUrls(universe, (u) => impressions.get(urlMatchKey(u)) ?? 0, now);
    assert.deepEqual(
      Object.fromEntries(fresh.map((f) => [f.url.replace(BASE, ""), f.basis])),
      { "/future": "lastmod", "/blog/new-a": "lastmod", "/no-lastmod-seen": "seen", "/blog/new-b": "lastmod" },
    );
    const both = newZeroImpressionUrls([{ url: `${BASE}/x`, lastmod: day(1), firstSeen: "2026-10-03", trusted: true }], () => 0, now);
    assert.deepEqual(both, [{ url: `${BASE}/x`, at: day(1), basis: "seen" }], "seen appearing beats an edit date");
    assert.equal(classifyNew(both, new Map())[0].basis, "seen", "kept through classification");
  });

  it("counts the whole list, keeps only what a top-up needs, and moves the counts by what a top-up changed", () => {
    const entries: NotIndexedEntry[] = [
      ...Array.from({ length: 300 }, (_, i): NotIndexedEntry => ({ url: `${BASE}/p/${i}`, at: day(1) - i, status: "pending", basis: "lastmod" })),
      ...Array.from({ length: 150 }, (_, i): NotIndexedEntry => ({
        url: `${BASE}/n/${i}`,
        at: day(2) - i,
        status: "not_indexed",
        basis: i % 2 ? "seen" : "lastmod",
        inspectedAt: new Date(day(1)).toISOString(),
      })),
    ];
    const total = countEntries(entries);
    assert.deepEqual(total, { not_indexed: { seen: 75, lastmod: 75 }, indexed: { seen: 0, lastmod: 0 }, pending: { seen: 0, lastmod: 300 } });
    const kept = keepForTopUp(entries, now, 200);
    assert.equal(kept.length, 200);
    assert.ok(kept.some((e) => e.url === `${BASE}/n/0`), "the newest confirmed page stays even when 300 pending pages are newer");
    assert.equal(kept.filter((e) => e.status === "pending").length, 199, "then what a top-up inspects next");
    assert.equal(keepForTopUp(entries.slice(0, 5), now, 200).length, 5);

    // A top-up inspects ten kept pages: four indexed, six not.
    const after = kept.map((e, i): NotIndexedEntry => (e.status === "pending" && i < 11 ? { ...e, status: i % 2 ? "indexed" : "not_indexed" } : e));
    const moved = shiftCounts(total, kept, after);
    const changed = after.filter((e, i) => e.status !== kept[i].status);
    assert.equal(moved.pending.lastmod, 300 - changed.length);
    assert.equal(moved.not_indexed.lastmod + moved.indexed.lastmod, 75 + changed.length);
    assert.equal(moved.not_indexed.seen, 75, "untouched");
  });

  it("fetches child sitemaps only on the property's own host or a subdomain", () => {
    const ok = sitemapHostAllowed("sc-domain:example.com");
    assert.ok(ok("https://example.com/a.xml") && ok("https://www.example.com/a.xml") && ok("http://blog.example.com/a.xml"));
    assert.ok(!ok("https://evil-example.com/a.xml") && !ok("https://example.com.evil.net/a.xml") && !ok("ftp://example.com/a.xml") && !ok("not a url"));
    const prefix = sitemapHostAllowed("https://www.shop.example.org/");
    assert.ok(prefix("https://shop.example.org/s.xml") && prefix("https://cdn.shop.example.org/s.xml"));
    assert.ok(!prefix("https://example.org/s.xml"));
  });
});

describe("inspection budget", () => {
  it("is at most 10 per open, 50 a day, and what is left of the shared 2,000", () => {
    assert.equal(inspectionBudget({ insightsUsedToday: 0, sharedUsedToday: 0, sharedLimit: 2000 }), 10);
    assert.equal(inspectionBudget({ insightsUsedToday: 45, sharedUsedToday: 0, sharedLimit: 2000 }), 5);
    assert.equal(inspectionBudget({ insightsUsedToday: 50, sharedUsedToday: 0, sharedLimit: 2000 }), 0);
    assert.equal(inspectionBudget({ insightsUsedToday: 0, sharedUsedToday: 1997, sharedLimit: 2000 }), 3, "the Indexation page spent the rest");
    assert.equal(inspectionBudget({ insightsUsedToday: 0, sharedUsedToday: 2400, sharedLimit: 2000 }), 0);
    assert.equal(inspectionBudget({ insightsUsedToday: Number.NaN, sharedUsedToday: 0, sharedLimit: 2000 }), 0, "a NaN tally closes it");
  });

  it("keeps the dashboard's own tally per UTC day", () => {
    const t = addToTally(undefined, "2026-10-06", 10);
    assert.deepEqual(t, { day: "2026-10-06", count: 10 });
    assert.equal(tallyToday(addToTally(t, "2026-10-06", 4), "2026-10-06"), 14);
    assert.equal(tallyToday(t, "2026-10-07"), 0, "a new day starts at zero");
    assert.deepEqual(addToTally(t, "2026-10-07", 3), { day: "2026-10-07", count: 3 });
  });
});
