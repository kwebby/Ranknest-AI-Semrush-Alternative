// The page fetch (lib/kb/fetch) against the crawl4ai sidecar as it is now (crawler/app.py and
// netguard.py): the launch's token on every call to a sidecar on this machine, allow_host only for
// the user's own dev box, a "refused" answer never read some other way, crawl4ai's own error text
// and an article the exclusions emptied read directly instead, only HTML and plain text read as
// pages, <header> and <form> kept by the direct read, and a URL listed twice read once.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-kb-"));
process.env.SEOFY_DATA_DIR = scratch;
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "no-config.env.local");
for (const key of ["CRAWL_SERVICE_URL", "CRAWL_SERVICE_TOKEN"]) delete process.env[key];

const { setPublicUrlTestHooks } = await import("../../http/publicUrl");
const { sidecarHeaders } = await import("../../http/sidecar");
const { fetchPage, fetchPages } = await import("../fetch");

type Route = (req: IncomingMessage, res: ServerResponse, body: string) => unknown;
const servers: Server[] = [];

after(() => {
  setPublicUrlTestHooks(null);
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  rmSync(scratch, { recursive: true, force: true });
});

/** A local HTTP server on 127.0.0.1; `hits` lists "GET host/path" for each request. */
async function serve(route: Route): Promise<{ port: number; hits: string[] }> {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      hits.push(`${req.method} ${req.headers.host?.split(":")[0]}${req.url}`);
      Promise.resolve(route(req, res, body)).catch(() => {
        res.writeHead(500);
        res.end();
      });
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { port: (server.address() as AddressInfo).port, hits };
}

const send = (res: ServerResponse, body: string | Buffer, type: string | null, status = 200) => {
  res.writeHead(status, type ? { "content-type": type } : {});
  res.end(body);
};
const words = (n: number, word = "coffee") => `${word} `.repeat(n).trim();
const article = (title: string) =>
  `<html><head><title>${title}</title></head><body><nav>Menu Home</nav><main><h1>${title}</h1><p>${words(120, "direct")}</p></main></body></html>`;

let site: { port: number; hits: string[] };
const at = (host: string, p: string) => `http://${host}:${site.port}${p}`;

before(async () => {
  site = await serve((req, res) => {
    const url = req.url ?? "/";
    if (/^\/[a-e]$/.test(url)) return send(res, article(`Page ${url.slice(1)}`), "text/html; charset=utf-8");
    if (url === "/header")
      return send(res, `<html><head><title>Header page</title></head><body><nav>Menu</nav><article><header><h1>HEADER-H1 The title</h1><p>BYLINE-IN-HEADER by someone</p></header><p>${words(80)}</p></article></body></html>`, "text/html");
    if (url === "/aspnet")
      return send(res, `<html><head><title>ASP page</title></head><body><form method="post" id="aspnetForm"><div><h1>ASP-H1 Page</h1><p>${words(80, "aspnet")}</p></div></form></body></html>`, "text/html");
    if (url === "/doc.pdf") return send(res, Buffer.from("%PDF-1.1\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n"), "application/pdf");
    if (url === "/pic.png") return send(res, Buffer.from("89504e470d0a1a0a", "hex"), "image/png");
    if (url === "/notes.txt") return send(res, `Plain notes: a < b and c > d. ${words(60, "note")}`, "text/plain; charset=utf-8");
    if (url === "/untyped") return send(res, article("Untyped page"), null);
    return send(res, "<html><title>Not found</title></html>", "text/html", 404);
  });
});

beforeEach(() => {
  // Every public-looking name lands on the local servers, and this run treats 127.0.0.1 as public.
  setPublicUrlTestHooks({
    resolve: async (host) => (host === "intranet.example" ? [{ address: "10.1.2.3", family: 4 }] : [{ address: "127.0.0.1", family: 4 }]),
    allow: (ip) => ip === "127.0.0.1",
  });
  // No sidecar unless the test starts one.
  delete process.env.CRAWL_SERVICE_URL;
  delete process.env.CRAWL_SERVICE_TOKEN;
  site.hits.length = 0;
});

interface Asked {
  path: string;
  token: string | undefined;
  body: Record<string, unknown>;
}

/** A sidecar on 127.0.0.1 answering /extract (and each /extract_many item) through `answer`. */
async function sidecar(answer: (url: string) => Record<string, unknown>) {
  const asked: Asked[] = [];
  const server = await serve((req, res, body) => {
    if (req.url === "/health") return send(res, JSON.stringify({ ok: true, auth: true }), "application/json");
    const parsed = body ? (JSON.parse(body) as Record<string, unknown>) : {};
    asked.push({ path: req.url ?? "", token: req.headers["x-sidecar-token"] as string | undefined, body: parsed });
    if (req.url === "/extract") return send(res, JSON.stringify(answer(String(parsed.url))), "application/json");
    if (req.url === "/extract_many") {
      const urls = parsed.urls as string[];
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      urls.forEach((u, index) => res.write(JSON.stringify({ index, ...answer(u) }) + "\n"));
      return res.end();
    }
    return send(res, "{}", "application/json", 404);
  });
  process.env.CRAWL_SERVICE_URL = `http://127.0.0.1:${server.port}`;
  return asked;
}

const rendered = (url: string, over: Record<string, unknown> = {}) => ({
  url,
  ok: true,
  statusCode: 200,
  title: "Rendered",
  markdown: `# Rendered\n\n${words(90, "rendered")}`,
  wordCount: 92,
  pageWordCount: 120,
  renderer: "crawl4ai",
  error: null,
  ...over,
});
const directHits = () => site.hits.filter((h) => h.startsWith("GET "));

describe("talking to the sidecar", () => {
  it("sends the launch's token to a sidecar on this machine, and to no other", async () => {
    process.env.CRAWL_SERVICE_TOKEN = "launch-token";
    const asked = await sidecar((u) => rendered(u));
    await fetchPage(at("site.example", "/a"));
    await fetchPages([at("site.example", "/b"), at("site.example", "/c")]);
    assert.deepEqual(asked.map((a) => [a.path, a.token]), [["/extract", "launch-token"], ["/extract_many", "launch-token"]]);
    assert.equal(sidecarHeaders("http://localhost:8800")["X-Sidecar-Token"], "launch-token");
    assert.equal(sidecarHeaders("http://[::1]:8800")["X-Sidecar-Token"], "launch-token");
    assert.equal(sidecarHeaders("http://crawler.example:8800")["X-Sidecar-Token"], undefined, "a crawler pinned elsewhere never sees it");
    delete process.env.CRAWL_SERVICE_TOKEN;
    assert.deepEqual(sidecarHeaders("http://127.0.0.1:8800"), { "Content-Type": "application/json" });
  });

  it("names allow_host only for the user's own dev box (allowPrivate), never from fetchPages", async () => {
    const asked = await sidecar((u) => rendered(u));
    const own = `http://localhost:${site.port}/a`;
    assert.equal((await fetchPage(own, { allowPrivate: true }))?.title, "Rendered");
    await fetchPage(at("site.example", "/b"));
    await fetchPages([at("site.example", "/c")]);
    assert.deepEqual(
      asked.map((a) => a.body.allow_host ?? null),
      [`localhost:${site.port}`, null, null],
    );
  });
});

describe("a sidecar answer that is not kept", () => {
  it("refused: never read directly instead (single, rendered and many-page reads)", async () => {
    const refused = (u: string) => ({ url: u, ok: false, statusCode: 0, markdown: "", renderer: "crawl4ai", error: "refused: site.example resolves to 10.0.0.7, which is not a public address" });
    await sidecar(refused);
    assert.equal(await fetchPage(at("site.example", "/a")), null);
    assert.deepEqual(directHits(), [], "no direct read after a refusal");
    assert.deepEqual(await fetchPages([at("site.example", "/b")]), [null]);
    assert.deepEqual(directHits(), []);
    // fetch_url's rendered read: the direct read came first, but the sidecar's refusal stands.
    assert.equal(await fetchPage(at("site.example", "/c"), { directFirst: true, rendered: true }), null);
  });

  it("crawl4ai's own error text, or an article the exclusions emptied, is read directly instead", async () => {
    await sidecar((u) =>
      u.endsWith("/a")
        ? rendered(u, { markdown: `Crawl4AI Error: This page is not fully supported.\n\nError Message: Document is empty\n\n${words(20, "hint")}` })
        : u.endsWith("/b")
          ? rendered(u, { markdown: `# Title only\n\n${words(60, "thin")}`, wordCount: 62, pageWordCount: 600 })
          : rendered(u, { pageWordCount: 300 }),
    );
    const one = await fetchPage(at("site.example", "/a"));
    assert.equal(one?.renderer, "direct");
    assert.doesNotMatch(one?.markdown ?? "", /Crawl4AI Error/);
    const pages = await fetchPages([at("site.example", "/b"), at("site.example", "/c")]);
    assert.deepEqual(pages.map((p) => [p?.renderer, p?.title]), [["direct", "Page b"], ["crawl4ai", "Rendered"]], "62 of 600 words is thin; 92 of 300 is not");
  });
});

describe("the direct read", () => {
  it("reads HTML and plain text only: a PDF or an image is not a page", async () => {
    const pages = await fetchPages(["/doc.pdf", "/pic.png", "/notes.txt", "/untyped"].map((p) => at("site.example", p)));
    assert.deepEqual(pages.map((p) => p?.ok ?? null), [null, null, true, true]);
    assert.match(pages[2]?.markdown ?? "", /a < b and c > d/, "plain text as it is, not stripped as tags");
    assert.equal(pages[3]?.title, "Untyped page", "no content type at all is read as HTML");
  });

  it("keeps an H1 inside <header> and a page inside <form id=aspnetForm>", async () => {
    const header = await fetchPage(at("site.example", "/header"));
    assert.match(header?.markdown ?? "", /# HEADER-H1 The title/);
    assert.match(header?.markdown ?? "", /BYLINE-IN-HEADER/);
    const asp = await fetchPage(at("site.example", "/aspnet"));
    assert.match(asp?.markdown ?? "", /# ASP-H1 Page/);
    assert.ok((asp?.wordCount ?? 0) > 80, `words=${asp?.wordCount}`);
  });
});

describe("fetchPages and duplicates", () => {
  it("reads a URL listed twice once, through the sidecar or directly, and hands every copy that page", async () => {
    const a = at("site.example", "/a");
    const b = at("site.example", "/b");
    const asked = await sidecar((u) => rendered(u, { title: `Rendered ${u.slice(-1)}` }));
    const progress: [number, number][] = [];
    const pages = await fetchPages([a, b, a, a], { onProgress: (done, total) => progress.push([done, total]) });
    assert.deepEqual(asked.map((x) => x.body.urls), [[a, b]]);
    assert.deepEqual(pages.map((p) => p?.title), ["Rendered a", "Rendered b", "Rendered a", "Rendered a"]);
    assert.deepEqual(progress.at(-1), [4, 4]);

    delete process.env.CRAWL_SERVICE_URL;
    const direct = await fetchPages([b, b, a]);
    assert.deepEqual(direct.map((p) => p?.title), ["Page b", "Page b", "Page a"]);
    assert.deepEqual(directHits().sort(), ["GET site.example/a", "GET site.example/b"]);
  });
});
