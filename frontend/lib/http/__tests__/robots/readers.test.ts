// The readers that go through a site's pages: none opens a page its robots.txt keeps from this app, and none reads for
// itself a page the crawler refused for that reason. Nothing here follows the rules for every crawler: those are for a crawl.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { captureSite } from "@/lib/brand/capture";
import { DEFAULT_DEPS } from "@/lib/geo/grounding/analysis";
import { crawlPage as inspectPage, readSitemapEntries } from "@/lib/gsc/google";
import { recommendUrl } from "@/lib/gsc/indexation-service";
import { saveIndexation } from "@/lib/gsc/store";
import { NAMED_US } from "@/lib/http/robots";
import { crawlPages } from "@/lib/internal-links/crawl";
import { analyzeInternalLinks } from "@/lib/internal-links/service";
import { fetchPage, fetchPages } from "@/lib/kb/fetch";
import { discoverUrls } from "@/lib/kb/discover";
import { collectPages } from "@/lib/llms/crawl";
import { fetchFeedPublic } from "@/lib/trends/rss";
import { NextRequest } from "next/server";
import { POST as article } from "@/app/api/internal-links/article/route";
import { startCrawler, startWeb, type Crawler, type Web } from "./web";

const NAMES_US = "User-agent: RanknestAIBot\nDisallow: /\n";
const CLOSED = "User-agent: *\nDisallow: /\n";

// One describe for the whole file: the files here share a process, and with it these sites and their hooks.
describe("the readers", () => {
  let web: Web;
  let crawler: Crawler | null = null;
  before(async () => { web = await startWeb({}); });
  after(() => web.stop());
  beforeEach(() => {
    web.clear();
    web.sites = {
      "names.example": { robots: NAMES_US, pages: { "/": ["/a"], "/a": [] } },
      "part.example": { robots: "User-agent: RanknestAIBot\nDisallow: /b\n", pages: { "/": ["/a", "/b"], "/a": [], "/b": [] } },
      "closed.example": { robots: CLOSED, pages: { "/": ["/a"], "/a": [] } },
      "open.example": { pages: { "/": ["/a"], "/a": [] } },
    };
  });
  afterEach(() => { crawler?.stop(); crawler = null; });

  const refuse = async () => (crawler = await startCrawler((path, body) => (path === "/extract_many" ? (body.urls as string[]).map((url, index) => JSON.stringify({ index, url, ok: false, error: NAMED_US })).join("\n") : { url: body.url, ok: false, error: NAMED_US })));

  describe("a page the crawler refused for robots.txt", () => {
    // The site itself has no robots.txt here, so a second try by the app's own reader would get the page.
    const url = () => web.at("open.example", "/a");
    it("isn't read by the knowledge base's own reader", async () => {
      await refuse();
      assert.equal(await fetchPage(url()), null);
      assert.deepEqual(await fetchPages([url(), web.at("open.example")]), [null, null]);
      assert.deepEqual(web.asked("open.example"), []);
    });
    it("isn't read by the internal links' own reader, and isn't a broken page", async () => {
      await refuse();
      const page = [...(await crawlPages([url()], 1)).values()][0];
      assert.deepEqual([page.ok, page.keptOut], [false, true]);
      assert.deepEqual(web.asked("open.example"), []);
    });
    it("isn't read by Search Console's page check or Brand Voice", async () => {
      await refuse();
      assert.equal((await inspectPage(url())).error, NAMED_US);
      await assert.rejects(captureSite(web.at("open.example")), /keeps this app out by name \(.*\), so its homepage can't be read/);
      assert.deepEqual(web.asked("open.example"), []);
    });
    it("still is when the crawler failed for another reason", async () => {
      crawler = await startCrawler(() => undefined);
      assert.equal((await fetchPage(url()))?.renderer, "direct");
      assert.deepEqual(web.read("open.example"), ["/a"]);
    });
  });

  describe("the app's own readers, without the crawler", () => {
    it("leave out what a site keeps from us, page by page", async () => {
      const pages = await fetchPages([web.at("part.example", "/a"), web.at("part.example", "/b")]);
      assert.deepEqual(pages.map((p) => p?.title ?? null), ["Page /a", null]);
      const linked = await crawlPages([web.at("part.example", "/a"), web.at("part.example", "/b")], 2);
      assert.deepEqual([...linked.values()].sort((a, b) => (a.url < b.url ? -1 : 1)).map((p) => [p.ok, !!p.keptOut]), [[true, false], [false, true]]);
      assert.ok(!web.read("part.example").includes("/b"));
    });
    it("open a page a site only closes to every crawler, when someone asked for that page", async () => {
      assert.equal((await fetchPage(web.at("closed.example", "/a")))?.title, "Page /a");
    });
    it("none of them opens anything of a site that names us", async () => {
      const at = web.at("names.example");
      assert.equal(await fetchPage(at), null);
      assert.equal((await inspectPage(at)).error, NAMED_US);
      assert.equal((await readSitemapEntries(web.at("names.example", "/sitemap.xml"))).entries.length, 0);
      assert.deepEqual((await discoverUrls(at)).map((u) => new URL(u.url).pathname), ["/"], "only the address the user gave");
      await assert.rejects(analyzeInternalLinks(at, "sitemap"), /The robots\.txt of names\.example keeps this app out by name \(.*\), so its sitemap can't be read/);
      await assert.rejects(captureSite(at), /keeps this app out by name/);
      await assert.rejects(fetchFeedPublic(web.at("names.example", "/feed")));
      assert.equal(await DEFAULT_DEPS.readHtml(at), null);
      assert.deepEqual([...new Set(web.asked("names.example"))], ["/robots.txt"]);
    });
    it("Internal links' article says why in words, and offers to paste the text", async () => {
      process.env.RNAI_APP_ORIGIN ??= "http://localhost:24000";
      const ask = async (url: string) => (await article(new NextRequest(`${process.env.RNAI_APP_ORIGIN}/api/internal-links/article`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url }) }))).json() as Promise<Record<string, string>>;
      assert.deepEqual(await ask(web.at("names.example", "/a")), { error: "kept_out", message: "The robots.txt of names.example keeps this app out by name (RanknestAI-SelfHosted or RanknestAIBot), so the page can't be read here. You can paste its text instead." });
      assert.equal((await ask(web.at("open.example", "/a"))).title, "Page /a");
      await refuse();
      assert.equal((await ask(web.at("names.example", "/a"))).error, "kept_out");
      assert.deepEqual(web.read("names.example"), []);
    });
    it("Indexation answers from what Google says, without the AI, and keeps what it knew of the page", async () => {
      const siteUrl = web.at("names.example"), url = web.at("names.example", "/a");
      const crawl = { statusCode: 200, title: "Before", wordCount: 300, hasNoindex: false, canonical: "" };
      await saveIndexation({ siteUrl, displayName: "names.example", generatedAt: "2026-12-01T00:00:00Z", sitemaps: [], totals: {}, quota: { usedToday: 0, limit: 2000 }, pages: [{ url, inSitemap: true, impressions: 0, clicks: 0, status: "crawled", crawl }] } as never);
      const { page } = await recommendUrl(siteUrl, url);
      assert.match(page.ai?.note ?? "", /^The robots\.txt of names\.example keeps this app out by name \(.*\), so the page wasn't read and the AI wasn't asked\./);
      assert.deepEqual(page.crawl, crawl);
      assert.deepEqual(web.read("names.example"), []);
    });
    it("llms.txt lists the pages of a sitemap, and none of a site that names us", async () => {
      const llms = (host: string, source: "crawl" | "sitemap") => collectPages({ source, domain: `${host}:${web.port}`, siteUrl: null, maxPages: 5, sitemapUrl: web.at(host, "/sitemap.xml") } as never);
      // Pages are asked for by https, which these sites don't speak: nothing is read, and robots.txt can't be either.
      assert.ok((await llms("open.example", "crawl")).metas.every((m) => m.status === 0));
      assert.deepEqual((await llms("open.example", "sitemap")).metas.map((m) => m.title).sort(), ["Page /", "Page /a"]);
      assert.deepEqual((await llms("names.example", "sitemap")).metas, []);
      assert.deepEqual(web.read("names.example"), []);
    });
  });
});
