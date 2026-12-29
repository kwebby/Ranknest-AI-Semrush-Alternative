// Who reads each page of an internal-link crawl (lib/internal-links/crawl.ts): the crawl4ai sidecar's
// rendered document (POST /crawl with html: true) when the sidecar is new enough to send it, else a
// direct fetch — never both for one page. Local servers stand in for the sidecar and the site, and DNS
// hooks send public-looking names to them (intranet.test is a public-looking name for a private address).
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import { setPublicUrlTestHooks } from "@/lib/http/publicUrl";
import { crawlPage, crawlPages, renderingSidecar } from "@/lib/internal-links/crawl";

const servers: Server[] = [];
async function serve(route: (req: IncomingMessage, res: ServerResponse, body: string) => void): Promise<number> {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => route(req, res, body));
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return (server.address() as AddressInfo).port;
}
const json = (res: ServerResponse, body: unknown, status = 200) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

/** The page as the site serves it: the menu is written by a script, so a plain fetch has no nav links. */
const RAW = `<html><head><title>Guide</title></head><body><nav id="menu"></nav><main><p>Read <a href="/blog/a">post a</a>.</p></main>
<script>document.getElementById("menu").innerHTML = '<a href="/pricing">Pricing</a><a href="/docs">Docs</a>';</script></body></html>`;
/** The same page after the browser ran it, as the sidecar hands it back. */
const RENDERED = RAW.replace('<nav id="menu"></nav>', '<nav id="menu"><a href="/pricing">Pricing</a><a href="/docs">Docs</a></nav>');

let sitePort = 0;
let sidePort = 0;
let deadPort = 0;
const siteHits: string[] = [];
const sideHits: string[] = [];
/** What the stub sidecar answers on /crawl and /health; set per test. */
let crawlAnswer: (url: string) => { status?: number; body: unknown } = () => ({ body: {} });
let healthAnswer: unknown = { ok: true, auth: true, features: ["crawl-html"] };

const site = (path: string) => `http://site.test:${sitePort}${path}`;

before(async () => {
  sitePort = await serve((req, res) => {
    siteHits.push(`${req.method} ${req.url}`);
    res.writeHead(200, { "content-type": "text/html" });
    res.end(RAW);
  });
  sidePort = await serve((req, res, body) => {
    sideHits.push(`${req.method} ${req.url} ${body}`);
    if (req.url === "/health") return json(res, healthAnswer);
    if (req.url === "/crawl") {
      const { url } = JSON.parse(body || "{}") as { url: string };
      const a = crawlAnswer(url);
      return json(res, a.body, a.status ?? 200);
    }
    json(res, { detail: "not found" }, 404);
  });
  const dead = createServer();
  await new Promise<void>((r) => dead.listen(0, "127.0.0.1", r));
  deadPort = (dead.address() as AddressInfo).port;
  await new Promise<void>((r) => dead.close(() => r()));
  setPublicUrlTestHooks({
    resolve: async (host) => (host === "intranet.test" ? [{ address: "10.1.2.3", family: 4 }] : [{ address: "127.0.0.1", family: 4 }]),
    allow: (ip) => ip === "127.0.0.1",
  });
});

after(() => {
  setPublicUrlTestHooks(null);
  for (const s of servers) {
    s.closeAllConnections();
    s.close();
  }
});

beforeEach(() => {
  siteHits.length = 0;
  sideHits.length = 0;
  healthAnswer = { ok: true, auth: true, features: ["crawl-html"] };
});

const sidecar = () => `http://127.0.0.1:${sidePort}`;
const answer = (over: Record<string, unknown> = {}) => ({
  body: { statusCode: 200, ok: true, finalUrl: "", title: "Guide", html: RENDERED, finalStatusCode: 200, renderer: "crawl4ai", ...over },
});

describe("which sidecar renders", () => {
  const saved = process.env.CRAWL_SERVICE_URL;
  after(() => {
    if (saved === undefined) delete process.env.CRAWL_SERVICE_URL;
    else process.env.CRAWL_SERVICE_URL = saved;
  });

  it("one whose /health lists crawl-html", async () => {
    process.env.CRAWL_SERVICE_URL = sidecar();
    assert.equal(await renderingSidecar(), sidecar());
  });
  it("not an older one, which would answer without the document", async () => {
    process.env.CRAWL_SERVICE_URL = sidecar();
    healthAnswer = { ok: true, auth: true };
    assert.equal(await renderingSidecar(), null);
  });
  it("not one that is down", async () => {
    process.env.CRAWL_SERVICE_URL = `http://127.0.0.1:${deadPort}`;
    assert.equal(await renderingSidecar(), null);
  });
});

describe("a page read by the sidecar", () => {
  it("finds the links a script wrote, from the rendered document, with no direct fetch", async () => {
    let asked: unknown = null;
    crawlAnswer = (url) => ((asked = url), answer({ finalUrl: url }));
    const page = await crawlPage(site("/guide"), 15_000, sidecar());
    assert.equal(asked, site("/guide"));
    assert.ok(sideHits[0].includes('"html":true'), "it asks for the document");
    assert.deepEqual(
      page.links.map((l) => [new URL(l.target).pathname, l.position]),
      [
        ["/pricing", "nav"],
        ["/docs", "nav"],
        ["/blog/a", "content"],
      ],
    );
    assert.equal(page.status, 200);
    assert.equal(page.title, "Guide");
    assert.ok(page.content.includes("Read post a"));
    assert.deepEqual(siteHits, [], "the site itself is not fetched again");
  });

  it("takes its answer for a page that could not be read, without a second try", async () => {
    crawlAnswer = (url) => answer({ statusCode: 0, ok: false, finalUrl: url, html: "", finalStatusCode: 0, error: "net::ERR_CONNECTION_REFUSED" });
    const page = await crawlPage(site("/dead"), 15_000, sidecar());
    assert.equal(page.ok, false);
    assert.equal(page.status, 0);
    assert.deepEqual(siteHits, []);
  });

  it("records an error status, and the final status and address of a redirect", async () => {
    crawlAnswer = (url) => answer({ statusCode: 404, ok: false, finalUrl: url, finalStatusCode: 404 });
    const gone = await crawlPage(site("/gone"), 15_000, sidecar());
    assert.equal(gone.status, 404);
    assert.equal(gone.links.length, 0, "an error page's links are not the site's");
    // crawl4ai's statusCode is the first response's (301); finalStatusCode is where it landed.
    crawlAnswer = () => answer({ statusCode: 301, ok: false, finalUrl: site("/new-home"), finalStatusCode: 200 });
    const moved = await crawlPage(site("/old-home"), 15_000, sidecar());
    assert.equal(moved.status, 200);
    assert.equal(moved.redirectTo, site("/new-home"));
    assert.ok(moved.links.length > 0);
    assert.deepEqual(siteHits, []);
  });
});

describe("falling back to a direct fetch", () => {
  it("when the sidecar fails on the page", async () => {
    crawlAnswer = () => ({ status: 500, body: { detail: "Internal Server Error" } });
    const page = await crawlPage(site("/guide"), 15_000, sidecar());
    assert.deepEqual(siteHits, ["GET /robots.txt", "GET /guide"], "its robots.txt first, once for the whole site");
    assert.deepEqual(
      page.links.map((l) => new URL(l.target).pathname),
      ["/blog/a"],
      "a plain fetch has only the links in the HTML",
    );
  });

  it("when an answer carries no document", async () => {
    crawlAnswer = (url) => ({ body: { statusCode: 200, ok: true, finalUrl: url, title: "Guide" } });
    const page = await crawlPage(site("/guide"), 15_000, sidecar());
    assert.deepEqual(siteHits, ["GET /guide"]);
    assert.equal(page.ok, true);
  });

  it("when the sidecar is down or older: the crawl asks /health once and reads every page directly", async () => {
    const saved = process.env.CRAWL_SERVICE_URL;
    try {
      process.env.CRAWL_SERVICE_URL = sidecar();
      healthAnswer = { ok: true, auth: true };
      const pages = await crawlPages([site("/a"), site("/b"), site("/c")], 2);
      assert.equal(pages.size, 3);
      assert.deepEqual(sideHits.map((h) => h.split(" ").slice(0, 2).join(" ")), ["GET /health"], "an older sidecar is never asked to crawl");
      assert.equal(siteHits.length, 3);
      siteHits.length = 0;
      process.env.CRAWL_SERVICE_URL = `http://127.0.0.1:${deadPort}`;
      const again = await crawlPages([site("/a"), site("/b")], 2);
      assert.ok([...again.values()].every((p) => p.ok));
      assert.equal(siteHits.length, 2);
    } finally {
      if (saved === undefined) delete process.env.CRAWL_SERVICE_URL;
      else process.env.CRAWL_SERVICE_URL = saved;
    }
  });

  it("with a new sidecar, the crawl renders every page there and fetches none directly", async () => {
    const saved = process.env.CRAWL_SERVICE_URL;
    try {
      process.env.CRAWL_SERVICE_URL = sidecar();
      crawlAnswer = (url) => answer({ finalUrl: url });
      const pages = await crawlPages([site("/a"), site("/b"), site("/c")], 2);
      assert.equal(pages.size, 3);
      assert.equal(sideHits.filter((h) => h.startsWith("GET /health")).length, 1);
      assert.equal(sideHits.filter((h) => h.startsWith("POST /crawl")).length, 3);
      assert.deepEqual(siteHits, []);
      assert.ok([...pages.values()].every((p) => p.links.some((l) => l.position === "nav")));
    } finally {
      if (saved === undefined) delete process.env.CRAWL_SERVICE_URL;
      else process.env.CRAWL_SERVICE_URL = saved;
    }
  });
});

describe("the public-address guard", () => {
  it("hands neither reader an address that is not public", async () => {
    crawlAnswer = (url) => answer({ finalUrl: url });
    const page = await crawlPage(`http://intranet.test:${sitePort}/admin`, 15_000, sidecar());
    assert.equal(page.ok, false);
    assert.equal(page.status, 0);
    assert.deepEqual(sideHits, []);
    assert.deepEqual(siteHits, []);
  });
});
