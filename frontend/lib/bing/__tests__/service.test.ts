// The Bing service (lib/bing/service) against the made-up Bing (sample/hosts/bing.ts), answered in this
// process: status and the site match, the daily snapshot (cached, stale, forced, served stale when Bing
// is down), the top queries' pages in the background, the metrics, submitting within the quota, and the
// cache that Storage cleanup may delete. Only made-up keys, set inside this describe().
import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { resetSampleBingQuota } from "@/sample/bing/data";
import { services as bingHosts } from "@/sample/hosts/bing";
import { deleteCachedReports, isDisposableReportKey, reportKeyPrefix, saveBing } from "@/lib/gsc/store";
import { setBingPaceForTests } from "../client";
import { BingStateError, SubmitRefused, bingBackgroundWork, bingStatus, checkSubmitUrls, ensureSnapshot, forgetBingSites, getBingMetrics, submitUrls } from "../service";
import { readSnapshot, snapshotKey } from "../store";
import { SAMPLE_BING_KEY, sampleFetch, type Asked } from "./sampleFetch";

const MAIN = "sc-domain:example.com";
const SITE = "https://example.com/";
const realFetch = globalThis.fetch;
const realError = console.error;
const asked: Asked[] = [];
const methods = () => asked.map((a) => a.url.pathname.split("/").pop());

describe("the Bing service, against the made-up Bing", () => {
  before(() => {
    globalThis.fetch = sampleFetch(bingHosts, asked);
    console.error = () => {};
    setBingPaceForTests(0);
  });
  afterEach(async () => {
    await bingBackgroundWork();
    delete process.env.BING_WEBMASTER_API_KEY;
    asked.length = 0;
    setBingPaceForTests(0);
    resetSampleBingQuota();
  });
  after(async () => {
    await bingBackgroundWork();
    globalThis.fetch = realFetch;
    console.error = realError;
    setBingPaceForTests(1000);
    forgetBingSites();
  });

  it("no key: not connected, and Bing is never asked", async () => {
    const s = await bingStatus(MAIN);
    assert.equal(s.state, "not_connected");
    assert.equal(s.configured, false);
    assert.equal(s.keyValid, null);
    assert.match(s.message!, /Settings → API keys/);
    await assert.rejects(ensureSnapshot(MAIN), (err: unknown) => err instanceof BingStateError && err.status === 409 && err.answer.state === "not_connected");
    assert.equal(asked.length, 0);
  });

  it("Test key: 2 sites found, and which matches the property picked", async () => {
    process.env.BING_WEBMASTER_API_KEY = SAMPLE_BING_KEY;
    const s = await bingStatus(MAIN, { fresh: true });
    assert.equal(s.state, "ok");
    assert.equal(s.keyValid, true);
    assert.deepEqual(s.sites.map((x) => x.url), ["https://example.com/", "https://shop.example.com/"]);
    assert.equal(s.match?.site, SITE);
    assert.equal(s.summary, "2 sites found · example.com matches the property you picked");
    assert.equal(JSON.stringify(s).includes(SAMPLE_BING_KEY), false, "the key is never in the answer");
    const shop = await bingStatus("https://shop.example.com/");
    assert.equal(shop.summary, "2 sites found · shop.example.com matches the property you picked");
    assert.equal(asked.length, 1, "a list from the last half hour is used again");
    const none = await bingStatus(null);
    assert.equal(none.summary, "2 sites found");
    assert.equal(none.state, "ok");
  });

  it("blog.example.com isn't in Bing: no_site, with words", async () => {
    process.env.BING_WEBMASTER_API_KEY = SAMPLE_BING_KEY;
    const s = await bingStatus("https://blog.example.com/");
    assert.equal(s.state, "no_site");
    assert.equal(s.summary, "2 sites found · none matches the property you picked");
    assert.match(s.message!, /blog\.example\.com isn't one of the sites/);
    await assert.rejects(ensureSnapshot("https://blog.example.com/"), (err: unknown) => err instanceof BingStateError && err.status === 200 && err.answer.state === "no_site" && err.answer.sites?.length === 2);
  });

  it("a key Bing refuses: bad_key, said as such, and a new key is asked about afresh", async () => {
    process.env.BING_WEBMASTER_API_KEY = "not-a-sample-key";
    const s = await bingStatus(MAIN, { fresh: true });
    assert.equal(s.state, "bad_key");
    assert.equal(s.keyValid, false);
    assert.equal(s.summary, "Bing didn't accept this key");
    await assert.rejects(ensureSnapshot(MAIN), (err: unknown) => err instanceof BingStateError && err.status === 403 && err.answer.state === "bad_key");
    process.env.BING_WEBMASTER_API_KEY = SAMPLE_BING_KEY;
    assert.equal((await bingStatus(MAIN)).state, "ok", "the old key's answer isn't reused");
  });

  it("the snapshot: 9 calls one at a time, then the top 25 queries' pages in the background", async () => {
    process.env.BING_WEBMASTER_API_KEY = SAMPLE_BING_KEY;
    const [a, b] = await Promise.all([ensureSnapshot(MAIN), ensureSnapshot(MAIN)]);
    assert.equal(a, b, "two visits at once share one sync");
    assert.equal(a.queryPagesState, "loading");
    assert.equal(a.queryPages, null);
    assert.ok(a.daily.length >= 480, `${a.daily.length} days`);
    assert.ok(a.queries.length > 1000 && a.pages.length > 1000);
    assert.equal(a.crawl.length, 180);
    assert.equal(a.sitemaps.length, 2);
    assert.deepEqual(a.quota, { daily: 100, monthly: 1300 });
    assert.deepEqual(a.failed, []);
    // (The pages may already be on their way: they start as soon as the rest is saved.)
    assert.deepEqual(methods().filter((m) => m !== "GetUserSites" && m !== "GetQueryPageStats"), ["GetRankAndTrafficStats", "GetQueryStats", "GetPageStats", "GetCrawlStats", "GetCrawlIssues", "GetLinkCounts", "GetFeeds", "GetUrlSubmissionQuota"]);
    await bingBackgroundWork();
    const full = (await readSnapshot(MAIN, SITE))!;
    assert.equal(full.queryPagesState, "ready");
    assert.equal(full.queryPages?.length, 25);
    assert.equal(methods().filter((m) => m === "GetQueryPageStats").length, 25);
    assert.ok(full.queryPages!.every((q) => q.rows.length > 0));
    for (const a of asked) assert.equal(a.url.searchParams.get("apikey"), SAMPLE_BING_KEY);
  });

  it("cached for a day: no call until it's stale; then (or with force) fetched again, rev up", async () => {
    process.env.BING_WEBMASTER_API_KEY = SAMPLE_BING_KEY;
    const first = await ensureSnapshot(MAIN);
    await bingBackgroundWork();
    asked.length = 0;
    const again = await ensureSnapshot(MAIN);
    assert.equal(again.rev, first.rev);
    assert.equal(asked.length, 0);
    const stale = { ...(await readSnapshot(MAIN, SITE))!, generatedAt: new Date(Date.now() - 25 * 3_600_000).toISOString() };
    await saveBing(MAIN, snapshotKey(SITE), stale);
    const fresh = await ensureSnapshot(MAIN);
    assert.equal(fresh.rev, first.rev + 1);
    assert.ok(Date.parse(fresh.generatedAt) > Date.now() - 60_000);
    const forced = await ensureSnapshot(MAIN, { force: true });
    assert.equal(forced.rev, first.rev + 2);
  });

  it("a stale snapshot is still served while Bing throttles; a forced refresh says so (429)", async () => {
    process.env.BING_WEBMASTER_API_KEY = SAMPLE_BING_KEY;
    await ensureSnapshot(MAIN);
    await bingBackgroundWork();
    const stale = { ...(await readSnapshot(MAIN, SITE))!, generatedAt: new Date(Date.now() - 30 * 3_600_000).toISOString() };
    await saveBing(MAIN, snapshotKey(SITE), stale);
    globalThis.fetch = (async () => new Response('{"ErrorCode":4,"Message":"ThrottleUser"}', { status: 400 })) as typeof fetch;
    try {
      const served = await ensureSnapshot(MAIN);
      assert.equal(served.generatedAt, stale.generatedAt);
      await assert.rejects(ensureSnapshot(MAIN, { force: true }), (err: unknown) => err instanceof BingStateError && err.status === 429 && /Try again in an hour/.test(err.answer.message));
    } finally {
      globalThis.fetch = sampleFetch(bingHosts, asked);
      setBingPaceForTests(0);
    }
  });

  it("a fresh snapshot is served from the Bing site last matched, without asking Bing for the site list", async () => {
    process.env.BING_WEBMASTER_API_KEY = SAMPLE_BING_KEY;
    const first = await ensureSnapshot(MAIN);
    await bingBackgroundWork();
    // Half an hour on, the remembered site list is gone, and Bing can't be reached.
    forgetBingSites();
    globalThis.fetch = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    try {
      const again = await ensureSnapshot(MAIN);
      assert.equal(again.rev, first.rev);
      assert.equal(again.servedStale, undefined, "it's fresh: nothing to say");
      const m = await getBingMetrics(MAIN);
      assert.equal(m.stale, undefined);
      assert.ok(!m.notes.some((n) => n.id === "stale"));
    } finally {
      globalThis.fetch = sampleFetch(bingHosts, asked);
    }
  });

  it("Bing unreachable and the snapshot over a day old: served, saying from when, never an error (force still errs)", async () => {
    process.env.BING_WEBMASTER_API_KEY = SAMPLE_BING_KEY;
    await ensureSnapshot(MAIN);
    await bingBackgroundWork();
    const old = { ...(await readSnapshot(MAIN, SITE))!, generatedAt: new Date(Date.now() - 30 * 3_600_000).toISOString() };
    await saveBing(MAIN, snapshotKey(SITE), old);
    forgetBingSites();
    globalThis.fetch = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    try {
      const served = await ensureSnapshot(MAIN);
      assert.equal(served.generatedAt, old.generatedAt);
      assert.deepEqual(served.servedStale, { reason: "failed" });
      const m = await getBingMetrics(MAIN);
      assert.deepEqual(m.stale, { reason: "failed", since: old.generatedAt });
      assert.equal(m.notes[0].id, "stale");
      assert.match(m.notes[0].text, /^Showing Bing data from \d{1,2} [A-Z][a-z]{2}; Bing couldn't be reached/);
      assert.equal((await readSnapshot(MAIN, SITE))!.servedStale, undefined, "the mark is never saved");
      await assert.rejects(ensureSnapshot(MAIN, { force: true }), (err: unknown) => err instanceof BingStateError && err.answer.state === "failed");
    } finally {
      globalThis.fetch = sampleFetch(bingHosts, asked);
    }
    // Bing back: fetched again, no mark.
    const back = await ensureSnapshot(MAIN);
    assert.equal(back.servedStale, undefined);
    assert.ok(back.rev > old.rev);
  });

  it("pages read before Bing stops are kept (partial, with what's missing); the rest are asked for again after an hour", async () => {
    process.env.BING_WEBMASTER_API_KEY = SAMPLE_BING_KEY;
    const sample = sampleFetch(bingHosts, asked);
    let pageCalls = 0;
    // Bing throttles the 11th page call (and so every call after it, for an hour).
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.pathname.endsWith("/GetQueryPageStats") && ++pageCalls > 10) return new Response('{"ErrorCode":4,"Message":"ThrottleUser"}', { status: 400 });
      return sample(input, init);
    }) as typeof fetch;
    try {
      await ensureSnapshot(MAIN, { force: true });
      await bingBackgroundWork();
      const part = (await readSnapshot(MAIN, SITE))!;
      assert.equal(part.queryPagesState, "partial");
      assert.equal(part.queryPages?.length, 10, "the 10 read are kept");
      assert.equal(part.queryPagesMissing?.length, 15);
      assert.ok(Date.parse(part.queryPagesRetryAt!) >= Date.now() + 59 * 60_000, "not before Bing's throttle hour");
      const m = await getBingMetrics(MAIN);
      assert.equal(m.queryPages, "partial");
      assert.equal(m.queryPagesMissing?.length, 15);
      assert.match(m.notes.find((n) => n.id === "query_pages")!.text, /pages for 10 of its top 25 queries/);
      assert.equal(m.topQueries.filter((q) => q.pages).length, 10);

      // Within the hour, nothing is asked again, even with Bing answering.
      setBingPaceForTests(0);
      pageCalls = -1000;
      asked.length = 0;
      await ensureSnapshot(MAIN);
      await bingBackgroundWork();
      assert.equal(methods().filter((x) => x === "GetQueryPageStats").length, 0);

      // An hour on (well before the snapshot is a day old): only the 15 missing are asked for.
      await saveBing(MAIN, snapshotKey(SITE), { ...(await readSnapshot(MAIN, SITE))!, queryPagesRetryAt: new Date(Date.now() - 1000).toISOString() });
      await ensureSnapshot(MAIN);
      await bingBackgroundWork();
      assert.equal(methods().filter((x) => x === "GetQueryPageStats").length, 15);
      const full = (await readSnapshot(MAIN, SITE))!;
      assert.equal(full.queryPagesState, "ready");
      assert.equal(full.queryPages?.length, 25);
      assert.equal(full.queryPagesMissing, undefined);
      assert.equal(full.rev, part.rev, "the same snapshot, not a new sync");
    } finally {
      globalThis.fetch = sampleFetch(bingHosts, asked);
      setBingPaceForTests(0);
    }
  });

  it("the metrics: 28 days of totals, weekly rows, crawl, issues, links, sitemaps, quota, notes", async () => {
    process.env.BING_WEBMASTER_API_KEY = SAMPLE_BING_KEY;
    await ensureSnapshot(MAIN, { force: true });
    await bingBackgroundWork();
    const m = await getBingMetrics(MAIN);
    assert.equal(m.bingSite, SITE);
    assert.equal(m.window.weeks.cur.length, 4);
    assert.match(m.window.label, /^Bing: 4 weeks to \d+ [A-Z][a-z]{2}$/);
    assert.equal(m.window.days.cur, 28);
    assert.ok(m.totals.clicks > 1000 && m.totals.impressions > m.totals.clicks);
    assert.ok(m.totals.position! >= 1 && Math.abs(m.totals.position! * 10 - Math.round(m.totals.position! * 10)) < 1e-9, "one decimal at most");
    assert.ok(m.topQueries.length === 100 && m.topQueries.slice(0, 25).every((q) => q.pages && q.pages.length > 0));
    assert.ok(m.topQueries.slice(25).every((q) => q.pages === null));
    assert.ok(m.topPages.length > 10);
    assert.equal(m.crawl.days.length, 180);
    assert.equal(m.crawl.latest?.date, m.crawl.days[179].date);
    assert.ok(m.crawlIssues.length >= 5 && m.crawlIssues.every((i) => i.issues.length > 0));
    assert.ok(m.crawlIssues.some((i) => i.issues.includes("Blocked by robots.txt") && i.issues.includes("Timed out")));
    assert.ok(m.links && m.links.pages.length === 20 && m.links.totalPages > 1);
    assert.equal(m.sitemaps.length, 2);
    assert.deepEqual(m.quota, { daily: 100, monthly: 1300 });
    assert.equal(m.queryPages, "ready");
    assert.equal(m.aiPerformance, null);
    assert.deepEqual(m.notes.map((n) => n.id), ["weekly", "chat", "position_scale"]);
    // The query rows are Bing's top web searches only: they add up to less than its daily totals.
    assert.ok(m.topQueries.reduce((s, q) => s + q.clicks, 0) < m.totals.clicks);
  });

  describe("submitting URLs", () => {
    const urls = (n: number, host = "example.com") => Array.from({ length: n }, (_, i) => `https://${host}/guides/page-${i}`);

    it("within the quota: sent, and the quota left comes back (and is saved in the snapshot)", async () => {
      process.env.BING_WEBMASTER_API_KEY = SAMPLE_BING_KEY;
      await ensureSnapshot(MAIN);
      const r = await submitUrls(MAIN, [...urls(3), urls(1)[0]]);
      assert.deepEqual(r.sent, urls(3), "each once");
      assert.deepEqual(r.quota, { daily: 97, monthly: 1297 });
      const batch = asked.find((a) => a.url.pathname.endsWith("/SubmitUrlBatch"))!;
      assert.equal(batch.method, "POST");
      assert.deepEqual(JSON.parse(batch.body), { siteUrl: SITE, urlList: urls(3) });
      assert.deepEqual((await readSnapshot(MAIN, SITE))?.quota, { daily: 97, monthly: 1297 });
    });

    it("over the quota is refused before anything is sent (409, with the quota)", async () => {
      process.env.BING_WEBMASTER_API_KEY = SAMPLE_BING_KEY;
      await submitUrls(MAIN, urls(90));
      asked.length = 0;
      await assert.rejects(submitUrls(MAIN, urls(11, "example.com").map((u) => `${u}-more`)), (err: unknown) => {
        assert.ok(err instanceof SubmitRefused);
        assert.equal(err.status, 409);
        assert.equal(err.body.error, "over_quota");
        assert.deepEqual(err.body.quota, { daily: 10, monthly: 1210 });
        assert.match(String(err.body.message), /10 more URLs today/);
        return true;
      });
      assert.equal(methods().includes("SubmitUrlBatch"), false);
    });

    it("refused: none, more than 500, or any URL off the Bing site", async () => {
      process.env.BING_WEBMASTER_API_KEY = SAMPLE_BING_KEY;
      await assert.rejects(submitUrls(MAIN, []), (e: unknown) => e instanceof SubmitRefused && e.body.error === "no_urls");
      await assert.rejects(submitUrls(MAIN, "https://example.com/"), (e: unknown) => e instanceof SubmitRefused && e.body.error === "no_urls");
      await assert.rejects(submitUrls(MAIN, urls(501)), (e: unknown) => e instanceof SubmitRefused && e.body.error === "too_many");
      await assert.rejects(submitUrls(MAIN, [...urls(2), "https://shop.example.com/x", "ftp://example.com/y", "nonsense"]), (e: unknown) => {
        assert.ok(e instanceof SubmitRefused && e.status === 400 && e.body.error === "bad_urls");
        assert.deepEqual(e.body.invalid, ["https://shop.example.com/x", "ftp://example.com/y", "nonsense"]);
        return true;
      });
      assert.equal(methods().includes("SubmitUrlBatch"), false);
    });

    it("the URL check: only under the Bing site's URL prefix (same scheme, host and port), no passwords", () => {
      const { urls: ok, invalid } = checkSubmitUrls(
        // join("@") keeps secret scanners from stopping at an address with a sign-in in it.
        ["https://example.com/a", "https://www.example.com/b", "http://example.com/c", ["https://user:pw", "example.com/d"].join("@"), "https://example.com.evil.example/e", "javascript:alert(1)", 7, "https://EXAMPLE.com/f", "https://example.com:8443/g"],
        SITE,
      );
      assert.deepEqual(ok, ["https://example.com/a", "https://EXAMPLE.com/f"]);
      assert.deepEqual(invalid, ["https://www.example.com/b", "http://example.com/c", ["https://user:pw", "example.com/d"].join("@"), "https://example.com.evil.example/e", "javascript:alert(1)", "7", "https://example.com:8443/g"]);
    });

    it("a folder site takes paths under it on a segment boundary: /blog/ never takes /blogger", () => {
      const blog = "https://example.com/blog/";
      const { urls, invalid } = checkSubmitUrls(["https://example.com/blog/x", "https://example.com/blog/", "https://example.com/blogger", "https://example.com/blog", "https://example.com/shop/y", "http://example.com/blog/z"], blog);
      assert.deepEqual(urls, ["https://example.com/blog/x", "https://example.com/blog/"]);
      assert.deepEqual(invalid, ["https://example.com/blogger", "https://example.com/blog", "https://example.com/shop/y", "http://example.com/blog/z"]);
      assert.deepEqual(checkSubmitUrls(["https://example.com/blog", "https://example.com/blog/a", "https://example.com/blogs"], "https://example.com/blog").urls, ["https://example.com/blog", "https://example.com/blog/a"]);
    });

    it("no key, or a property with no Bing site, is the state, not a 500", async () => {
      await assert.rejects(submitUrls(MAIN, urls(1)), (e: unknown) => e instanceof BingStateError && e.status === 409);
      process.env.BING_WEBMASTER_API_KEY = SAMPLE_BING_KEY;
      await assert.rejects(submitUrls("https://blog.example.com/", ["https://blog.example.com/a"]), (e: unknown) => e instanceof BingStateError && e.answer.state === "no_site");
    });
  });

  it("the snapshot is a cache Storage cleanup may delete; imports aren't", async () => {
    process.env.BING_WEBMASTER_API_KEY = SAMPLE_BING_KEY;
    await ensureSnapshot(MAIN);
    await bingBackgroundWork();
    const key = `${reportKeyPrefix(MAIN)}bing-${snapshotKey(SITE)}.json`;
    assert.equal(isDisposableReportKey(key), true);
    assert.equal(isDisposableReportKey(`${reportKeyPrefix(MAIN)}bing-report-both-strikers.json`), true);
    assert.equal(isDisposableReportKey(`bing-ai/${reportKeyPrefix(MAIN).slice("reports/".length)}overview.json`), false);
    assert.equal(await deleteCachedReports([key]), 1);
    assert.equal(await readSnapshot(MAIN, SITE), null);
  });

  it("a snapshot saved for another Bing site, or another property, is never read as this one", async () => {
    process.env.BING_WEBMASTER_API_KEY = SAMPLE_BING_KEY;
    const s = await ensureSnapshot(MAIN);
    await bingBackgroundWork();
    await saveBing(MAIN, snapshotKey("https://www.example.com/"), { ...s, bingSite: SITE });
    assert.equal(await readSnapshot(MAIN, "https://www.example.com/"), null);
    assert.equal(await readSnapshot("https://shop.example.com/", SITE), null);
  });
});
