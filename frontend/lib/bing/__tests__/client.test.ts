// The Bing API client (lib/bing/client) and the row readers (lib/bing/api): the {"d": …} envelope,
// __type, faults as HTTP 400 and as HTTP 200 bodies, throttling, pacing, and that the key is never in
// an error or a log line. Bing here is a stubbed fetch, set and put back inside each describe().
import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { toCrawlIssues, toDays, toSitemaps, toWeekRows } from "../api";
import { BING_API_BASE, BingError, bingCall, bingThrottledUntil, faultKind, setBingPaceForTests, stripTypes } from "../client";

const KEY = "SAMPLE-not-a-real-key-bing-client";
const realFetch = globalThis.fetch;
const realError = console.error;

/** Each request the stub saw, and what it answers next. */
let seen: { url: string; method: string; body: string; type: string | null }[] = [];
let answer: () => Response | Promise<Response> = () => new Response("{}");
let logged: string[] = [];

function stub() {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({ url: String(input), method: init?.method ?? "GET", body: typeof init?.body === "string" ? init.body : "", type: new Headers(init?.headers).get("content-type") });
    return answer();
  }) as typeof fetch;
  console.error = (...a: unknown[]) => {
    logged.push(a.map(String).join(" "));
  };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("bingCall", () => {
  before(() => {
    stub();
    setBingPaceForTests(0);
  });
  afterEach(() => {
    seen = [];
    logged = [];
    setBingPaceForTests(0);
  });
  after(() => {
    globalThis.fetch = realFetch;
    console.error = realError;
    setBingPaceForTests(1000);
  });

  it("GETs the method with siteUrl and the key in the address, and unwraps d without __type", async () => {
    answer = () =>
      new Response(
        '{"d":[{"__type":"QueryStats:#Microsoft.Bing.Webmaster.Api","AvgClickPosition":18,"AvgImpressionPosition":17,"Clicks":15,"Date":"\\/Date(1316156400000-0700)\\/","Impressions":100,"Query":"query"}]}',
        { status: 200 },
      );
    const d = await bingCall<unknown[]>("GetQueryStats", { key: KEY, params: { siteUrl: "http://example.com" } });
    assert.deepEqual(d, [{ AvgClickPosition: 18, AvgImpressionPosition: 17, Clicks: 15, Date: "/Date(1316156400000-0700)/", Impressions: 100, Query: "query" }]);
    const url = new URL(seen[0].url);
    assert.equal(`${url.origin}${url.pathname}`, `${BING_API_BASE}GetQueryStats`);
    assert.equal(url.searchParams.get("siteUrl"), "http://example.com");
    assert.equal(url.searchParams.get("apikey"), KEY);
    assert.equal(seen[0].method, "GET");
    // And the row reader turns it into the app's row.
    assert.deepEqual(toWeekRows(d), [{ date: "2011-09-16", key: "query", clicks: 15, impressions: 100, clickPosition: 18, impressionPosition: 17 }]);
  });

  it("POSTs a JSON body, the key still in the address; a write answers d: null", async () => {
    answer = () => json({ d: null });
    const d = await bingCall("SubmitUrlBatch", { key: KEY, body: { siteUrl: "https://example.com/", urlList: ["https://example.com/a"] } });
    assert.equal(d, null);
    assert.equal(seen[0].method, "POST");
    assert.match(seen[0].type ?? "", /^application\/json/);
    assert.deepEqual(JSON.parse(seen[0].body), { siteUrl: "https://example.com/", urlList: ["https://example.com/a"] });
    assert.equal(new URL(seen[0].url).searchParams.get("apikey"), KEY);
  });

  it("stripTypes goes all the way down, and leaves everything else", () => {
    assert.deepEqual(stripTypes({ __type: "A", b: [{ __type: "B", c: 1, d: { __type: "C", e: null } }], f: "x" }), { b: [{ c: 1, d: { e: null } }], f: "x" });
  });

  for (const [code, kind] of [
    [3, "bad_key"],
    [6, "bad_key"],
    [10, "bad_key"],
    [13, "no_permission"],
    [14, "no_permission"],
    [8, "failed"],
    [1, "failed"],
    [16, "failed"],
  ] as const) {
    it(`HTTP 400 ErrorCode ${code} is ${kind}, in the app's own words`, async () => {
      answer = () => json({ ErrorCode: code, Message: "Whatever Bing says" }, 400);
      await assert.rejects(bingCall("GetUserSites", { key: KEY }), (err: unknown) => {
        assert.ok(err instanceof BingError);
        assert.equal(err.kind, kind);
        assert.equal(err.code, code);
        assert.equal(err.status, 400);
        assert.doesNotMatch(err.message, /Whatever Bing says/);
        return true;
      });
    });
  }

  it("a fault sent with HTTP 200 (SubmitUrlBatch) is still a fault", async () => {
    answer = () => json({ ErrorCode: 7, Message: "InvalidUrl" }, 200);
    await assert.rejects(bingCall("SubmitUrlBatch", { key: KEY, body: { urlList: [] } }), (err: unknown) => err instanceof BingError && err.kind === "failed" && err.code === 7 && /isn't valid/.test(err.message));
  });

  it("a used-up quota is said as such, whatever its code", async () => {
    answer = () => json({ ErrorCode: 13, Message: "Quota exceeded for this site" }, 400);
    await assert.rejects(bingCall("SubmitUrlBatch", { key: KEY, body: {} }), (err: unknown) => err instanceof BingError && err.kind === "failed" && /no URL submissions left/.test(err.message));
  });

  for (const code of [4, 5]) {
    it(`ThrottleUser/ThrottleHost (${code}) backs off for an hour: no request is sent meanwhile`, async () => {
      answer = () => json({ ErrorCode: code, Message: code === 4 ? "ThrottleUser" : "ThrottleHost" }, 400);
      await assert.rejects(bingCall("GetUserSites", { key: KEY }), (err: unknown) => err instanceof BingError && err.kind === "throttled" && /Try again in an hour/.test(err.message));
      assert.ok(bingThrottledUntil() > Date.now() + 59 * 60_000);
      answer = () => json({ d: [] });
      await assert.rejects(bingCall("GetUserSites", { key: KEY }), (err: unknown) => err instanceof BingError && err.kind === "throttled");
      assert.equal(seen.length, 1, "the second call never reached Bing");
    });
  }

  it("a message that says Throttle (ThrottleIP) counts too; so do HTTP 401, 403 and 429", async () => {
    assert.equal(faultKind(2, "ThrottleIP"), "throttled");
    for (const [status, kind] of [[401, "bad_key"], [403, "no_permission"], [429, "throttled"], [500, "failed"], [503, "failed"]] as const) {
      setBingPaceForTests(0);
      answer = () => new Response("<html>error</html>", { status });
      await assert.rejects(bingCall("GetUserSites", { key: KEY }), (err: unknown) => err instanceof BingError && err.kind === kind && err.status === status);
    }
  });

  it("no answer, or one that isn't Bing's, fails without saying the address (it holds the key)", async () => {
    answer = () => {
      throw new TypeError(`fetch failed for ${BING_API_BASE}GetUserSites?apikey=${KEY}`);
    };
    await assert.rejects(bingCall("GetUserSites", { key: KEY }), (err: unknown) => err instanceof BingError && err.kind === "failed" && !err.message.includes(KEY));
    answer = () => json({ ok: true });
    await assert.rejects(bingCall("GetUserSites", { key: KEY }), (err: unknown) => err instanceof BingError && err.kind === "failed");
    answer = () => new Response("not json", { status: 200 });
    await assert.rejects(bingCall("GetUserSites", { key: KEY }), (err: unknown) => err instanceof BingError && err.kind === "failed");
  });

  it("the key never appears in a log line or an error", async () => {
    for (const make of [() => json({ ErrorCode: 3, Message: `InvalidApiKey ${KEY}` }, 400), () => new Response("", { status: 500 }), () => json({ nope: 1 })]) {
      answer = make;
      const err = await bingCall("GetQueryStats", { key: KEY, params: { siteUrl: "https://example.com/" } }).catch((e: Error) => e);
      assert.ok(err instanceof Error && !err.message.includes(KEY) && !String(err.stack).includes(KEY));
    }
    assert.ok(logged.length >= 3);
    for (const line of logged) assert.ok(!line.includes(KEY) && !line.includes("apikey"), line);
  });

  it("an unknown method name is refused before anything is sent", async () => {
    await assert.rejects(bingCall("Get/../Users", { key: KEY }), BingError);
    assert.equal(seen.length, 0);
  });

  it("calls go one at a time, at least the gap apart", async () => {
    setBingPaceForTests(60);
    const starts: number[] = [];
    let inFlight = 0, most = 0;
    answer = async () => {
      starts.push(Date.now());
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((r) => setTimeout(r, 15));
      inFlight -= 1;
      return json({ d: [] });
    };
    await Promise.all([1, 2, 3].map(() => bingCall("GetUserSites", { key: KEY })));
    assert.equal(most, 1, "never two at once");
    for (let i = 1; i < starts.length; i += 1) assert.ok(starts[i] - starts[i - 1] >= 55, `gap ${starts[i] - starts[i - 1]} ms`);
  });
});

describe("row readers", () => {
  it("days: Bing's calendar day, a repeated day added in, unreadable dates dropped, oldest first", () => {
    const days = toDays([
      { Date: "/Date(1764662400000-0800)/", Clicks: 5, Impressions: 50 },
      { Date: "/Date(1764576000000-0800)/", Clicks: 3, Impressions: 30 },
      { Date: "/Date(1764576000000-0800)/", Clicks: 1, Impressions: "10" },
      { Date: "/Date(-62135568000000-0800)/", Clicks: 9, Impressions: 9 },
      { Date: null, Clicks: 9, Impressions: 9 },
    ]);
    assert.deepEqual(days, [
      { date: "2025-12-01", clicks: 4, impressions: 40 },
      { date: "2025-12-02", clicks: 5, impressions: 50 },
    ]);
    assert.deepEqual(toDays(null), []);
  });

  it("week rows: -1 click position and 0 positions are none; a row with no query is dropped", () => {
    const rows = toWeekRows([
      { Query: "a", Date: "/Date(1764576000000-0800)/", Clicks: 0, Impressions: 12, AvgClickPosition: -1, AvgImpressionPosition: 9 },
      { Query: "b", Date: "/Date(1764576000000-0800)/", Clicks: 2, Impressions: 0, AvgClickPosition: 3, AvgImpressionPosition: 0 },
      { Query: "", Date: "/Date(1764576000000-0800)/", Clicks: 2, Impressions: 2, AvgClickPosition: 1, AvgImpressionPosition: 1 },
    ]);
    assert.deepEqual(rows, [
      { date: "2025-12-01", key: "a", clicks: 0, impressions: 12, clickPosition: null, impressionPosition: 9 },
      { date: "2025-12-01", key: "b", clicks: 2, impressions: 0, clickPosition: 3, impressionPosition: null },
    ]);
  });

  it("crawl issues are decoded to words, most linked first; sitemaps keep their dates as days", () => {
    const issues = toCrawlIssues([
      { Url: "https://example.com/a", HttpCode: 404, InLinks: 2, Issues: 4 },
      { Url: "https://example.com/b", HttpCode: 0, InLinks: 9, Issues: 16 | 256 },
    ]);
    assert.deepEqual(
      issues.map((i) => [i.url, i.issues]),
      [
        ["https://example.com/b", ["Blocked by robots.txt", "Timed out"]],
        ["https://example.com/a", ["Not found or refused (4xx)"]],
      ],
    );
    assert.deepEqual(toSitemaps([{ Url: "https://example.com/sitemap.xml", Type: "Sitemap", Status: "Success", Compressed: false, FileSize: 100, UrlCount: 4, LastCrawled: "/Date(1764576000000-0800)/", Submitted: "/Date(-62135568000000-0800)/" }]), [
      { url: "https://example.com/sitemap.xml", type: "Sitemap", status: "Success", urlCount: 4, fileSize: 100, compressed: false, lastCrawled: "2025-12-01", submitted: null },
    ]);
  });
});
