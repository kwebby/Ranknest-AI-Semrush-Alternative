// The knowledge base without an embeddings key, on a REAL PGlite in a scratch data folder.
// A user on a ChatGPT or Claude plan has no OpenAI/OpenRouter key: the sync used to skip every
// page ("could not be embedded"), so their knowledge base stayed empty and everything built on it
// found nothing. Now:
//   - the migration makes kb_chunks.embedding nullable on a database created with it NOT NULL;
//   - a sync with no key keeps every page, chunks without vectors, and says "keyword";
//   - the search runs its keyword half alone, and in a mixed index (some chunks with vectors) the
//     chunks without one are still found;
//   - a sync with a key and `backfill` gives them vectors; one without `backfill` (the scheduled
//     refresh) does not spend on them; a refused key keeps the pages keyword-only and says why.
// The site is a local HTTP server the publicUrl test hooks treat as public; embeddings are a stubbed
// OpenAI endpoint. Nothing real is reached.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-kb-keyword-"));
process.env.SEOFY_DATA_DIR = scratch;
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "no-config.env.local");

const { pg, openDatabaseAt } = await import("../../db/pg");
const { setPublicUrlTestHooks } = await import("../../http/publicUrl");
const { syncKnowledgeBase } = await import("../sync");
const { getKbStats } = await import("../store");
const { searchKnowledgeBase, queryTerms } = await import("../retrieve");
const { embedFailure } = await import("../../ai/embeddings");
import type { KbSearchReport } from "../types";

/* ───────────────────────────── a site and a stubbed key ───────────────────────────── */

const PAGES: Record<string, string> = {
  "/crawl-budget": "Crawl budget is how many URLs a search engine will crawl on your site in a given time. Prune thin pages and fix redirect chains to save it.",
  "/anchor-text": "Anchor text is the clickable text of a link. Descriptive anchor text tells readers and search engines what the linked page is about.",
  "/sitemaps": "An XML sitemap lists the canonical URLs you want indexed. Keep it free of redirects and noindex pages so the crawler spends its time well.",
};
const page = (title: string, body: string) =>
  `<html><head><title>${title}</title></head><body><main><h1>${title}</h1><p>${body} ${body}</p><p>${body}</p></main></body></html>`;

let server: Server;
let port = 0;
const PROPERTY = "sc-domain:kwsite.test";
const url = (p: string) => `http://kwsite.test:${port}${p}`;

/** Served at /sitemap.xml when set; otherwise the sitemap is a 404, as on a site whose sitemap failed. */
let sitemapXml = "";
let embeddingsStatus = 200;
let embedded = 0;
const realFetch = globalThis.fetch;
function vector(text: string): number[] {
  const v = new Array<number>(1536).fill(0);
  for (const w of text.toLowerCase().match(/[a-z]{3,}/g) ?? []) v[createHash("sha1").update(w).digest().readUInt16BE(0) % 1536] += 1;
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / n);
}

before(async () => {
  server = createServer((req, res) => {
    if (req.url === "/sitemap.xml" && sitemapXml) {
      res.writeHead(200, { "content-type": "application/xml" });
      res.end(sitemapXml);
      return;
    }
    const body = PAGES[req.url ?? ""];
    res.writeHead(body ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
    res.end(body ? page(req.url!.slice(1).replace(/-/g, " "), body) : "<html><title>Not found</title></html>");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (u === "https://api.openai.com/v1/embeddings") {
      if (embeddingsStatus !== 200) return new Response('{"error":"Incorrect API key"}', { status: embeddingsStatus });
      const texts = (JSON.parse(String(init?.body)) as { input: string[] }).input;
      embedded += texts.length;
      return Response.json({ data: texts.map((t, index) => ({ index, embedding: vector(t) })) });
    }
    return realFetch(input, init);
  }) as typeof fetch;
});

after(async () => {
  globalThis.fetch = realFetch;
  server.close();
  setPublicUrlTestHooks(null);
  const db = (await pg().catch(() => null)) as { end(): Promise<void> } | null;
  await db?.end().catch(() => undefined);
  rmSync(scratch, { recursive: true, force: true });
});

const sources = (urls: string[], opts: { backfill?: boolean; force?: boolean } = {}) =>
  syncKnowledgeBase(PROPERTY, undefined, { sourcesOnly: true, extraUrls: urls, ...opts });

const bareChunks = async () =>
  Number((await (await pg())!.query<{ n: number }>("SELECT count(*)::int AS n FROM kb_chunks WHERE property=$1 AND embedding IS NULL", [PROPERTY])).rows[0].n);

/* ───────────────────────────── the migration ───────────────────────────── */

describe("the migration: kb_chunks.embedding becomes nullable on a database created with it NOT NULL", () => {
  it("drops NOT NULL once, keeps every row and index, and NULL rows sit beside indexed ones", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ranknest-kb-migrate-"));
    try {
      // A database from before keyword search: the column NOT NULL, a chunk with a vector in it.
      let db = await openDatabaseAt(dir);
      await db.handle.query("ALTER TABLE kb_chunks ALTER COLUMN embedding SET NOT NULL");
      const { rows } = await db.handle.query<{ id: string }>("INSERT INTO kb_pages (property, url) VALUES ('p', 'https://a.test/') RETURNING id");
      await db.handle.query(
        "INSERT INTO kb_chunks (page_id, property, url, heading_path, chunk_index, content, embedding) VALUES ($1, 'p', 'https://a.test/', 'A', 0, 'crawl budget basics', $2::vector)",
        [rows[0].id, `[${vector("crawl budget basics").join(",")}]`],
      );
      const nullable = async () =>
        (await db.handle.query<{ is_nullable: string }>("SELECT is_nullable FROM information_schema.columns WHERE table_name='kb_chunks' AND column_name='embedding'")).rows[0].is_nullable;
      assert.equal(await nullable(), "NO");
      await assert.rejects(db.handle.query("INSERT INTO kb_chunks (page_id, property, url, chunk_index, content, embedding) VALUES ($1, 'p', 'u', 1, 'x', NULL)", [rows[0].id]));
      await db.close();

      // The next boot migrates it — twice over, as every boot does.
      db = await openDatabaseAt(dir);
      await db.close();
      db = await openDatabaseAt(dir);
      assert.equal(await nullable(), "YES");
      await db.handle.query(
        "INSERT INTO kb_chunks (page_id, property, url, heading_path, chunk_index, content, embedding) VALUES ($1, 'p', 'https://a.test/', 'A', 1, 'xml sitemap tips', NULL)",
        [rows[0].id],
      );
      const kept = await db.handle.query<{ n: number; bare: number }>("SELECT count(*)::int AS n, count(*) FILTER (WHERE embedding IS NULL)::int AS bare FROM kb_chunks");
      assert.deepEqual(kept.rows[0], { n: 2, bare: 1 });
      const indexes = (await db.handle.query<{ indexname: string }>("SELECT indexname FROM pg_indexes WHERE tablename='kb_chunks'")).rows.map((r) => r.indexname);
      assert.ok(indexes.includes("idx_kb_chunks_hnsw") && indexes.includes("idx_kb_chunks_fts"), indexes.join(", "));
      // The vector index ignores the NULL row; a nearest-neighbour read still answers.
      const near = await db.handle.query<{ content: string }>(
        `SELECT content FROM kb_chunks WHERE embedding IS NOT NULL ORDER BY embedding::halfvec(1536) <=> $1::halfvec(1536) LIMIT 5`,
        [`[${vector("crawl budget").join(",")}]`],
      );
      assert.deepEqual(near.rows.map((r) => r.content), ["crawl budget basics"]);
      await db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/* ───────────────────────────── sync + search ───────────────────────────── */

describe("keyword-only knowledge base: sync, search, mixed index, backfill", () => {
  beforeEach(() => {
    setPublicUrlTestHooks({ resolve: async () => [{ address: "127.0.0.1", family: 4 }], allow: (ip) => ip === "127.0.0.1" });
    delete process.env.CRAWL_SERVICE_URL;
    delete process.env.OPENAI_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    embeddingsStatus = 200;
    embedded = 0;
  });

  it("no key: every page is kept, its chunks without vectors, and nothing is embedded", async () => {
    const r = await sources([url("/crawl-budget"), url("/anchor-text")]);
    assert.equal(r.added, 2, JSON.stringify(r));
    assert.equal(r.skipped, 0, "a page is not 'skipped' for want of a key");
    assert.equal(r.search, "keyword");
    assert.equal(r.embedded, 0);
    assert.ok((r.keywordOnly ?? 0) >= 2);
    assert.equal(embedded, 0);
    const stats = await getKbStats(PROPERTY);
    assert.equal(stats.pages, 2);
    assert.equal(stats.unembedded, stats.chunks);
  });

  it("no key: the search runs on keywords alone, words ORed, best match first", async () => {
    const report: KbSearchReport = {};
    // A paragraph-long query: ANDing its words (as websearch_to_tsquery did) matched nothing.
    const hits = await searchKnowledgeBase(PROPERTY, "How do I stop wasting crawl budget on thin pages and long redirect chains across my site?", { k: 5, report });
    assert.equal(report.mode, "keyword");
    assert.equal(hits[0]?.url, url("/crawl-budget"));
    assert.ok(hits[0].score > 0 && hits[0].similarity === 0);
    // Strict callers get the same answer: no key is not a failure.
    const strict = await searchKnowledgeBase(PROPERTY, "descriptive anchor text", { k: 5, strict: true });
    assert.equal(strict[0]?.url, url("/anchor-text"));
    assert.deepEqual(await searchKnowledgeBase(PROPERTY, "the and of", { k: 5 }), [], "stopwords alone match nothing");
  });

  it("a key added later: new pages get vectors; the older ones are still found by the keyword half (mixed index)", async () => {
    process.env.OPENAI_API_KEY = "test-openai-key";
    const r = await sources([url("/sitemaps")]);
    assert.equal(r.search, "hybrid");
    assert.ok((r.embedded ?? 0) > 0 && r.keywordOnly === 0, JSON.stringify(r));
    const bare = await bareChunks();
    assert.ok(bare > 0, "the first two pages are still keyword-only: nothing backfilled without being asked");
    assert.equal(r.unembedded, bare);

    const report: KbSearchReport = {};
    const hits = await searchKnowledgeBase(PROPERTY, "crawl budget redirect chains", { k: 5, report });
    assert.equal(report.mode, "hybrid");
    assert.ok(hits.some((h) => h.url === url("/crawl-budget")), "a chunk with no vector is found by its words");
    const sitemapHit = hits.find((h) => h.url === url("/sitemaps"));
    assert.ok(!sitemapHit || sitemapHit.similarity >= 0);
  });

  it("the scheduled refresh (no backfill) never spends on old chunks; a sync the user asked for does", async () => {
    process.env.OPENAI_API_KEY = "test-openai-key";
    const before = await bareChunks();
    const quiet = await sources([url("/crawl-budget"), url("/anchor-text"), url("/sitemaps")]);
    assert.equal(embedded, 0, "unchanged pages and no backfill: nothing embedded");
    assert.equal(quiet.unembedded, before);

    const asked = await sources([url("/crawl-budget"), url("/anchor-text"), url("/sitemaps")], { backfill: true });
    assert.equal(asked.embedded, before);
    assert.equal(embedded, before);
    assert.equal(asked.unembedded, 0);
    assert.equal(await bareChunks(), 0);
  });

  it("a key that is refused keeps pages keyword-only and says why", async () => {
    process.env.OPENAI_API_KEY = "test-refused-key";
    embeddingsStatus = 401;
    const r = await sources([url("/crawl-budget")], { force: true });
    assert.equal(r.updated, 1, "the page is kept, not skipped");
    assert.ok((r.keywordOnly ?? 0) > 0);
    // Status only: the provider's text can echo part of the key (V2b).
    assert.equal(r.embedError, "the embeddings API answered HTTP 401 (the key was refused)");
    const report: KbSearchReport = {};
    const hits = await searchKnowledgeBase(PROPERTY, "crawl budget", { k: 3, report });
    assert.equal(report.mode, "keyword");
    assert.match(report.embedError ?? "", /401/);
    assert.equal(hits[0]?.url, url("/crawl-budget"));
  });
});

/* ───────────────────────────── VF: an unreadable sitemap never empties the index ───────────────────────────── */

describe("the cleanup sweep: a failed sitemap never deletes the knowledge base", () => {
  // A URL-prefix property on the test server, so discovery reads its robots.txt and sitemap there.
  const site = () => `http://kwsite.test:${port}/`;
  const pages = async () =>
    Number((await (await pg())!.query<{ n: number }>("SELECT count(*)::int AS n FROM kb_pages WHERE property=$1", [site()])).rows[0].n);

  beforeEach(() => {
    setPublicUrlTestHooks({ resolve: async () => [{ address: "127.0.0.1", family: 4 }], allow: (ip) => ip === "127.0.0.1" });
    delete process.env.CRAWL_SERVICE_URL;
    delete process.env.OPENAI_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    sitemapXml = "";
  });

  it("no sitemap readable: discovery falls back to the homepage and the index is left whole", async () => {
    const seeded = await syncKnowledgeBase(site(), undefined, { sourcesOnly: true, extraUrls: [url("/crawl-budget"), url("/anchor-text"), url("/sitemaps")] });
    assert.equal(seeded.added, 3, JSON.stringify(seeded));
    // The scheduled refresh: keyword-only, the full URL list, the sitemap a 404.
    const r = await syncKnowledgeBase(site(), undefined, { max: 500, keywordOnly: true });
    assert.equal(r.discovered, 1, "the homepage fallback");
    assert.equal(r.removed, 0, JSON.stringify(r));
    assert.equal(await pages(), 3);
  });

  it("a sitemap that was read still sweeps the pages it no longer lists", async () => {
    sitemapXml = `<?xml version="1.0"?><urlset><url><loc>${url("/crawl-budget")}</loc></url><url><loc>${url("/sitemaps")}</loc></url></urlset>`;
    const r = await syncKnowledgeBase(site(), undefined, { max: 500, keywordOnly: true });
    assert.equal(r.discovered, 2, JSON.stringify(r));
    assert.equal(r.removed, 1, "the page the sitemap dropped goes");
    assert.equal(await pages(), 2);
  });
});

/* ───────────────────────────── V2b: machine queries never take websearch syntax ───────────────────────────── */

describe("machine queries: quotes, -words, arrows and NUL never empty the keyword search", () => {
  beforeEach(() => {
    setPublicUrlTestHooks({ resolve: async () => [{ address: "127.0.0.1", family: 4 }], allow: (ip) => ip === "127.0.0.1" });
    process.env.OPENAI_API_KEY = "test-openai-key";
    embeddingsStatus = 200;
  });

  const PARAS = {
    "straight quotes": 'Our "quick win" was pruning thin pages so the crawler stopped wasting crawl budget on redirect chains.',
    "a -word": "Traffic fell -5% until we pruned thin pages and fixed redirect chains that wasted crawl budget.",
    "an arrow": "Old URL -> new URL redirect chains waste crawl budget, so prune thin pages too.",
    "a NUL": "Prune thin pages\u0000 and fix redirect chains so you stop wasting crawl budget.",
  };

  for (const [name, text] of Object.entries(PARAS)) {
    it(`${name}: found by keywords alone, and by the hybrid search`, async () => {
      const keyword: KbSearchReport = {};
      const k = await searchKnowledgeBase(PROPERTY, text, { k: 5, report: keyword, queryVector: null, strict: true });
      assert.equal(keyword.mode, "keyword");
      assert.equal(k[0]?.url, url("/crawl-budget"), JSON.stringify(k.map((h) => h.url)));
      const hybrid: KbSearchReport = {};
      const h = await searchKnowledgeBase(PROPERTY, text, { k: 5, report: hybrid, strict: true });
      assert.equal(hybrid.mode, "hybrid");
      assert.ok(h.some((x) => x.url === url("/crawl-budget")));
    });
  }

  it("websearch syntax is the user's own search box only (opt-in): a quoted phrase and a -word mean what they say there", async () => {
    const typed = await searchKnowledgeBase(PROPERTY, '"crawl budget" -sitemap', { k: 5, websearch: true, queryVector: null });
    assert.deepEqual([...new Set(typed.map((h) => h.url))], [url("/crawl-budget")], "the sitemap page is left out");
    // A plain question in the box is not ANDed: every word need not appear.
    const question = await searchKnowledgeBase(PROPERTY, "how do I save crawl budget", { k: 5, websearch: true, queryVector: null });
    assert.equal(question[0]?.url, url("/crawl-budget"));
    // The same words as a machine query are just words.
    const machine = await searchKnowledgeBase(PROPERTY, '"crawl budget" -sitemap', { k: 5, queryVector: null });
    assert.ok(machine.some((h) => h.url === url("/sitemaps")));
  });

  it("a long query keeps its 20 most distinctive words; the vector a caller passes is reused, never embedded again", async () => {
    const terms = queryTerms(`${"the crawl budget of the site and the pages ".repeat(30)} ${Array.from({ length: 40 }, (_, i) => `distinctiveword${i}`).join(" ")}`);
    assert.equal(terms.length, 20);
    assert.ok(!terms.includes("the") && !terms.includes("and"));
    const before = embedded;
    const report: KbSearchReport = {};
    await searchKnowledgeBase(PROPERTY, "crawl budget redirect chains", { k: 3, report });
    assert.equal(embedded, before + 1);
    assert.ok(report.queryVector?.length);
    await searchKnowledgeBase(PROPERTY, "crawl budget redirect chains", { k: 3, queryVector: report.queryVector });
    assert.equal(embedded, before + 1, "no second embeddings call");
  });
});

describe("embedFailure: a refused key in words safe to show anyone", () => {
  it("keeps the HTTP status, never the provider's text, in every masked format", () => {
    const masked = [
      'embeddings 401: {"error":{"message":"Incorrect API key provided: sk-abcde***********************xyz1. You can find your API key at"}}',
      'embeddings 401: {"error":{"message":"Incorrect API key provided: sk-proj-**********************************************ab1x"}}',
      'embeddings 401: {"error":{"message":"User not found. (key or-v1-0123456789abcdef)","code":"invalid_api_key"}}',
    ];
    for (const m of masked) {
      const said = embedFailure(new Error(m));
      assert.equal(said, "the embeddings API answered HTTP 401 (the key was refused)");
      assert.doesNotMatch(said, /sk-|or-v1|abcde|xyz1|ab1x|\*/);
    }
    assert.equal(embedFailure(new Error("embeddings 429: quota")), "the embeddings API answered HTTP 429 (out of credits or rate-limited)");
    assert.equal(embedFailure(new TypeError(`fetch failed ${["sk", "live", "123456"].join("-")}`)), "the embeddings request failed");
  });
});

/* ───────────────────────────── Dotted and joined words stay whole ───────────────────────────── */

describe("dotted and joined words: llms.txt, robots.txt, sitemap.xml, node.js stay one search word", () => {
  const PROP = "https://dotted.example/";
  const pages: [string, string, string][] = [
    ["/llms", "What is llms.txt?", "An llms.txt file tells AI crawlers which pages matter."],
    ["/robots", "robots.txt basics", "Your robots.txt decides what crawlers may fetch."],
    ["/sitemap", "Where to put sitemap.xml", "Submit sitemap.xml in Search Console."],
    ["/node", "Rendering with node.js", "A node.js server can prerender pages."],
  ];
  before(async () => {
    const { upsertPage } = await import("../store");
    for (const [p, title, body] of pages) {
      await upsertPage({ property: PROP, url: `https://dotted.example${p}`, title, contentHash: p, lastmod: null, etag: null, wordCount: 20, tokenCount: 20, chunks: [{ headingPath: title, chunkIndex: 0, content: `${title}. ${body}`, tokenCount: 20, embedding: null }] });
    }
  });

  it("queryTerms keeps the whole word and its parts, longest first", () => {
    assert.deepEqual(queryTerms("what is llms.txt"), ["llms.txt", "llms", "txt"]);
    assert.deepEqual(queryTerms("robots.txt vs sitemap.xml"), ["sitemap.xml", "robots.txt", "sitemap", "robots", "txt", "xml"]);
    assert.ok(queryTerms("node.js rendering").includes("node.js"));
    assert.ok(queryTerms("e-commerce seo").includes("e-commerce"));
    // A dot or dash at a word's edge is still just a separator (the V2b cases).
    assert.deepEqual(queryTerms("Old URL -> new URL. Traffic fell -5%"), ["traffic", "fell", "old", "url", "new"]);
  });

  for (const [p, , ] of pages) {
    const q = { "/llms": "what is llms.txt", "/robots": "robots.txt rules", "/sitemap": "sitemap.xml location", "/node": "node.js prerendering" }[p]!;
    it(`"${q}" finds its page by keywords alone`, async () => {
      const hits = await searchKnowledgeBase(PROP, q, { k: 3, queryVector: null });
      assert.equal(hits[0]?.url, `https://dotted.example${p}`, JSON.stringify(hits.map((h) => h.url)));
    });
  }
});
