// The routes behind AI Auto-Link, through their real handlers, on a REAL PGlite knowledge base in a
// scratch data folder (pages chunked by the app's own chunker; the embeddings are a stubbed OpenAI
// endpoint that hashes words, so similar text gets similar vectors). The AI model is the same
// stubbed endpoint, scripted per test; nothing real is called.
//
//   POST /api/internal-links/autolink   one paragraph: links, or WHY not (every failure used to
//                                       be a bare { links: [] }), never the article itself
//   GET  /api/internal-links/autolink   the free check before the page asks to spend
//   POST /api/internal-links/inlinks    "Link to a page": paragraphs of other pages, then one AI call
//   POST /api/internal-links/article    the import: crawl4ai's main-content Markdown when it runs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { NextRequest } from "next/server";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-il-"));
process.env.SEOFY_DATA_DIR = scratch;
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "no-config.env.local");
for (const k of ["AI_PROVIDER", "AI_MODEL", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "CRAWL_SERVICE_URL", "CRAWL_SERVICE_TOKEN", "EMBEDDING_MODEL"]) delete process.env[k];

const { PROPERTY_LIST_CACHE_KEY } = await import("@/lib/gsc/store");
const { chunkMarkdown } = await import("@/lib/kb/chunk");
const { upsertPage } = await import("@/lib/kb/store");
const { pg } = await import("@/lib/db/pg");
const { setPublicUrlTestHooks } = await import("@/lib/http/publicUrl");
const { setPlanTestOverrides } = await import("@/lib/ai/plans/index");
const { PLAN_CAPABILITIES } = await import("@/lib/ai/plans/types");
const autolinkRoute = await import("../../../app/api/internal-links/autolink/route");
const inlinksRoute = await import("../../../app/api/internal-links/inlinks/route");
const articleRoute = await import("../../../app/api/internal-links/article/route");
const { dropShareLinks } = await import("../article-markdown");

const SITE = "sc-domain:example.com";
const EMPTY = "sc-domain:empty.example";
/** A knowledge base holding only the article itself. */
const SOLO = "sc-domain:solo.example";
/** A knowledge base indexed with no embeddings key: no chunk has a vector. */
const WORDS = "sc-domain:words.example";
/** A knowledge base with one very long article (the hub). */
const HUB = "sc-domain:hub.example";
const W = "https://www.words.example/blog";
const B = "https://www.example.com/blog";
const holder = globalThis as unknown as Record<string, unknown>;
holder[PROPERTY_LIST_CACHE_KEY] = {
  at: Date.now() + 3_600_000,
  result: { properties: [{ siteUrl: SITE, displayName: "example.com" }, { siteUrl: EMPTY, displayName: "empty.example" }, { siteUrl: SOLO, displayName: "solo.example" }, { siteUrl: WORDS, displayName: "words.example" }, { siteUrl: HUB, displayName: "hub.example" }], connected: true },
};

/* ───────────────────────────── the stubbed network ───────────────────────────── */

const STOP = new Set("a an and are as at be by for from has have in is it its of on or that the this to was were will with you your can".split(" "));
function embedding(text: string): number[] {
  const v = new Array<number>(1536).fill(0);
  for (const w of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    if (STOP.has(w) || w.length < 3) continue;
    const h = createHash("sha1").update(w).digest();
    v[h.readUInt16BE(0) % 1536] += 1;
  }
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => (n === 1 && x === 0 ? 1e-6 : x / n));
}

type Reply = { status?: number; content?: string };
let reply: (body: { messages: { role: string; content: string }[]; max_completion_tokens?: number; max_tokens?: number }) => Reply = () => ({ content: '{"links":[]}' });
let embeddingsStatus = 200;
let hang = false;
let hangSignal: AbortSignal | null = null;
const chats: { messages: { role: string; content: string }[]; max_completion_tokens?: number; max_tokens?: number }[] = [];
let embeddingCalls = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url === "https://api.openai.com/v1/embeddings") {
    embeddingCalls++;
    if (embeddingsStatus !== 200) return new Response('{"error":"bad key"}', { status: embeddingsStatus });
    const body = JSON.parse(String(init?.body)) as { input: string[] };
    return Response.json({ data: body.input.map((t, index) => ({ index, embedding: embedding(t) })) });
  }
  if (url === "https://api.openai.com/v1/chat/completions") {
    const body = JSON.parse(String(init?.body));
    chats.push(body);
    if (hang) {
      // A model that never answers: only the call's own signal (Stop, or the timeout) ends it.
      hangSignal = init?.signal ?? null;
      await new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("This operation was aborted"), { name: "AbortError" }))));
    }
    const r = reply(body);
    if (r.status) return new Response("upstream says no", { status: r.status });
    return Response.json({ choices: [{ message: { content: r.content ?? "" } }] });
  }
  if (/^https?:\/\/127\.0\.0\.1[:/]/.test(url)) return realFetch(input, init);
  throw new TypeError(`the test refuses ${url}`);
}) as typeof fetch;

/** A model that links each offered page whose title words appear in the paragraph. */
const titleModel: typeof reply = (body) => {
  const user = body.messages.find((m) => m.role === "user")!.content;
  const para = (/Paragraph:\n"""([\s\S]*?)"""/.exec(user)?.[1] ?? "").toLowerCase();
  const links = [...user.matchAll(/^\d+\. (\S+) — (.*?) — /gm)]
    .map((m) => ({ url: m[1], phrase: m[2].split(":")[0].toLowerCase() }))
    .filter((c) => para.includes(c.phrase))
    .map((c) => ({ anchor: c.phrase, url: c.url }));
  return { content: JSON.stringify({ links }) };
};

function useKey(model = "gpt-4o-mini") {
  process.env.OPENAI_API_KEY = "test-openai-key";
  process.env.AI_PROVIDER = "openai";
  process.env.AI_MODEL = model;
}

const ORIGIN = "http://127.0.0.1:7171";
const post = (pathname: string, body: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(`${ORIGIN}${pathname}`, {
    method: "POST",
    headers: { host: "127.0.0.1:7171", "content-type": "application/json", origin: ORIGIN, "sec-fetch-site": "same-origin", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const autolink = async (body: Record<string, unknown>) => (await autolinkRoute.POST(post("/api/internal-links/autolink", { property: SITE, ...body }))).json();
/** Words of the hub: a page long enough (73 chunks) to fill the whole search pool with itself. */
const HUB_URL = "https://www.hub.example/blog/the-big-hub/";
const HUB_PARA = (i: number) =>
  `Hub section ${i}: internal links improve crawlability and topical authority, and every internal linking plan should map crawlability, topical authority and link equity for each cluster, section ${i}.`;
const readiness = async (property: string) => (await autolinkRoute.GET(new NextRequest(`${ORIGIN}/api/internal-links/autolink?property=${encodeURIComponent(property)}`))).json();
const inlinks = async (body: Record<string, unknown>) => (await inlinksRoute.POST(post("/api/internal-links/inlinks", { property: SITE, ...body }))).json();

/* ───────────────────────────── the knowledge base ───────────────────────────── */

const ARTICLE_URL = `${B}/internal-linking-guide/`;
const OPENING =
  "Internal linking is one of those underrated SEO strategies. When done correctly, internal links can enhance crawlability, improve rankings and boost your topical authority.";
// The user's own post, long enough to be many chunks — every one of them about its own paragraphs.
const ARTICLE = [
  "# The ultimate guide to internal linking",
  OPENING,
  ...Array.from({ length: 14 }, (_, i) => `## Part ${i + 1}\n\nPart ${i + 1}: internal links help crawlability and topical authority. Internal linking spreads link equity, and internal links with descriptive anchor text help crawlability and topical authority again and again, which is why internal linking matters for every internal links strategy and internal linking plan you write, part ${i + 1}.`),
].join("\n\n");
const PAGES = [
  { url: ARTICLE_URL, title: "The ultimate guide to internal linking", markdown: ARTICLE },
  { url: `${B}/crawlability/`, title: "Crawlability: help search engines read your site", markdown: "Crawlability is how easily a search engine can discover and read your pages.\n\nOn a large site, wasted crawl budget is the most common crawlability problem." },
  { url: `${B}/topical-authority/`, title: "Topical authority: why it matters", markdown: "Topical authority is the trust a site earns by covering one subject in depth with interlinked articles." },
  { url: `${B}/site-structure/`, title: "Site structure for SEO", markdown: "A flat site structure keeps every page close to the homepage.\n\nGood site structure also protects your crawl budget from thin archives and endless tag pages." },
  { url: `${B}/crawl-budget/`, title: "Crawl budget: what it is", markdown: "Crawl budget is how many URLs a search engine will crawl on your site in a given time. Prune thin pages and fix redirect chains to save it." },
];

before(async () => {
  for (const [property, page] of [
    ...PAGES.map((p) => [SITE, p] as const),
    [SOLO, PAGES[0]] as const,
    ...PAGES.map((p) => [WORDS, { ...p, url: p.url.replace("https://www.example.com/blog", W) }] as const),
  ]) {
    const chunks = chunkMarkdown(page.markdown, page.title);
    const keyless = property === WORDS;
    await upsertPage({
      property,
      url: page.url,
      title: page.title,
      contentHash: page.url,
      lastmod: null,
      etag: null,
      wordCount: 100,
      tokenCount: 100,
      chunks: chunks.map((c) => ({ ...c, embedding: keyless ? null : embedding(`${c.headingPath}\n\n${c.content}`) })),
    });
  }
});

before(async () => {
  // The hub: 73 chunks of its own text, then two small pages the paragraphs really are about.
  const hubMarkdown = Array.from({ length: 73 }, (_, i) => `## Part ${i}\n\n${HUB_PARA(i)} ${"More words on the same theme. ".repeat(60)}`).join("\n\n");
  for (const page of [
    { url: HUB_URL, title: "The big hub", markdown: hubMarkdown },
    { url: "https://www.hub.example/blog/crawlability/", title: "Crawlability: help search engines read your site", markdown: "Crawlability is how easily a search engine can discover and read your pages." },
    { url: "https://www.hub.example/blog/topical-authority/", title: "Topical authority: why it matters", markdown: "Topical authority is the trust a site earns by covering one subject in depth." },
  ]) {
    const chunks = chunkMarkdown(page.markdown, page.title);
    await upsertPage({
      property: HUB,
      url: page.url,
      title: page.title,
      contentHash: page.url,
      lastmod: null,
      etag: null,
      wordCount: 100,
      tokenCount: 100,
      chunks: chunks.map((c) => ({ ...c, embedding: embedding(`${c.headingPath}\n\n${c.content}`) })),
    });
  }
});

beforeEach(() => {
  hang = false;
  hangSignal = null;
  chats.length = 0;
  embeddingCalls = 0;
  embeddingsStatus = 200;
  reply = titleModel;
  setPlanTestOverrides(null);
  useKey();
});

/**
 * A Claude plan user: an AI model (the plan, answering like `reply`), and no OpenAI or OpenRouter
 * key — so no embeddings at all.
 */
function usePlanWithoutKeys() {
  delete process.env.OPENAI_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  process.env.AI_PROVIDER = "claude";
  process.env.AI_MODEL = "default";
  setPlanTestOverrides({
    providers: {
      claude: {
        id: "claude",
        capabilities: PLAN_CAPABILITIES.claude,
        readiness: async () => ({ ready: true }),
        models: async () => [{ id: "default", name: "Default", live: true, isDefault: true }],
        complete: async (req: { messages: { role: string; content: string }[] }) => {
          chats.push({ messages: req.messages });
          return reply({ messages: req.messages }).content ?? "";
        },
        stream: async () => {
          throw new Error("not used");
        },
      } as never,
    },
  });
}

after(async () => {
  setPublicUrlTestHooks(null);
  globalThis.fetch = realFetch;
  holder[PROPERTY_LIST_CACHE_KEY] = null;
  const db = (await pg().catch(() => null)) as { end(): Promise<void> } | null;
  await db?.end().catch(() => undefined);
  rmSync(scratch, { recursive: true, force: true });
});

/* ───────────────────────────── POST /autolink ───────────────────────────── */

describe("POST /api/internal-links/autolink", () => {
  it("a paragraph of the user's own post: the post is never offered, so the other pages are — and get linked", async () => {
    const res = await autolink({ text: OPENING, exclude: "http://example.com/blog/internal-linking-guide" });
    const offered = [...chats[0].messages[1].content.matchAll(/^\d+\. (\S+) — /gm)].map((m) => m[1]);
    assert.ok(!offered.includes(ARTICLE_URL), `the article itself is not offered: ${offered.join(", ")}`);
    assert.ok(offered.includes(`${B}/crawlability/`) && offered.includes(`${B}/topical-authority/`), offered.join(", "));
    assert.deepEqual(
      res.links.map((l: { anchor: string; url: string }) => [l.anchor, l.url]).sort(),
      [
        ["crawlability", `${B}/crawlability/`],
        ["topical authority", `${B}/topical-authority/`],
      ],
    );
    assert.equal(res.reason, undefined);
  });

  it("pasted text (no address): its own page is recognised by its words and left out too", async () => {
    await autolink({ text: OPENING });
    const offered = [...chats[0].messages[1].content.matchAll(/^\d+\. (\S+) — /gm)].map((m) => m[1]);
    assert.ok(offered.length >= 2 && !offered.includes(ARTICLE_URL), offered.join(", "));
  });

  it("says why when nothing comes back, and spends nothing it does not have to", async () => {
    assert.deepEqual(await autolink({ text: "Too short to link." }), { links: [], reason: "too_short" });
    assert.deepEqual(await autolink({ property: EMPTY, text: OPENING }), { links: [], reason: "no_kb_pages", search: "hybrid" });

    delete process.env.AI_MODEL; // a key but no model picked: complete() answers null
    assert.deepEqual(await autolink({ text: OPENING }), { links: [], reason: "no_ai", search: "hybrid" });
    useKey();
    assert.equal(chats.length, 0, "no model was called on any of those");

    reply = () => ({ status: 429 });
    const failed = await autolink({ text: OPENING });
    assert.equal(failed.reason, "ai_failed");
    assert.equal(failed.detail, "the AI provider is out of credits or rate-limited (429)");

    reply = () => ({ content: "" }); // what a reasoning model out of tokens sends
    assert.equal((await autolink({ text: OPENING })).reason, "ai_failed");

    reply = () => ({ content: JSON.stringify({ links: [{ anchor: "words that are not there", url: `${B}/crawlability/` }] }) });
    const none = await autolink({ text: OPENING });
    assert.equal(none.reason, "no_match");
    assert.equal(none.proposed, 1, "the dropped pick is counted, so the page can say so");
  });

  it("the knowledge base has only the article itself: no_candidates, no model call", async () => {
    const res = await autolink({ property: SOLO, text: OPENING });
    assert.equal(res.reason, "no_candidates");
    assert.equal(chats.length, 0);
  });

  it("a reasoning model gets room to think (it answered nothing inside 400 tokens)", async () => {
    useKey("gpt-5-mini");
    await autolink({ text: OPENING });
    assert.equal(chats[0].max_completion_tokens, 4000);
    useKey("gpt-4o-mini");
    await autolink({ text: OPENING });
    assert.equal(chats[1].max_completion_tokens, 400);
  });

  it("refuses a write another site could have sent (it spends the user's AI)", async () => {
    const res = await autolinkRoute.POST(post("/api/internal-links/autolink", JSON.stringify({ property: SITE, text: OPENING }), { "content-type": "text/plain", origin: "https://evil.example", "sec-fetch-site": "cross-site" }));
    assert.equal(res.status, 403);
    assert.equal(chats.length, 0);
  });
});

/* ───────────────────────────── The search leaves out the page itself ───────────────────────────── */

describe("a long article, pasted text, the one-link rule, Stop", () => {
  const offeredUrls = (i = 0) => [...chats[i].messages[1].content.matchAll(/^\d+\. (\S+) — /gm)].map((m) => m[1]);

  it("a 73-chunk article cannot fill the pool: it is kept out of the search itself", async () => {
    const db = (await pg())!;
    const n = Number((await db.query<{ n: number }>("SELECT count(*)::int AS n FROM kb_chunks WHERE url=$1", [HUB_URL])).rows[0].n);
    assert.ok(n >= 70, `the hub is ${n} chunks`);
    // Without the exclusion inside the search, the hub IS the whole pool (most paragraphs then get "no other page").
    const { searchKnowledgeBase } = await import("@/lib/kb/retrieve");
    const pool = await searchKnowledgeBase(HUB, HUB_PARA(5), { k: 32 });
    assert.ok(pool.length === 32 && pool.every((h) => h.url === HUB_URL), `pool: ${[...new Set(pool.map((h) => h.url))].join(", ")}`);
    const res = await autolink({ property: HUB, text: HUB_PARA(5), exclude: "http://hub.example/blog/the-big-hub" });
    assert.notEqual(res.reason, "no_candidates", JSON.stringify(res));
    assert.deepEqual(offeredUrls().sort(), ["https://www.hub.example/blog/crawlability/", "https://www.hub.example/blog/topical-authority/"]);
    assert.equal(res.links.length, 2);
  });

  it("pasted (no address, a few words added): its page is recognised, then searched past", async () => {
    const res = await autolink({ property: HUB, text: `As we said before, ${HUB_PARA(9)}` });
    assert.notEqual(res.reason, "no_candidates", JSON.stringify(res));
    assert.ok(!offeredUrls().includes(HUB_URL));
    assert.ok(offeredUrls().includes("https://www.hub.example/blog/crawlability/"));
  });

  it("a page the article already links to is never offered, for any paragraph (one link per page per article)", async () => {
    await autolink({ text: OPENING, articleLinks: [`${B}/crawlability/`] });
    assert.ok(!offeredUrls().includes(`${B}/crawlability/`) && offeredUrls().includes(`${B}/topical-authority/`), offeredUrls().join(", "));
  });

  it("the article's title leaves its page out even when nothing else gives it away", async () => {
    await autolink({ text: "A totally rewritten opening about internal linking, crawlability and topical authority for every site.", title: "The ultimate guide to internal linking" });
    assert.ok(!offeredUrls().includes(ARTICLE_URL));
  });

  it("pasted text is embedded once, even when its page is searched past a second time", async () => {
    await autolink({ property: HUB, text: `As we said before, ${HUB_PARA(9)}` });
    assert.equal(embeddingCalls, 1);
  });

  it("a paragraph no page is about spends no model call (only a common word in common)", async () => {
    const res = await autolink({ text: "Our office dog sleeps under the desk most afternoons while the team works on pages." });
    assert.equal(res.reason, "no_candidates");
    assert.equal(chats.length, 0);
  });

  it("a refused key is said as refused (status only), and the rest of the scan does not ask it again", async () => {
    embeddingsStatus = 401;
    const first = await autolink({ text: OPENING });
    assert.equal(first.keyRefused, true);
    assert.equal(first.keyRefusal, "the embeddings API answered HTTP 401 (the key was refused)");
    assert.equal(first.search, "keyword");
    const calls = embeddingCalls;
    const next = await autolink({ text: OPENING, keywordOnly: true });
    assert.equal(embeddingCalls, calls, "no embeddings request for the next paragraph");
    assert.equal(next.search, "keyword");
    assert.equal(next.links.length, 2);
  });

  it("Stop: an aborted request ends the model call at once", async () => {
    hang = true;
    const ctl = new AbortController();
    const req = new NextRequest(`${ORIGIN}/api/internal-links/autolink`, {
      method: "POST",
      signal: ctl.signal,
      headers: { host: "127.0.0.1:7171", "content-type": "application/json", origin: ORIGIN, "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ property: SITE, text: OPENING }),
    });
    const pending = autolinkRoute.POST(req);
    for (let i = 0; i < 100 && !hangSignal; i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(hangSignal, "the model call carries a signal");
    const t0 = Date.now();
    ctl.abort();
    const json = await (await pending).json();
    assert.ok(Date.now() - t0 < 1000, `ended in ${Date.now() - t0} ms`);
    assert.equal(json.reason, "ai_failed");
    assert.equal(json.detail, "stopped");
  });
});

/* ───────────────────────────── keyword only ───────────────────────────── */

describe("keyword only: a ChatGPT / Claude plan user, no embeddings key", () => {
  it("Auto-Link finds other pages by their words and links them, on an index that has no vectors at all", async () => {
    usePlanWithoutKeys();
    const res = await autolink({ property: WORDS, text: OPENING, exclude: `${W}/internal-linking-guide/` });
    assert.equal(res.search, "keyword");
    assert.equal(embeddingCalls, 0, "no embeddings call is even tried");
    assert.deepEqual(
      res.links.map((l: { anchor: string; url: string }) => [l.anchor, l.url]).sort(),
      [
        ["crawlability", `${W}/crawlability/`],
        ["topical authority", `${W}/topical-authority/`],
      ],
    );
    const offered = [...chats[0].messages[1].content.matchAll(/^\d+\. (\S+) — /gm)].map((m) => m[1]);
    assert.ok(!offered.includes(`${W}/internal-linking-guide/`), "the article is still never offered");
  });

  it("a key that is set but refused falls back to keywords instead of failing", async () => {
    embeddingsStatus = 401;
    const res = await autolink({ text: OPENING });
    assert.equal(res.search, "keyword");
    assert.equal(res.links.length, 2);
  });

  it("Link to a page works keyword-only too", async () => {
    usePlanWithoutKeys();
    const res = await inlinksRoute.POST(post("/api/internal-links/inlinks", { property: WORDS, target: `${W}/crawl-budget/`, title: "Crawl budget" }));
    const json = await res.json();
    assert.equal(json.search, "keyword");
    assert.equal(json.reason, undefined);
    assert.ok(json.sources.some((s: { url: string; text: string }) => s.url === `${W}/site-structure/` && /crawl budget/.test(s.text)), JSON.stringify(json.sources));
  });
});

/* ───────────────────────────── a paragraph with a link ───────────────────────────── */

describe("POST /api/internal-links/autolink: a paragraph that already has a link", () => {
  const LINKED = "Start with our crawlability checklist, then work on topical authority across every cluster of the site.";
  // "our crawlability checklist" is a link to the crawlability page.
  const links = [{ start: 11, end: 37, url: `${B}/crawlability/` }];

  it("offers no page the paragraph or the article links to, asks for the higher bar, keeps the reason", async () => {
    reply = (body) => {
      const user = body.messages[1].content;
      assert.match(user, /Already linked in this paragraph .*\n- “our crawlability checklist” → https:\/\/www\.example\.com\/blog\/crawlability\//);
      return { content: JSON.stringify({ links: [{ anchor: "topical authority", url: `${B}/topical-authority/`, reason: "Explains topical authority in depth." }] }) };
    };
    const res = await autolink({ text: LINKED, links, articleLinks: [`${B}/site-structure/`, `${B}/crawlability/`] });
    const offered = [...chats[0].messages[1].content.matchAll(/^\d+\. (\S+) — /gm)].map((m) => m[1]);
    assert.ok(!offered.includes(`${B}/crawlability/`) && !offered.includes(`${B}/site-structure/`), offered.join(", "));
    assert.deepEqual(res.links, [
      { anchor: "topical authority", url: `${B}/topical-authority/`, title: "Topical authority: why it matters", start: 52, reason: "Explains topical authority in depth." },
    ]);
  });

  it("drops a pick without a reason, on or next to the link, or a second one", async () => {
    reply = () => ({
      content: JSON.stringify({
        links: [
          { anchor: "topical authority", url: `${B}/topical-authority/` },
          { anchor: "crawlability checklist", url: `${B}/topical-authority/`, reason: "on the link" },
          { anchor: "Start with", url: `${B}/topical-authority/`, reason: "right before the link" },
        ],
      }),
    });
    const none = await autolink({ text: LINKED, links, articleLinks: [`${B}/crawlability/`] });
    assert.deepEqual(none.links, []);
    assert.equal(none.reason, "no_match");
    assert.equal(none.proposed, 3);

    reply = () => ({
      content: JSON.stringify({
        links: [
          { anchor: "topical authority", url: `${B}/topical-authority/`, reason: "The pillar page on it." },
          { anchor: "every cluster of the site", url: `${B}/site-structure/`, reason: "How clusters are built." },
        ],
      }),
    });
    assert.equal((await autolink({ text: LINKED, links, articleLinks: [`${B}/crawlability/`] })).links.length, 1);
  });

  it("malformed link spans are ignored, never trusted", async () => {
    reply = () => ({ content: JSON.stringify({ links: [{ anchor: "topical authority", url: `${B}/topical-authority/` }] }) });
    const res = await autolink({ text: LINKED, links: [{ start: -1, end: 5, url: "x" }, { start: 50, end: 9999, url: "y" }, "junk"] });
    assert.equal(res.links.length, 1, "with no valid span it is a bare paragraph: no reason needed");
  });
});

/* ───────────────────────────── GET /autolink ───────────────────────────── */

describe("GET /api/internal-links/autolink (free: no model, no embeddings)", () => {
  it("ready, and names the AI the run spends on", async () => {
    const r = await readiness(SITE);
    assert.equal(r.ready, true);
    assert.equal(r.property, SITE);
    assert.equal(r.kbPages, PAGES.length);
    assert.deepEqual(r.ai, { ready: true, label: "OpenAI · gpt-4o-mini", reasoning: false });
    assert.equal(embeddingCalls + chats.length, 0);
  });

  it("the first thing to fix: the knowledge base, then an AI model — no embeddings key only says keyword search", async () => {
    assert.equal((await readiness(EMPTY)).reason, "no_kb_pages");
    usePlanWithoutKeys();
    const r = await readiness(SITE);
    assert.equal(r.ready, true, "no embeddings key does not block");
    assert.equal(r.search, "keyword");
    assert.equal(r.ai.label, "Claude plan");
    useKey();
    assert.equal((await readiness(SITE)).search, "hybrid");
    delete process.env.AI_MODEL;
    assert.equal((await readiness(SITE)).reason, "no_ai");
  });
});

/* ───────────────────────────── POST /inlinks ───────────────────────────── */

describe("POST /api/internal-links/inlinks (Link to a page)", () => {
  const TARGET = `${B}/crawl-budget/`;

  it("finding is free: paragraphs of OTHER pages about the target, no model call", async () => {
    const res = await inlinks({ target: TARGET, title: "Crawl budget: what it is" });
    assert.equal(chats.length, 0);
    assert.equal(res.reason, undefined);
    assert.deepEqual(res.target, { url: TARGET, title: "Crawl budget: what it is" });
    assert.ok(res.sources.length >= 2, JSON.stringify(res.sources));
    assert.ok(res.sources.every((s: { url: string }) => s.url !== TARGET));
    assert.ok(res.sources.some((s: { text: string }) => /crawl budget/i.test(s.text)));
    assert.deepEqual(res.suggestions, []);
    assert.equal(res.ai.label, "OpenAI · gpt-4o-mini");
  });

  it("run: ONE model call, only picks that hold come back", async () => {
    reply = (body) => {
      const user = body.messages[1].content;
      const links = [...user.matchAll(/^\[(\d+)\][^\n]*\n"""([\s\S]*?)"""/gm)]
        .filter((m) => /crawl budget/i.test(m[2]))
        .map((m) => ({ paragraph: Number(m[1]), anchor: m[2].match(/crawl budget/i)![0] }));
      return { content: JSON.stringify({ links: [...links, { paragraph: 1, anchor: "not in the text" }, { paragraph: 99, anchor: "crawl budget" }] }) };
    };
    const res = await inlinks({ target: TARGET, title: "Crawl budget", run: true });
    assert.equal(chats.length, 1);
    assert.match(chats[0].messages[1].content, /^TARGET PAGE \(the page that needs links\)\nURL: https:\/\/www\.example\.com\/blog\/crawl-budget\//);
    assert.ok(res.suggestions.length >= 2, JSON.stringify(res));
    for (const s of res.suggestions) {
      assert.equal(s.anchor.toLowerCase(), "crawl budget");
      assert.equal(s.paragraph.slice(s.start, s.start + s.anchor.length), s.anchor);
      assert.notEqual(s.sourceUrl, TARGET);
    }
    assert.equal(new Set(res.suggestions.map((s: { sourceUrl: string }) => s.sourceUrl)).size, res.suggestions.length, "one per page");
  });

  it("a page on another site, no AI model, an empty knowledge base: said, nothing spent", async () => {
    assert.equal((await inlinks({ target: "https://evil.example/page" })).reason, "bad_target");
    delete process.env.AI_MODEL;
    const noAi = await inlinks({ target: TARGET, run: true });
    assert.equal(noAi.reason, "no_ai");
    assert.ok(noAi.sources.length > 0, "the paragraphs it would read are still shown");
    useKey();
    const empty = await inlinksRoute.POST(post("/api/internal-links/inlinks", { property: EMPTY, target: "https://empty.example/orphan/" }));
    assert.equal((await empty.json()).reason, "no_kb_pages");
    assert.equal(chats.length, 0);
  });

  it("with no knowledge base, the crawl's own suggestions are still paragraphs to link from", async () => {
    const res = await inlinksRoute.POST(
      post("/api/internal-links/inlinks", {
        property: EMPTY,
        target: "https://empty.example/orphan/",
        title: "Orphan guide",
        hints: [
          { sourceUrl: "https://www.empty.example/a/", sourceTitle: "A", context: "This sentence mentions the orphan guide and is long enough to link." },
          { sourceUrl: "https://elsewhere.example/b/", context: "Another site's sentence that mentions the orphan guide at length." },
        ],
      }),
    );
    const json = await res.json();
    assert.equal(json.reason, undefined);
    assert.deepEqual(
      json.sources.map((s: { url: string }) => s.url),
      ["https://www.empty.example/a/"],
    );
  });
});

/* ───────────────────────────── POST /article ───────────────────────────── */

describe("POST /api/internal-links/article", () => {
  let sidecar: Server;
  let site: Server;
  let sidecarAnswer: Record<string, unknown> = {};
  const asked: string[] = [];
  let sitePort = 0;

  before(async () => {
    sidecar = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        asked.push(body);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(sidecarAnswer));
      });
    });
    site = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<html><head><title>Direct</title></head><body><main><h1>Direct read</h1><p>${"Read directly from the page itself. ".repeat(12)}<a href="/x">a link</a></p></main></body></html>`);
    });
    await new Promise<void>((r) => sidecar.listen(0, "127.0.0.1", r));
    await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
    sitePort = (site.address() as AddressInfo).port;
    process.env.CRAWL_SERVICE_URL = `http://127.0.0.1:${(sidecar.address() as AddressInfo).port}`;
    // "blog.test" is public as far as these requests know: it resolves to the local site above.
    setPublicUrlTestHooks({ resolve: async () => [{ address: "127.0.0.1", family: 4 }], allow: (ip) => ip === "127.0.0.1" });
  });
  after(() => {
    delete process.env.CRAWL_SERVICE_URL;
    sidecar.close();
    site.close();
  });

  const importArticle = async () => (await articleRoute.POST(post("/api/internal-links/article", { url: `http://blog.test:${sitePort}/post/` }))).json();

  it("uses crawl4ai's main-content Markdown (it used to ask for an `html` the sidecar never sends, then read the page again)", async () => {
    sidecarAnswer = { ok: true, url: `http://blog.test:${sitePort}/post/`, title: "Rendered", markdown: "# Rendered\n\nThe article as the browser saw it, [with a link](https://example.com/)." };
    const json = await importArticle();
    assert.equal(json.title, "Rendered");
    assert.match(json.markdown, /as the browser saw it, \[with a link\]/);
    assert.equal(json.url, `http://blog.test:${sitePort}/post/`);
    assert.deepEqual(JSON.parse(asked.at(-1)!), { url: `http://blog.test:${sitePort}/post/` });
  });

  it("share buttons are dropped from the article", () => {
    const md = [
      "A real paragraph that links to [our guide](https://example.com/guide) in passing.",
      "",
      "Share this post",
      "[Share on X](https://twitter.com/share?url=https%3A%2F%2Fa.example%2F) [Share on LinkedIn](https://www.linkedin.com/shareArticle?url=x)",
      "- [Share on WhatsApp](https://wa.me/?text=x)",
      "[Email](mailto:?subject=x)",
      "Share:",
      "Copy to clipboard ",
      "**",
      "***",
      "Read the [Facebook guide](https://facebook.com/business/guide) too.",
    ].join("\n");
    assert.equal(
      dropShareLinks(md),
      "A real paragraph that links to [our guide](https://example.com/guide) in passing.\n\n***\nRead the [Facebook guide](https://facebook.com/business/guide) too.",
    );
  });

  it("reads the page directly when the sidecar has nothing; never when it refused the address", async () => {
    sidecarAnswer = { ok: false, markdown: "", error: "net::ERR_TIMED_OUT" };
    const direct = await importArticle();
    assert.equal(direct.title, "Direct");
    assert.match(direct.markdown, /# Direct read/);
    assert.match(direct.markdown, /\[a link\]\(http:\/\/blog\.test:\d+\/x\)/);

    sidecarAnswer = { ok: false, markdown: "", error: "refused: not a public address" };
    const refused = await articleRoute.POST(post("/api/internal-links/article", { url: `http://blog.test:${sitePort}/post/` }));
    assert.equal(refused.status, 400);
    assert.deepEqual(await refused.json(), { error: "not_public" });
  });
});
