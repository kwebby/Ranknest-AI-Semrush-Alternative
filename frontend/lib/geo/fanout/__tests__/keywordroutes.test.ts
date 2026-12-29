// The keyword page and the History tab as the pages call them: a typed keyword with saved data spends
// nothing, a run returns the id the page lands on, History is one row per lookup and pages on the server,
// check keywords come only when asked for, and a hostile keyword in the URL comes back as bounded text.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { connectSites, db } from "./setup";

const keywordRoute = await import("../../../../app/api/geo/query-fan-out/keyword/route");
const coverageRoute = await import("../../../../app/api/geo/query-fan-out/keyword/coverage/route");
const historyRoute = await import("../../../../app/api/geo/query-fan-out/history/route");
const suggestRoute = await import("../../../../app/api/geo/query-fan-out/suggest/route");
const answerRoute = await import("../../../../app/api/geo/query-fan-out/answer/route");
const svc = await import("../service");
const store = await import("../store");
const vis = await import("../../visibility/store");
const { upsertPage } = await import("../../../kb/store");

const DOMAIN = "kw-routes.example";
const PROPERTY = `sc-domain:${DOMAIN}`;
// The sites these tests ask about: the routes refuse any other.
connectSites(PROPERTY, "sc-domain:history-route.example", "sc-domain:history-checks.example");
const get = (url: string) => {
  const r = new Request(`http://127.0.0.1:7171${url}`) as unknown as import("next/server").NextRequest;
  return Object.assign(r, { nextUrl: new URL(r.url) });
};
const q = (params: Record<string, string>) => new URLSearchParams({ property: PROPERTY, ...params }).toString();
const json = async <T,>(res: Response) => (await res.json()) as T;

const REAL_LONG = "best SEO tools for small businesses 2026 comparison pricing features Rankwell Linkora Serpio NX Cairn Keyfinch Google Search Console";

function stub() {
  const calls = { chatgpt: 0, ai: 0 };
  svc.setFanoutTestDeps({
    dfsReady: async () => true,
    ai: async () => ({ ready: true, label: "Claude plan", plan: true }),
    chatgpt: async () => (calls.chatgpt++, { result: { result: [{ model: "gpt-5", markdown: "# Heading\n\nAn **answer** that cites [Rival](https://rival.example/a).", fan_out_queries: [REAL_LONG], sources: [{ url: "https://rival.example/a", title: "Rival" }], search_results: [{ url: "https://pool.example/b" }] }] }, cost: 0.004 }),
    complete: async () => (calls.ai++, '{"queries":[{"query":"crm pricing","type":"recency"}]}'),
  });
  return calls;
}
afterEach(() => svc.setFanoutTestDeps(null));

describe("the keyword page's data", () => {
  it("a run returns the id the page lands on, and opening the keyword reads it free", async () => {
    const calls = stub();
    const post = new Request("http://127.0.0.1:7171/api/geo/query-fan-out/answer", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ property: PROPERTY, keyword: "Best SEO tools", engines: ["chatgpt", "google_predicted"], approvedHigh: 0.004, approvedAi: true, locationName: "Germany", languageCode: "de" }) });
    const res = await answerRoute.POST(Object.assign(post, { nextUrl: new URL(post.url) }) as never);
    const out = await json<{ runId: string; answers: unknown[] }>(res);
    assert.equal(res.status, 200);
    assert.ok(out.runId, "the page lands on /keyword?q=…&run=<this>");
    assert.equal(out.answers.length, 2);
    const spent = { ...calls };

    const view = await json<{ keyword: string; runs: { id: string; engines: { engine: string; searches: number }[]; market: { locationName: string } }[]; run: { id: string; answers: { engine: string; fanOut: string[]; pool: unknown[]; predicted: boolean }[] }; changes: { engine: string; status: string }[]; limits: { paidMax: number; predictedMax: number }; tracked: string[]; backfill: unknown }>(await keywordRoute.GET(get(`/api/geo/query-fan-out/keyword?${q({ q: "best seo tools" })}`)));
    assert.equal(view.keyword, "Best SEO tools");
    assert.equal(view.run.id, out.runId);
    assert.deepEqual(view.run.answers.map((a) => a.engine), ["chatgpt", "google_predicted"]);
    assert.deepEqual(view.run.answers[0].fanOut, [REAL_LONG], "a real long search is kept whole");
    assert.equal(view.run.answers[0].pool.length, 1);
    assert.equal(view.run.answers[1].predicted, true);
    assert.equal(view.runs[0].market.locationName, "Germany");
    assert.equal(view.limits.paidMax, 1000);
    assert.deepEqual(calls, spent, "reading what is saved calls nothing");
    assert.ok(!("text" in (view.runs[0] as object)), "the list carries no answer text");
  });

  it("a keyword nobody looked up: an empty page, still free, no card", async () => {
    const calls = stub();
    const view = await json<{ keyword: string; runs: unknown[]; run: unknown; seen: unknown[] }>(await keywordRoute.GET(get(`/api/geo/query-fan-out/keyword?${q({ q: "never looked up" })}`)));
    assert.deepEqual([view.keyword, view.runs, view.run, view.seen], ["never looked up", [], null, []]);
    assert.deepEqual(calls, { chatgpt: 0, ai: 0 });
  });

  it("a hostile keyword or run id in the URL is bounded text: the route answers, and nothing is run", async () => {
    const calls = stub();
    const evil = `<script>alert(1)</script>' OR 1=1 --${"y".repeat(9000)}`;
    const res = await keywordRoute.GET(get(`/api/geo/query-fan-out/keyword?${q({ q: evil, run: `'; DROP TABLE fanout_runs; --${"z".repeat(9000)}` })}`));
    assert.equal(res.status, 200);
    const view = await json<{ keyword: string; run: unknown; runMissing: boolean }>(res);
    assert.ok(view.keyword.length <= 200);
    assert.ok(view.keyword.startsWith("<script>"), "kept as text, for React to render as text");
    assert.equal(view.run, null);
    assert.equal(view.runMissing, true);
    assert.deepEqual(calls, { chatgpt: 0, ai: 0 });
    assert.equal((await db.query("SELECT 1 FROM fanout_runs LIMIT 1")).rows.length >= 0, true);
  });

  it("coverage of a keyword's searches is free: keywords only, and says so when there is no Knowledge Base", async () => {
    stub();
    const none = await json<{ kb: { pages: number }; rows: unknown[] }>(await coverageRoute.GET(get(`/api/geo/query-fan-out/keyword/coverage?${q({ q: "best seo tools" })}`)));
    assert.equal(none.kb.pages, 0);
    assert.deepEqual(none.rows, []);
    await upsertPage({ property: PROPERTY, url: "https://kw-routes.example/tools", title: "SEO tools", contentHash: "t", lastmod: null, etag: null, wordCount: 30, tokenCount: 30, chunks: [{ headingPath: "Best SEO tools for small businesses", chunkIndex: 0, content: "Our comparison of SEO tools and their pricing and features for small businesses in 2026.", tokenCount: 20, embedding: null }] });
    const realFetch = globalThis.fetch;
    let reached = 0;
    globalThis.fetch = (async (u: unknown) => {
      reached++;
      throw new Error(`network is off: ${String(u)}`);
    }) as typeof fetch;
    try {
      const some = await json<{ kb: { pages: number }; rows: { query: string; level: string; url: string | null }[] }>(await coverageRoute.GET(get(`/api/geo/query-fan-out/keyword/coverage?${q({ q: "best seo tools" })}`)));
      assert.equal(some.kb.pages, 1);
      const long = some.rows.find((r) => r.query === REAL_LONG)!;
      assert.equal(long.url, "https://kw-routes.example/tools");
      assert.notEqual(long.level, "none");
    } finally {
      globalThis.fetch = realFetch;
    }
    assert.equal(reached, 0, "no embeddings key, no network");
  });
});

describe("the History tab's data", () => {
  it("one row per lookup, paged and sorted on the server, with what it cost and in which market", async () => {
    const scope = "history-route.example";
    const prop = `sc-domain:${scope}`;
    const mk = (id: string, runId: string, keyword: string, engine: "chatgpt" | "google_predicted", at: string, fanOut: string[]) =>
      store.saveFanoutAnswer({ id, runId, market: { locationName: "United States", languageCode: "en" }, scope, keyword, engine, model: null, text: engine === "chatgpt" ? "t" : "", fanOut, citations: [], pool: [], brand: { cited: false, mentioned: false, position: null }, predicted: engine === "google_predicted", cost: engine === "chatgpt" ? 0.004 : 0, createdAt: at });
    await mk("hr-a1", "r1", "alpha", "chatgpt", "2026-10-30T10:00:00.000Z", ["s1"]);
    await mk("hr-a2", "r1", "alpha", "google_predicted", "2026-10-30T10:00:00.000Z", ["s2", "s3"]);
    await mk("hr-b1", "r2", "beta", "chatgpt", "2026-10-29T10:00:00.000Z", []);
    const read = async (params: Record<string, string> = {}) => json<{ rows: { id: string; keyword: string; searches: number; cost: number | null; kind: string; market: { locationName: string } | null; engines: { engine: string }[] }[]; total: number; pages: number; page: number; lookups: number; checks: number; limits: { paid: number } }>(await historyRoute.GET(get(`/api/geo/query-fan-out/history?${new URLSearchParams({ property: prop, ...params })}`)));
    let h = await read();
    assert.deepEqual(h.rows.map((r) => r.id), ["r1", "r2"]);
    assert.deepEqual(h.rows[0].engines.map((e) => e.engine), ["chatgpt", "google_predicted"]);
    assert.deepEqual([h.rows[0].searches, h.rows[0].cost, h.rows[0].market?.locationName], [3, 0.004, "United States"]);
    assert.deepEqual([h.total, h.lookups, h.checks], [2, 2, 0]);
    assert.equal(h.limits.paid, 2);
    h = await read({ sort: "keyword", dir: "desc" });
    assert.equal(h.rows[0].keyword, "beta");
    h = await read({ search: "ALPHA" });
    assert.deepEqual(h.rows.map((r) => r.keyword), ["alpha"]);
    h = await read({ engine: "google_predicted" });
    assert.deepEqual(h.rows.map((r) => r.keyword), ["alpha"]);
    h = await read({ engine: "not-an-engine" });
    assert.equal(h.total, 2, "an unknown engine is no filter");
  });

  it("check keywords only when asked for, each a row saying it has no cost of its own", async () => {
    const scope = "history-checks.example";
    const prop = `sc-domain:${scope}`;
    const set = await vis.ensureSet({ scope, target: scope, own: true, brand: "x" });
    await db.query(`INSERT INTO aivis_runs (id, set_id, scope, target, status, platforms) VALUES ('hc-run', $1, $2, $2, 'done', '["chatgpt"]'::jsonb)`, [set.id, scope]);
    await store.recordHits(scope, [{ query: "seen", engine: "chatgpt", keyword: "checked keyword", brand: "absent" }], "hc-run");
    const read = async (params: Record<string, string> = {}) => json<{ rows: { kind: string; keyword: string; cost: number | null }[]; checks: number }>(await historyRoute.GET(get(`/api/geo/query-fan-out/history?${new URLSearchParams({ property: prop, ...params })}`)));
    assert.deepEqual((await read()).rows, []);
    const withChecks = await read({ checks: "1" });
    assert.deepEqual(withChecks.rows.map((r) => [r.kind, r.keyword, r.cost]), [["check", "checked keyword", null]]);
    assert.equal(withChecks.checks, 1);
  });

  it("suggestions come through the route, for this Brain only", async () => {
    const res = await suggestRoute.GET(get(`/api/geo/query-fan-out/suggest?${q({ q: "best seo" })}`));
    const out = await json<{ suggestions: { keyword: string; answers: number }[] }>(res);
    assert.equal(out.suggestions[0].keyword, "Best SEO tools");
    assert.ok(out.suggestions[0].answers >= 2);
  });
});
