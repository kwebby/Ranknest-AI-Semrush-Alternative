// The made-up Bing Webmaster Tools (sample/hosts/bing.ts): Bing's wire format exactly, and numbers that
// agree with the made-up Search Console (sample/search.ts).
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { atDaysAgo } from "@/sample/asof";
import { searchAnalytics } from "@/sample/search";
import { pagesOf } from "@/sample/site";
import type { SampleRequest } from "@/sample/types";
import { SAMPLE_KEY, day, iso } from "@/sample/world";
import { services } from "@/sample/hosts/bing";
import { bingDay, parseBingDate, searchWindows } from "@/lib/bing/core";
import { resetSampleBingQuota } from "../data";

const KEY = `${SAMPLE_KEY}-bing`;
const host = services[0];

interface Answer {
  status: number;
  type: string | null;
  text: string;
  json: unknown;
}

async function call(method: string, params: Record<string, string> = {}, opts: { key?: string | null; on?: string; verb?: string; body?: unknown; bearer?: string } = {}): Promise<Answer> {
  const url = new URL(`https://${opts.on ?? "ssl.bing.com"}/webmaster/api.svc/json/${method}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  if (opts.key !== null) url.searchParams.set("apikey", opts.key ?? KEY);
  const body = opts.body === undefined ? "" : JSON.stringify(opts.body);
  const headers = new Headers(opts.bearer ? { authorization: `Bearer ${opts.bearer}` } : {});
  const req: SampleRequest = {
    url,
    method: opts.verb ?? (opts.body === undefined ? "GET" : "POST"),
    headers,
    text: async () => body,
    bytes: async () => new TextEncoder().encode(body),
    json: async <T,>() => JSON.parse(body || "{}") as T,
    form: async () => null,
  };
  assert.ok(host.match(url.hostname, url), `${url.hostname} is answered`);
  const res = await host.handle(req);
  assert.ok(res, `${method} is answered`);
  const text = await res!.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res!.status, type: res!.headers.get("content-type"), text, json };
}

const d = <T,>(a: Answer) => (a.json as { d: T }).d;
const MAIN = { url: "https://example.com/", property: "sc-domain:example.com" };
const SHOP = { url: "https://shop.example.com/", property: "https://shop.example.com/" };
const today = (back: number) => iso(day(back, new Date()));

type Q = { __type: string; Query: string; Date: string; Clicks: number; Impressions: number; AvgClickPosition: number; AvgImpressionPosition: number };
type T = { __type: string; Date: string; Clicks: number; Impressions: number };

describe("Bing's wire format", () => {
  it("answers ssl.bing.com and www.bing.com under /webmaster/api.svc/json/, nothing else", () => {
    for (const [h, p, yes] of [
      ["ssl.bing.com", "/webmaster/api.svc/json/GetUserSites", true],
      ["www.bing.com", "/webmaster/api.svc/json/GetUserSites", true],
      ["www.bing.com", "/search", false],
      ["bing.com", "/webmaster/api.svc/json/GetUserSites", false],
      ["ssl.bing.com", "/webmaster/api.svc/soap/GetUserSites", false],
    ] as const) {
      assert.equal(host.match(h, new URL(`https://${h}${p}`)), yes, `${h}${p}`);
    }
  });

  it("a key that isn't the sample's is HTTP 400 {ErrorCode 3, InvalidApiKey}, exactly", async () => {
    for (const key of ["real-looking-key-123", null, ""]) {
      const a = await call("GetUserSites", {}, { key });
      assert.equal(a.status, 400);
      assert.equal(a.text, '{"ErrorCode":3,"Message":"InvalidApiKey"}');
      assert.match(a.type ?? "", /^application\/json/);
    }
    // OAuth's Bearer token works on www.bing.com only.
    assert.equal((await call("GetUserSites", {}, { key: null, on: "www.bing.com", bearer: KEY })).status, 200);
    assert.equal((await call("GetUserSites", {}, { key: null, on: "ssl.bing.com", bearer: KEY })).status, 400);
  });

  it("success is {\"d\": …} with each object's __type first; blog.example.com isn't a site", async () => {
    const a = await call("GetUserSites");
    assert.equal(a.status, 200);
    assert.ok(a.text.startsWith('{"d":[{"__type":"Site:#Microsoft.Bing.Webmaster.Api",'), a.text.slice(0, 80));
    const sites = d<{ Url: string; IsVerified: boolean }[]>(a);
    assert.deepEqual(sites.map((s) => s.Url), [MAIN.url, SHOP.url]);
    assert.ok(sites.every((s) => s.IsVerified));
  });

  it("dates are \\/Date(ms-0800)\\/ on the wire, at Pacific midnight, -0700 in summer", async () => {
    const a = await call("GetRankAndTrafficStats", { siteUrl: MAIN.url });
    assert.match(a.text, /"Date":"\\\/Date\(\d+-0[78]00\)\\\/"/);
    const days = d<T[]>(a);
    let summer = 0, winter = 0;
    for (const row of days) {
      assert.match(row.Date, /^\/Date\(\d+-0[78]00\)\/$/);
      const p = parseBingDate(row.Date)!;
      // ms is the UTC instant of midnight at that offset.
      assert.equal(p.ms + p.offsetMinutes! * 60_000, Date.parse(`${p.day}T00:00:00Z`), row.Date);
      if (p.day.slice(5, 7) === "07") {
        assert.equal(p.offsetMinutes, -420);
        summer += 1;
      }
      if (p.day.slice(5, 7) === "01") {
        assert.equal(p.offsetMinutes, -480);
        winter += 1;
      }
    }
    assert.ok(summer > 0 && winter > 0);
  });

  it("faults: unknown site 400/14, no siteUrl 400/7, unknown method 404, wrong verb 405", async () => {
    const blog = await call("GetQueryStats", { siteUrl: "https://blog.example.com/" });
    assert.equal(blog.status, 400);
    assert.equal(blog.text, '{"ErrorCode":14,"Message":"NotAuthorized"}');
    assert.equal((await call("GetQueryStats")).text, '{"ErrorCode":7,"Message":"InvalidUrl"}');
    assert.equal((await call("GetNothing", { siteUrl: MAIN.url })).status, 404);
    assert.equal((await call("SubmitUrlBatch", { siteUrl: MAIN.url }, { verb: "GET" })).status, 405);
    assert.equal((await call("GetQueryStats", { siteUrl: MAIN.url }, { body: {} })).status, 405);
  });

  it("siteUrl may be JSON-quoted, or without its slash; method names in any case", async () => {
    for (const siteUrl of ['"https://example.com/"', "https://example.com", "HTTPS://EXAMPLE.COM/"]) {
      assert.equal((await call("GetUrlSubmissionQuota", { siteUrl })).status, 200, siteUrl);
    }
    assert.equal((await call("geturlsubmissionquota", { siteUrl: MAIN.url })).status, 200);
  });
});

describe("16 months of numbers that agree with the made-up Search Console", () => {
  it("daily totals: every day for 16 months, newest two days ago", async () => {
    for (const site of [MAIN, SHOP]) {
      const days = d<T[]>(await call("GetRankAndTrafficStats", { siteUrl: site.url })).map((r) => bingDay(r.Date)!);
      assert.equal(days[days.length - 1], today(2));
      assert.equal(days.length, 487);
      for (let i = 1; i < days.length; i += 1) assert.equal(Date.parse(days[i]) - Date.parse(days[i - 1]), 86_400_000, days[i]);
    }
  });

  it("Bing's clicks are 6–8% of Google's and its impressions 9–11%, in both 28-day windows", async () => {
    const w = searchWindows(new Date());
    for (const site of [MAIN, SHOP]) {
      const bing = d<T[]>(await call("GetRankAndTrafficStats", { siteUrl: site.url })).map((r) => ({ date: bingDay(r.Date)!, clicks: r.Clicks, impressions: r.Impressions }));
      for (const win of [w.cur, w.prev]) {
        const g = searchAnalytics(site.property, { ...win }).rows![0];
        const inside = bing.filter((x) => x.date >= win.startDate && x.date <= win.endDate);
        assert.equal(inside.length, 28);
        const c = inside.reduce((s, x) => s + x.clicks, 0) / g.clicks;
        const i = inside.reduce((s, x) => s + x.impressions, 0) / g.impressions;
        assert.ok(c >= 0.06 && c <= 0.08, `${site.url} clicks ${c}`);
        assert.ok(i >= 0.09 && i <= 0.11, `${site.url} impressions ${i}`);
      }
    }
  });

  it("weekly query rows: Fridays (Pacific), 16 months, top searches only, never more than the week's totals", async () => {
    const rows = d<Q[]>(await call("GetQueryStats", { siteUrl: MAIN.url }));
    const daily = d<T[]>(await call("GetRankAndTrafficStats", { siteUrl: MAIN.url })).map((r) => ({ date: bingDay(r.Date)!, clicks: r.Clicks, impressions: r.Impressions }));
    const weeks = [...new Set(rows.map((r) => bingDay(r.Date)!))].sort();
    assert.ok(weeks.length >= 68 && weeks.length <= 70, `${weeks.length} weeks`);
    for (const w of weeks) {
      assert.equal(new Date(`${w}T00:00:00Z`).getUTCDay(), 5, `${w} is a Friday`);
      const these = rows.filter((r) => bingDay(r.Date) === w);
      assert.ok(these.length <= 150);
      const days = daily.filter((x) => x.date > iso(new Date(Date.parse(w) - 7 * 86_400_000)) && x.date <= w);
      assert.equal(days.length, 7);
      assert.ok(these.reduce((s, r) => s + r.Clicks, 0) <= days.reduce((s, x) => s + x.clicks, 0), w);
      assert.ok(these.reduce((s, r) => s + r.Impressions, 0) <= days.reduce((s, x) => s + x.impressions, 0), w);
    }
    assert.ok(weeks[weeks.length - 1] <= today(2) && weeks[weeks.length - 1] > today(9));
    for (const r of rows) {
      assert.equal(r.__type, "QueryStats:#Microsoft.Bing.Webmaster.Api");
      assert.ok(Number.isInteger(r.AvgImpressionPosition) && r.AvgImpressionPosition >= 1, `${r.Query} ${r.AvgImpressionPosition}`);
      assert.ok(r.Clicks <= r.Impressions && r.Impressions > 0);
      assert.ok(r.Clicks === 0 ? r.AvgClickPosition === -1 : Number.isInteger(r.AvgClickPosition) && r.AvgClickPosition >= 1, `${r.Query} click position`);
    }
  });

  it("built from the same queries: some rank better on Bing, some worse, and three only Bing has", async () => {
    const rows = d<Q[]>(await call("GetQueryStats", { siteUrl: MAIN.url }));
    const last = [...new Set(rows.map((r) => bingDay(r.Date)!))].sort().pop()!;
    const week = rows.filter((r) => bingDay(r.Date) === last);
    const google = new Map(
      (searchAnalytics(MAIN.property, { startDate: iso(new Date(Date.parse(last) - 6 * 86_400_000)), endDate: last, dimensions: ["query"], rowLimit: 25000 }).rows ?? []).map((r) => [r.keys![0], r]),
    );
    let better = 0, worse = 0;
    for (const r of week) {
      const g = google.get(r.Query);
      if (!g) continue;
      if (r.AvgImpressionPosition < Math.round(g.position)) better += 1;
      if (r.AvgImpressionPosition > Math.round(g.position)) worse += 1;
    }
    assert.ok(better >= 10 && worse >= 10, `better ${better}, worse ${worse}`);
    const tents = week.find((r) => r.Query === "best camping stove")!;
    assert.equal(tents.AvgImpressionPosition, Math.max(1, Math.round(google.get("best camping stove")!.position + 3)), "worse on Bing by 3");
    const onlyBing = ["example outdoors promo code", "trail gear checklist printable", "is example outdoors legit"];
    const everGoogle = new Set((searchAnalytics(MAIN.property, { startDate: today(480), endDate: today(2), dimensions: ["query"], rowLimit: 25000 }).rows ?? []).map((r) => r.keys![0]));
    for (const q of onlyBing) {
      assert.ok(week.some((r) => r.Query === q), q);
      assert.equal(everGoogle.has(q), false, `${q} isn't in Search Console`);
    }
  });

  it("weekly page rows: full URLs, top pages, integer positions", async () => {
    const rows = d<Q[]>(await call("GetPageStats", { siteUrl: MAIN.url }));
    assert.ok(rows.length > 1000);
    assert.ok(rows.every((r) => r.Query.startsWith("https://example.com/") && Number.isInteger(r.AvgImpressionPosition)));
    const shop = d<Q[]>(await call("GetPageStats", { siteUrl: SHOP.url }));
    assert.ok(shop.every((r) => r.Query.startsWith("https://shop.example.com/")));
  });

  it("a query's pages add up to the query's own row, every week; JSON-quoted query too", async () => {
    const q = "best trail running shoes";
    const queries = d<Q[]>(await call("GetQueryStats", { siteUrl: MAIN.url })).filter((r) => r.Query === q);
    const pages = d<Q[]>(await call("GetQueryPageStats", { siteUrl: MAIN.url, query: `"${q}"` }));
    assert.ok(queries.length >= 60);
    for (const row of queries) {
      const these = pages.filter((p) => p.Date === row.Date);
      assert.ok(these.length >= 1, row.Date);
      assert.equal(these.reduce((s, p) => s + p.Clicks, 0), row.Clicks, `${row.Date} clicks`);
      assert.equal(these.reduce((s, p) => s + p.Impressions, 0), row.Impressions, `${row.Date} impressions`);
    }
    assert.ok(pages.some((p) => p.Query === "https://example.com/guides/trail-running-shoes"));
    const only = d<Q[]>(await call("GetQueryPageStats", { siteUrl: MAIN.url, query: "example outdoors promo code" }));
    assert.ok(only.length > 0 && only.every((p) => p.Query === "https://example.com/help/discounts"));
    assert.deepEqual(d(await call("GetQueryPageStats", { siteUrl: MAIN.url, query: "nobody searches this" })), []);
    assert.equal((await call("GetQueryPageStats", { siteUrl: MAIN.url })).text, '{"ErrorCode":8,"Message":"InvalidParameter"}');
  });
});

describe("crawl, issues, links, sitemaps", () => {
  it("180 days of crawl stats whose parts add up", async () => {
    const rows = d<Record<string, number | string>[]>(await call("GetCrawlStats", { siteUrl: MAIN.url }));
    assert.equal(rows.length, 180);
    assert.equal(bingDay(rows[179].Date), today(2));
    const pages = pagesOf("example.com").length;
    for (const r of rows) {
      const n = (k: string) => r[k] as number;
      assert.equal(n("CrawlErrors"), n("Code4xx") + n("Code5xx") + n("ConnectionTimeout") + n("DnsFailures"));
      assert.equal(n("CrawledPages"), n("Code2xx") + n("Code301") + n("Code302") + n("Code4xx") + n("Code5xx") + n("ConnectionTimeout") + n("DnsFailures") + n("AllOtherCodes"));
      assert.ok(n("InIndex") <= pages && n("InIndex") > pages * 0.8);
    }
    assert.ok(rows.some((r) => (r.DnsFailures as number) > 0), "one bad day for DNS");
  });

  it("a few crawl issues, as flags", async () => {
    const issues = d<{ Url: string; HttpCode: number; Issues: number; InLinks: number }[]>(await call("GetCrawlIssues", { siteUrl: MAIN.url }));
    assert.equal(issues.length, 12);
    assert.ok(issues.every((i) => i.Issues > 0));
    assert.ok(issues.some((i) => i.HttpCode === 404 && i.Issues === 4));
    assert.ok(issues.some((i) => i.HttpCode === 301 && i.Issues === 1));
    assert.ok(issues.some((i) => i.Issues === (16 | 256)));
    assert.equal(d<unknown[]>(await call("GetCrawlIssues", { siteUrl: SHOP.url })).length, 1);
  });

  it("pages with links, 20 at a time", async () => {
    const first = d<{ Links: { __type: string; Count: number; Url: string }[]; TotalPages: number }>(await call("GetLinkCounts", { siteUrl: MAIN.url, page: "0" }));
    assert.equal(first.Links.length, 20);
    assert.equal(first.Links[0].Url, "https://example.com/");
    assert.equal(first.Links[0].__type, "LinkCount:#Microsoft.Bing.Webmaster.Api");
    assert.ok(first.TotalPages > 5);
    const past = d<{ Links: unknown[] }>(await call("GetLinkCounts", { siteUrl: MAIN.url, page: String(first.TotalPages) }));
    assert.deepEqual(past.Links, []);
    assert.equal((await call("GetLinkCounts", { siteUrl: MAIN.url, page: "-1" })).status, 400);
  });

  it("two sitemaps each", async () => {
    for (const site of [MAIN, SHOP]) {
      const feeds = d<{ Url: string; Type: string; Status: string; UrlCount: number; LastCrawled: string; Submitted: string }[]>(await call("GetFeeds", { siteUrl: site.url }));
      assert.equal(feeds.length, 2);
      for (const f of feeds) {
        assert.ok(f.Url.startsWith(site.url) && f.Url.endsWith(".xml") && f.Type === "Sitemap" && f.Status === "Success" && f.UrlCount > 0);
        assert.ok(bingDay(f.LastCrawled)! <= today(2) && bingDay(f.Submitted)! < bingDay(f.LastCrawled)!);
      }
    }
  });
});

describe("submitting within the quota (kept in memory)", () => {
  afterEach(() => resetSampleBingQuota());
  const quota = async (siteUrl = MAIN.url) => d<{ DailyQuota: number; MonthlyQuota: number }>(await call("GetUrlSubmissionQuota", { siteUrl }));

  it("100 a day and 1,300 a month, going down as URLs are sent", async () => {
    assert.deepEqual(await quota(), { __type: "UrlSubmissionQuota:#Microsoft.Bing.Webmaster.Api", DailyQuota: 100, MonthlyQuota: 1300 });
    const sent = await call("SubmitUrlBatch", {}, { body: { siteUrl: MAIN.url, urlList: ["https://example.com/a", "https://www.example.com/b", "https://example.com/c"] } });
    assert.equal(sent.status, 200);
    assert.equal(sent.text, '{"d":null}');
    assert.deepEqual([(await quota()).DailyQuota, (await quota()).MonthlyQuota], [97, 1297]);
    assert.equal((await quota(SHOP.url)).DailyQuota, 100, "each site has its own");
  });

  it("a URL outside the site is HTTP 200 with a fault body, and nothing counts", async () => {
    const a = await call("SubmitUrlBatch", {}, { body: { siteUrl: MAIN.url, urlList: ["https://example.com/a", "https://shop.example.com/b"] } });
    assert.equal(a.status, 200);
    assert.equal(a.text, '{"ErrorCode":7,"Message":"InvalidUrl"}');
    assert.equal((await quota()).DailyQuota, 100);
  });

  it("over the quota, more than 500, none, or another site: 400", async () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => `https://example.com/p${i}`);
    const over = await call("SubmitUrlBatch", {}, { body: { siteUrl: MAIN.url, urlList: many(101) } });
    assert.equal(over.status, 400);
    assert.match(over.text, /"ErrorCode":13,"Message":"Quota exceeded/);
    assert.equal((await call("SubmitUrlBatch", {}, { body: { siteUrl: MAIN.url, urlList: many(501) } })).text, '{"ErrorCode":8,"Message":"InvalidParameter"}');
    assert.equal((await call("SubmitUrlBatch", {}, { body: { siteUrl: MAIN.url, urlList: [] } })).status, 400);
    assert.equal((await call("SubmitUrlBatch", {}, { body: { siteUrl: "https://blog.example.com/", urlList: ["https://blog.example.com/a"] } })).text, '{"ErrorCode":14,"Message":"NotAuthorized"}');
    assert.equal((await quota()).DailyQuota, 100);
  });
});

describe("an earlier day (x-sample-days-ago)", () => {
  it("answers as of that day: nothing newer shows up", async () => {
    const days = await atDaysAgo(14, async () => d<T[]>(await call("GetRankAndTrafficStats", { siteUrl: MAIN.url })).map((r) => bingDay(r.Date)!));
    assert.equal(days[days.length - 1], today(16));
    const weeks = await atDaysAgo(14, async () => d<Q[]>(await call("GetQueryStats", { siteUrl: MAIN.url })).map((r) => bingDay(r.Date)!));
    assert.ok(weeks.every((w) => w <= today(16)));
    const crawl = await atDaysAgo(14, async () => d<T[]>(await call("GetCrawlStats", { siteUrl: MAIN.url })));
    assert.equal(bingDay(crawl[crawl.length - 1].Date), today(16));
  });
});
