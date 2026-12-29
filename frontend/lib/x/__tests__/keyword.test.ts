// X Master's indexers without an embeddings key, on a real PGlite in a scratch data folder.
// A user on a ChatGPT or Claude plan has no OpenAI/OpenRouter key: posts were dropped ("No
// embedding key configured"), uploaded assets marked failed, pasted samples saved but never
// indexed, conversations refused, published posts not indexed. Now every one of them is indexed
// for keyword search (no vector) and says "Keyword search only — …", the generator's retrieval
// finds it by its words, and a refused key does the same and says the key was refused.
// Embeddings are a stubbed OpenAI endpoint; nothing real is reached.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-x-keyword-"));
process.env.SEOFY_DATA_DIR = scratch;
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "no-config.env.local");

const { pg } = await import("../../db/pg");
const { indexPosts } = await import("../ingest");
const { indexAssetText, upsertAsset } = await import("../assets");
const { saveChat, saveDraft } = await import("../profiles");
const { searchKnowledgeBase } = await import("../../kb/retrieve");
const { KEYWORD_ONLY, KEY_REFUSED } = await import("../../kb/copy");
const samplesRoute = await import("../../../app/api/x/samples/route");
const chatsRoute = await import("../../../app/api/x/chats/route");
const publishRoute = await import("../../../app/api/x/publish/route");
import type { XPost } from "../shapes";

let embedCalls = 0;
let embeddingsStatus = 200;

before(() => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (u === "https://api.openai.com/v1/embeddings") {
      embedCalls++;
      if (embeddingsStatus !== 200) return new Response('{"error":"Incorrect API key"}', { status: embeddingsStatus });
      const texts = (JSON.parse(String(init?.body)) as { input: string[] }).input;
      return Response.json({ data: texts.map((_, index) => ({ index, embedding: new Array(1536).fill(0).map((__, i) => (i === index ? 1 : 0)) })) });
    }
    throw new Error(`unexpected fetch in a test: ${u}`);
  }) as typeof fetch;
});

after(async () => {
  const db = (await pg().catch(() => null)) as { end(): Promise<void> } | null;
  await db?.end().catch(() => undefined);
  rmSync(scratch, { recursive: true, force: true });
});

beforeEach(() => {
  delete process.env.OPENAI_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  embedCalls = 0;
  embeddingsStatus = 200;
});

const PROPERTY = "x:@keywordtester";
const json = (body: unknown, method = "POST") =>
  new Request("http://localhost/api/x", { method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const bare = async (url: string) =>
  (await (await pg())!.query<{ n: number; bare: number }>(
    "SELECT count(*)::int AS n, count(*) FILTER (WHERE embedding IS NULL)::int AS bare FROM kb_chunks WHERE property = $1 AND url = $2",
    [PROPERTY, url],
  )).rows[0];
const top = async (query: string) => (await searchKnowledgeBase(PROPERTY, query, { k: 3 }))[0]?.url;

const post = (id: string, text: string, extra: Partial<XPost> = {}): XPost => ({
  id, handle: "keywordtester", authorFollowers: 1200, tier: null, conversationId: null, inReplyToId: null, isReply: false, isRetweet: false,
  text, lang: "en", sourceApp: null, url: `https://x.com/keywordtester/status/${id}`, createdAt: "2026-10-01T10:00:00.000Z", hourUtc: 10,
  likeCount: 12, retweetCount: 2, replyCount: 1, quoteCount: 0, viewCount: 900, bookmarkCount: 3, mediaKind: "text", media: [], extLinks: [],
  ...extra,
});

describe("X Master indexes keyword-only without an embeddings key", () => {
  it("posts: indexed (retweets still excluded), no vectors, found by their words, no call", async () => {
    const r = await indexPosts(PROPERTY, [
      post("101", "Internal links are the cheapest ranking lever most SaaS blogs ignore."),
      post("102", "Someone else's thread about pricing pages.", { isRetweet: true }),
    ]);
    assert.deepEqual({ indexed: r.indexed, skipped: r.skipped, search: r.search, reason: r.reason }, { indexed: 1, skipped: 1, search: "keyword", reason: undefined });
    assert.deepEqual(await bare("x:tweet/101"), { n: 1, bare: 1 });
    assert.equal(await top("cheapest ranking lever"), "x:tweet/101");
    assert.equal(embedCalls, 0);
  });

  it("assets: a pasted source is ready (not failed), says keyword-only, and is found", async () => {
    const asset = await upsertAsset({ property: PROPERTY, kind: "text", label: "Voice notes", sha256: "a".repeat(64), bytes: 120 });
    assert.ok(asset);
    const res = await indexAssetText({
      property: PROPERTY, assetId: asset!.id, kind: "text", title: "Voice notes",
      markdown: "We write short, blunt posts about technical SEO audits and never use hashtags.", sourceRef: "a".repeat(64), derivation: { method: "paste" },
    });
    assert.deepEqual({ ok: res.ok, search: res.search, note: res.note }, { ok: true, search: "keyword", note: KEYWORD_ONLY });
    const [row] = (await (await pg())!.query<{ status: string; error: string | null }>("SELECT status, error FROM x_assets WHERE id = $1", [asset!.id])).rows;
    assert.deepEqual(row, { status: "ready", error: null });
    assert.equal(await top("technical SEO audits hashtags"), `asset:${"a".repeat(64)}`);
  });

  it("samples (onboarding): indexed and found; the note says keyword-only", async () => {
    const res = await samplesRoute.POST(json({ property: PROPERTY, texts: ["Stop chasing backlinks before your crawl budget is fixed."] }));
    const body = (await res.json()) as { indexed: number; note: string | null; search: string; samples: { id: string }[] };
    assert.deepEqual({ indexed: body.indexed, note: body.note, search: body.search }, { indexed: 1, note: KEYWORD_ONLY, search: "keyword" });
    assert.equal(await top("chasing backlinks crawl budget"), `x:sample/${body.samples[0].id}`);
    assert.equal(embedCalls, 0);
  });

  it("conversations: 'Index this chat' works without a key (it answered 400 before)", async () => {
    const chat = await saveChat({ property: PROPERTY, messages: [{ role: "user", content: "Draft a thread on schema markup for recipe sites." }, { role: "assistant", content: "Here…" }] as never });
    const res = await chatsRoute.PATCH(json({ property: PROPERTY, id: chat!.id }, "PATCH"));
    assert.equal(res.status, 200);
    const body = (await res.json()) as { indexed: number; note: string | null };
    assert.deepEqual(body, { ...body, indexed: 1, note: KEYWORD_ONLY });
    assert.equal(await top("schema markup recipe"), `x:chat/${chat!.id}`);
  });

  it("published posts: indexed for keyword search, and the publish note says so", async () => {
    const draft = await saveDraft({ property: PROPERTY, status: "draft", tweets: [{ text: "Orphan pages never rank. Link them from your hubs." }] as never });
    const res = await publishRoute.POST(json({ property: PROPERTY, ids: [draft!.id] }));
    const body = (await res.json()) as { published: number; indexed: number; note: string | null };
    assert.deepEqual(body, { ...body, published: 1, indexed: 1, note: KEYWORD_ONLY });
    assert.deepEqual(await bare(`x:published/${draft!.id}`), { n: 1, bare: 1 });
    assert.equal(embedCalls, 0);
  });

  it("a refused key: still indexed for keyword search, and the note says the key was refused", async () => {
    process.env.OPENAI_API_KEY = "test-refused-key";
    embeddingsStatus = 401;
    const res = await samplesRoute.POST(json({ property: PROPERTY, texts: ["Hreflang mistakes cost international sites their traffic."] }));
    const body = (await res.json()) as { indexed: number; note: string | null };
    assert.deepEqual({ indexed: body.indexed, note: body.note }, { indexed: 1, note: KEY_REFUSED });
    const posts = await indexPosts(PROPERTY, [post("103", "Hreflang is a hint, not a directive.")]);
    assert.equal(posts.search, "keyword");
    // Status only (lib/ai/embeddings embedFailure): never the provider's text, which can echo the key.
    assert.equal(posts.embedError, "the embeddings API answered HTTP 401 (the key was refused)");
  });

  it("with a working key the same paths store vectors (nothing else changed)", async () => {
    process.env.OPENAI_API_KEY = "test-openai-key";
    const r = await indexPosts(PROPERTY, [post("104", "Core Web Vitals matter less than you think for B2B.")]);
    assert.equal(r.search, "hybrid");
    assert.deepEqual(await bare("x:tweet/104"), { n: 1, bare: 0 });
    // ≥ 1: the Brain's indexing of the earlier steps' records (a user's own actions) may also run now.
    assert.ok(embedCalls >= 1);
  });
});
