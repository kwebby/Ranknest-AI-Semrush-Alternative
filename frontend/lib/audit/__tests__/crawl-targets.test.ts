// Where the in-process crawlers may connect. A page, a redirect, a sitemap
// <loc> or a robots.txt line names the next address, and the server used to fetch it wherever it
// was — this machine (the app's own API answers GETs on loopback, /api/cron included) or the
// user's network. Now every one of them goes through lib/http/publicUrl: public addresses only,
// plus `trustHost`, the user's own site on their dev box, that host alone.
//
// Two local servers stand in: "victim" (something private that records every request it gets) and
// "site" (the user's own dev-box site, or a page the crawl was pointed at). The victim must see
// nothing. No DNS and no network: names are answered by publicUrl's test hooks where one is needed.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

const scratch = mkdtempSync(join(tmpdir(), "ranknest-crawl-targets-"));
process.env.SEOFY_DATA_DIR = scratch;
process.env.SEOFY_CONFIG_PATH = join(scratch, "no-config.env.local");
after(() => rmSync(scratch, { recursive: true, force: true }));

const { crawlSite } = await import("../crawl");
const { collectPages } = await import("../../llms/crawl");
const { fetchSitemapUrls, crawlPage: gscCrawlPage } = await import("../../gsc/google");
const { crawlPages } = await import("../../internal-links/crawl");
const { resolveImage } = await import("../../carousels/files");
const { discoverUrls } = await import("../../kb/discover");
const { loadSourceUrls } = await import("../../internal-links/sources");
const { mirrorRemoteImage } = await import("../../thumbs/files");
const { setPublicUrlTestHooks } = await import("../../http/publicUrl");

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;

async function serve(handler: Handler, host = "127.0.0.1"): Promise<{ port: number; hits: string[]; close: () => Promise<void> }> {
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url ?? "");
    handler(req, res);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, () => resolve());
  });
  const port = (server.address() as { port: number }).port;
  return { port, hits, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

const html = (res: http.ServerResponse, body: string) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(body);
};
const xml = (res: http.ServerResponse, body: string) => {
  res.writeHead(200, { "content-type": "application/xml" });
  res.end(body);
};
const urlset = (locs: string[]) => `<?xml version="1.0"?><urlset>${locs.map((l) => `<url><loc>${l}</loc></url>`).join("")}</urlset>`;

let victim: Awaited<ReturnType<typeof serve>>;
let site: Awaited<ReturnType<typeof serve>>;
let V: string;
let S: string;
let SITE_HOST: string;

before(async () => {
  victim = await serve((_req, res) => html(res, "<html><head><title>PRIVATE</title></head><body><main><h1>PRIVATE ADMIN</h1><p>TOP-SECRET-TOKEN</p></main></body></html>"));
  V = `http://127.0.0.1:${victim.port}`;
  site = await serve((req, res) => {
    const path = (req.url ?? "").split("?")[0];
    if (path === "/redir" || path === "/to-victim") {
      res.writeHead(302, { location: `${V}/landed` });
      res.end();
    } else if (path === "/hop") {
      res.writeHead(301, { location: "/final" });
      res.end();
    } else if (path === "/links") {
      html(res, `<html><head><title>Links</title></head><body><main><a href="/found">Found</a><a href="${V}/linked">Another port</a></main></body></html>`);
    } else if (path === "/sitemap.xml") {
      xml(res, urlset([`${S}/a`, `${V}/secret`, `http://localhost:${victim.port}/x`, "http://10.0.0.5/admin", "http://169.254.169.254/latest/meta-data/", "https://example.com/public"]));
    } else if (path === "/sitemap_index.xml") {
      xml(res, `<?xml version="1.0"?><sitemapindex><sitemap><loc>${S}/child.xml</loc></sitemap><sitemap><loc>${V}/child.xml</loc></sitemap></sitemapindex>`);
    } else if (path === "/child.xml") {
      xml(res, urlset([`${S}/from-child`, `${V}/from-child-secret`]));
    } else if (path === "/llms-sitemap.xml") {
      xml(res, urlset([`${S}/a`, `${S}/to-victim`, `${V}/secret`]));
    } else {
      html(res, `<html><head><title>Site ${path}</title><meta name="description" content="A page of the user's own site"></head><body><main><h1>Site</h1><p>${"words ".repeat(60)}</p><a href="${V}/linked">x</a></main></body></html>`);
    }
  });
  S = `http://127.0.0.1:${site.port}`;
  SITE_HOST = `127.0.0.1:${site.port}`;
});
after(async () => {
  await victim?.close();
  await site?.close();
});

const victimSawNothing = () => assert.deepEqual(victim.hits, [], `the victim was reached: ${victim.hits.join(", ")}`);

describe("the Site Audit's built-in crawler (lib/audit/crawl)", () => {
  it("the reviewer's case: a seed that redirects to a private address — nothing private is fetched", async () => {
    // t-audit-ssrf.mjs: no trust at all. The seed itself is a loopback address, so not even it is read.
    const hitsBefore = site.hits.length;
    const [page] = await crawlSite({ domain: "127.0.0.1", seeds: [`${S}/redir`], maxPages: 3, inSitemap: new Set(), config: { respectRobots: false, maxDepth: 0 } });
    assert.equal(page.statusCode, 0);
    assert.equal(page.title, "");
    assert.equal(site.hits.length, hitsBefore, "an untrusted loopback seed is not fetched");
    victimSawNothing();
  });

  it("the user's dev box (trustHost) is crawled; its redirect to another local address is reported, never followed", async () => {
    const pages = await crawlSite({ domain: "127.0.0.1", seeds: [`${S}/redir`], maxPages: 3, inSitemap: new Set(), config: { respectRobots: false, maxDepth: 0 }, trustHost: SITE_HOST });
    const first = pages[0];
    assert.equal(first.statusCode, 302);
    assert.deepEqual(first.redirectChain, [`${S}/redir`, `${V}/landed`], "the redirect is still an audit finding");
    assert.equal(first.title, "");
    assert.ok(site.hits.includes("/redir"));
    // The crawler queues where it landed (same host name, 127.0.0.1); fetching it is refused too.
    assert.ok(pages.every((p) => p.title !== "PRIVATE"));
    victimSawNothing();
  });

  it("a site typed with its port has its links followed, and another port isn't the same site", async () => {
    const pages = await crawlSite({ domain: SITE_HOST, seeds: [`${S}/links`], maxPages: 5, inSitemap: new Set(), config: { respectRobots: false, maxDepth: 1 }, trustHost: SITE_HOST });
    assert.deepEqual(pages.map((p) => p.url), [`${S}/links`, `${S}/found`]);
    victimSawNothing();
  });

  it("on the trusted host, redirects are followed hop by hop and the destination is read", async () => {
    const pages = await crawlSite({ domain: "127.0.0.1", seeds: [`${S}/hop`], maxPages: 3, inSitemap: new Set(), config: { respectRobots: false, maxDepth: 1 }, trustHost: SITE_HOST });
    assert.equal(pages[0].statusCode, 301);
    assert.deepEqual(pages[0].redirectChain, [`${S}/hop`, `${S}/final`]);
    const final = pages.find((p) => p.url === `${S}/final`);
    assert.equal(final?.statusCode, 200);
    assert.equal(final?.title, "Site /final");
    assert.ok(final?.contentType?.startsWith("text/html"));
    victimSawNothing();
  });

  it("trust is for that host:port only: the same address on another port is refused", async () => {
    const [page] = await crawlSite({ domain: "127.0.0.1", seeds: [`${V}/direct`], maxPages: 1, inSitemap: new Set(), config: { respectRobots: false }, trustHost: SITE_HOST });
    assert.equal(page.statusCode, 0);
    victimSawNothing();
  });
});

describe("sitemaps (lib/gsc/google fetchSitemapUrls): a <loc> or a child on a private address is dropped, never fetched", () => {
  it("keeps the public and the trusted host's URLs, drops loopback, private, link-local and localhost ones", async () => {
    const urls = await fetchSitemapUrls(`${S}/sitemap.xml`, { trustHost: SITE_HOST });
    assert.deepEqual(urls, [`${S}/a`, "https://example.com/public"]);
    const fromIndex = await fetchSitemapUrls(`${S}/sitemap_index.xml`, { trustHost: SITE_HOST });
    assert.deepEqual(fromIndex, [`${S}/from-child`], "the private child sitemap was never read");
    victimSawNothing();
  });

  it("without trust, a sitemap on this machine is not read at all", async () => {
    const hitsBefore = site.hits.length;
    assert.deepEqual(await fetchSitemapUrls(`${S}/sitemap.xml`), []);
    assert.equal(site.hits.length, hitsBefore);
  });
});

describe("llms.txt (lib/llms/crawl)", () => {
  it("the user's own dev-box site (trustTarget) is read; its pages' redirects and the sitemap's private <loc>s are not", async () => {
    const { metas, totalUrls } = await collectPages({ source: "sitemap", domain: SITE_HOST, siteUrl: null, sitemapUrl: `${S}/llms-sitemap.xml`, maxPages: 10, trustTarget: true });
    assert.equal(totalUrls, 2, "the victim <loc> was dropped before it was counted");
    const byUrl = new Map(metas.map((m) => [m.url, m]));
    assert.equal(byUrl.get(`${S}/a`)?.title, "Site /a");
    // /to-victim answered with a redirect to the victim: not followed, an unreachable page.
    assert.equal(metas.find((m) => m.url.endsWith("/to-victim"))?.status, 0);
    victimSawNothing();
  });

  it("a site nobody vouched for on this machine is not read: not the sitemap, not the crawl", async () => {
    const hitsBefore = site.hits.length;
    const fromSitemap = await collectPages({ source: "sitemap", domain: SITE_HOST, siteUrl: null, sitemapUrl: `${S}/llms-sitemap.xml`, maxPages: 10 });
    assert.deepEqual(fromSitemap.metas, []);
    const crawled = await collectPages({ source: "crawl", domain: SITE_HOST, siteUrl: null, maxPages: 3 });
    assert.ok(crawled.metas.every((m) => m.status === 0));
    assert.equal(site.hits.length, hitsBefore);
    victimSawNothing();
  });
});

describe("the other crawlers: internal links, the Indexation report's page check, carousel references", () => {
  it("none of them reads a private address", async () => {
    const il = await crawlPages([`${V}/il`]);
    assert.equal([...il.values()][0].ok, false);
    const gsc = await gscCrawlPage(`${V}/indexation`);
    assert.equal(gsc.statusCode, 0);
    assert.match(gsc.error ?? "", /not a public address/);
    assert.equal(await resolveImage(`${V}/logo.png`), null);
    assert.equal(await resolveImage(`http://localhost:${victim.port}/logo.png`), null);
    assert.equal(await mirrorRemoteImage(`${V}/thumb.jpg`, "youtube", [`http://[::ffff:127.0.0.1]:${victim.port}/thumb.jpg`]), null);
    victimSawNothing();
  });
});

describe("the knowledge base's sitemap discovery (lib/kb/discover)", () => {
  it("a nested sitemap or a <loc> on a private address is dropped; the public ones are kept", async () => {
    // "site.example" stands for a public site and is answered with this machine's address; the
    // victim here listens on [::1], which the hook does not pass, like any loopback address.
    let v6: Awaited<ReturnType<typeof serve>> | null = null;
    try {
      v6 = await serve((_req, res) => xml(res, urlset(["https://site.example/leaked"])), "::1");
    } catch {
      v6 = null; // no IPv6 loopback on this machine: the IPv4 victim below still has to see nothing
    }
    const priv = v6 ? `http://[::1]:${v6.port}` : V;
    let P = "";
    const kb = await serve((req, res) => {
      const path = (req.url ?? "").split("?")[0];
      if (path === "/index.xml" || path === "/sitemap_index.xml") xml(res, `<?xml version="1.0"?><sitemapindex><sitemap><loc>${P}/kb-child.xml</loc></sitemap><sitemap><loc>${priv}/child.xml</loc></sitemap></sitemapindex>`);
      else xml(res, `<?xml version="1.0"?><urlset><url><loc>${P}/page1</loc></url><url><loc>${priv}/secret</loc></url><url><loc>http://localhost:${victim.port}/x</loc></url><url><loc>http://192.168.1.1/admin</loc></url></urlset>`);
    });
    P = `http://site.example:${kb.port}`;
    setPublicUrlTestHooks({ resolve: async () => [{ address: "127.0.0.1", family: 4 }], allow: (ip) => ip === "127.0.0.1" });
    try {
      const found = await discoverUrls("sc-domain:site.example", { sourcesOnly: true, sitemaps: [`${P}/index.xml`] });
      assert.deepEqual(found.map((f) => f.url), [`${P}/page1`]);
      // The internal-link map's sitemap source walks the same kind of index.
      const il = await loadSourceUrls("sitemap", `${P}/`);
      assert.deepEqual(il.map((u) => u.url), [`${P}/page1`]);
      assert.deepEqual(v6?.hits ?? [], [], "the private child sitemap was never read");
    } finally {
      setPublicUrlTestHooks(null);
      await kb.close();
      await v6?.close();
    }
    victimSawNothing();
  });
});
