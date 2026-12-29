// The built-in crawler and what the app asks the real one, against sites that keep crawlers out.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { DEFAULT_AUDIT_CONFIG } from "@/lib/audit/config";
import { crawlSite, inspectSite, startRemoteCrawl } from "@/lib/audit/crawl";
import type { LeftOut } from "@/lib/audit/types";
import { OUR_AGENT } from "@/lib/http/agent";
import { fetchPublic } from "@/lib/http/publicUrl";
import { fetchSite, forgetRobots, keepsUsOut, robotsOf } from "@/lib/http/robots";
import { startCrawler, startWeb, type Site, type Web } from "./web";

const GOOGLE = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";
/** As in crawler/test_robots.py. */
const PAGES: Site["pages"] = { "/": ["/open", "/closed/1", "/list?sort=a", "/list"], "/open": ["/closed/2", "/ours"], "/closed/1": [], "/closed/2": [], "/list": [], "/list?sort=a": [], "/ours": [] };
const ALL = Object.keys(PAGES).sort();
const NAMES_US = "User-agent: RanknestAIBot\nDisallow: /\n";
const CLOSED = "User-agent: *\nDisallow: /\n";

// One describe for the whole file: the files here share a process, and with it these sites and their hooks.
describe("a crawl", () => {
  let web: Web;
  before(async () => { web = await startWeb({}); });
  after(() => web.stop());
  beforeEach(() => web.clear());

  async function crawl(host: string, config: Partial<typeof DEFAULT_AUDIT_CONFIG.crawl> = {}, seeds = ["/"]) {
    const leftOut: LeftOut = { skipped: 0, home: false, named: false };
    const pages = await crawlSite({ domain: host, seeds: seeds.map((s) => (s.startsWith("/") ? web.at(host, s) : s)), maxPages: 50, inSitemap: new Set(), config: { ...config, delayMs: 0 }, leftOut });
    return { pages, leftOut };
  }

  describe("the built-in crawler", () => {
    it("leaves out what the file disallows, and counts it", async () => {
      web.sites = { "a.example": { robots: "User-agent: *\nDisallow: /closed\nDisallow: /*?sort=\n", pages: PAGES } };
      const { pages, leftOut } = await crawl("a.example");
      assert.deepEqual(web.read("a.example"), ["/", "/list", "/open", "/ours"]);
      assert.equal(pages.length, 4);
      assert.deepEqual(leftOut, { skipped: 3, home: false, named: false });
      assert.ok(web.agents.every((a) => a === OUR_AGENT), "every request says who we are");
      assert.equal(web.asked("a.example").filter((p) => p === "/robots.txt").length, 1, "read once");
    });

    it("reads them all when the user switched it off", async () => {
      web.sites = { "a.example": { robots: CLOSED, pages: PAGES } };
      const { leftOut } = await crawl("a.example", { respectRobots: false });
      assert.deepEqual(web.read("a.example"), ALL);
      assert.deepEqual(leftOut, { skipped: 0, home: false, named: false });
    });

    it("asks for nothing from a site that names us, switched off and under another name", async () => {
      web.sites = { "a.example": { robots: NAMES_US, pages: PAGES } };
      const { pages, leftOut } = await crawl("a.example", { respectRobots: false, userAgent: GOOGLE }, ["/", "/open"]);
      assert.deepEqual(web.asked("a.example"), ["/robots.txt"]);
      assert.equal(pages.length, 0);
      assert.deepEqual(leftOut, { skipped: 2, home: true, named: true });
    });

    it("checks the seeds like the links", async () => {
      web.sites = { "a.example": { robots: "User-agent: *\nDisallow: /closed\n", pages: { "/": [], "/closed/1": [], "/open": [] } } };
      const { leftOut } = await crawl("a.example", {}, ["/", "/closed/1", "/open"]);
      assert.deepEqual(web.read("a.example"), ["/", "/open"]);
      assert.equal(leftOut.skipped, 1);
    });

    it("goes by the rules for the name the user chose", async () => {
      web.sites = { "a.example": { robots: "User-agent: *\nDisallow: /\n\nUser-agent: Googlebot\nDisallow: /closed\n", pages: PAGES } };
      assert.equal((await crawl("a.example")).pages.length, 0);
      const { leftOut } = await crawl("a.example", { userAgent: GOOGLE });
      assert.deepEqual(web.read("a.example"), ["/", "/list", "/list?sort=a", "/open", "/ours"]);
      assert.deepEqual(leftOut, { skipped: 2, home: false, named: false });
    });

    it("a longer Allow lets a page in", async () => {
      web.sites = { "a.example": { robots: "User-agent: *\nDisallow: /closed\nAllow: /closed/2\n", pages: PAGES } };
      await crawl("a.example");
      assert.ok(web.read("a.example").includes("/closed/2"));
      assert.ok(!web.read("a.example").includes("/closed/1"));
    });

    it("doesn't follow a redirect to a page that is closed, on this site or another", async () => {
      web.sites = {
        "a.example": { robots: "User-agent: *\nDisallow: /closed\n", pages: { "/": ["/go", "/away"], "/go": "→/closed/1", "/closed/1": [], "/away": `→${web.at("b.example", "/x")}` } },
        "b.example": { robots: NAMES_US, pages: { "/x": [] } },
      };
      const { pages } = await crawl("a.example", { respectRobots: false });
      assert.deepEqual(web.read("b.example"), [], "another site that names us");
      assert.ok(pages.find((p) => p.url.endsWith("/away"))?.redirectChain.length, "the redirect itself is reported");
      web.clear();
      await crawl("a.example");
      assert.deepEqual(web.read("a.example"), ["/", "/away", "/go"]);
    });

    for (const [what, site] of [["missing", {}], ["a server error", { robots: CLOSED, status: 500 }], ["a page in its place", { robots: CLOSED, type: "text/html" }]] as const) {
      it(`a robots.txt that is ${what} says nothing`, async () => {
        web.sites = { "a.example": { ...site, pages: PAGES } };
        const { leftOut } = await crawl("a.example");
        assert.deepEqual(web.read("a.example"), ALL);
        assert.equal(leftOut.skipped, 0);
      });
    }

    it("doesn't read the llms.txt files of a site that names us", async () => {
      web.sites = { "a.example": { robots: NAMES_US, pages: {} } };
      const host = `a.example:${web.port}`;
      await inspectSite(host, []);
      assert.deepEqual(web.asked("a.example").filter((p) => p.startsWith("/llms")), []);
    });
  });

  describe("a robots.txt", () => {
    it("is kept for an hour per site, and asked once for pages read side by side", async (t) => {
      web.sites = { "a.example": { robots: NAMES_US, pages: {} } };
      t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
      const all = await Promise.all(Array.from({ length: 10 }, (_, i) => keepsUsOut(web.at("a.example", `/${i}`))));
      assert.ok(all.every(Boolean));
      t.mock.timers.tick(59 * 60_000);
      assert.ok(await keepsUsOut(web.at("a.example")));
      assert.equal(web.asked("a.example").length, 1);
      web.sites["a.example"].robots = "";
      t.mock.timers.tick(2 * 60_000);
      assert.equal(await keepsUsOut(web.at("a.example")), false, "a rule taken out is seen within the hour");
      assert.equal(web.asked("a.example").length, 2);
    });
    it("is kept for a limited number of sites", async () => {
      web.sites = { "a.example": { robots: NAMES_US, pages: {} } };
      await robotsOf(web.at("a.example"));
      for (let i = 0; i < 500; i++) await robotsOf(web.at(`n${i}.example`));
      await robotsOf(web.at("a.example"));
      assert.equal(web.asked("a.example").length, 2, "the oldest one was dropped");
    });
    it("is cut at 512 KB and read as text", async () => {
      web.sites = { "a.example": { robots: `User-agent: *\n${"# filler\n".repeat(80_000)}Disallow: /\n`, pages: {} }, "b.example": { robots: `User-agent: *\nDisallow: /early\n${"# filler\n".repeat(80_000)}`, pages: {} } };
      assert.equal((await robotsOf(web.at("a.example"))).refuses(web.at("a.example")), null);
      assert.equal((await robotsOf(web.at("b.example"))).refuses(web.at("b.example", "/early")), "closed");
    });
    it("of an address that isn't public is never asked for", async () => {
      forgetRobots();
      for (const url of ["http://127.0.0.1:9/", "file:///etc/passwd", "not an address"]) assert.equal(await keepsUsOut(url), false);
      assert.equal(web.agents.length, 0);
    });
  });

  describe("fetchSite", () => {
    it("reads what is open, and nothing a site keeps from us by name, redirects included", async () => {
      web.sites = { "a.example": { robots: "User-agent: *\nDisallow: /all\n\nUser-agent: RanknestAIBot\nDisallow: /ours\n", pages: { "/": [], "/all": [], "/ours": [], "/go": "→/ours" } } };
      const status = async (p: string) => (await fetchSite(web.at("a.example", p), { maxBytes: 10_000, timeoutMs: 2000 }))?.status ?? null;
      assert.deepEqual([await status("/"), await status("/all"), await status("/ours"), await status("/go")], [200, 200, null, null]);
      assert.deepEqual(web.read("a.example"), ["/", "/all", "/go"]);
      assert.equal((await fetchPublic(web.at("a.example", "/ours"), { maxBytes: 10_000, timeoutMs: 2000 }))?.status, 200, "the page itself is there");
    });
  });

  describe("what the crawler is asked", () => {
    const send = async (respectRobots: boolean): Promise<Record<string, unknown>> => {
      const crawler = await startCrawler(() => ({ job_id: "a".repeat(32) }));
      try {
        await startRemoteCrawl({ domain: "a.example", seeds: [web.at("a.example")], maxPages: 5, config: { ...DEFAULT_AUDIT_CONFIG.crawl, respectRobots } });
        return crawler.asked[0].body;
      } finally { crawler.stop(); }
    };
    afterEach(() => { delete process.env.CRAWL_SERVICE_URL; });
    it("respect_robots, on and off", async () => {
      assert.equal((await send(true)).respect_robots, true);
      assert.equal((await send(false)).respect_robots, false);
    });
  });
});
