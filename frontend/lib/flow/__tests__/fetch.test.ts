// The page fetch's many-page read (lib/kb/fetch fetchPages) against a local stand-in for the crawl4ai
// sidecar and a local "public" site: results in input order whatever order the sidecar finishes in,
// every landed URL checked like a single read's, a page the sidecar could not read (or that landed
// somewhere private) read directly instead, addresses that are not public never handed on, the
// sidecar down or too old for /extract_many, and fetch_url's rendered read.
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { articleHtml, deadPort, extracted, publicDns, sendHtml, sendJson, serve } from "./setup";

const { fetchPage, fetchPages, sidecarAvailable } = await import("../../kb/fetch");

let site: { port: number; hits: string[] };
const at = (host: string, path: string) => `http://${host}:${site.port}${path}`;

before(async () => {
  site = await serve((req, res) => {
    const url = req.url ?? "/";
    if (/^\/[a-e]$/.test(url)) return sendHtml(res, articleHtml(`Page ${url.slice(1)}`, ["Section one", "Section two"]));
    if (url === "/hop") {
      res.writeHead(302, { location: at("other.example", "/a") });
      return res.end();
    }
    if (url === "/secret") return sendHtml(res, "<html><title>SECRET</title><body>secret chats</body></html>");
    return sendHtml(res, "<html><title>Not found</title></html>", 404);
  });
  publicDns();
});

/** A sidecar whose /extract_many answers each URL through `answer` (undefined = left out), streamed in reverse. */
async function sidecar(answer: (url: string) => Record<string, unknown> | undefined, opts: { many?: boolean } = {}) {
  const asked: { urls: string[]; stream: boolean }[] = [];
  const single: string[] = [];
  const server = await serve((req, res, body) => {
    if (req.url === "/health") return sendJson(res, { ok: true });
    if (req.url === "/extract_many") {
      if (opts.many === false) return sendJson(res, { detail: "Not Found" }, 404);
      const { urls, stream } = JSON.parse(body) as { urls: string[]; stream?: boolean };
      asked.push({ urls, stream: !!stream });
      const items = urls.map((u, index) => ({ index, item: answer(u) })).filter((x) => x.item);
      if (!stream) return sendJson(res, { results: items.map((x) => x.item) });
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      for (const { index, item } of [...items].reverse()) res.write(JSON.stringify({ index, ...item }) + "\n");
      return res.end();
    }
    if (req.url === "/extract") {
      const { url } = JSON.parse(body) as { url: string };
      single.push(url);
      return sendJson(res, answer(url) ?? { ok: false, url, markdown: "" });
    }
    return sendJson(res, {}, 404);
  });
  process.env.CRAWL_SERVICE_URL = `http://127.0.0.1:${server.port}`;
  return { asked, single, hits: server.hits };
}

const directHits = () => site.hits.filter((h) => h.startsWith("GET "));

describe("fetchPages", () => {
  it("reads through /extract_many and hands the pages back in input order, with progress", async () => {
    await sidecar((u) => extracted(u, `Rendered ${u.slice(-1)}`));
    const urls = ["/a", "/b", "/c"].map((p) => at("site.example", p));
    site.hits.length = 0;
    const progress: [number, number][] = [];
    const pages = await fetchPages(urls, { onProgress: (done, total) => progress.push([done, total]) });
    assert.deepEqual(
      pages.map((p) => [p?.title, p?.renderer, p?.finalUrl]),
      urls.map((u) => [`Rendered ${u.slice(-1)}`, "crawl4ai", u]),
      "input order, although the sidecar finished them last-first",
    );
    assert.deepEqual(progress, [[1, 3], [2, 3], [3, 3]]);
    assert.deepEqual(directHits(), [], "nothing read twice");
  });

  it("checks every landed URL; a page the sidecar could not read, or left out, is read directly", async () => {
    const urls = ["/a", "/b", "/c", "/d"].map((p) => at("site.example", p));
    const side = await sidecar((u) =>
      u.endsWith("/a")
        ? extracted(u, "Rendered a")
        : u.endsWith("/b")
          ? extracted("http://10.0.0.7/secret", "SECRET", { markdown: `secret chats ${"x ".repeat(60)}` })
          : u.endsWith("/c")
            ? { url: u, ok: false, statusCode: 0, markdown: "", renderer: "http", error: "net::ERR_CONNECTION_REFUSED" }
            : undefined,
    );
    site.hits.length = 0;
    const pages = await fetchPages(urls);
    assert.deepEqual(side.asked, [{ urls, stream: true }]);
    assert.deepEqual(pages.map((p) => p?.renderer), ["crawl4ai", "direct", "direct", "direct"]);
    assert.deepEqual(pages.map((p) => p?.title), ["Rendered a", "Page b", "Page c", "Page d"]);
    assert.ok(!pages.some((p) => /secret/i.test(p?.markdown ?? "")), "the private landing is never read out");
    assert.deepEqual(directHits().sort(), ["GET site.example/b", "GET site.example/c", "GET site.example/d", "GET site.example/robots.txt"]);
  });

  it("never hands the sidecar an address that is not on the public web", async () => {
    const side = await sidecar((u) => extracted(u, "Rendered"));
    site.hits.length = 0;
    const urls = [at("site.example", "/a"), at("intranet.example", "/secret"), "http://10.0.0.5/x", "file:///etc/passwd"];
    const pages = await fetchPages(urls);
    assert.deepEqual(side.asked.map((a) => a.urls), [[urls[0]]]);
    assert.deepEqual(pages.map((p) => p?.title ?? null), ["Rendered", null, null, null]);
    assert.ok(!site.hits.some((h) => h.endsWith("/secret")));
  });

  it("with the sidecar down, every page is read directly — and sidecarAvailable says so", async () => {
    process.env.CRAWL_SERVICE_URL = `http://127.0.0.1:${await deadPort()}`;
    assert.equal(await sidecarAvailable(), false);
    const urls = [at("site.example", "/e"), at("site.example", "/a")];
    const pages = await fetchPages(urls, { concurrency: 1 });
    assert.deepEqual(pages.map((p) => [p?.title, p?.renderer]), [["Page e", "direct"], ["Page a", "direct"]]);
    delete process.env.CRAWL_SERVICE_URL;
    assert.equal(await sidecarAvailable(), false, "no sidecar configured at all");
    const plain = await fetchPages([at("site.example", "/b")]);
    assert.equal(plain[0]?.renderer, "direct");
  });

  it("an older sidecar without /extract_many is asked one page at a time", async () => {
    const side = await sidecar((u) => extracted(u, "Rendered one by one"), { many: false });
    assert.equal(await sidecarAvailable(), true);
    const urls = [at("site.example", "/a"), at("site.example", "/b")];
    const pages = await fetchPages(urls);
    assert.deepEqual(side.single.sort(), [...urls].sort());
    assert.deepEqual(pages.map((p) => p?.renderer), ["crawl4ai", "crawl4ai"]);
  });

  it("Stop before it starts reads nothing", async () => {
    const side = await sidecar((u) => extracted(u, "Rendered"));
    const stop = new AbortController();
    stop.abort();
    const pages = await fetchPages([at("site.example", "/a")], { signal: stop.signal });
    assert.deepEqual(pages, [null]);
    assert.deepEqual(side.asked, []);
  });
});

describe("fetch_url's rendered read (fetchPage directFirst + rendered)", () => {
  it("takes crawl4ai's text for where the direct read landed; a 404 is not handed on", async () => {
    const side = await sidecar((u) => extracted(u, "Rendered by crawl4ai"));
    const page = await fetchPage(at("site.example", "/hop"), { directFirst: true, rendered: true });
    assert.deepEqual(side.single, [at("other.example", "/a")], "the address the redirect led to, checked by the direct read");
    assert.equal(page?.renderer, "crawl4ai");
    assert.match(page?.markdown ?? "", /Main content crawl4ai rendered/);

    // Without `rendered` a page with its text in the HTML stays the direct read.
    side.single.length = 0;
    const plain = await fetchPage(at("site.example", "/a"), { directFirst: true });
    assert.equal(plain?.renderer, "direct");
    assert.deepEqual(side.single, []);

    const missing = await fetchPage(at("site.example", "/nope"), { directFirst: true, rendered: true });
    assert.equal(missing?.statusCode, 404);
    assert.deepEqual(side.single, []);
  });
});
