import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { before, describe, it } from "node:test";
import { calls, crawlerOn, frontend, missed, scratch } from "../../ai/__tests__/setup";
import { atDaysAgo } from "../../../asof";
import { findPage, pagesOf, siteName, urlOf } from "../../../site";
import { NOUNS, slug } from "../../../site";
import { PROPERTIES } from "../../../world";
import { factFor, facts, isStatement, saysIt } from "../../ai/facts";
import { SNIPPETS } from "../../ai/snippets";
import { FIELD_NOTES } from "../../ai/field-notes";
import { SECOND_LOOKS } from "../../ai/second-looks";
import { SITE_TOPICS, kindOf, topicFor, topicSentences } from "../../ai/topics";
import { article } from "../../ai/writing";
import { resultsFor } from "../../dataforseo/sites";
import { EXAMPLES, KNOWN_CHECKS, runChecks } from "../checks";
import { all, decode, markdown, metaOf, parse, rendered, snapshot, textOf, type Fetched } from "../html";
import { CRAWLER_URL, PACE } from "../index";
import { open, refused } from "../read";
import { GET as diagnostics } from "@/app/api/diagnostics/route";
import { webSearch } from "@/lib/ai/web-search";
import { crawlServiceUp, crawlSite, inspectSite, remoteCrawlStatus, startRemoteCrawl } from "@/lib/audit/crawl";
import { normalizeAuditConfig } from "@/lib/audit/config";
import { runAudit } from "@/lib/audit/service";
import { generateSnippet } from "@/lib/audit/snippet-ai";
import type { PageSnapshot } from "@/lib/audit/types";
import { captureSite } from "@/lib/brand/capture";
import { runFactCheck } from "@/lib/flow/factcheck";
import { crawlPage as indexationPage } from "@/lib/gsc/google";
import { crawlPages, renderingSidecar } from "@/lib/internal-links/crawl";
import { fetchPage, fetchPages, sidecarAvailable } from "@/lib/kb/fetch";
import { collectPages } from "@/lib/llms/crawl";

type Json = Record<string, unknown>;
const send = (at: string, body: unknown, init: RequestInit = {}) => fetch(`${CRAWLER_URL}${at}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), ...init });
const ask = async (at: string, body: unknown): Promise<Json> => (await (await send(at, body)).json()) as Json;
const PAGE = "https://example.com/guides/trail-running-shoes", MAIN = "sc-domain:example.com";
const REDIRECT = `https://example.com/shop/${slug(NOUNS[1].noun)}`;
const html = async (url: string): Promise<string> => { const r = await open(url); assert.ok("page" in r, url); return r.page.html; };
/** A picture or other address the app could load from another site. */
const loads = (value: unknown): string[] => JSON.stringify(value).match(/!\[[^\]]*\]\(https?:[^)]*\)|<(?:img|script|iframe|link)\b[^>]*https?:/gi) ?? [];

before(() => crawlerOn());

describe("pages", () => {
  it("is found by each part of the app that uses it, and isn't on this computer", async () => {
    // The app reads the address from the demo's .env.local.
    assert.equal(process.env.CRAWL_SERVICE_URL, undefined);
    assert.ok((await sidecarAvailable()) && (await crawlServiceUp()) && (await renderingSidecar()) === CRAWLER_URL);
    assert.match(CRAWLER_URL, /^https:\/\/[a-z]+\.example$/);
  });
  it("gives the page's own title, text, links and dates, without its menus or pictures", async () => {
    for (const url of [PAGE, "https://example.com/", "https://example.com/gear/tents", "https://shop.example.com/", "https://blog.example.com/", "https://trailreview.example/guides/winter-tents"]) {
      const raw = await html(url), root = parse(raw), page = (await fetchPage(url))!, sent = await ask("/extract", { url });
      assert.deepEqual([page.renderer, page.finalUrl, page.title], ["crawl4ai", url, textOf(all(root, "title")[0])], url);
      for (const h of all(all(root, "main")[0], (e) => /^h[123]$/.test(e.tag))) assert.ok(page.markdown.includes(textOf(h)), `${url}: ${textOf(h)}`);
      assert.doesNotMatch(page.markdown, /made-up site for RanknestAI|!\[|data:image|<\w/);
      for (const [, to] of page.markdown.matchAll(/\]\((https?:[^)]+)\)/g)) assert.ok(raw.includes(new URL(to).pathname.replace(/&/g, "&amp;")), `${url}: ${to}`);
      // The app reads a page itself when the crawler found fewer than 50 words, or under 15% of them.
      assert.ok(page.wordCount >= 50 && page.wordCount === page.markdown.split(/\s+/).filter(Boolean).length && page.wordCount > 0.15 * Number(sent.pageWordCount), `${page.wordCount} of ${sent.pageWordCount}`);
      assert.equal(page.lastModified ?? null, ((await open(url)) as { page: Fetched }).page.headers["last-modified"] ?? null);
    }
  });
  it("follows redirects, and reports pages that are missing, broken or not for search engines", async () => {
    const moved = await ask("/extract", { url: REDIRECT }), snap = await ask("/crawl", { url: REDIRECT, html: true });
    assert.deepEqual([moved.ok, moved.statusCode], [true, 200]);
    assert.notEqual(moved.url, REDIRECT);
    assert.deepEqual([snap.statusCode, snap.finalStatusCode, snap.finalUrl], [301, 200, moved.url]);
    assert.deepEqual([(await ask("/extract", { url: "https://example.com/not-a-page" })).statusCode, (await ask("/crawl", { url: "https://example.com/not-a-page" })).ok], [404, false]);
    const hidden = pagesOf("example.com").find((p) => p.reason === "noindex")!, broken = pagesOf("example.com").find((p) => p.reason === "failed");
    assert.equal((await ask("/crawl", { url: urlOf(hidden) })).hasNoindex, true);
    assert.equal((await fetchPage(urlOf(hidden)))!.noindex, true);
    if (broken) assert.equal((await ask("/crawl", { url: urlOf(broken) })).statusCode, 500);
    const seen = await indexationPage(PAGE);
    assert.deepEqual([seen.statusCode, seen.canonical, seen.title], [200, PAGE, textOf(all(parse(await html(PAGE)), "title")[0])]);
  });
  it("only ever opens made-up sites, and never this computer, a private address or anything on the network", async () => {
    const blocked = fs.existsSync(path.join(scratch, "sample-blocked.log")) ? fs.readFileSync(path.join(scratch, "sample-blocked.log"), "utf8") : "";
    for (const url of ["http://localhost:7172/", "http://127.0.0.1:9001/health", "http://127.0.0.1:9000/", "http://[::1]/", "http://0.0.0.0/", "http://10.0.0.1/", "http://192.168.1.1/", "http://169.254.169.254/latest/meta-data", "http://2130706433/", "http://router.local/", "http://intranet/", "http://8.8.8.8/", ["https://user:pass", "example.com/"].join("@"), "ftp://example.com/", "file:///etc/passwd", "not a url", "http://localhost./"]) {
      assert.ok(refused(url), url);
      for (const [at, body] of [["/extract", { url }], ["/crawl", { url }], ["/brand/extract", { url }]] as const) assert.match(String((await ask(at, body)).error), /^refused: /, `${at} ${url}`);
    }
    for (const domain of ["localhost", "127.0.0.1", "10.0.0.1"]) assert.equal((await ask("/audit/crawl", { domain })).job_id, null);
    for (const url of ["https://offline.example/", "https://not-a-sample-site.invalid/", "https://www.googleapis.com/youtube/v3/search", "https://api.openai.com/v1/models", `${CRAWLER_URL}/health`]) assert.equal((await ask("/extract", { url })).ok, false, url);
    // None of those became a request, so demo mode had nothing to block.
    assert.equal(fs.existsSync(path.join(scratch, "sample-blocked.log")) ? fs.readFileSync(path.join(scratch, "sample-blocked.log"), "utf8") : "", blocked);
  });
  it("checks every address a redirect leads to", async () => {
    const { services: web } = await import("../../web"), real = web[0].handle;
    for (const to of ["http://127.0.0.1:9001/", "http://localhost:7172/api/settings", "http://169.254.169.254/"]) {
      web[0].handle = () => new Response(null, { status: 302, headers: { location: to } });
      try { assert.match((await open("https://trailreview.example/go") as { error: string }).error, /^refused: it redirected to an address that is not public/, to); } finally { web[0].handle = real; }
    }
    web[0].handle = () => new Response(null, { status: 302, headers: { location: "/again" } });
    try { assert.deepEqual(await open("https://trailreview.example/go"), { error: "net::ERR_TOO_MANY_REDIRECTS" }); } finally { web[0].handle = real; }
  });
  it("reads many pages in order, once each, and stops when the app does", async () => {
    const urls = [PAGE, "https://example.com/not-a-page", "https://shop.example.com/", PAGE, "http://127.0.0.1/", "https://trailreview.example/guides/winter-tents"], steps: number[] = [];
    const read = await fetchPages(urls, { onProgress: (done) => steps.push(done) });
    assert.deepEqual(read.map((p) => (p?.ok ? p.finalUrl : null)), [PAGE, null, urls[2], PAGE, null, urls[5]]);
    assert.ok(read.filter((p) => p?.ok).every((p) => p!.renderer === "crawl4ai") && steps.at(-1) === urls.length);
    const all25 = pagesOf("example.com").slice(0, 25).map(urlOf), together = (await ask("/extract_many", { urls: all25 })).results as Json[];
    assert.deepEqual(together.map((p) => p.title), await Promise.all(all25.map(async (url) => (await ask("/extract", { url })).title)));
    const stop = new AbortController(), res = await send("/extract_many", { urls: ["https://example.com/gear/accessories", ...all25.slice(0, 20)], stream: true }, { signal: stop.signal }), started = Date.now();
    setTimeout(() => stop.abort(), 100);
    await assert.rejects(res.text(), (err: Error) => err.name === "AbortError");
    assert.ok(Date.now() - started < 1200);
  });
  it("reads a small list one page at a time, shows its progress, and stops at once", async () => {
    const few = pagesOf("example.com").slice(0, 4).map(urlOf), many = pagesOf("example.com").slice(0, PACE.most + 1).map(urlOf), took = async (urls: string[]) => { const from = Date.now(); await ask("/extract_many", { urls }); return Date.now() - from; };
    const { services: web } = await import("../../web"), usual = PACE.wait;
    PACE.wait = 150;
    try {
      const steps: number[] = [], at: number[] = [], from = Date.now();
      const read = await fetchPages(few, { onProgress: (done) => { steps.push(done); at.push(Date.now() - from); } });
      assert.deepEqual([read.length, steps.at(-1)], [few.length, few.length]);
      assert.ok(read.every((p) => p?.ok));
      assert.ok(at.every((ms, i) => ms >= (i + 1) * 140), `pages arrived after ${at.join(", ")} ms`);
      // A single page and a long list don't wait.
      assert.ok((await took(few.slice(0, 1))) < 140 && (await took(many)) < 140 * many.length);
      // Once it's stopped, nothing else is read.
      const real = web[0].handle.bind(web[0]), stop = new AbortController(), sent = Date.now();
      let opened = 0;
      web[0].handle = (req) => { opened += 1; return real(req); };
      try {
        const res = await send("/extract_many", { urls: few, stream: true }, { signal: stop.signal });
        setTimeout(() => stop.abort(), 220);
        await assert.rejects(res.text(), (err: Error) => err.name === "AbortError");
        assert.ok(Date.now() - sent < 500, "it stopped straight away");
        const then = opened;
        await new Promise((done) => setTimeout(done, 400));
        assert.equal(opened, then, "it kept reading after it was stopped");
        assert.ok(then < few.length, `${then} pages were opened`);
      } finally { web[0].handle = real; }
    } finally { PACE.wait = usual; }
  });
  it("fails the way the real crawler does", async () => {
    assert.deepEqual(await Promise.all([["/crawl", {}], ["/extract", {}], ["/search", {}], ["/audit/crawl", {}], ["/brand/extract", {}], ["/extract_many", { urls: Array(26).fill(PAGE) }], ["/extract", []]].map(async ([at, body]) => (await send(at as string, body)).status)), Array(7).fill(422));
    assert.equal((await send("/search", { query: "sample error" })).status, 500);
    assert.deepEqual(await ask("/search", { query: "no results" }), { query: "no results", results: [] });
    assert.deepEqual(await (await fetch(`${CRAWLER_URL}/audit/crawl/${"0".repeat(32)}`)).json(), { status: "error", done: 0, total: 0, error: "not_found" });
    // The app never sends its crawler token here. A real one would be refused.
    assert.equal((await send("/search", { query: "tents" }, { headers: { "x-sidecar-token": "anything", "content-type": "application/json" } })).status, 401);
  });
});

describe("site audits", () => {
  const config = normalizeAuditConfig({}), small = (more: object = {}) => ({ domain: "example.com", seeds: ["https://example.com/"], maxPages: 60, config: { ...config.crawl, maxPages: 60, maxDepth: 2, ...more } });
  async function crawl(input: Parameters<typeof startRemoteCrawl>[0]) {
    const id = (await startRemoteCrawl(input))!, seen: number[] = [];
    for (let i = 0; i < 300; i += 1) {
      const s = (await remoteCrawlStatus(id))!;
      seen.push(s.done);
      if (s.status !== "running") { assert.equal(s.status, "done", s.error ?? ""); return { pages: s.pages!, site: s.site!, seen }; }
      await new Promise((r) => setTimeout(r, 30));
    }
    throw new Error("the crawl took too long");
  }

  it("reads the same pages as the app's built-in crawler, with the same facts about each", async () => {
    const remote = await crawl(small()), local = await crawlSite({ ...small(), inSitemap: new Set() }), mine = new Map(local.map((p) => [p.url, p]));
    // Pages that need scripts are meant to differ. They have their own test below.
    const sent = new Map<string, string>(), both: PageSnapshot[] = [];
    for (const p of remote.pages.filter((x) => mine.has(x.url))) { const r = await open(p.url); sent.set(p.url, "page" in r ? r.page.html : ""); if (!sent.get(p.url)!.includes("data-sample-into")) both.push(p); }
    assert.ok(remote.pages.length === 60 && both.length >= 45, `${both.length} of ${remote.pages.length}`);
    const facts = (p: PageSnapshot) => [p.title, p.metaRobots, p.canonical, p.h1, p.h2, p.lang, p.images.length, p.hasOpenGraph, p.hasTwitterCard, p.viewport, p.hsts, p.schemaTypes.length > 0, p.hasTables, p.mixedContent];
    for (const p of both.filter((x) => x.statusCode < 300)) {
      assert.deepEqual(facts(p), facts(mine.get(p.url)!), p.url);
      assert.equal(p.metaDescription, mine.get(p.url)!.metaDescription, p.url);
      assert.equal(p.metaDescription, metaOf(parse(await html(p.url)), "description"), p.url);
    }
    assert.ok(remote.seen.some((n) => n > 0 && n < 60), "its progress can be followed");
    assert.ok(remote.pages.every((p) => new URL(p.url).hostname === "example.com"));
  });
  it("gives each link's real position, and says no page changes when its scripts run", async () => {
    const { pages } = await crawl({ ...small(), seeds: [PAGE], maxPages: 1 }), raw = parse(await html(PAGE)), p = pages[0];
    const inside = (tag: string) => all(all(raw, tag)[0], (e) => e.tag === "a").length;
    const count = (position: string) => p.internalLinks.filter((l) => l.position === position).length;
    const menus = all(raw, "nav").reduce((n, nav) => n + all(nav, (e) => e.tag === "a").length, 0);
    assert.deepEqual([count("content"), count("navigation"), count("header") + count("footer")], [inside("main"), menus, inside("header") + inside("footer") - menus]);
    assert.ok(count("content") > 3 && menus > 3 && count("header") > 0, JSON.stringify(p.internalLinks.map((l) => l.position)));
    assert.deepEqual([p.contentOnlyInJs, p.renderedTitleDiff, p.renderedH1Diff], [false, false, false]);
    // A page that needs scripts does show a difference.
    const sent = `<!doctype html><html><head><title>Stores</title></head><body><main><h1>Stores</h1><div id="list"></div></main><script type="text/plain" data-sample-into="list"><h1>Our stores</h1><p>${"We have a store near you. ".repeat(20)}</p><a href="/about">About</a></script></body></html>`;
    const s = snapshot({ url: "https://example.com/stores", final: "https://example.com/stores", status: 200, finalStatus: 200, headers: {}, html: sent, ms: 5 }, { depth: 0, inSitemap: true, domain: "example.com", compare: true });
    assert.deepEqual([s.contentOnlyInJs, s.renderedH1Diff, s.renderedTitleDiff, s.internalLinks.length], [true, true, false, 1]);
    assert.match(markdown(sent, "https://example.com/"), /We have a store near you/);
    assert.equal(rendered("<p>No scripts</p>"), "<p>No scripts</p>");
  });
  it("finds a difference on every page that needs scripts, and no others", async () => {
    const report = await runAudit({ target: "example.com", siteUrl: MAIN, maxPages: 120 }), needs: string[] = [];
    for (const p of report.pages) { const r = await open(p.url); if ("page" in r && r.page.finalStatus === 200 && r.page.html.includes("data-sample-into")) needs.push(r.page.url); }
    const { pages } = await crawl({ ...small({ maxDepth: 5 }), maxPages: 120, config: { ...config.crawl, maxPages: 120, maxDepth: 5 } });
    for (const p of pages.filter((x) => x.statusCode === 200)) {
      const r = await open(p.url), uses = "page" in r && r.page.html.includes("data-sample-into");
      if (!uses) assert.deepEqual([p.contentOnlyInJs, p.renderedTitleDiff, p.renderedH1Diff], [false, false, false], p.url);
    }
    const differ = pages.filter((p) => p.contentOnlyInJs || p.renderedTitleDiff || p.renderedH1Diff).map((p) => p.url);
    console.log(`  ${needs.length} audited pages need scripts, the audit shows ${report.jsDiff.affected}, and the crawl finds ${differ.length}`);
    // The app's own crawler can't run scripts, so it never finds any.
    const off = await crawlSite({ ...small(), inSitemap: new Set() });
    assert.ok(off.every((p) => !p.contentOnlyInJs && !p.renderedTitleDiff && !p.renderedH1Diff));
    assert.ok(needs.length > 0);
    assert.equal(report.jsDiff.affected, needs.length);
    assert.deepEqual(differ.sort(), needs.sort());
  });
  it("keeps to the limits, patterns and subdomains it's given", async () => {
    assert.equal((await crawl({ ...small({ maxDepth: 0 }), maxPages: 50 })).pages.length, 1);
    assert.equal((await crawl({ ...small(), maxPages: 7 })).pages.length, 7);
    const only = (await crawl(small({ includePatterns: ["/guides/"], excludePatterns: ["water", "("] }))).pages.slice(1);
    assert.ok(only.length > 3 && only.every((p) => p.url.includes("/guides/") && !p.url.includes("water")), only.map((p) => p.url).join());
  });
  it("gives the same AI crawler, robots.txt and llms.txt checks as the app does", async () => {
    for (const domain of ["example.com", "shop.example.com", "trailreview.example"]) {
      const { pages, site } = await crawl({ domain, seeds: [], maxPages: 12, config: { ...config.crawl, maxDepth: 1 } }), own = await inspectSite(domain, pages);
      assert.deepEqual([site.aiBots, site.llmsTxt, site.robotsFound, site.orgSchema, site.hasAbout], [own.aiBots, own.llmsTxt, own.robotsFound, own.orgSchema, own.hasAbout], domain);
    }
    // And on an earlier day, its robots.txt and pages are that day's.
    const then = await atDaysAgo(45, () => crawl({ ...small(), maxPages: 10 })), now = await crawl({ ...small(), maxPages: 10 });
    assert.ok(then.site.aiBots.filter((b) => !b.allowed).length > now.site.aiBots.filter((b) => !b.allowed).length);
  });
  it("never runs custom JavaScript, but has results for the app's own checks", async () => {
    const g = globalThis as { __ranCustomCode?: boolean };
    const bad = ["globalThis.__ranCustomCode = true; return seofy.data('x');", "process.exit(1)", "return seofy.data(require('fs').readFileSync('/etc/hosts','utf8'))", "const text = (document.body?.innerText || '').toLowerCase(); const wanted = \"a\"; globalThis.__ranCustomCode = true; const count = 1; return seofy.data([count]);"];
    const good = [...SNIPPETS.map(([, name, , , code]) => ({ id: name, code })), ...EXAMPLES.map(([code], i) => ({ id: `app ${i}`, code }))];
    const { pages } = await crawl({ ...small({ snippets: [...good, ...bad.map((code, i) => ({ id: `bad ${i}`, code })), { id: "off", code: good[0].code, enabled: false }].map((s) => ({ name: s.id, enabled: true, ...s })) }), seeds: [PAGE], maxPages: 1 });
    const found = (pages[0] as unknown as { snippets: Record<string, { ok: boolean; values?: unknown[]; error?: string }> }).snippets;
    for (const [i] of bad.entries()) assert.match(found[`bad ${i}`].error ?? "", /doesn't run custom JavaScript/);
    assert.equal(g.__ranCustomCode, undefined);
    assert.ok(!("off" in found));
    const root = parse(await html(PAGE));
    assert.deepEqual(found["Headings"], { ok: true, values: ["h1", "h2", "h3"].map((t) => all(root, t).length) });
    assert.deepEqual(found["Title And Meta"].values![0], textOf(all(root, "title")[0]).length);
    assert.deepEqual([found["app 0"].values, found["app 6"].values], [[textOf(all(root, "title")[0])], [textOf(all(root, "h1")[0])]]);
    for (const { id } of good) assert.ok(found[id].ok || /^no /.test(found[id].error ?? ""), `${id}: ${JSON.stringify(found[id])}`);
    // None of the checks that sample AI writes, or that the app offers, is missing.
    assert.deepEqual([...KNOWN_CHECKS].sort(), SNIPPETS.map(([, name]) => name).sort());
    const offered = [...fs.readFileSync(path.join(frontend, "components/audit/CustomJsEditor.tsx"), "utf8").matchAll(/^\s+code: ("(?:[^"\\]|\\.)*"),$/gm)].map((m) => (JSON.parse(m[1]) as string).replace(/\s+/g, " ").trim());
    assert.ok(offered.length >= 6, String(offered.length));
    for (const code of offered) assert.ok(EXAMPLES.some(([c]) => c === code), code);
  });
  it("writes a snippet that does what each example prompt asks, and has a result for it", async () => {
    // The prompts under "Write with AI", read from the app, so a new or changed one needs adding here.
    const shown = /const SAMPLES[^=]*= \[([\s\S]*?)\n\];/.exec(fs.readFileSync(path.join(frontend, "components/audit/SnippetGenerator.tsx"), "utf8"))![1];
    const prompts = [...shown.matchAll(/label: ("(?:[^"\\]|\\.)*"),\s*prompt:\s*("(?:[^"\\]|\\.)*")/g)].map((m) => [JSON.parse(m[1]), JSON.parse(m[2])] as [string, string]);
    assert.equal(prompts.length, (shown.match(/\blabel:/g) ?? []).length);
    // For each: the snippet's name and columns, then its results on a shop page, a guide and the page below.
    const day = (url: string, root = "") => async () => /"dateModified":"(\d{4}-\d\d-\d\d)/.exec(await html(url))?.[1] ?? root;
    const shop = "https://shop.example.com/products/sleeping-bag", made = "https://example.com/made-for-this-test";
    const page = `<!doctype html><html><head><title>Made for this test</title><link rel="alternate" hreflang="en" href="/en"><link rel="alternate" hreflang="X-Default" href="/"><script src="https://www.googletagmanager.com/gtag/js?id=G-TEST12345"></script><script>var c = 'GTM-TEST99';</script>
      <script type="application/ld+json">{not valid</script><script type="application/ld+json">{"@graph":[{"@type":["Product","Thing"],"name":"Test","offers":[{"price":0,"priceCurrency":"EUR","availability":"https://schema.org/InStock"}]},{"@type":"BreadcrumbList","itemListElement":[{"position":2,"item":{"name":"Two"}},{"position":1,"name":"One"}]}]}</script></head>
      <body><header>Menu words <a href="/trial">Start your Free Trial today</a></header><main><nav>skip these words</nav><p>Four words are here</p><div class="Cookie-banner"><aside>not these words</aside></div><img src="/a.png"><img src="/b.png" alt=" "><img src="/pixel.gif" width="1" height="1"><img src="/c.png" alt="Fine">
      <details><summary>How big is it?</summary>Big.</details><section><h2>Frequently asked questions</h2><h3>Is it heavy?</h3><h3>Not a question</h3></section><a href="https://other.example/" rel="noopener NoFollow">Out</a> <a href="https://www.example.com/in">In</a> <a href="https://third.example/">Out too</a> <a href="mailto:a@example.com">Mail</a><p>By Test Writer</p><p>Last updated on 3 March 2026.</p></main></body></html>`;
    const want: Record<string, [string, string[], unknown, unknown, unknown]> = {
      "GA4 / GTM tags": ["Google Tags", ["GA4 IDs", "GTM IDs"], ["none", "none"], ["none", "none"], ["G-TEST12345", "GTM-TEST99"]],
      "Author byline": ["Author", ["Author"], ["Sam Rivera"], ["Sam Rivera"], ["Test Writer"]],
      "FAQ count": ["FAQ Questions", ["In Schema", "On Page"], (r: string) => [(r.match(/"@type":"Question"/g) ?? []).length, all(parse(r), "section").filter((x) => /Questions people ask/.test(textOf(all(x, "h2")[0]))).flatMap((x) => all(x, "h3")).length], [4, 4], [0, 2]],
      "hreflang check": ["Hreflang", ["Alternates", "x-default"], [0, "no"], [0, "no"], [2, "yes"]],
      "Images without alt": ["Images Without Alt", ["Without Alt", "First 3 Images"], [0, "none"], [0, "none"], [2, "https://example.com/a.png | https://example.com/b.png"]],
      "Main content words": ["Word Count", ["Words"], (r: string) => [textOf(all(parse(r), "main")[0]).split(/\s+/).length], (r: string) => [textOf(all(parse(r), "main")[0]).split(/\s+/).length], [32]],
      "Last updated date": ["Last Updated", ["Last Updated"], async () => [(await day(shop)()) || /Updated <time datetime="([^"]+)/.exec(await html(shop))![1]], async () => [await day(PAGE)()], ["2026-03-03"]],
      "CTA above the fold": ["CTA Above The Fold", ["Visible", "Button Text"], ["no", "none"], ["no", "none"], ["yes", "Start your Free Trial today"]],
      "Nofollow external links": ["Nofollow External Links", ["External", "Nofollow"], [0, 0], [0, 0], [2, 1]],
      "Schema @types": ["Schema Types", ["Types"], (r: string) => [[...new Set([...r.matchAll(/"@type":"(\w+)"/g)].map((m) => m[1]))].join(" | ")], (r: string) => [[...new Set([...r.matchAll(/"@type":"(\w+)"/g)].map((m) => m[1]))].join(" | ")], ["Product | Thing | BreadcrumbList"]],
      "Breadcrumb trail": ["Breadcrumb Trail", ["Breadcrumbs"], ["Home > Sleeping bag by Example Outdoors"], ["Home > Best trail running shoes, tested"], ["One > Two"]],
      "Product price & stock": ["Product Price And Stock", ["Price", "Currency", "Availability"], "no price or stock in the product markup", "no price or stock in the product markup", ["0", "EUR", "InStock"]],
    };
    assert.deepEqual(prompts.map(([label]) => label).sort(), Object.keys(want).sort());
    const snippets: { id: string; name: string; code: string; enabled: boolean }[] = [];
    for (const [label, prompt] of prompts) {
      const r = await generateSnippet({ prompt, existingNames: [], override: null }), b = r.body as { snippet: { name: string; columns: string[]; about: string; code: string }; warnings: string[]; repaired: boolean };
      assert.equal(r.status, 200, `${label}: ${JSON.stringify(r.body)}`);
      assert.deepEqual([b.snippet.name, b.snippet.columns, b.warnings, b.repaired], [want[label][0], want[label][1], [], false], label);
      assert.ok(b.snippet.about.length > 20 && b.snippet.code.length < 1600, `${label}: ${b.snippet.code.length} characters`);
      snippets.push({ id: label, name: label, code: b.snippet.code, enabled: true });
    }
    const results: Record<string, unknown>[] = [];
    for (const [domain, url] of [["shop.example.com", shop], ["example.com", PAGE]]) for (const some of [snippets.slice(0, 6), snippets.slice(6)]) {
      const { pages } = await crawl({ domain, seeds: [url], maxPages: 1, config: { ...config.crawl, maxPages: 1, snippets: some } });
      results.push((pages[0] as unknown as { snippets: Record<string, unknown> }).snippets);
    }
    results.push(runChecks(snippets, { url: made, final: made, status: 200, finalStatus: 200, headers: {}, html: page, ms: 1 })!);
    const found = [{ ...results[0], ...results[1] }, { ...results[2], ...results[3] }, results[4]], raw = [await html(shop), await html(PAGE), page];
    for (const [label, [, columns, ...expected]] of Object.entries(want)) for (const [i, e] of expected.entries()) {
      const values = typeof e === "function" ? await e(raw[i]) : e, got = found[i][label] as { ok: boolean; values?: unknown[]; error?: string };
      assert.deepEqual(got, typeof values === "string" ? { ok: false, error: values } : { ok: true, values }, `${label}, page ${i + 1}`);
      if (Array.isArray(values)) assert.equal(values.length, columns.length, label);
    }
  });
  it("answers other requests with the right snippet, and only looks for a phrase when it's asked to", async () => {
    const ask = async (prompt: string) => { const r = await generateSnippet({ prompt, existingNames: [], override: null }); return (r.body as { snippet?: { name: string; code: string } }).snippet; };
    for (const [prompt, name] of [["Count the FAQ questions on each page", "FAQ Questions"], ["count the h2 headings on each page", "Headings"], ["Find the published date", "Page Date"], ["How many images are on the page?", "Image Alt Text"], ["How many words are in the article?", "Word Count"], ["Show the price", "Price"], ["Count internal links", "Link Counts"], ["How many videos are embedded?", "Videos"], ["How long is the meta description?", "Title And Meta"], ["Does the page mention \"free delivery\"?", "Text Check"], ["Check if it says 'made to last'", "Text Check"]]) assert.equal((await ask(prompt))?.name, name, prompt);
    const cta = (await ask("Is a 'Talk to sales' or “Contact us” button above the fold?"))!, shown = { url: PAGE, final: PAGE, status: 200, finalStatus: 200, headers: {}, ms: 1, html: "<body><a href=/x>Contact us now</a></body>" };
    assert.match(cta.code, /const wanted = \["talk to sales","contact us"\];/);
    const run = (code: string, html = shown.html) => runChecks([{ id: "x", code }], { ...shown, html })!.x;
    assert.deepEqual(run(cta.code), { ok: true, values: ["yes", "Contact us now"] });
    // Far down the page doesn't count, and neither does hidden text.
    assert.deepEqual(run(cta.code, `<body><p>${"word ".repeat(150)}</p><a href=/x>Contact us</a></body>`), { ok: true, values: ["no", "none"] });
    assert.deepEqual(run(cta.code, "<body><div hidden><a href=/x>Contact us</a></div></body>"), { ok: true, values: ["no", "none"] });
    // Only its list of words can change. Anything else in it isn't a known check, so it isn't run.
    for (const list of ['[globalThis.__ranCustomCode = "x"]', '["a"].concat(["b"])', "[]", '[1]', '[""]', '["a"]; globalThis.__ranCustomCode = true; const b = ["b"]']) assert.match(JSON.stringify(run(cta.code.replace(/\["talk to sales","contact us"\]/, () => list))), /doesn't run custom JavaScript/, list);
    assert.match(JSON.stringify(run(cta.code.replace("const says", "globalThis.__ranCustomCode = true; const says"))), /doesn't run custom JavaScript/);
    assert.equal((globalThis as { __ranCustomCode?: boolean }).__ranCustomCode, undefined);
  });
  it("runs a whole audit as a rendered crawl", async () => {
    const r = await runAudit({ target: "example.com", siteUrl: MAIN, maxPages: 40 });
    assert.deepEqual([r.tier, r.pagesCrawled, (r as unknown as { source?: string; crawlSource?: string }).source ?? "crawl4ai"], ["full", 40, "crawl4ai"]);
    assert.ok(r.siteHealth! > 30 && r.siteHealth! <= 100);
  });
});

describe("the other features that use it", () => {
  it("maps internal links with their real positions", async () => {
    const urls = [PAGE, "https://example.com/", "https://example.com/gear/tents"], read = await crawlPages(urls, 3);
    for (const url of urls) {
      const p = read.get(url) ?? [...read.values()].find((x) => x.url.replace(/\/$/, "") === url.replace(/\/$/, ""))!, raw = await html(url);
      const root = parse(raw), here = new URL(url).pathname, own = (tag: string) => all(all(root, tag)[0], (e) => e.tag === "a" && e.attrs.href !== here).length;
      assert.ok(p?.ok, url);
      assert.deepEqual([p.links.filter((l) => l.position === "content").length, p.links.length], [own("main"), own("header") + own("main") + own("footer")], url);
      for (const l of p.links) assert.ok(raw.includes(new URL(l.target).pathname) || new URL(l.target).pathname === "/", l.target);
    }
  });
  it("reads a site's brand, and only sends pictures as data: addresses", async () => {
    for (const { siteUrl, host } of PROPERTIES) {
      const c = await captureSite(siteUrl), raw = await html(`https://${host}/`);
      assert.equal(c.extraction.source, "sidecar");
      for (const { hex } of c.extraction.colorCounts ?? []) assert.ok(raw.toLowerCase().includes(hex), `${host}: ${hex} isn't on the page`);
      assert.deepEqual(c.extraction.fontFamilies?.slice(0, 2), ["Nunito Sans", "Fraunces"]);
      assert.ok(c.colors.brand.length + c.colors.semantic.length >= 1);
      assert.deepEqual([...Buffer.from(c.screenshot!, "base64").subarray(0, 4)], [137, 80, 78, 71]);
      for (const picture of [...c.logoCandidates, c.faviconHref, c.ogImage]) assert.match(picture ?? "data:image/svg+xml;base64,", /^data:image\/svg\+xml;base64,/);
      assert.ok(c.logoCandidates.length === 1 && c.ogImage, host);
    }
  });
  it("finds llms.txt pages by crawling, and answers Diagnostics without trying this computer", async () => {
    const { metas } = await collectPages({ source: "crawl", domain: "shop.example.com", siteUrl: null, maxPages: 15 } as Parameters<typeof collectPages>[0]);
    assert.ok(metas.length >= 10 && metas.every((m) => new URL(m.url).hostname === "shop.example.com" && m.title), JSON.stringify(metas.slice(0, 2)));
    const checks = ((await (await diagnostics()).json()) as { checks: { key: string; status: string; detail: string }[] }).checks;
    assert.match(checks.find((c) => c.key === "crawler")!.detail, /installed and running/);
    const log = path.join(scratch, "sample-blocked.log");
    assert.doesNotMatch(fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "", /port \d+ on this computer/);
  });
});

describe("web search", () => {
  it("finds pages that open, with their own titles and words, in the same order as Google", async () => {
    for (const query of ["best camping stove", "trail running shoes", "hiking boots vs trail runners", "winter tents", "how to wash a sleeping bag", "email marketing for cafes"]) {
      const r = await webSearch(query, { num: 5, read: 2, confirmPaid: async () => { throw new Error("it should never need paid search"); } });
      assert.deepEqual([r.source, r.results.length], ["crawl4ai", 5], query);
      const order = resultsFor(query, 12).map((x) => x.url);
      for (const [i, x] of r.results.entries()) {
        const root = parse(await html(x.url)), text = textOf(all(root, "main")[0]);
        assert.equal(x.title, textOf(all(root, "title")[0]));
        assert.ok(text.includes(x.snippet) || textOf(root).includes(x.snippet.slice(0, 60)) || decode(await html(x.url)).includes(x.snippet.slice(0, 60)), `${x.url}: ${x.snippet}`);
        assert.ok(i === 0 || order.indexOf(x.url) > order.indexOf(r.results[i - 1].url), `${query}: ${x.url}`);
        if (PROPERTIES.some((p) => p.host === new URL(x.url).hostname)) assert.ok(["live", "extra"].includes(findPage(new URL(x.url).hostname, new URL(x.url).pathname)!.reason), x.url);
      }
      assert.ok(r.results[0].excerpt, query);
      assert.deepEqual(loads(r), []);
    }
  });
});

describe("fact-checks", () => {
  const subjects = [...SITE_TOPICS.map((t) => t.name), "winter sleeping bag", "hiking poles", "winter hiking", "how to pitch a tent", "email marketing for cafes"];

  it("gives a mix of verdicts, each backed by pages that really say it", async () => {
    const counts: Record<string, number> = {};
    let all3 = 0;
    for (const subject of subjects) {
      const report = await runFactCheck(article(`TOPIC: ${subject}`, subject)), kinds = new Set(report.claims.map((c) => c.verdict));
      assert.ok(report.claims.length >= 3, `${subject}: ${report.claims.length}`);
      assert.ok(kinds.size >= 2 && kinds.has("contradicted"), `${subject}: ${[...kinds]}`);
      if (kinds.size === 3) all3 += 1;
      for (const c of report.claims) {
        counts[c.verdict] = (counts[c.verdict] ?? 0) + 1;
        assert.doesNotMatch(c.evidence, /No sources were found/, c.claim);
        const known = factFor(c.claim);
        assert.ok(known?.notes || isStatement(c.claim.replace(/^(?:For|When you) [^,]+, (.)/, (_, x: string) => x.toUpperCase())), c.claim);
        if (c.verdict === "unverified") {
          // It links to a related page that takes no side.
          const related = await open(c.source!);
          assert.ok("page" in related && related.page.finalStatus === 200 && !saysIt(textOf(parse(related.page.html)), known?.says ?? c.claim), c.claim);
          assert.ok(!new URL(c.source!).hostname.endsWith("example.com") && c.evidence.includes(siteName(new URL(c.source!).hostname)), c.evidence);
          continue;
        }
        const fact = factFor(c.claim)!, said = c.verdict === "contradicted" ? fact.instead! : fact.says, page = await open(c.source!);
        // The source really says it, isn't the user's own site, and is named in the reason.
        assert.ok("page" in page && page.page.finalStatus === 200 && saysIt(textOf(all(parse(page.page.html), "main")[0]), said), `${c.source} doesn't say: ${said}`);
        assert.ok(!new URL(c.source!).hostname.endsWith("example.com") && c.evidence.includes(siteName(new URL(c.source!).hostname)), c.evidence);
        assert.ok(c.confidence > 0.6 && c.confidence < 0.95);
      }
    }
    console.log(`  verdicts for ${subjects.length} articles: ${JSON.stringify(counts)}. ${all3} have all three`);
    assert.ok(counts.supported > 20 && counts.contradicted >= subjects.length && counts.unverified > 10 && all3 >= subjects.length - 2, JSON.stringify(counts));
  });
  it("always finds the same for the same claim, on any day and in any order", async () => {
    const text = article("TOPIC: winter tents", "winter tents"), first = JSON.stringify(await runFactCheck(text));
    for (const n of [0, 1, 30, 90]) assert.equal(JSON.stringify(await atDaysAgo(n, () => runFactCheck(text))), first, `${n} days ago`);
    const claim = "For trail running shoes, most pairs last 300 to 500 miles.", pages = async () => (await ask("/search", { query: claim, max: 4 })).results;
    assert.deepEqual(await atDaysAgo(60, pages), await pages());
    assert.equal(((await pages()) as Json[]).length, 4);
  });
  it("never backs or disputes a claim that isn't from the sample guides, whatever it's about", async () => {
    const real = ["Most Nike pairs last 300 to 500 miles.", "Nike trail running shoes last 300 to 500 miles.", "For Nike trail running shoes, most pairs last 300 to 500 miles.", "Most pairs last 900 miles.", "Most pairs don't last 300 to 500 miles.", "Jane Smith was arrested for fraud in 2019.", "Acme Corp's tents catch fire and have hurt three people.", "The election was decided by 12,000 votes.", "This vaccine causes heart problems.", "According to Jane Smith, down is warmer for its weight and packs smaller.", "Down is warmer for its weight and packs smaller than Patagonia.",
      "For Nike, most pairs last 300 to 500 miles.", "For winter camping, most pairs last 300 to 500 miles.", "Most pairs last 300 to 500 miles, Найк.", "Most pairs last 300 to 500 miles, 耐克.", "Most pairs last -300 to 500 miles.", "Most pairs last 300 to 500% miles.", "Most pairs last 300 to 500 miles.\nJane Smith lied about it.",
      // The field notes' claims too, with a name in capitals or lower case, and in other alphabets.
      "Most Nike trail running shoes lose their grip before their cushioning.", "most nike trail running shoes lose their grip before their cushioning.", "Nike says a well-kept down jacket can stay warm for many winters.", "Detergent removes a Coleman tent's waterproof coating.", "For camping stoves, wind makes a Jetboil stove use more fuel than cold does.",
      "When everyone is responsible, small problems wait too long, says Jane Smith.", "Small problems grow over a long day at Acme.", "Hot drinks and one cooked meal take about 25 kg of gas per person each day.", "Hot drinks and one cooked meal take about 52 g of gas per person each day.", "A gas canister can't overheat if you wrap a windshield around it.", "Cotton layers stay wet, 耐克."];
    for (const claim of real) {
      assert.equal(factFor(claim), null, claim);
      const pages = (await ask("/search", { query: claim, max: 4 })).results as { title: string; snippet: string }[];
      for (const p of pages) { assert.match(p.title, /^Common questions about /, claim); assert.doesNotMatch(`${p.title} ${p.snippet}`, /Nike|Smith|Acme|election|vaccine|Patagonia|fraud|fire/i); }
    }
    const report = await runFactCheck(`# Notes\n\n${real.slice(5, 9).join(" ")}`);
    assert.ok(report.claims.length >= 2 && report.claims.every((c) => c.verdict === "unverified"), JSON.stringify(report));
    // When there are pages, they're only common questions about one of our own subjects. Otherwise, it says there are none.
    for (const c of report.claims) assert.ok(c.source ? /\/articles\/common-questions-about-[a-z-]+$/.test(c.source) && !/No sources/.test(c.evidence) : c.evidence === "No sources were found for this.", JSON.stringify(c));
    assert.ok(report.claims.some((c) => c.source) && report.claims.some((c) => !c.source), JSON.stringify(report));
    // A seeded sentence with a name in it is checked as it was written, and never turned into one of our own claims.
    const named = await runFactCheck("# How to choose trail running shoes\n\nMost Nike pairs lose their grip before their cushioning. Nike says gravel needs shorter lugs that last.\n\n- **Gravel and Nike paths:** lugs of 3 to 4 mm are enough, and they last longer.");
    assert.ok(named.claims.length >= 2 && named.claims.every((c) => c.verdict === "unverified" && /Nike/.test(c.claim)), JSON.stringify(named));
    // And its wording only counts in an article about the same subject.
    const other = await runFactCheck("# How to choose winter gloves\n\nMost pairs lose their grip before their cushioning. Roads wear soft lugs down quickly. Rinse it twice. Feel for lumps. If you find any, it isn't dry yet.");
    assert.doesNotMatch(JSON.stringify(other), /Most trail running shoes|sleeping bag needs two rinses|Lumps in the filling/);
    // Even when the pages given say exactly the same thing as the claim.
    const { verdict } = await import("../../ai/replies-content");
    const made = verdict("CLAIM: Jane Smith was arrested for fraud in 2019.\n\nWEB EVIDENCE:\n[1] News — https://news.example/a\nJane Smith was arrested for fraud in 2019.\n\nReturn ONLY JSON");
    assert.deepEqual([made.verdict, made.sourceIndex], ["unverified", null]);
  });
  it("has a real page behind every disagreement, and the guides haven't changed", () => {
    for (const [kind, look] of Object.entries(SECOND_LOOKS).filter(([, l]) => l.points.length)) {
      const main = topicFor(look.subject), second = topicFor(`a second look at ${look.subject}`), questions = topicFor(`common questions about ${look.subject}`);
      assert.equal(kindOf(main), kind, look.subject);
      const text = (t: typeof main) => [...topicSentences(t), ...t.faq.map(([, a]) => a)].join(" ");
      for (const [says, instead] of look.points) {
        assert.ok(saysIt(text(main), says), `${kind} doesn't say: ${says}`);
        assert.ok(saysIt(text(second), instead) && !saysIt(text(main), instead), instead);
        assert.ok(!saysIt(text(second), says) && !saysIt(text(questions), says) && !saysIt(text(questions), instead), says);
        assert.equal(factFor(says)?.stance, "disputed", says);
      }
      for (const f of [...facts().values()].filter((x) => x.kind === kind)) assert.ok(!saysIt(text(questions), f.says) && !saysIt(text(second), f.says), f.says);
      assert.doesNotMatch(JSON.stringify([second, questions]).replace(/example\.com/g, ""), /\bexample\b/i);
    }
  });
  it("has field notes that say each claim, articles that disagree where it's disputed, and no names", async () => {
    for (const [kind, notes] of Object.entries(FIELD_NOTES)) {
      const { subject } = SECOND_LOOKS[kind], text = async (path: string) => textOf(all(parse(await html(`https://trailreview.example/articles/${path}-${slug(subject)}`)), "main")[0]);
      const own = await text("field-notes-on"), second = await text("a-second-look-at"), questions = await text("common-questions-about");
      for (const { from, says, stance, instead } of notes) {
        const fact = factFor(says);
        assert.ok(fact?.notes && fact.kind === kind && fact.stance === stance, `${says} is already in a main guide`);
        assert.deepEqual([saysIt(own, says), saysIt(second, says), saysIt(questions, says)], [stance !== "unclear", false, false], says);
        assert.equal(stance === "disputed", !!instead, says);
        if (instead) assert.deepEqual([saysIt(own, instead), saysIt(second, instead), saysIt(questions, instead)], [false, true, false], instead);
        // General advice only: no capital letters inside a sentence, where a name would be.
        for (const s of [says, instead ?? ""]) assert.doesNotMatch(s, /[^.!?]\s[A-Z]|\bexample\b/, s);
        if (from) assert.notEqual(from, says);
      }
    }
    // A subject with no notes is treated like any other text.
    assert.equal(kindOf(topicFor("field notes on hammocks")), "gear");
  });
  it("had an answer for every request the app made, and nothing can load from another site", async () => {
    assert.deepEqual(missed(), []);
    const used = new Set(calls.filter((c) => c.url.startsWith(CRAWLER_URL)).map((c) => new URL(c.url).pathname.replace(/[0-9a-f]{32}$/, "{id}")));
    assert.deepEqual([...used].sort(), ["/audit/crawl", "/audit/crawl/{id}", "/brand/extract", "/crawl", "/extract", "/extract_many", "/health", "/search"].sort());
  });
});
