// Chat memory (lib/ai/memory.ts) without an embeddings key, on a REAL PGlite in a scratch
// data folder. A user on a ChatGPT or Claude plan has no OpenAI/OpenRouter key: memory used to
// spend an extraction call per turn, then store nothing (chat_memories.embedding was NOT NULL and
// there was no fts column), and recall answered nothing. Now:
//   - the migration makes the column nullable and adds `fts` + its index on a database created
//     with the old schema, and running it again changes nothing;
//   - memories are stored without vectors and recalled by their words; with a key, by both;
//   - the extraction call is not made when its result could not be stored.
// The AI plan is the scripted fake (lib/ai/agent/fakePlan) and embeddings a stubbed OpenAI
// endpoint; nothing real is reached.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-memory-keyword-"));
process.env.SEOFY_DATA_DIR = scratch;
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "no-config.env.local");
// The user's AI is their Claude plan (the fake below): no API key anywhere.
process.env.AI_PROVIDER = "claude";

const { pg, openDatabaseAt } = await import("../../db/pg");
const { rememberExchange, recallMemories, listMemories } = await import("../memory");
const { setPlanTestOverrides } = await import("../plans");
const { createScriptedPlan } = await import("../agent/fakePlan");

/* ───────────────────────────── stubs ───────────────────────────── */

let extracted = JSON.stringify([
  { kind: "entity", content: "The user's main competitor is acmewidgets.example.", importance: 0.9 },
  { kind: "preference", content: "The user wants reports in British English.", importance: 0.7 },
]);
const plan = createScriptedPlan("claude", () => ({ rounds: [{ raw: extracted }] }));

let embedCalls = 0;
const realFetch = globalThis.fetch;
function vector(text: string): number[] {
  const v = new Array<number>(1536).fill(0);
  for (const w of text.toLowerCase().match(/[a-z]{3,}/g) ?? []) v[createHash("sha1").update(w).digest().readUInt16BE(0) % 1536] += 1;
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / n);
}

before(() => {
  setPlanTestOverrides({ providers: { claude: plan } });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (u === "https://api.openai.com/v1/embeddings") {
      const texts = (JSON.parse(String(init?.body)) as { input: string[] }).input;
      embedCalls++;
      return Response.json({ data: texts.map((t, index) => ({ index, embedding: vector(t) })) });
    }
    throw new Error(`unexpected fetch in a test: ${u}`);
  }) as typeof fetch;
});

after(async () => {
  globalThis.fetch = realFetch;
  setPlanTestOverrides(null);
  const db = (await pg().catch(() => null)) as { end(): Promise<void> } | null;
  await db?.end().catch(() => undefined);
  rmSync(scratch, { recursive: true, force: true });
});

beforeEach(() => {
  delete process.env.OPENAI_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  embedCalls = 0;
});

const exchange = { userText: "Compare me with acmewidgets.example, in British English please.", assistantText: "Here is the comparison…", property: "sc-domain:kwsite.test" };

/* ───────────────────────────── the migration ───────────────────────────── */

describe("the migration on a database created with the old chat_memories schema", () => {
  it("makes embedding nullable, adds fts and its index, keeps rows; a second run is a no-op", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ranknest-memory-migrate-"));
    try {
      // Rebuild the oldest shape: NOT NULL, no fts column, no fts index, one remembered fact.
      let db = await openDatabaseAt(dir);
      await db.handle.query("DROP INDEX IF EXISTS idx_mem_fts");
      await db.handle.query("ALTER TABLE chat_memories DROP COLUMN fts");
      await db.handle.query("ALTER TABLE chat_memories ALTER COLUMN embedding SET NOT NULL");
      await db.handle.query("INSERT INTO chat_memories (content, embedding) VALUES ('Old fact about sitemaps', $1::vector)", [
        `[${vector("old fact about sitemaps").join(",")}]`,
      ]);
      const shape = async () => {
        const col = await db.handle.query<{ is_nullable: string }>(
          "SELECT is_nullable FROM information_schema.columns WHERE table_name='chat_memories' AND column_name='embedding'",
        );
        const fts = await db.handle.query("SELECT 1 FROM information_schema.columns WHERE table_name='chat_memories' AND column_name='fts'");
        const idx = await db.handle.query<{ indexname: string }>("SELECT indexname FROM pg_indexes WHERE tablename='chat_memories' ORDER BY indexname");
        return { nullable: col.rows[0].is_nullable, fts: fts.rows.length === 1, indexes: idx.rows.map((r) => r.indexname) };
      };
      assert.deepEqual(await shape(), { nullable: "NO", fts: false, indexes: ["chat_memories_pkey", "idx_mem_embedding_hnsw", "idx_mem_scope"] });
      await db.close();

      db = await openDatabaseAt(dir);
      const once = await shape();
      await db.close();
      db = await openDatabaseAt(dir);
      const twice = await shape();
      assert.deepEqual(once, { nullable: "YES", fts: true, indexes: ["chat_memories_pkey", "idx_mem_embedding_hnsw", "idx_mem_fts", "idx_mem_scope"] });
      assert.deepEqual(twice, once, "running the migration again changes nothing");
      // The old row is kept and is now found by its words; a row without a vector fits beside it.
      await db.handle.query("INSERT INTO chat_memories (content, embedding) VALUES ('New fact about anchor text', NULL)");
      const found = await db.handle.query<{ content: string }>(
        "SELECT content FROM chat_memories WHERE fts @@ plainto_tsquery('english', 'sitemap') OR fts @@ plainto_tsquery('english', 'anchor') ORDER BY content",
      );
      assert.deepEqual(found.rows.map((r) => r.content), ["New fact about anchor text", "Old fact about sitemaps"]);
      await db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/* ───────────────────────────── store + recall ───────────────────────────── */

describe("keyword-only memory (no embeddings key)", () => {
  it("stores what the extraction found, without vectors, and spends nothing on embeddings", async () => {
    const before = plan.calls.length;
    const stored = await rememberExchange(exchange);
    assert.equal(plan.calls.length - before, 1, "one extraction call");
    assert.equal(stored.length, 2);
    assert.equal(embedCalls, 0);
    const db = (await pg())!;
    const bare = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM chat_memories WHERE embedding IS NULL");
    assert.equal(bare.rows[0].n, 2);
  });

  it("recalls by keywords: a sentence-long question finds the fact with its words, best first", async () => {
    const hits = await recallMemories({ query: "Who did I say my main competitor was?", property: exchange.property });
    assert.equal(hits[0]?.content, "The user's main competitor is acmewidgets.example.");
    assert.equal(hits[0]?.similarity, undefined, "matched by words, not by meaning");
    assert.deepEqual(await recallMemories({ query: "the and of", property: exchange.property }), [], "stopwords alone match nothing");
    // Scoped: another property's chat does not see it.
    assert.deepEqual(await recallMemories({ query: "competitor", property: "sc-domain:other.test" }), []);
  });

  it("does not store the same fact twice", async () => {
    const stored = await rememberExchange(exchange);
    assert.equal(stored.length, 0);
    assert.equal((await listMemories()).length, 2);
  });

  it("makes no extraction call when the result could not be stored (old NOT NULL schema, no key)", async () => {
    const db = (await pg())!;
    // A database whose migration step failed: the column is still NOT NULL (no NULL rows may exist for SET NOT NULL).
    await db.query("DELETE FROM chat_memories");
    await db.query("ALTER TABLE chat_memories ALTER COLUMN embedding SET NOT NULL");
    try {
      const before = plan.calls.length;
      assert.deepEqual(await rememberExchange(exchange), []);
      assert.equal(plan.calls.length - before, 0, "no model call for memories that could not be kept");
    } finally {
      await db.query("ALTER TABLE chat_memories ALTER COLUMN embedding DROP NOT NULL");
    }
  });
});

describe("with an embeddings key", () => {
  it("stores vectors, and recall fuses meaning with keywords (a keyword-only memory is still found)", async () => {
    const db = (await pg())!;
    await db.query("DELETE FROM chat_memories");
    // One memory from before the key (no vector) …
    await rememberExchange(exchange);
    process.env.OPENAI_API_KEY = "test-openai-key";
    extracted = JSON.stringify([{ kind: "goal", content: "The user is working toward ranking for crawl budget guides.", importance: 0.8 }]);
    const stored = await rememberExchange(exchange);
    assert.equal(stored.length, 1);
    assert.ok(embedCalls >= 1);
    const withVector = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM chat_memories WHERE embedding IS NOT NULL");
    assert.equal(withVector.rows[0].n, 1);

    const goal = await recallMemories({ query: "crawl budget guides", property: exchange.property });
    assert.equal(goal[0]?.content, "The user is working toward ranking for crawl budget guides.");
    assert.ok((goal[0]?.similarity ?? 0) > 0.3, "found by meaning too");
    const old = await recallMemories({ query: "competitor acmewidgets", property: exchange.property });
    assert.ok(old.some((m) => m.content.includes("acmewidgets.example")), "the keyword-only memory is still recalled in hybrid mode");
  });
});
