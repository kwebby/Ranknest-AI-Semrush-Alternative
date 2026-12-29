// The routes as the pages call them: the Queries list for the header property's Brain (tracked flags,
// the backfill), "Check in AI Visibility" adding queries as "From query fan-out" without spending,
// the price card, and a run refused when the card's total is stale. No network: Search Console is not
// connected here, so the property names the Brain without being trusted for anything else.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { connectSites } from "./setup";

const route = await import("../../../../app/api/geo/query-fan-out/route");
const answer = await import("../../../../app/api/geo/query-fan-out/answer/route");
const opps = await import("../../../../app/api/geo/query-fan-out/opportunities/route");
const store = await import("../store");
const vis = await import("../../visibility/store");
const svc = await import("../service");

const PROPERTY = "sc-domain:routes.example";
const SCOPE = "routes.example";
// The sites these tests ask about: the routes refuse any other.
connectSites(PROPERTY, "sc-domain:big-routes.example", "sc-domain:m3-routes.example");
const req = (url: string, body?: unknown) =>
  new Request(`http://127.0.0.1:7171${url}`, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) as unknown as import("next/server").NextRequest;
const withUrl = (r: import("next/server").NextRequest) => Object.assign(r, { nextUrl: new URL(r.url) });

afterEach(() => svc.setFanoutTestDeps(null));

describe("GET /api/geo/query-fan-out and the track action", () => {
  it("lists the Brain's queries; tracking adds them as “From query fan-out”, free", async () => {
    await store.recordHits(SCOPE, [{ query: "Routes Query", engine: "chatgpt", keyword: "kw", brand: "named" }], "s1");
    // Until the one-time copy of earlier checks is in, the list says so and sends no rows; the page takes its steps.
    let res = await route.GET(withUrl(req(`/api/geo/query-fan-out?property=${encodeURIComponent(PROPERTY)}`)));
    let json = (await res.json()) as { site: string; rows: { query: string; tracked: boolean; brand: { named: number } }[]; tracking: boolean; backfill: { done: boolean } };
    assert.equal(json.backfill.done, false);
    assert.deepEqual(json.rows, []);
    const step = (await (await route.POST(withUrl(req("/api/geo/query-fan-out", { property: PROPERTY, action: "backfill" })))).json()) as { backfill: { done: boolean } };
    assert.equal(step.backfill.done, true, "nothing to copy for this Brain: one step ends it");
    res = await route.GET(withUrl(req(`/api/geo/query-fan-out?property=${encodeURIComponent(PROPERTY)}`)));
    json = (await res.json()) as typeof json;
    assert.equal(res.status, 200);
    assert.equal(json.site, SCOPE);
    assert.equal(json.rows.length, 1);
    assert.equal(json.rows[0].tracked, false);
    assert.equal(json.tracking, false);

    res = await route.POST(withUrl(req("/api/geo/query-fan-out", { property: PROPERTY, action: "track", queries: ["Routes Query", "  "] })));
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, added: 1, total: 1 });
    const set = (await vis.getSet(SCOPE, SCOPE))!;
    const kws = await vis.loadKeywords(set.id);
    assert.deepEqual(kws.map((k) => [k.keyword, k.sources]), [["Routes Query", ["fanout"]]]);
    assert.equal(await (await import("../../../db/pg")).pg().then((d) => d!.query("SELECT count(*)::int AS n FROM aivis_runs WHERE set_id=$1", [set.id])).then((r) => Number(r.rows[0].n)), 0, "nothing was run");

    res = await route.GET(withUrl(req(`/api/geo/query-fan-out?property=${encodeURIComponent(PROPERTY)}`)));
    json = (await res.json()) as typeof json;
    assert.equal(json.rows[0].tracked, true);
    assert.equal(json.tracking, true);

    const bad = await route.POST(withUrl(req("/api/geo/query-fan-out", { property: PROPERTY, action: "track", queries: [] })));
    assert.equal(bad.status, 400);

    // A stored query is one keyword as it is: a ";" in it never splits it.
    res = await route.POST(withUrl(req("/api/geo/query-fan-out", { property: PROPERTY, action: "track", queries: ["semi;colon query", "semi;colon query"] })));
    assert.deepEqual(await res.json(), { ok: true, added: 1, total: 2 });
    assert.ok((await vis.loadKeywords(set.id)).some((k) => k.keyword === "semi;colon query"));
  });

  it("pages, sorts, filters and searches on the server — every keyword is searchable, not only the 20 sent", async () => {
    const BIG = "big-routes.example";
    const BIG_PROP = `sc-domain:${BIG}`;
    // 120 queries; "shared" comes from 30 keywords, so the response lists 20 of them.
    const items = Array.from({ length: 120 }, (_, i) => ({ query: `query ${String(i).padStart(3, "0")}`, engine: (i % 2 ? "chatgpt" : "claude") as "chatgpt" | "claude", keyword: `kw ${i % 7}`, brand: (i % 3 === 0 ? "cited" : "absent") as "cited" | "absent" }));
    for (let k = 0; k < 30; k++) items.push({ query: "shared", engine: "chatgpt", keyword: `rare keyword ${k}`, brand: "absent" });
    await store.recordHits(BIG, items, "s-big");
    await route.POST(withUrl(req("/api/geo/query-fan-out", { property: BIG_PROP, action: "backfill" })));
    const get = async (qs: string) => (await (await route.GET(withUrl(req(`/api/geo/query-fan-out?property=${encodeURIComponent(BIG_PROP)}&${qs}`)))).json()) as { rows: { query: string; from: unknown[]; keywordCount: number }[]; total: number; pages: number; page: number; totals: { queries: number; keywords: number } };
    let j = await get("page=2&size=50");
    assert.equal(j.rows.length, 50);
    assert.deepEqual([j.total, j.pages, j.page], [121, 3, 2]);
    assert.equal(j.totals.queries, 121);
    assert.equal(j.totals.keywords, 37);
    j = await get("sort=query&dir=asc&size=10");
    assert.deepEqual(j.rows.slice(0, 2).map((r) => r.query), ["query 000", "query 001"]);
    j = await get("sort=keywords&dir=desc&size=10");
    assert.equal(j.rows[0].query, "shared");
    assert.equal(j.rows[0].from.length, 20, "20 keywords sent per row");
    assert.equal(j.rows[0].keywordCount, 30);
    j = await get("search=rare%20keyword%2027");
    assert.deepEqual(j.rows.map((r) => r.query), ["shared"], "the 28th keyword finds its query");
    j = await get("engine=claude&brand=cited");
    assert.ok(j.total > 0 && j.total < 60);
    j = await get("page=99");
    assert.equal(j.page, 3, "a page past the end is the last page");

    const csv = await (await import("../../../../app/api/geo/query-fan-out/export/route")).GET(withUrl(req(`/api/geo/query-fan-out/export?property=${encodeURIComponent(BIG_PROP)}&format=csv&search=shared`)));
    const text = await csv.text();
    assert.match(csv.headers.get("content-type") ?? "", /text\/csv/);
    assert.equal(text.trim().split("\n").length, 2, "header + the one matching row");
    assert.match(text, /rare keyword 29/, "the CSV lists every keyword");
  });
});

describe("the price card and the run", () => {
  it("prices the engines; a stale total is refused with the new card and nothing sent", async () => {
    let sent = 0;
    svc.setFanoutTestDeps({ dfsReady: async () => true, chatgpt: async () => (sent++, { result: { result: [] }, cost: 0.004 }) });
    const q = await answer.GET(withUrl(req(`/api/geo/query-fan-out/answer?property=${encodeURIComponent(PROPERTY)}&engines=chatgpt,bogus`)));
    const card = (await q.json()) as { quote: { high: number; lines: { engine: string }[] } };
    assert.deepEqual(card.quote.lines.map((l) => l.engine), ["chatgpt"]);
    assert.equal(card.quote.high, 0.004);
    const stale = await answer.POST(withUrl(req("/api/geo/query-fan-out/answer", { property: PROPERTY, keyword: "x", engines: ["chatgpt"], approvedHigh: 0.001 })));
    assert.equal(stale.status, 409);
    const body = (await stale.json()) as { error: string; quote: { high: number } };
    assert.equal(body.error, "price_changed");
    assert.equal(body.quote.high, 0.004);
    assert.equal(sent, 0);
    const ok = await answer.POST(withUrl(req("/api/geo/query-fan-out/answer", { property: PROPERTY, keyword: "x", engines: ["chatgpt"], approvedHigh: 0.004 })));
    assert.equal(ok.status, 200);
    assert.equal(sent, 1);
  });

  it("the card names its market (default: United States / en); the run is sent in the market the card showed", async () => {
    const payloads: Record<string, unknown>[] = [];
    svc.setFanoutTestDeps({ dfsReady: async () => true, chatgpt: async (p) => (payloads.push(p), { result: { result: [] }, cost: 0.004 }) });
    const def = (await (await answer.GET(withUrl(req(`/api/geo/query-fan-out/answer?property=${encodeURIComponent(PROPERTY)}&engines=chatgpt`)))).json()) as { market: { locationName: string; languageCode: string } };
    assert.deepEqual(def.market, { locationName: "United States", languageCode: "en" });
    const de = (await (await answer.GET(withUrl(req(`/api/geo/query-fan-out/answer?property=${encodeURIComponent(PROPERTY)}&engines=chatgpt&locationName=Germany&languageCode=de`)))).json()) as { market: { locationName: string; languageCode: string }; quote: { high: number } };
    assert.deepEqual(de.market, { locationName: "Germany", languageCode: "de" });
    const ok = await answer.POST(withUrl(req("/api/geo/query-fan-out/answer", { property: PROPERTY, keyword: "x", engines: ["chatgpt"], approvedHigh: de.quote.high, ...de.market })));
    assert.equal(ok.status, 200);
    assert.equal(payloads[0].location_name, "Germany");
    assert.equal(payloads[0].language_code, "de");
    // A bad value is not passed on: the run falls back as the card did.
    const odd = (await (await answer.GET(withUrl(req(`/api/geo/query-fan-out/answer?property=${encodeURIComponent(PROPERTY)}&engines=chatgpt&locationName=Worldwide&languageCode=%3Cx%3E`)))).json()) as { market: { locationName: string; languageCode: string } };
    assert.deepEqual(odd.market, { locationName: "United States", languageCode: "en" });
  });

  it("opportunities: a Brain whose earlier checks are not copied in yet says so instead of 'nothing to analyze'", async () => {
    const OWN = "m3-routes.example";
    const set = await vis.ensureSet({ scope: OWN, target: OWN, own: true, brand: "m3" });
    const { db } = await import("./setup");
    await db.query(`INSERT INTO aivis_runs (id, set_id, scope, target, status, platforms) VALUES ('m3-run', $1, $2, $2, 'done', '["chatgpt"]'::jsonb)`, [set.id, OWN]);
    await db.query(`INSERT INTO aivis_checks (run_id, platform, key, status, state, facts) VALUES ('m3-run', 'chatgpt', 'kw', 'done', 1, '{"a":true,"c":false,"m":false,"p":null,"y":[],"d":[],"x":"","f":["m3 query"]}'::jsonb)`);
    const first = (await (await opps.GET(withUrl(req(`/api/geo/query-fan-out/opportunities?property=sc-domain%3A${OWN}`)))).json()) as { backfill: { done: boolean }; queries: number };
    assert.equal(first.backfill.done, false);
    await route.POST(withUrl(req("/api/geo/query-fan-out", { property: `sc-domain:${OWN}`, action: "backfill" })));
    const after = (await (await opps.GET(withUrl(req(`/api/geo/query-fan-out/opportunities?property=sc-domain%3A${OWN}`)))).json()) as { backfill: { done: boolean }; queries: number };
    assert.equal(after.backfill.done, true);
    assert.equal(after.queries, 1);
  });

  it("opportunities: no Knowledge Base says so; the AI step without a search first is refused", async () => {
    svc.setFanoutTestDeps({ ai: async () => ({ ready: true, label: "Claude plan", plan: true }), complete: async () => "{}" });
    const res = await opps.GET(withUrl(req(`/api/geo/query-fan-out/opportunities?property=${encodeURIComponent(PROPERTY)}`)));
    const json = (await res.json()) as { kb: { pages: number }; queries: number; plan: { calls: number }; ai: { label: string } };
    assert.equal(json.kb.pages, 0);
    assert.ok(json.queries >= 1);
    assert.equal(json.plan.calls, 0);
    assert.equal(json.ai.label, "Claude plan");
    const cov = await opps.POST(withUrl(req("/api/geo/query-fan-out/opportunities", { property: PROPERTY, action: "coverage" })));
    assert.equal(cov.status, 409);
    assert.equal(((await cov.json()) as { error: string }).error, "no_kb");
    const ai = await opps.POST(withUrl(req("/api/geo/query-fan-out/opportunities", { property: PROPERTY, action: "analyze", approvedCalls: 1 })));
    assert.equal(((await ai.json()) as { error: string }).error, "no_coverage");
  });
});
