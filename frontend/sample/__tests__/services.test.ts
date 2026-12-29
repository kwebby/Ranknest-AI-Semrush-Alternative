import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import https, { get as namedGet } from "node:https";
import path from "node:path";
import { test } from "node:test";
import { getIndexation, inspectUrls } from "@/lib/gsc/indexation-service";
import { createSheet, getAccessToken, listSitemaps, listSites } from "@/lib/gsc/google";
import { getHourlyTraffic } from "@/lib/gsc/hourly";
import { buildGaReport } from "@/lib/ga/report";
import { checkPublicUrl, fetchPublic, privateHostOf } from "@/lib/http/publicUrl";
import { getSiteIcon } from "@/lib/site-icons/store";
import { planStatuses } from "@/lib/ai/plans";
import { activeConfig } from "@/lib/ai/provider";
import { chatgptPlanService } from "@/lib/ai/plans/chatgpt/service";
import { fetchTrendingSearches } from "@/lib/trends/google-trends";
import { fetchFeed, fetchFeedPage } from "@/lib/trends/rss";
import { fetchMostPopular, searchVideos } from "@/lib/trends/youtube";
import { NO_ICON, pagesOf, urlOf } from "../site";
import { MEMBER, SAMPLE_AI, SAMPLE_KEY } from "../world";

const MAIN = "sc-domain:example.com", data = process.env.SEOFY_DATA_DIR!;
const read = (url: string, o: object = {}) => fetchPublic(url, { maxBytes: 500_000, timeoutMs: 8000, ...o });

test("startup writes only made-up keys, and never replaces one that's there", async () => {
  const keys = fs.readFileSync(path.join(data, ".env.local"), "utf8");
  for (const line of keys.split("\n").filter((l) => /(KEY|SECRET|PASSWORD|CLIENT_ID)=/.test(l))) assert.ok(line.includes(SAMPLE_KEY), line);
  const tokens = JSON.parse(fs.readFileSync(path.join(data, "seofy-data/tokens.json"), "utf8"));
  assert.ok(tokens.access_token.startsWith(SAMPLE_KEY) && tokens.expiry > Date.UTC(2090, 0) && tokens.email === MEMBER.email);
  assert.deepEqual((({ provider, model }) => ({ provider, model }))((await activeConfig())!), { provider: SAMPLE_AI.provider, model: SAMPLE_AI.model });
});

test("no real AI plan or tool can be found or signed in to", async () => {
  const s = await planStatuses({ refresh: true });
  assert.equal(s.chatgpt.state, "signed-out");
  assert.equal(s.claude.state, process.platform === "darwin" ? "not-installed" : "unsupported-platform"); // the Claude plan works on a Mac only
  await assert.rejects(chatgptPlanService.startSignIn("browser"));
  await assert.rejects(chatgptPlanService.startSignIn("device"));
  assert.ok(!JSON.stringify(await chatgptPlanService.status()).includes("http"), "no sign-in link is ever made");
});

test("node:http and node:https are answered, and a name's address is still checked first", async () => {
  const page = await read("https://example.com/guides/trail-running-shoes");
  assert.ok(page?.status === 200 && page.buf.toString().includes("<h1>"));
  assert.ok(await checkPublicUrl("https://example.com/"));
  assert.equal(await privateHostOf("example.com"), undefined);
  // The app's own check says no: nothing is sent.
  assert.equal(await read("https://example.com/", { resolve: async () => [{ address: "10.0.0.5", family: 4 }] }), null);
  assert.equal(await read("https://example.com/", { resolve: async () => [] }), null);
  for (const url of ["http://127.0.0.1:7172/", "http://localhost/", "http://10.0.0.1/", "http://169.254.169.254/", "http://[::1]/", "https://router/", "https://printer.local/"]) assert.equal(await read(url), null, url);
  // A caller's lookup that fails ends the request with its error.
  await assert.rejects(new Promise((ok, no) => https.get("https://example.com/", { lookup: ((_h: string, _o: unknown, cb: (e: Error) => void) => cb(new Error("refused by the lookup"))) as never }, ok).on("error", no)), /refused by the lookup/);
});

test("size limits, stopping early, HEAD, redirects and the other ways to call", async () => {
  const big = "https://example.com/sitemap-gear.xml";
  const cut = await read(big, { maxBytes: 1000, truncate: true });
  assert.ok(cut?.truncated && cut.buf.length === 1000);
  assert.equal(await read(big, { maxBytes: 1000 }), null);
  assert.equal(await read("https://example.com/", { signal: AbortSignal.abort() }), null);
  const slow = new AbortController(), started = Date.now();
  setTimeout(() => slow.abort(), 100);
  assert.equal(await read("https://example.com/gear/accessories", { signal: slow.signal }), null);
  assert.ok(Date.now() - started < 1000, "Stop ends a slow page at once");

  const hop = await read("http://www.example.com/shop/camping-tent");
  assert.ok(hop?.status === 200 && hop.url === "https://example.com/gear/reviews/camping-tent");
  assert.equal((await read("https://example.com/shop/camping-tent", { manualRedirects: true }))?.headers.location, "/shop/old/camping-tent");

  const call = (make: (done: (res: http.IncomingMessage) => void) => http.ClientRequest) => new Promise<{ status?: number; type?: string; body: string }>((ok, no) => {
    make((res) => { let body = ""; res.setEncoding("utf8"); res.on("data", (c) => (body += c)); res.on("end", () => ok({ status: res.statusCode, type: res.headers["content-type"], body })); }).on("error", no);
  });
  const head = await call((done) => { const r = https.request(new URL("https://example.com/"), { method: "HEAD" }, done); r.end(); return r; });
  assert.deepEqual([head.status, head.body], [200, ""]);
  assert.match((await call((done) => https.get({ hostname: "example.com", path: "/robots.txt" }, done))).body, /Disallow: \/search\//);
  assert.match((await call((done) => namedGet("https://example.com/llms.txt", done))).body, /^# Example Outdoors/);
  assert.equal((await call((done) => http.get("http://example.com/", done))).status, 301);
});

test("what no service answers fails like a site that's down, and is written to the log", async () => {
  for (const go of [() => https.get("https://nobody-answers.test/x"), () => http.get("http://203.0.113.9/x"), () => https.get("https://offline.example/")]) {
    await assert.rejects(new Promise((ok, no) => go().on("response", ok).on("error", no)), /socket hang up|ECONN/);
  }
  assert.match(fs.readFileSync(path.join(data, "sample-blocked.log"), "utf8"), /no answer for: GET nobody-answers\.test\/x/);
});

test("requests to this computer still go to Node and the guard", async () => {
  const server = http.createServer((_q, r) => r.end("local")).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as { port: number }).port;
  const body = await new Promise<string>((ok, no) => http.get(`http://127.0.0.1:${port}/`, (res) => { let s = ""; res.on("data", (c) => (s += c)); res.on("end", () => ok(s)); }).on("error", no));
  assert.equal(body, "local");
  server.close();
  await assert.rejects(new Promise((ok, no) => http.get("http://127.0.0.1:9/health", ok).on("error", no)), /Demo mode/);
});

test("Google accepts only the made-up sign-in", async () => {
  const token = (await getAccessToken())!;
  assert.equal((await listSites(token))[0].siteUrl, MAIN);
  await assert.rejects(listSites("some-other-token"), /401/);
  await assert.rejects(listSitemaps(token, "sc-domain:someone-else.example"), /403/);
  const swap = (form: Record<string, string>) => fetch("https://oauth2.googleapis.com/token", { method: "POST", body: new URLSearchParams(form) });
  assert.equal((await swap({ grant_type: "authorization_code", code: "4/not-a-sample-code" })).status, 400);
  assert.equal((await swap({ grant_type: "refresh_token", refresh_token: `${SAMPLE_KEY}-google-refresh` })).status, 200);
  const sheet = await createSheet(token, "Test", ["A"], [["1"]]);
  assert.match(sheet, /^http:\/\/localhost:\d+\/library\?sheet=sample-sheet-1$/);
});

test("Indexation: 412 pages, and 318 indexed after the inspections", async () => {
  let report = await getIndexation(MAIN);
  assert.equal(report.totals.universe, 412);
  assert.equal(report.totals.indexed, 285);
  const urls = pagesOf("example.com").filter((p) => !["live", "extra", "unknown"].includes(p.reason)).map(urlOf);
  ({ report } = await inspectUrls(MAIN, { urls, max: 200 }));
  const { universe, indexed, notIndexed, unknown, errors, coveragePct } = report.totals;
  assert.deepEqual({ universe, indexed, notIndexed, unknown, errors, coveragePct }, { universe: 412, indexed: 318, notIndexed: 64, unknown: 30, errors: 2, coveragePct: 77.2 });
});

test("Analytics, through the app's own report", async () => {
  const r = await buildGaReport(MAIN, "28d");
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.totals.sessions, 31260);
  assert.deepEqual(r.channels.map((c) => [c.channel, c.sessions]), [["Organic Search", 17480], ["Direct", 8110], ["Referral", 5670]]);
  const add = (rows: { sessions: number }[]) => rows.reduce((s, x) => s + x.sessions, 0);
  assert.deepEqual([add(r.ai), add(r.social), add(r.referrals.filter((x) => x.source.endsWith(".example") && x.source !== "assistant.example"))], [1186, 1590, 2894]);
  assert.deepEqual([r.aiPages, r.socialPages, r.referralPages].map((p) => p.reduce((s, x) => s + x.total, 0)), [1186, 1590, 5670]);
  assert.equal(r.daily.reduce((s, d) => s + d.sessions, 0), 31260);
  assert.equal(r.ai.find((x) => x.source === "perplexity.ai")?.detection, "ranknest");
  for (const site of ["https://shop.example.com/", "https://blog.example.com/"]) assert.ok((await buildGaReport(site, "90d")).ok, site);
});

test("hourly traffic, through the app's own code", async () => {
  const h = await getHourlyTraffic(MAIN, { hours: 24 });
  assert.equal(h.status, "ok");
  assert.equal(h.points.length, 24);
  assert.ok(h.points.some((p) => p.partial) && h.points.some((p) => !p.partial));
});

test("site icons: each site's own, and none where there isn't one", async () => {
  for (const host of ["example.com", "trailreview.example", "shop.example.com", "some-other-site.example"]) {
    const a = await getSiteIcon(host);
    assert.ok(a.state === "found" && a.icon.type === "image/svg+xml" && a.icon.buf.length < 5000, host);
  }
  for (const host of NO_ICON) assert.equal((await getSiteIcon(host)).state, "none", host);
});

test("Trends, YouTube and feeds, through the app's own code", async () => {
  const trends = await fetchTrendingSearches("US");
  assert.ok(trends.length === 28 && trends[0].title === "first snow forecast" && trends[0].metricValue === 100000 && trends[0].related!.length === 3);
  assert.ok((await fetchTrendingSearches("GB")).length > 10);

  const feed = await fetchFeed("https://trailreview.example/feed.xml");
  assert.equal(feed.items.length, 20);
  const older = await fetchFeedPage("https://trailreview.example/feed.xml", 2, async () => new Set());
  assert.ok(older.anyNew && older.items.length === 20 && !older.items.some((i) => feed.items.some((f) => f.guid === i.guid)));
  assert.ok((await fetchFeed("https://campnotes.example/atom.xml")).items.length > 5);
  assert.ok((await fetchFeed("https://www.youtube.com/feeds/videos.xml?channel_id=SAMPLE")).items.length > 2);
  assert.equal((await read(feed.items[0].url!))?.status, 200);

  const popular = await fetchMostPopular({ regionCode: "US" }), found = await searchVideos({ q: "camping stove", order: "viewCount" });
  assert.ok(popular.items.length > 10 && found.items.length === 24 && !!found.items[0].metricValue && !!found.items[0].duration);
  assert.ok([...popular.items, ...found.items, ...trends].every((i) => !i.image || i.image.startsWith("data:image/")), "no picture comes from another site");
});

test("webhooks and Supabase", async () => {
  assert.equal((await fetch("https://hooks.example.com/a", { method: "POST", body: "{}" })).status, 200);
  assert.match(fs.readFileSync(path.join(data, "sample-webhooks.log"), "utf8"), /hooks\.example\.com\/a/);
  assert.equal((await fetch("https://abc.supabase.co/rest/v1/x")).status, 503);
  assert.equal((await fetch("https://dataforseo.com/favicon.ico")).status, 404); // Settings shows a letter instead
});

test("cited pages differ, but every sentence the fact checks rely on stays the same", async () => {
  const { renderPage } = await import("../hosts/web"), { findPage, pagesOf } = await import("../site"), { all, parse, textOf } = await import("../hosts/crawler/html");
  // The fact checks read paragraphs and list items, in order. Only the byline may change.
  const blocks = (html: string) => all(all(parse(html), "main")[0], (e) => e.tag === "p" || e.tag === "li").filter((e) => !/^(By .+|Updated )/.test(textOf(e))).map(textOf);
  const subjects = ["best-trail-running-shoes", "ultralight-backpack", "how-to-waterproof-a-tent", "winter-tents", "sleeping-bag-temperature-rating", "best-camping-stove"];
  const hosts = ["trailreview.example", "peakgear.example", "campnotes.example", "runlab.example", "summitnotes.example", "shoefit.example"];
  const shapes = new Map<string, Set<string>>(), seen = { steps: 0, noAuthor: 0, noDate: 0, extraTable: 0, late: 0 };
  for (const subject of subjects) for (const host of hosts) {
    const page = findPage(host, `/guides/${subject}`)!, plain = renderPage(page, false), html = renderPage(page);
    assert.deepEqual(blocks(html), blocks(plain), `${host} ${subject}`);
    assert.equal(renderPage(page), html, "it's the same every time");
    const main = /<main>([\s\S]*)<\/main>/.exec(html)![1], count = (tag: string) => (main.match(new RegExp(`<${tag}\\b`, "g")) ?? []).length;
    // The author and date always agree: in the byline, the author tag and the structured data.
    const article = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1])).find((x) => x["@type"] === "Article");
    assert.equal(!!article.author, /<meta name="author"/.test(html) && /<p class="by">By /.test(main), `${host} ${subject}: author`);
    assert.equal(article.dateModified ?? null, /<time datetime="([^"]+)"/.exec(main)?.[1] ?? null, `${host} ${subject}: date`);
    assert.ok(!article.datePublished || article.datePublished <= article.dateModified, "it wasn't updated before it was published");
    seen.steps += count("ol") ? 1 : 0; seen.noAuthor += article.author ? 0 : 1; seen.noDate += article.dateModified ? 0 : 1; seen.extraTable += count("table") > 1 ? 1 : 0; seen.late += /<div class="intro">/.test(main) ? 1 : 0;
    shapes.set(subject, (shapes.get(subject) ?? new Set()).add([main.length, count("h2"), count("h3"), count("table"), count("ol")].join("/")));
  }
  for (const [subject, found] of shapes) assert.ok(found.size >= 4, `${subject} only has ${found.size} different pages`);
  for (const [what, n] of Object.entries(seen)) assert.ok(n >= 3 && n < subjects.length * hosts.length, `${what}: ${n}`);
  // Pages on example.com's sites, listed pages (which audits read) and the fact checks' own articles don't change.
  for (const page of [...pagesOf("example.com").slice(0, 60), ...pagesOf("shop.example.com").slice(0, 20), ...pagesOf("trailreview.example"), findPage("campnotes.example", "/articles/field-notes-on-winter-tents")!]) {
    assert.equal(renderPage(page), renderPage(page, false), `${page.host}${page.path}`);
  }
});

