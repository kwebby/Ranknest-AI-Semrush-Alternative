// Every place that reads a page's tags, through its real function: the site audit, llms.txt, the
// Indexation Report, the Knowledge Base, Brand Voice, the internal-link map and the article import.
// They share lib/html, so one page whose tags are written in awkward ways must read the same in all.
// A local server stands in for the site (shop.test). No crawler is configured, and nothing reaches
// the network. Brand Voice reads its page through lib/http/publicUrl here, not with fetch, so a site
// can't send it an endless page, or on to an address on this computer: the last tests check that.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { NextRequest } from "next/server";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-readers-"));
process.env.SEOFY_DATA_DIR = scratch;
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "no-config.env.local");
for (const key of ["CRAWL_SERVICE_URL", "CRAWL_SERVICE_TOKEN"]) delete process.env[key];

const { setPublicUrlTestHooks } = await import("../../http/publicUrl");
const { crawlSite } = await import("../../audit/crawl");
const { collectPages } = await import("../../llms/crawl");
const { crawlPage: indexationPage } = await import("../../gsc/google");
const { fetchPage: knowledgePage } = await import("../../kb/fetch");
const { captureSite } = await import("../../brand/capture");
const { crawlPage: linkMapPage } = await import("../../internal-links/crawl");
const articleRoute = await import("../../../app/api/internal-links/article/route");

const DESCRIPTION = `Find the year's best "boots" & more. It's easy.`;
/** Content first, single quotes, no quotes, and decoys in a comment and a script. */
const PAGE = `<!doctype html><html class=no-js lang=en-GB><head>
<!-- <title>Old</title><meta name="description" content="OLD"><meta name="robots" content="index"><link rel="canonical" href="https://old.test/"> -->
<script>var t = '<title>JS</title><meta name="description" content="SCRIPT"><link rel="canonical" href="/js">';</script>
<title>Tom &amp; Jerry&#39;s</title>
<meta content='Find the year&#39;s best "boots" &amp; more. It&apos;s easy.' name=description>
<meta content='NoIndex, follow' name='robots'>
<link href=https://shop.test/?a=1&amp;b=2 rel=canonical>
<meta content="https://cdn.test/men's.png" property='og:image'>
<link href='/icon.png?v=1&amp;w=2' rel="shortcut icon">
</head><body><nav><a href='/men's'>Broken quote</a><a title="it's > that" href="/sale?x=1&amp;y=2" rel=nofollow>Sale</a></nav>
<main><h1 class="a > b">It&#8217;s boots</h1><p>${"Warm boots for long walks in the snow. ".repeat(12)}</p>
<img src="/a.jpg" alt="Men's boots"><img alt='Say "hi"' src=/b.jpg><img alt="Lazy" src="data:image/gif;base64,R0" data-src="/real.jpg">
<p>See <a class="x" href="/women's-boots">the women&#39;s range</a>, <a name="here">here</a> and <a href='#top'>top</a>.</p></main></body></html>`;

let site: Server;
let url = "";
/** The same server by its address: sitemaps are read with fetch(), which the DNS hook doesn't reach. */
let local = "";
const realFetch = globalThis.fetch;

before(async () => {
  site = createServer((req, res) => {
    const xml = req.url === "/sitemap.xml";
    if (req.url === "/two-robots") {
      res.writeHead(200, { "content-type": "text/html" });
      return res.end(`<html><head><title>T</title><meta name="robots" content="max-snippet:50"><meta content="NOINDEX" name=robots></head><body><main><p>${"Text of the page. ".repeat(20)}</p></main></body></html>`);
    }
    res.writeHead(200, { "content-type": xml ? "application/xml" : "text/html; charset=utf-8" });
    res.end(xml ? `<urlset><url><loc>${local}/boots</loc></url></urlset>` : PAGE);
  });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  const { port } = site.address() as AddressInfo;
  url = `http://shop.test:${port}/boots`;
  local = `http://127.0.0.1:${port}`;
  setPublicUrlTestHooks({ resolve: async () => [{ address: "127.0.0.1", family: 4 }], allow: (ip) => ip === "127.0.0.1" });
});
after(() => {
  globalThis.fetch = realFetch;
  setPublicUrlTestHooks(null);
  site.closeAllConnections();
  site.close();
  rmSync(scratch, { recursive: true, force: true });
});

describe("one awkward page, read by everything that reads pages", () => {
  it("the site audit's built-in crawler", async () => {
    const [page] = await crawlSite({ domain: "shop.test", seeds: [url], maxPages: 1, inSitemap: new Set(), config: { respectRobots: false, maxDepth: 0 } });
    assert.deepEqual(
      [page.title, page.metaDescription, page.metaRobots, page.canonical, page.lang, page.h1],
      ["Tom & Jerry's", DESCRIPTION, "noindex, follow", "https://shop.test/?a=1&b=2", "en-GB", ["It’s boots"]],
    );
  });

  it("llms.txt", async () => {
    const { metas } = await collectPages({ source: "sitemap", domain: "shop.test", sitemapUrl: `${local}/sitemap.xml`, maxPages: 5 });
    assert.deepEqual([metas.length, metas[0].title, metas[0].description], [1, "Tom & Jerry's", DESCRIPTION]);
  });

  it("the Indexation Report", async () => {
    const page = await indexationPage(url);
    assert.deepEqual(
      [page.title, page.metaDescription, page.robotsMeta, page.hasNoindex, page.canonical, page.h1],
      ["Tom & Jerry's", DESCRIPTION, "noindex, follow", true, "https://shop.test/?a=1&b=2", "It’s boots"],
    );
    assert.match(page.excerpt!, /^Tom & Jerry's Broken quote Sale It’s boots Warm boots/);
  });

  it("the Knowledge Base, which must leave a noindex page out", async () => {
    const page = await knowledgePage(url);
    assert.deepEqual([page?.title, page?.noindex], ["Tom & Jerry's", true]);
    const second = await knowledgePage(new URL("/two-robots", url).href);
    assert.deepEqual([second?.title, second?.noindex], ["T", true], "noindex in a second robots tag");
  });

  it("Brand Voice", async () => {
    globalThis.fetch = (async () => assert.fail("Brand Voice read the page with fetch, which has no limits")) as typeof fetch;
    try {
      const base = new URL(url).origin;
      const capture = JSON.stringify(await captureSite(`${base}/`));
      assert.ok(capture.includes(JSON.stringify(DESCRIPTION)), capture.slice(0, 600));
      assert.ok(capture.includes("https://cdn.test/men's.png"), capture.slice(0, 600));
      assert.ok(capture.includes(`${base}/icon.png?v=1&w=2`), capture.slice(0, 600));
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("the internal-link map", async () => {
    const { links } = await linkMapPage(url, 5_000, null);
    const base = new URL(url).origin;
    assert.deepEqual(
      links.map((l) => [l.target.slice(base.length), l.nofollow, l.position]),
      [
        // href='/men's': the address really ends at the second quote, in a browser too.
        ["/men", false, "nav"],
        ["/sale?x=1&y=2", true, "nav"],
        ["/women's-boots", false, "content"],
      ],
    );
  });

  it("the article import", async () => {
    const request = new NextRequest("http://127.0.0.1:7171/api/internal-links/article", {
      method: "POST",
      headers: { host: "127.0.0.1:7171", "content-type": "application/json", origin: "http://127.0.0.1:7171", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ url }),
    });
    const { markdown } = (await (await articleRoute.POST(request)).json()) as { markdown: string };
    const base = new URL(url).origin;
    assert.ok(markdown.includes(`![Men's boots](${base}/a.jpg)`), markdown);
    assert.ok(markdown.includes(`![Say "hi"](${base}/b.jpg)`), markdown);
    assert.ok(markdown.includes(`![Lazy](${base}/real.jpg)`), markdown);
    // An <a> that links nowhere stays plain text, with the spaces its tags leave.
    assert.match(markdown.replace(/ +/g, " "), /See \[the women's range\]\(http:\/\/shop\.test:\d+\/women's-boots\) ?, here and top ?\./);
  });
});

describe("Brand Voice, whose page and redirects the site controls", () => {
  const MB = 1024 * 1024;
  const HOME = `<html><head><title>The shop</title><meta name="description" content="Boots."></head><body>`;
  const servers: Server[] = [];
  /** A site of its own at 127.0.0.1, so these tests need no name lookup on any version of the code. */
  const serve = async (answer: Parameters<typeof createServer>[1], address = "127.0.0.1"): Promise<number> => {
    const server = createServer(answer!);
    servers.push(server);
    await new Promise<void>((r, failed) => server.on("error", failed).listen(0, address, r));
    return (server.address() as AddressInfo).port;
  };
  after(() => {
    for (const server of servers) {
      server.closeAllConnections();
      server.close();
    }
  });

  it("stops reading a homepage that goes on and on, and still reads its tags", { timeout: 30_000 }, async () => {
    const piece = Buffer.alloc(256 * 1024, "x");
    let sent = 0;
    let closed = false;
    const port = await serve((req, res) => {
      if (req.url === "/robots.txt") return void res.writeHead(404).end();
      res.writeHead(200, { "content-type": "text/html" });
      res.write(HOME);
      res.on("close", () => (closed = true));
      // Much more than the limit, but not endless, so a reader with no limit also finishes.
      const more = () => {
        while (!closed && sent < 64 * MB) {
          sent += piece.length;
          if (!res.write(piece)) return void res.once("drain", more);
        }
        if (!closed) res.end();
      };
      more();
    });
    const { extraction } = await captureSite(`http://127.0.0.1:${port}/`);
    assert.deepEqual([extraction.ok, extraction.title, extraction.description], [true, "The shop", "Boots."]);
    assert.ok(sent < 16 * MB, `it read ${Math.round(sent / MB)} MB of the page`);
  });

  // By name, and by an address. These tests let 127.0.0.1 stand in for a public address, and only that one.
  for (const [how, address, host] of [["by name", "127.0.0.1", "localhost"], ["by address", "::1", "[::1]"]] as const) {
    it(`doesn't follow a redirect to this computer, ${how}`, async () => {
      let asked = 0;
      const inside = await serve((_req, res) => {
        asked += 1;
        res.writeHead(200, { "content-type": "text/html" });
        res.end("<title>Not for websites to see</title>");
      }, address);
      const port = await serve((_req, res) => {
        res.writeHead(302, { location: `http://${host}:${inside}/` });
        res.end();
      });
      const { extraction } = await captureSite(`http://127.0.0.1:${port}/`);
      assert.deepEqual([asked, extraction.ok, extraction.title ?? ""], [0, false, ""]);
    });
  }

  it("still follows an ordinary redirect, and reads an error page's tags", async () => {
    const home = await serve((_req, res) => {
      res.writeHead(404, { "content-type": "text/html" });
      res.end(HOME);
    });
    const port = await serve((_req, res) => {
      res.writeHead(301, { location: `http://127.0.0.1:${home}/` });
      res.end();
    });
    const { extraction } = await captureSite(`http://127.0.0.1:${port}/`);
    assert.deepEqual([extraction.finalUrl, extraction.ok, extraction.title], [`http://127.0.0.1:${home}/`, false, "The shop"]);
  });

  it("still reads the user's own site on their own Mac", async () => {
    const port = await serve((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(HOME);
    });
    const { extraction } = await captureSite(`http://localhost:${port}/`);
    assert.deepEqual([extraction.ok, extraction.title], [true, "The shop"]);
  });
});
