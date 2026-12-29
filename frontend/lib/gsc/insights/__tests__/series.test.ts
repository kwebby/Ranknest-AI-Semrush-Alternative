// The sparkline calls (lib/gsc/insights/series + google.ts searchAnalyticsSeries): RE2 escaping,
// batching at ~20 terms and under the length cap, zero-filling 56 days, and the per-term `equals`
// fallback when Google rejects an expression — driven through a stubbed fetch, as Google would see it.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { searchAnalyticsSeries, type SeriesRequest } from "@/lib/gsc/google";
import type { SearchAnalyticsRow } from "@/lib/gsc/types";
import { addDays } from "../compute";
import { MAX_REGEX_CHARS, anchoredAlternation, batchTerms, dayRange, fetchDailySeries, re2Escape, zeroFill } from "../series";

const window = { startDate: "2026-08-09", endDate: "2026-10-03" };

describe("RE2 expressions", () => {
  it("escapes every metacharacter so a keyword matches itself and nothing else", () => {
    const terms = ["c++ (2026)?", "price $10.99", "a|b", "[draft] {x}", "back\\slash", "^start end$", "what is seo*"];
    const expr = anchoredAlternation(terms);
    const re = new RegExp(expr);
    for (const t of terms) assert.ok(re.test(t), `matches ${t}`);
    for (const t of ["c+ 2026", "price $10x99", "a", "b", "draft x", "what is seooo", "c++ (2026)? and more"]) {
      assert.ok(!re.test(t), `does not match ${t}`);
    }
    assert.equal(re2Escape("a.b"), "a\\.b");
    assert.equal(re2Escape("plain words"), "plain words");
  });

  it("batches at 20 terms, under the length cap, and gives an overlong term a batch of its own", () => {
    const terms = Array.from({ length: 45 }, (_, i) => `term ${i}`);
    assert.deepEqual(batchTerms(terms).map((b) => b.length), [20, 20, 5]);
    const long = Array.from({ length: 10 }, (_, i) => `${"x".repeat(400)}${i}`);
    const batches = batchTerms(long);
    for (const b of batches) assert.ok(anchoredAlternation(b).length <= MAX_REGEX_CHARS, "each expression fits");
    assert.ok(batches.length >= 2);
    const huge = "y".repeat(MAX_REGEX_CHARS + 10);
    assert.deepEqual(batchTerms(["a", huge, "b"]), [["a"], [huge], ["b"]]);
  });
});

describe("zero-filled series", () => {
  it("covers all 56 days, oldest first, with zero where Google returned nothing", () => {
    const dates = dayRange(window.startDate, window.endDate);
    assert.equal(dates.length, 56);
    const rows: SearchAnalyticsRow[] = [
      { keys: ["kw", "2026-08-09"], clicks: 2, impressions: 20, position: 4.5 },
      { keys: ["kw", "2026-10-03"], clicks: 1, impressions: 9, position: 6 },
      { keys: ["other", "2026-09-01"], clicks: 5, impressions: 50, position: 2 },
      { keys: ["kw", "2026-07-01"], clicks: 9, impressions: 9, position: 1 }, // outside the window
    ];
    const s = zeroFill(rows, ["kw", "never"], dates).get("kw")!;
    assert.equal(s.clicks.length, 56);
    assert.equal(s.clicks[0], 2);
    assert.equal(s.clicks[55], 1);
    assert.equal(s.clicks.reduce((a, b) => a + b, 0), 3);
    assert.equal(s.position[1], null, "no impressions, no position");
    assert.equal(s.position[0], 4.5);
    const never = zeroFill(rows, ["kw", "never"], dates).get("never")!;
    assert.ok(never.impressions.every((v) => v === 0));
  });
});

/** A fetcher standing in for Google: answers from per-term daily rows, records each request. */
function fakeGoogle(opts: { reject?: number; fail?: Set<string> } = {}) {
  const requests: SeriesRequest[] = [];
  const data = (term: string): SearchAnalyticsRow[] =>
    [0, 10, 55].map((i) => ({ keys: [term, addDays(window.startDate, i)], clicks: 1, impressions: 10 + i, position: 3 }));
  const fetcher = async (req: SeriesRequest): Promise<SearchAnalyticsRow[]> => {
    requests.push(req);
    if (req.operator === "includingRegex" && opts.reject) {
      const err = new Error(`searchAnalytics.query failed: ${opts.reject} {"error":"x"}`) as Error & { status?: number };
      err.status = opts.reject;
      throw err;
    }
    if (req.operator === "equals" && opts.fail?.has(req.expression)) throw Object.assign(new Error("failed: 500"), { status: 500 });
    const re = req.operator === "includingRegex" ? new RegExp(req.expression) : null;
    return ALL.filter((t) => (re ? re.test(t) : t === req.expression)).flatMap(data);
  };
  return { requests, fetcher };
}
const ALL = Array.from({ length: 25 }, (_, i) => `keyword (${i})?`);

describe("fetchDailySeries", () => {
  it("asks for 25 keywords in two regex calls and maps every row back to its keyword", async () => {
    const g = fakeGoogle();
    const out = await fetchDailySeries(g.fetcher, "query", [...ALL, ALL[0], ""], window);
    assert.equal(out.calls, 2);
    assert.deepEqual(g.requests.map((r) => r.operator), ["includingRegex", "includingRegex"]);
    assert.equal(out.series.size, 25);
    const s = out.series.get("keyword (7)?")!;
    assert.deepEqual([s.impressions[0], s.impressions[10], s.impressions[55]], [10, 20, 65]);
    assert.equal(s.impressions.filter((v) => v > 0).length, 3);
    assert.equal(out.fallbackTerms, 0);
    assert.deepEqual(out.failed, []);
  });

  it("falls back to one equals call per keyword when Google rejects the expression (400)", async () => {
    const g = fakeGoogle({ reject: 400 });
    const terms = ALL.slice(0, 4);
    const out = await fetchDailySeries(g.fetcher, "query", terms, window);
    assert.equal(out.fallbackTerms, 4);
    assert.equal(g.requests.filter((r) => r.operator === "equals").length, 4);
    assert.deepEqual(new Set(g.requests.filter((r) => r.operator === "equals").map((r) => r.expression)), new Set(terms));
    assert.equal(out.series.size, 4);
    assert.equal(out.calls, 5);
  });

  it("does not multiply calls when Google fails for another reason; one failing fallback term is left out alone", async () => {
    const g = fakeGoogle({ reject: 500 });
    const out = await fetchDailySeries(g.fetcher, "page", ALL.slice(0, 4), window);
    assert.equal(g.requests.length, 1, "no per-term retries on a 500");
    assert.equal(out.series.size, 0);
    assert.equal(out.failed.length, 4);

    const g2 = fakeGoogle({ reject: 400, fail: new Set([ALL[1]]) });
    const out2 = await fetchDailySeries(g2.fetcher, "query", ALL.slice(0, 3), window);
    assert.deepEqual(out2.failed, [ALL[1]]);
    assert.equal(out2.series.size, 2);
  });
});

describe("searchAnalyticsSeries (google.ts)", () => {
  it("sends one regex-filtered [query, date] request in the shape Search Console expects", async () => {
    const original = globalThis.fetch;
    const seen: { url: string; body: Record<string, unknown> }[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(input), body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ rows: [{ keys: ["a", "2026-08-09"], clicks: 1, impressions: 2, position: 3 }] }), { status: 200 });
    }) as typeof fetch;
    try {
      const rows = await searchAnalyticsSeries("tok", "sc-domain:example.com", {
        dimension: "query",
        operator: "includingRegex",
        expression: anchoredAlternation(["a", "b"]),
        ...window,
      });
      assert.equal(rows.length, 1);
      assert.equal(seen[0].url, "https://searchconsole.googleapis.com/webmasters/v3/sites/sc-domain%3Aexample.com/searchAnalytics/query");
      assert.deepEqual(seen[0].body, {
        rowLimit: 25000,
        startDate: window.startDate,
        endDate: window.endDate,
        dimensions: ["query", "date"],
        dimensionFilterGroups: [{ groupType: "and", filters: [{ dimension: "query", operator: "includingRegex", expression: "^(a|b)$" }] }],
      });
    } finally {
      globalThis.fetch = original;
    }
  });

  it("carries the HTTP status on a rejected expression, which is what triggers the fallback", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => new Response('{"error":{"code":400}}', { status: 400 })) as typeof fetch;
    try {
      await assert.rejects(
        searchAnalyticsSeries("tok", "sc-domain:example.com", { dimension: "page", operator: "includingRegex", expression: "^(x)$", ...window }),
        (err: Error & { status?: number }) => err.status === 400,
      );
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("fetchSitemapEntries (google.ts)", () => {
  /** Serve `xml` by URL from a stubbed fetch for the length of `run`, recording each request. */
  async function withSitemaps<T>(xml: Record<string, string>, run: (fetched: string[]) => Promise<T>, delay?: (url: string) => number): Promise<T> {
    const original = globalThis.fetch;
    const fetched: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      fetched.push(url);
      const wait = delay?.(url) ?? 0;
      if (wait) await new Promise((r) => setTimeout(r, wait));
      return url in xml ? new Response(xml[url], { status: 200 }) : new Response("nope", { status: 404 });
    }) as typeof fetch;
    // A sitemap is read only from a public address, checked by name: every host here "resolves" to one.
    const { setPublicUrlTestHooks } = await import("@/lib/http/publicUrl");
    const { forgetRobots } = await import("@/lib/http/robots");
    forgetRobots("");
    setPublicUrlTestHooks({ resolve: async () => [{ address: "93.184.215.14", family: 4 }] });
    try {
      return await run(fetched);
    } finally {
      globalThis.fetch = original;
      setPublicUrlTestHooks(null);
    }
  }
  const urlset = (urls: string[], lastmod?: string) =>
    `<urlset>${urls.map((u) => `<url><loc>${u}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ""}</url>`).join("")}</urlset>`;

  it("keeps each URL's <lastmod>, decodes entities, and reads an index's children newest first", async () => {
    const { fetchSitemapEntries, fetchSitemapUrls } = await import("@/lib/gsc/google");
    const xml: Record<string, string> = {
      "https://example.com/sitemap_index.xml": `<?xml version="1.0"?><sitemapindex><sitemap><loc>https://example.com/a.xml</loc></sitemap><sitemap><loc>https://example.com/b.xml</loc></sitemap><sitemap><loc>https://example.com/missing.xml</loc></sitemap></sitemapindex>`,
      "https://example.com/a.xml": `<urlset><url><loc>https://example.com/one?x=1&amp;y=2</loc><lastmod>2026-10-01</lastmod></url><url>\n<loc> https://example.com/two </loc><lastmod>not a date</lastmod></url></urlset>`,
      "https://example.com/b.xml": `<urlset xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"><url><loc>https://example.com/three</loc><lastmod>2026-09-30T10:00:00+02:00</lastmod><image:image><image:loc>https://example.com/i.png</image:loc></image:image></url></urlset>`,
    };
    // a.xml answers last: the order of the result must still follow the read order, not arrival.
    await withSitemaps(
      xml,
      async () => {
        const entries = await fetchSitemapEntries("https://example.com/sitemap_index.xml");
        // No <lastmod> in the index: the later a child is listed, the newer it is taken to be.
        assert.deepEqual(entries, [
          { url: "https://example.com/three", lastmod: Date.parse("2026-09-30T10:00:00+02:00") },
          { url: "https://example.com/one?x=1&y=2", lastmod: Date.parse("2026-10-01") },
          { url: "https://example.com/two", lastmod: null },
        ]);
        assert.deepEqual((await fetchSitemapEntries("https://example.com/sitemap_index.xml", { maxUrls: 2 })).map((e) => e.url), [
          "https://example.com/three",
          "https://example.com/one?x=1&y=2",
        ]);
        // Under the caps it is the same set of URLs as the Indexation report's reader.
        assert.deepEqual((await fetchSitemapUrls("https://example.com/sitemap_index.xml")).sort(), entries.map((e) => e.url).sort());
      },
      (url) => (url.endsWith("/a.xml") ? 20 : 0),
    );
  });

  it("past the caps, reads the children with the newest <lastmod> first, says what it left out, and stops at the URL cap", async () => {
    const { readSitemapEntries, sitemapChildrenNewestFirst } = await import("@/lib/gsc/google");
    const child = (i: number) => `https://huge.example.org/post-sitemap${i}.xml`;
    // 60 children of 200 URLs, oldest first (Yoast's order), each stamped in the index.
    const xml: Record<string, string> = {
      "https://huge.example.org/sitemap_index.xml": `<sitemapindex>${Array.from(
        { length: 60 },
        (_, i) => `<sitemap><loc>${child(i + 1)}</loc><lastmod>2026-${String(1 + Math.floor(i / 6)).padStart(2, "0")}-${String(1 + (i % 6)).padStart(2, "0")}T10:00:00+00:00</lastmod></sitemap>`,
      ).join("")}</sitemapindex>`,
    };
    for (let i = 1; i <= 60; i++) xml[child(i)] = urlset(Array.from({ length: 200 }, (_, k) => `https://huge.example.org/post/${i}/${k}`), "2024-01-01");
    assert.deepEqual(sitemapChildrenNewestFirst(xml["https://huge.example.org/sitemap_index.xml"]).slice(0, 2), [child(60), child(59)]);
    await withSitemaps(xml, async (fetched) => {
      const r = await readSitemapEntries("https://huge.example.org/sitemap_index.xml");
      assert.equal(r.entries.length, 5000);
      assert.equal(r.entries[0].url, "https://huge.example.org/post/60/0", "the newest child's URLs come first");
      assert.ok(r.entries.some((e) => e.url.startsWith("https://huge.example.org/post/36/")));
      assert.ok(!r.entries.some((e) => e.url.startsWith("https://huge.example.org/post/1/")), "the oldest are the ones left out");
      assert.equal(r.files, 60);
      assert.equal(r.capped, true);
      assert.ok(r.read >= 25 && r.read < 35, `stops fetching once 5,000 URLs are in (${r.read} read)`);
      assert.equal(fetched.length, 1 + r.read, "the index and the children read, no more");
      assert.equal(r.failed, 0);
    });
  });

  it("with no <lastmod> in an index past 50 children, reads the last ones (where WordPress puts its newest posts)", async () => {
    const { readSitemapEntries } = await import("@/lib/gsc/google");
    const child = (i: number) => `https://wp.example.org/wp-sitemap-posts-post-${i}.xml`;
    const xml: Record<string, string> = {
      "https://wp.example.org/wp-sitemap.xml": `<sitemapindex>${Array.from({ length: 60 }, (_, i) => `<sitemap><loc>${child(i + 1)}</loc></sitemap>`).join("")}</sitemapindex>`,
    };
    for (let i = 1; i <= 60; i++) xml[child(i)] = urlset([`https://wp.example.org/p/${i}`]);
    await withSitemaps(xml, async () => {
      const r = await readSitemapEntries("https://wp.example.org/wp-sitemap.xml");
      assert.equal(r.entries.length, 50);
      assert.equal(r.entries[0].url, "https://wp.example.org/p/60");
      assert.ok(!r.entries.some((e) => e.url === "https://wp.example.org/p/10"));
      assert.deepEqual([r.files, r.read, r.capped], [60, 50, true]);
    });
  });

  it("never fetches a child the caller refuses (another host), and reads a huge body only up to its ceiling", async () => {
    const { readSitemapEntries } = await import("@/lib/gsc/google");
    const { sitemapHostAllowed } = await import("../compute");
    const big = urlset(Array.from({ length: 3000 }, (_, k) => `https://example.com/big/${k}`));
    const xml: Record<string, string> = {
      "https://example.com/sitemap.xml": `<sitemapindex><sitemap><loc>https://evil.example.net/s.xml</loc></sitemap><sitemap><loc>https://blog.example.com/s.xml</loc></sitemap><sitemap><loc>https://example.com.evil.net/s.xml</loc></sitemap></sitemapindex>`,
      "https://blog.example.com/s.xml": urlset(["https://blog.example.com/a"]),
      "https://example.com/big.xml": big,
    };
    await withSitemaps(xml, async (fetched) => {
      const r = await readSitemapEntries("https://example.com/sitemap.xml", { allowChild: sitemapHostAllowed("sc-domain:example.com") });
      assert.deepEqual(r.entries.map((e) => e.url), ["https://blog.example.com/a"]);
      assert.equal(r.offHost, 2);
      assert.equal(r.files, 1);
      assert.ok(!fetched.some((u) => u.includes("evil")), "the other hosts were never asked");

      const capped = await readSitemapEntries("https://example.com/big.xml", { maxBytes: 4096 });
      assert.equal(capped.capped, true);
      assert.ok(capped.entries.length > 10 && capped.entries.length < 200, `only the whole <url> blocks inside 4 KB (${capped.entries.length})`);
      const whole = await readSitemapEntries("https://example.com/big.xml");
      assert.deepEqual([whole.entries.length, whole.capped], [3000, false]);
    });
  });
});
