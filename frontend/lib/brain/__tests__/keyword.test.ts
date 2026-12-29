// The Brain without an embeddings key, and the unattended paths that must never spend, on a
// REAL PGlite in a scratch data folder.
//
// A user on a ChatGPT or Claude plan has no OpenAI/OpenRouter key. The Brain's indexing returned
// early without one, so run summaries never reached the brain:<scope> KB namespace and chat's
// retrieval over it found nothing. Now:
//   - a run summary is indexed there without vectors (no `similar` edges), and chat context finds
//     it through the KB arm by keywords;
//   - nodes recorded without an index are indexed by a free catch-up (indexMissing);
//   - with a key, nothing unattended embeds: withoutSpend work, the start-up catch-up
//     (ensureExtractorCurrent), the "Grow them in" history backfill, a scheduled task (and a
//     background job it starts), the /api/cron knowledge-base refresh — the stub counts zero calls;
//   - vectors come only from the user's asked action (POST /api/brain/embed, and the KB page's
//     asked sync with `backfill`).
// Embeddings are a stubbed OpenAI endpoint; the cron's site is a local HTTP server.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-brain-keyword-"));
process.env.SEOFY_DATA_DIR = scratch;
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "no-config.env.local");

const { NextRequest } = await import("next/server");
const { pg } = await import("../../db/pg");
const { withoutSpend, spendHeld } = await import("../../ai/no-spend");
const { embedMany } = await import("../../ai/embeddings");
const { setPublicUrlTestHooks } = await import("../../http/publicUrl");
const ingest = await import("../ingest");
const { brainContextFor } = await import("../context");
const { brainKbNamespace, brainScopeOf } = await import("../scope");
const { nodeIdFor } = await import("../normalize");
const { getBrainStats } = await import("../graph");
const { ensureExtractorCurrent } = await import("../backfill");
const { searchKnowledgeBase } = await import("../../kb/retrieve");
const { syncKnowledgeBase } = await import("../../kb/sync");
const { getKbStats } = await import("../../kb/store");
const { PROPERTY_LIST_CACHE_KEY } = await import("../../gsc/store");
const { setToolServiceOverrides } = await import("../../ai/tools/services");
const { runScheduledTask } = await import("../../schedule/tasks");
const embedRoute = await import("../../../app/api/brain/embed/route");
const backfillRoute = await import("../../../app/api/brain/backfill/route");
const cronRoute = await import("../../../app/api/cron/route");
const { setPlanTestOverrides } = await import("../../ai/plans");
const { createScriptedPlan } = await import("../../ai/agent/fakePlan");
import type { BrainEvent } from "../types";
import type { ScheduleRecord } from "../../schedule/types";

/* ───────────────────────────── stubs ───────────────────────────── */

let embedCalls = 0;
let embeddingsStatus = 200;
const realFetch = globalThis.fetch;
function vector(text: string): number[] {
  const v = new Array<number>(1536).fill(0);
  for (const w of text.toLowerCase().match(/[a-z]{3,}/g) ?? []) v[createHash("sha1").update(w).digest().readUInt16BE(0) % 1536] += 1;
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / n);
}

const PAGES: Record<string, string> = {
  "/crawl-budget": "Crawl budget is how many URLs a search engine will crawl on your site in a given time. Prune thin pages and fix redirect chains to save it.",
  "/anchor-text": "Anchor text is the clickable text of a link. Descriptive anchor text tells readers and search engines what the linked page is about.",
};
let server: Server;
let port = 0;
const site = () => `http://cronsite.test:${port}/`;

before(async () => {
  server = createServer((req, res) => {
    if (req.url === "/sitemap.xml") {
      res.writeHead(200, { "content-type": "application/xml" });
      res.end(`<?xml version="1.0"?><urlset>${Object.keys(PAGES).map((p) => `<url><loc>http://cronsite.test:${port}${p}</loc></url>`).join("")}</urlset>`);
      return;
    }
    const body = PAGES[req.url ?? ""];
    res.writeHead(body ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
    const title = (req.url ?? "").slice(1).replace(/-/g, " ");
    res.end(body ? `<html><head><title>${title}</title></head><body><main><h1>${title}</h1><p>${body} ${body}</p><p>${body}</p></main></body></html>` : "<html><title>Not found</title></html>");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (u === "https://api.openai.com/v1/embeddings") {
      embedCalls++;
      if (embeddingsStatus !== 200) return new Response('{"error":"Incorrect API key"}', { status: embeddingsStatus });
      const texts = (JSON.parse(String(init?.body)) as { input: string[] }).input;
      return Response.json({ data: texts.map((t, index) => ({ index, embedding: vector(t) })) });
    }
    return realFetch(input, init);
  }) as typeof fetch;
});

after(async () => {
  globalThis.fetch = realFetch;
  server.close();
  setPublicUrlTestHooks(null);
  setToolServiceOverrides(null);
  const db = (await pg().catch(() => null)) as { end(): Promise<void> } | null;
  await db?.end().catch(() => undefined);
  rmSync(scratch, { recursive: true, force: true });
});

beforeEach(() => {
  delete process.env.OPENAI_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.CRAWL_SERVICE_URL;
  embedCalls = 0;
  embeddingsStatus = 200;
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Both Brain queues drained: the write half, then the indexing half it queued. */
async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await ingest.whenIngestIdle();
    while (ingest.embedBacklog() > 0) await sleep(10);
    await sleep(20);
  }
}

const PROPERTY = "sc-domain:brainsite.test";
const SCOPE = brainScopeOf(PROPERTY);
const NS = brainKbNamespace(SCOPE);

const note = (key: string, summary: string, extra: Partial<BrainEvent> = {}): BrainEvent =>
  ({
    sourceKey: `test:${key}`,
    kind: "note",
    scope: SCOPE,
    runKey: key,
    label: `Note ${key}`,
    summary,
    href: "/brain",
    entities: [],
    replace: true,
    ...extra,
  }) as BrainEvent;

const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await (await pg())!.query<T>(sql, params)).rows;
const chunksOf = (nodeId: string) =>
  q<{ content: string; has: boolean }>("SELECT content, embedding IS NOT NULL AS has FROM kb_chunks WHERE property = $1 AND url = $2", [NS, `brain://${nodeId}`]);

/* ───────────────────────────── no key ───────────────────────────── */

describe("the Brain without an embeddings key", () => {
  it("indexes a run summary into brain:<scope> without vectors; no similar edges; no embeddings call", async () => {
    const id = await ingest.recordBrainEvent(
      note("crawl", "Looked into crawl budget for brainsite: thin tag pages and redirect chains waste most of it."),
    );
    await settle();
    assert.equal(id, nodeIdFor("note", "crawl", SCOPE));
    const chunks = await chunksOf(id!);
    assert.ok(chunks.length >= 1, "the summary reached the Brain's KB namespace");
    assert.ok(chunks.every((c) => !c.has), "kept without vectors");
    const [node] = await q<{ has: boolean; k: string | null; h: string | null }>(
      "SELECT embedding IS NOT NULL AS has, meta->>'indexedHash' AS k, meta->>'embeddedHash' AS h FROM brain_nodes WHERE id = $1",
      [id],
    );
    assert.deepEqual({ has: node.has, indexed: !!node.k, embedded: !!node.h }, { has: false, indexed: true, embedded: false });
    assert.equal((await q("SELECT 1 FROM brain_edges WHERE kind = 'similar'")).length, 0);
    assert.equal(embedCalls, 0);
  });

  it("chat context finds it through the KB arm, by keywords", async () => {
    const hits = await searchKnowledgeBase(NS, "why is my crawl budget wasted on redirect chains?", { k: 5 });
    assert.equal(hits[0]?.url, `brain://${nodeIdFor("note", "crawl", SCOPE)}`);
    const context = await brainContextFor("What did I find out about crawl budget and redirect chains?", { scope: SCOPE });
    // The KB arm's line shape is "- <kind> (<when>): <passage>" (the graph's lexical arm writes "- <kind>: <label> (…)").
    assert.match(context, /Related to this message:\n- Remembered note \(just now\): .*redirect chains/);
    assert.equal(embedCalls, 0);
  });

  it("the same text is not re-indexed; changed text replaces the old passage", async () => {
    const id = nodeIdFor("note", "crawl", SCOPE);
    const [before] = await q<{ fetched_at: Date }>("SELECT fetched_at FROM kb_pages WHERE property = $1 AND url = $2", [NS, `brain://${id}`]);
    await ingest.recordBrainEvent(note("crawl", "Looked into crawl budget for brainsite: thin tag pages and redirect chains waste most of it."));
    await settle();
    const [same] = await q<{ fetched_at: Date }>("SELECT fetched_at FROM kb_pages WHERE property = $1 AND url = $2", [NS, `brain://${id}`]);
    assert.equal(String(same.fetched_at), String(before.fetched_at), "unchanged text: nothing rewritten");

    await ingest.recordBrainEvent(note("crawl", "Switched the brainsite plan to hreflang clean-up for the Spanish pages instead."));
    await settle();
    const chunks = await chunksOf(id);
    assert.ok(chunks.length && chunks.every((c) => /hreflang/.test(c.content) && !/redirect chains/.test(c.content)));
    assert.deepEqual(await searchKnowledgeBase(NS, "redirect chains", { k: 5 }), [], "what the run no longer says is not retrieved");
  });

  it("indexMissing puts nodes that were never indexed into the keyword index, free", async () => {
    const id = `${SCOPE}::note:legacy`;
    await q(
      "INSERT INTO brain_nodes (id, scope, kind, label, summary, meta) VALUES ($1, $2, 'note', 'Legacy note', 'An older note about internal linking and anchor text audits.', '{}'::jsonb)",
      [id, SCOPE],
    );
    process.env.OPENAI_API_KEY = "test-openai-key"; // even with a key: this pass never embeds
    const n = await ingest.indexMissing();
    await settle();
    assert.ok(n >= 1);
    assert.ok((await chunksOf(id)).length >= 1);
    assert.equal(embedCalls, 0);
    assert.equal((await searchKnowledgeBase(NS, "anchor text audits", { k: 3 }))[0]?.url, `brain://${id}`);
  });
});

/* ───────────────────────────── with a key: unattended never spends ───────────────────────────── */

describe("with an embeddings key, unattended work stays keyword-only", () => {
  it("withoutSpend: a recorded event, embedMany itself and a timer started inside make no call", async () => {
    process.env.OPENAI_API_KEY = "test-openai-key";
    let late: unknown = "pending";
    await withoutSpend(async () => {
      assert.equal(spendHeld(), true);
      assert.equal(await embedMany(["anything"]), null);
      void ingest.recordBrainEvent(note("unattended", "Recorded by unattended work about schema markup for product pages."));
      setTimeout(() => void embedMany(["later"]).then((v) => (late = v)), 5);
    });
    assert.equal(spendHeld(), false, "the mark does not leak out");
    await settle();
    await sleep(30);
    assert.equal(late, null, "a timer set inside inherits the mark");
    assert.equal(embedCalls, 0);
    assert.equal((await chunksOf(nodeIdFor("note", "unattended", SCOPE))).every((c) => !c.has), true);
  });

  it("the start-up catch-up (ensureExtractorCurrent) and the history backfill make no call", async () => {
    process.env.OPENAI_API_KEY = "test-openai-key";
    (globalThis as { __brainReextract?: unknown }).__brainReextract = undefined;
    await ensureExtractorCurrent();
    await q(
      `INSERT INTO history (id, tool, query, title, subtitle, data, scope)
       VALUES ('h-1', 'keyword', 'crawl budget tools', 'Keyword research: crawl budget tools', '12 keywords for crawl budget tooling', '{}'::jsonb, $1)`,
      [SCOPE],
    );
    const res = await backfillRoute.POST(
      new NextRequest("http://localhost/api/brain/backfill", { method: "POST", body: JSON.stringify({ scope: SCOPE, batch: 10 }), headers: { "content-type": "application/json" } }),
    );
    const body = (await res.json()) as { processed: number };
    assert.equal(body.processed, 1, JSON.stringify(body));
    await settle();
    assert.equal(embedCalls, 0, "growing the Brain from past runs is free");
    const run = await q<{ id: string }>("SELECT id FROM brain_nodes WHERE kind = 'keyword' AND scope = $1", [SCOPE]);
    assert.equal(run.length, 1);
    assert.ok((await chunksOf(run[0].id)).length >= 1, "indexed for keyword search");
  });

  it("a scheduled task — and a background job it starts — never embeds", async () => {
    process.env.OPENAI_API_KEY = "test-openai-key";
    let background: unknown = "pending";
    setToolServiceOverrides({
      scheduleFindInternalLinks: async () => null,
      scheduleStartInternalLinks: async () => {
        // What a real run sets off: a Brain record, and work that finishes after the task returned.
        void ingest.recordBrainEvent(note("scheduled", "Scheduled internal links crawl found orphan pages about pagination."));
        setTimeout(() => void embedMany(["after the task"]).then((v) => (background = v)), 10);
        return "job-1";
      },
      getInternalLinksJob: () => ({ id: "job-1", status: "done", map: { stats: { pages: 3, orphans: 1, opportunities: 2 } } }),
    } as never);
    try {
      const row = { id: "s1", property: PROPERTY, scope: SCOPE, kind: "internal_links", params: {}, cadence: { every: "day", time: "09:00" } } as unknown as ScheduleRecord;
      const outcome = await runScheduledTask(row);
      assert.equal(outcome.status, "done", outcome.summary);
      await settle();
      await sleep(40);
      assert.equal(background, null);
      assert.equal(embedCalls, 0);
      const chunks = await chunksOf(nodeIdFor("note", "scheduled", SCOPE));
      assert.ok(chunks.length >= 1 && chunks.every((c) => !c.has), "kept for keyword search");
    } finally {
      setToolServiceOverrides(null);
    }
  });

  it("/api/cron keeps new pages keyword-only with zero embeddings calls; the user's asked sync backfills them", async () => {
    process.env.OPENAI_API_KEY = "test-openai-key";
    setPublicUrlTestHooks({ resolve: async () => [{ address: "127.0.0.1", family: 4 }], allow: (ip) => ip === "127.0.0.1" });
    (globalThis as Record<string, unknown>)[PROPERTY_LIST_CACHE_KEY] = {
      at: Date.now(),
      result: { connected: true, properties: [{ siteUrl: site(), displayName: "cronsite.test", type: "URL prefix", crawlable: true, permissionLevel: "siteOwner", demo: false }] },
    };
    const res = await cronRoute.GET(new NextRequest("http://localhost/api/cron?kb=only"));
    const body = (await res.json()) as { synced: { kb?: { added: number; keywordOnly: number; unembedded: number }; kbError?: string }[] };
    const kb = body.synced[0]?.kb;
    assert.ok(kb && kb.added === 2, JSON.stringify(body));
    assert.equal(embedCalls, 0, "the unattended refresh never calls the embeddings API");
    assert.ok(kb.keywordOnly > 0 && kb.unembedded === kb.keywordOnly);
    const stats = await getKbStats(site());
    assert.equal(stats.unembedded, stats.chunks, "every passage waits for meaning-based search (the KB page says how many)");

    // The user presses Refresh on the Knowledge Base page and confirms: backfill.
    const asked = await syncKnowledgeBase(site(), undefined, { max: 500, backfill: true });
    assert.ok(embedCalls > 0);
    assert.equal(asked.unembedded, 0);
  });
});

/* ───────────────────────────── the asked backfill ───────────────────────────── */

describe("Add meaning-based search (POST /api/brain/embed) — the only Brain path that spends", () => {
  const post = (body: unknown) =>
    embedRoute.POST(new NextRequest("http://localhost/api/brain/embed", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }));

  it("without a key it refuses with the keyword-only wording", async () => {
    const res = await post({ scope: SCOPE });
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { message: string }).message, "Keyword search only — add an OpenAI or OpenRouter key for meaning-based search.");
    assert.equal(embedCalls, 0);
  });

  it("stats count what waits; the asked run embeds this Brain's summaries, their passages and similar edges", async () => {
    process.env.OPENAI_API_KEY = "test-openai-key";
    // Two close summaries so a `similar` edge can form once both have vectors.
    await withoutSpend(async () => {
      void ingest.recordBrainEvent(note("sim-a", "Pagination audit: rel next prev tags and paginated category pages for brainsite."));
      void ingest.recordBrainEvent(note("sim-b", "Pagination audit follow-up: paginated category pages and rel next prev tags on brainsite."));
    });
    await settle();
    const waiting = (await getBrainStats(SCOPE)).unembedded ?? 0;
    assert.ok(waiting >= 5, `waiting: ${waiting}`);
    assert.equal(embedCalls, 0, "counting is free");

    const res = await post({ scope: SCOPE, batch: 100 });
    const body = (await res.json()) as { embedded: number; remaining: number };
    await settle();
    assert.equal(body.embedded, waiting);
    assert.equal(body.remaining, 0);
    assert.ok(embedCalls > 0);
    assert.equal((await getBrainStats(SCOPE)).unembedded, 0);
    const a = nodeIdFor("note", "sim-a", SCOPE);
    assert.ok((await chunksOf(a)).every((c) => c.has), "the KB passages got vectors too");
    assert.ok((await q("SELECT 1 FROM brain_edges WHERE kind = 'similar' AND (source = $1 OR target = $1)", [a])).length >= 1);
    // Another Brain's summaries were not touched.
    assert.ok(((await getBrainStats(brainScopeOf("sc-domain:otherbrain.test"))).unembedded ?? 0) === 0);
  });

  it("a refused key embeds nothing and the page is told so (embedded 0, remaining > 0)", async () => {
    process.env.OPENAI_API_KEY = "test-refused-key";
    await withoutSpend(async () => void ingest.recordBrainEvent(note("refused", "A note about faceted navigation and crawl traps on brainsite.")));
    await settle();
    embeddingsStatus = 401;
    const body = (await (await post({ scope: SCOPE })).json()) as { embedded: number; remaining: number; refused: boolean };
    assert.equal(body.embedded, 0);
    assert.ok(body.remaining > 0);
    assert.equal(body.refused, true, "the page says the key was refused");
    assert.ok((await chunksOf(nodeIdFor("note", "refused", SCOPE))).length >= 1, "still found by keywords");
  });

  it("a summary that is short once trimmed is never counted as waiting, and never stops the ones behind it", async () => {
    // V8's case: 60 newest notes padded past 20 characters with spaces and newlines (under 20 once
    // trimmed, so embedNow skips them), 5 normal older ones. Counted raw, the 60 waited forever,
    // filled every asked batch, and the page called that a refused key.
    process.env.OPENAI_API_KEY = "test-openai-key";
    const scope = brainScopeOf("sc-domain:padded.test");
    const db = (await pg())!;
    for (let i = 0; i < 60; i++) {
      await db.query("INSERT INTO brain_nodes (id, kind, label, summary, scope, last_seen_at, meta) VALUES ($1, 'note', $2, $3, $4, now(), '{}'::jsonb)", [
        `${scope}::note:pad${i}`, `Pad ${i}`, `   short ${i}      \n\n\t   `, scope,
      ]);
    }
    for (let i = 0; i < 5; i++) {
      await db.query(
        "INSERT INTO brain_nodes (id, kind, label, summary, scope, last_seen_at, meta) VALUES ($1, 'note', $2, $3, $4, now() - interval '1 day', '{}'::jsonb)",
        [`${scope}::note:ok${i}`, `OK ${i}`, `A perfectly normal note number ${i} about the sitemap.`, scope],
      );
    }
    assert.equal(await ingest.countUnembedded(scope), 5, "only the five real summaries wait");
    assert.equal((await getBrainStats(scope)).unembedded, 5, "the Brain page says the same");
    const body = (await (await post({ scope, batch: 50 })).json()) as { embedded: number; remaining: number; refused: boolean };
    await settle();
    assert.deepEqual(body, { embedded: 5, remaining: 0, refused: false });
    // The free catch-up skips them the same way: nothing indexed, nothing counted.
    assert.equal((await q(`SELECT 1 FROM kb_pages WHERE property = $1 AND url LIKE 'brain://%note:pad%'`, [brainKbNamespace(scope)])).length, 0);
  });
});

/* ───────────────────────────── the start-up catch-up yields ───────────────────────────── */

describe("indexMissing on a big keyless Brain keeps the server responsive", () => {
  it("timers keep firing while 800 old summaries are indexed (no multi-second stall)", async (t) => {
    const scope = brainScopeOf("sc-domain:bigbrain.test");
    const db = (await pg())!;
    await db.query(
      `INSERT INTO brain_nodes (id, kind, label, summary, scope, last_seen_at, meta)
       SELECT $1 || '::note:big' || g, 'note', 'Big note ' || g,
              'An older run summary number ' || g || ' about crawl budget, sitemaps, internal links and anchor text.',
              $1, now() - (g || ' seconds')::interval, '{}'::jsonb
         FROM generate_series(1, 800) AS g`,
      [scope],
    );
    let last = Date.now();
    let maxGap = 0;
    const tick = setInterval(() => {
      const now = Date.now();
      maxGap = Math.max(maxGap, now - last);
      last = now;
    }, 5);
    const started = Date.now();
    const n = await ingest.indexMissing();
    await settle();
    clearInterval(tick);
    assert.ok(n >= 800, `indexed ${n}`);
    assert.equal(embedCalls, 0);
    assert.equal((await q("SELECT 1 FROM kb_pages WHERE property = $1", [brainKbNamespace(scope)])).length, 800);
    // Before the fix the whole pass ran without one turn of the event loop (1.35 s here, 3.2 s on V8's 5k-node Brain).
    t.diagnostic(`longest timer gap ${maxGap} ms over a ${Date.now() - started} ms pass`);
    assert.ok(maxGap < 200, `longest gap between 5 ms timer ticks: ${maxGap} ms (the pass took ${Date.now() - started} ms)`);
  });
});

/* ───────────────────────────── /api/cron: no AI, Brand Voices untouched ───────────────────────────── */

describe("/api/cron makes no AI call and leaves a user's Brand Voice exactly as it was", () => {
  it("no model call, no embeddings call, the brand_brains row byte-identical", async () => {
    // The user's AI is their Claude plan (counted), and an embeddings key is set too.
    process.env.AI_PROVIDER = "claude";
    process.env.OPENAI_API_KEY = "test-openai-key";
    const plan = createScriptedPlan("claude", { rounds: [{ raw: '{"name":"Rebuilt","one_liner":"An AI one-liner"}' }] });
    setPlanTestOverrides({ providers: { claude: plan } });
    setPublicUrlTestHooks({ resolve: async () => [{ address: "127.0.0.1", family: 4 }], allow: (ip) => ip === "127.0.0.1" });
    (globalThis as Record<string, unknown>)[PROPERTY_LIST_CACHE_KEY] = {
      at: Date.now(),
      result: { connected: true, properties: [{ siteUrl: site(), displayName: "cronsite.test", type: "URL prefix", crawlable: true, permissionLevel: "siteOwner", demo: false }] },
    };
    const db = (await pg())!;
    await db.query(
      `INSERT INTO brand_brains (property, name, status, one_liner, voice, colors, fonts, banned_words, custom_words, allowed_words, built_at)
       VALUES ($1, 'Member Brand', 'ready', 'A one-liner the user wrote.', '{"tone":"blunt"}'::jsonb, '[]'::jsonb, '[]'::jsonb,
               '{synergy}', '{acmewidgets}', '{}', now() - interval '3 days')
       ON CONFLICT (property) DO NOTHING`,
      [site()],
    );
    const row = async () => (await db.query<{ j: string }>("SELECT row_to_json(b)::text AS j FROM brand_brains b WHERE property = $1", [site()])).rows[0]?.j;
    const before = await row();
    assert.ok(before);
    try {
      // The full run (not ?kb=only): the Search Console step fails soft (not connected), the KB refreshes.
      const res = await cronRoute.GET(new NextRequest("http://localhost/api/cron"));
      const body = (await res.json()) as { synced: Record<string, unknown>[] };
      await settle();
      assert.equal(plan.calls.length, 0, "no AI call");
      assert.equal(embedCalls, 0, "no embeddings call");
      assert.equal(await row(), before, "the Brand Voice row is byte-identical");
      assert.ok(body.synced[0] && !("brand" in body.synced[0]) && !("brandError" in body.synced[0]), JSON.stringify(body.synced[0]));
    } finally {
      setPlanTestOverrides(null);
      delete process.env.AI_PROVIDER;
    }
  });
});
