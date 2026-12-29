// "Get every mention" end to end against made-up samples in DataForSEO's shape (fetch stubbed) and a REAL
// PGlite, through the route the page calls: the card equals what is sent; a stale card, a short balance
// and a second press spend nothing; the real cost is reported; rows upsert and survive refreshes, bounded;
// they join the merged table with the same dedupe; ChatGPT's fan-out reaches Query Fan-Out; upgrading a
// data dir from before these tables loses nothing; and no read ever spends.
import assert from "node:assert/strict";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { connectSites, db, fakeDfs, ok, sample, scratch } from "./setup";

const route = await import("../../../../app/api/geo/ai-visibility/mentions/route");
const tableRoute = await import("../../../../app/api/geo/ai-visibility/track/mentions/route");
const { planMentions, BRANDS_PATH, HISTORY_PATH, SEARCH_PATH, historyMonths, domainRows } = await import("../plan");
const { MENTION_ROWS_KEPT, runSummary, storedStats, upsertMentions, mentionDetail, storedQuestions } = await import("../store");
const { mentionsTable } = await import("../../visibility/findings");
const { listHits } = await import("../../fanout/store");
const { recordOf } = await import("../parse");
const { whoOf } = await import("../../visibility/parse");
const { openDatabaseAt } = await import("../../../db/pg");

const PROPERTY = "sc-domain:svc.example";
// The sites these tests ask about: the routes refuse any other.
connectSites(PROPERTY, "sc-domain:cardtest.example", "sc-domain:ceiling.example", "sc-domain:fan.example", "sc-domain:nada.example", "sc-domain:norecord.example", "sc-domain:noset.example", "sc-domain:nul.example", "sc-domain:old.example", "sc-domain:partial.example", "sc-domain:partial2.example", "sc-domain:summary.example", "sc-domain:twice.example", "sc-domain:unsaved.example");
const req = (url: string, body?: unknown) => {
  const r = new Request(`http://127.0.0.1:7171${url}`, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return Object.assign(r, { nextUrl: new URL(r.url) }) as unknown as import("next/server").NextRequest;
};
const post = (body: Record<string, unknown>) => route.POST(req("/api/geo/ai-visibility/mentions", body));

let off: (() => void) | null = null;
afterEach(() => {
  off?.();
  off = null;
});

const item = (question: string, over: Record<string, unknown> = {}) => ({
  platform: "chat_gpt",
  model_name: "gpt-5",
  location_code: 2840,
  language_code: "en",
  question,
  answer: `An answer about ${question}.`,
  sources: [],
  search_results: null,
  ai_search_volume: 100,
  monthly_searches: [{ year: 2026, month: 9, search_volume: 90 }, { year: 2026, month: 10, search_volume: 100 }],
  first_response_at: "2026-01-02 03:04:05 +00:00",
  last_response_at: "2026-10-02 03:04:05 +00:00",
  brand_entities: null,
  fan_out_queries: null,
  is_web_search_based: true,
  ...over,
});

const answerer = (rows: { domain?: (limit: number, platform: string) => unknown[]; brand?: (limit: number, platform: string) => unknown[] }) => (path: string, body: Record<string, unknown>) => {
  if (path === SEARCH_PATH) {
    const brandCall = (body.target as { keyword?: string }[]).some((t) => t.keyword);
    const list = ((brandCall ? rows.brand : rows.domain) ?? (() => []))(Number(body.limit), String(body.platform)).slice(0, Number(body.limit));
    return ok({ total_count: list.length + 500, offset: 0, items_count: list.length, items: list }, 0.1 + list.length * 0.001);
  }
  if (path === BRANDS_PATH) return ok(sample<{ tasks: { result: unknown[] }[] }>("top-mentioned-brands-live").tasks[0].result[0], 0.101);
  if (path === HISTORY_PATH) return ok(sample<{ tasks: { result: unknown[] }[] }>("historical-live").tasks[0].result[0], 0.101);
  return ok({ items: [] }, 0);
};

const ask = (over: Record<string, unknown> = {}) => {
  const input = { property: PROPERTY, target: "", brand: "Svc", rows: 100, platforms: ["chat_gpt"], locationName: "United States", languageCode: "en", brands: false, history: false, ...over };
  const plan = planMentions({ domain: "svc.example", brand: input.brand as string, rows: input.rows as 100, platforms: input.platforms as ("google" | "chat_gpt")[], locationName: input.locationName as string, languageCode: input.languageCode as string, brands: input.brands as boolean, history: input.history as boolean });
  return { ...input, approved: plan.total, plan };
};

describe("the card is what is sent", () => {
  it("calls, limits and rows equal the plan; the real cost comes back; rows saved", async () => {
    const dfs = fakeDfs(answerer({ domain: () => [item("alpha", { sources: [{ url: "https://cardtest.example/a", domain: "cardtest.example", rank: 2 }] })], brand: () => [item("beta", { answer: "Svc is named here." })] }));
    off = dfs.off;
    const input = { ...ask(), target: "", property: "sc-domain:cardtest.example" };
    const plan = planMentions({ domain: "cardtest.example", brand: "Svc", rows: 100, platforms: ["chat_gpt"], locationName: "United States", languageCode: "en" });
    const res = await post({ ...input, approved: plan.total });
    assert.equal(res.status, 200);
    const { run } = (await res.json()) as { run: { cost: number; rowsGot: number; rowsNew: number; price: number; matched: { total: number; search: string }[] } };
    assert.equal(dfs.sent.length, plan.requests, "exactly the calls on the card");
    for (const [i, call] of plan.calls.entries()) {
      assert.equal(dfs.sent[i].path, call.path);
      assert.deepEqual(dfs.sent[i].body.target, call.payload.target);
      assert.equal(dfs.sent[i].body.platform, call.payload.platform);
    }
    assert.equal(dfs.sent[0].body.limit, domainRows(100));
    assert.equal(dfs.sent[1].body.limit, 100 - 1, "the brand takes the rows the domain search left");
    assert.equal(run.price, plan.total);
    assert.equal(run.rowsGot, 2);
    assert.equal(run.rowsNew, 2);
    assert.ok(Math.abs(run.cost - 0.202) < 1e-9, `the cost DataForSEO returned, not ours: ${run.cost}`);
    assert.deepEqual(run.matched.map((m) => m.search), ["domain", "brand"]);
    const stored = await storedStats("cardtest.example", "cardtest.example");
    assert.deepEqual([stored.rows, stored.cited, stored.mentions], [2, 1, 2]);
  });

  it("a full row count never bills past the card, whatever each search returns", async () => {
    const many = (prefix: string) => (limit: number) => Array.from({ length: limit }, (_, i) => item(`${prefix} ${i}`));
    const dfs = fakeDfs(answerer({ domain: many("d"), brand: many("b") }));
    off = dfs.off;
    const plan = planMentions({ domain: "ceiling.example", brand: "Svc", rows: 100, platforms: ["google", "chat_gpt"], brands: true, history: true, now: new Date() });
    const res = await post({ property: "sc-domain:ceiling.example", target: "", brand: "Svc", rows: 100, platforms: ["google", "chat_gpt"], locationName: "United States", languageCode: "en", brands: true, history: true, approved: plan.total });
    assert.equal(res.status, 200);
    const { run } = (await res.json()) as { run: { cost: number; rowsGot: number } };
    assert.equal(run.rowsGot, 200, "100 per platform");
    assert.ok(run.cost <= plan.total + 1e-9, `${run.cost} over the card's ${plan.total}`);
    assert.equal(dfs.sent.filter((c) => c.path === BRANDS_PATH).length, 1);
    assert.equal(dfs.sent.find((c) => c.path === BRANDS_PATH)?.body.platform, "chat_gpt");
    assert.equal(dfs.sent.filter((c) => c.path === HISTORY_PATH).length, 2);
    assert.ok(historyMonths() >= 15);
  });

  it("nothing found on a platform: its extras aren't paid for", async () => {
    const dfs = fakeDfs((path) => (path === SEARCH_PATH ? ok({ total_count: 0, items: [] }, 0.1) : ok({ items: [] }, 0.1)));
    off = dfs.off;
    const plan = planMentions({ domain: "nada.example", brand: "Svc", rows: 100, platforms: ["chat_gpt"], brands: true, history: true, now: new Date() });
    const res = await post({ property: "sc-domain:nada.example", target: "", brand: "Svc", rows: 100, platforms: ["chat_gpt"], locationName: "United States", languageCode: "en", brands: true, history: true, approved: plan.total });
    assert.equal(res.status, 200);
    assert.equal(dfs.sent.length, 2, "the two searches, nothing else");
  });
});

describe("what spends nothing", () => {
  it("a stale card: 409 with the new price, and not one call", async () => {
    const dfs = fakeDfs(answerer({}));
    off = dfs.off;
    const a = ask();
    const res = await post({ ...a, approved: a.approved - 0.05 });
    assert.equal(res.status, 409);
    const json = (await res.json()) as { error: string; total: number };
    assert.equal(json.error, "price_changed");
    assert.equal(json.total, a.approved);
    assert.equal(dfs.sent.length, 0);
    // No approval at all is a stale card too.
    assert.equal((await post({ ...a, approved: undefined })).status, 409);
    assert.equal(dfs.sent.length, 0);
  });

  it("a row count the card doesn't offer, an empty platform list, ChatGPT in another market: refused", async () => {
    const dfs = fakeDfs(answerer({}));
    off = dfs.off;
    assert.equal((await post({ ...ask(), rows: 250 })).status, 400);
    assert.equal((await post({ ...ask(), platforms: [] })).status, 400);
    assert.equal((await post({ ...ask(), target: `${"a".repeat(64)}.example` })).status, 400, "the docs' 63 characters: never cut down to some other domain");
    const german = await post({ ...ask(), locationName: "Germany", languageCode: "de" });
    assert.equal(german.status, 400);
    assert.match(((await german.json()) as { message: string }).message, /ChatGPT is left out/);
    assert.equal(dfs.sent.length, 0);
  });

  it("no login: says so; a short balance: refuses before sending", async () => {
    assert.equal((await post(ask())).status, 409);
    const dfs = fakeDfs(answerer({}), { balance: 0.01 });
    off = dfs.off;
    const res = await post(ask());
    assert.equal(res.status, 402);
    assert.equal(dfs.sent.length, 0);
  });

  it("a second press while the first runs: refused, paid once", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const dfs = fakeDfs(answerer({ domain: () => [item("once")] }));
    off = dfs.off;
    const wrapped = globalThis.fetch;
    globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
      await gate;
      return wrapped(...args);
    }) as typeof fetch;
    const input = { ...ask(), property: "sc-domain:twice.example" };
    const plan = planMentions({ domain: "twice.example", brand: "Svc", rows: 100, platforms: ["chat_gpt"], locationName: "United States", languageCode: "en" });
    const first = post({ ...input, approved: plan.total });
    await new Promise((r) => setTimeout(r, 30));
    const second = await post({ ...input, approved: plan.total });
    assert.equal(second.status, 409);
    assert.equal(((await second.json()) as { error: string }).error, "run_active");
    release();
    assert.equal((await first).status, 200);
    assert.equal(dfs.sent.length, 2);
    globalThis.fetch = wrapped;
  });

  it("every read: the summary, the headline, the detail and the table spend nothing", async () => {
    const dfs = fakeDfs(answerer({}));
    off = dfs.off;
    for (const url of [
      `/api/geo/ai-visibility/mentions?property=${encodeURIComponent(PROPERTY)}`,
      `/api/geo/ai-visibility/mentions?property=${encodeURIComponent(PROPERTY)}&view=headline`,
      `/api/geo/ai-visibility/mentions?property=${encodeURIComponent(PROPERTY)}&view=detail&fkey=x&fam=chatgpt`,
    ]) assert.equal((await route.GET(req(url))).status, 200, url);
    assert.equal((await tableRoute.GET(req(`/api/geo/ai-visibility/track/mentions?property=${encodeURIComponent(PROPERTY)}`))).status, 200);
    assert.equal(dfs.sent.length, 0);
  });
});

describe("what can't be spent on", () => {
  it("a target that isn't a domain: 400 before anything is sent, never the property instead", async () => {
    const dfs = fakeDfs(answerer({ domain: () => [item("never")] }));
    off = dfs.off;
    for (const target of ["not a domain", "https://", "<script>", "a"]) {
      const res = await post({ ...ask(), target });
      assert.equal(res.status, 400, target);
      assert.equal(((await res.json()) as { error: string }).error, "bad_target");
    }
    assert.equal(dfs.sent.length, 0);
    assert.equal((await route.GET(req(`/api/geo/ai-visibility/mentions?property=${encodeURIComponent(PROPERTY)}&target=${encodeURIComponent("not a domain")}`))).status, 400);
    assert.equal((await post({ ...ask(), target: "   " })).status, 200, "blank is no target: the property, as ever");
  });

  it("a NUL in the Brand box is not paid for and then failed: it never reaches DataForSEO", async () => {
    const dfs = fakeDfs(answerer({ brand: () => [item("clean brand")] }));
    off = dfs.off;
    const plan = planMentions({ domain: "nul.example", brand: "Nu\u0000l", rows: 100, platforms: ["chat_gpt"] });
    const res = await post({ property: "sc-domain:nul.example", target: "", brand: "Nu\u0000l", rows: 100, platforms: ["chat_gpt"], locationName: "United States", languageCode: "en", approved: plan.total });
    assert.equal(res.status, 200);
    assert.ok(!JSON.stringify(dfs.sent).includes("\\u0000"));
    assert.equal((dfs.sent[1].body.target as { keyword: string }[])[0].keyword, "Nu l");
  });
});

describe("a paid result is never thrown away", () => {
  it("the rows can't be written: the run comes back with its real cost and a plain line, not an upstream error", async () => {
    const dfs = fakeDfs(answerer({ domain: () => [item("paid row")] }));
    off = dfs.off;
    const plan = planMentions({ domain: "unsaved.example", brand: "Svc", rows: 100, platforms: ["chat_gpt"] });
    await db.query("ALTER TABLE aivis_db_mentions RENAME TO aivis_db_mentions_away");
    const errors = console.error;
    console.error = () => undefined;
    try {
      const res = await post({ property: "sc-domain:unsaved.example", target: "", brand: "Svc", rows: 100, platforms: ["chat_gpt"], locationName: "United States", languageCode: "en", approved: plan.total });
      assert.equal(res.status, 200, "not a 502: DataForSEO answered");
      const { run } = (await res.json()) as { run: { cost: number; rowsGot: number; rowsNew: number; unsaved?: string; failed: string[] } };
      assert.ok(Math.abs(run.cost - 0.201) < 1e-9, String(run.cost));
      assert.equal(run.rowsGot, 1);
      assert.equal(run.rowsNew, 0);
      assert.match(String(run.unsaved), /charged for 1 rows, but they could not be saved on this computer/);
    } finally {
      console.error = errors;
      await db.query("ALTER TABLE aivis_db_mentions_away RENAME TO aivis_db_mentions");
    }
    const last = (await runSummary("unsaved.example", "unsaved.example")).last;
    assert.match(String(last?.unsaved), /could not be saved/, "the record says so later too");
  });

  it("the record can't be written: the rows are in, and the run still comes back", async () => {
    const dfs = fakeDfs(answerer({ domain: () => [item("record row")] }));
    off = dfs.off;
    const plan = planMentions({ domain: "norecord.example", brand: "Svc", rows: 100, platforms: ["chat_gpt"] });
    await db.query("ALTER TABLE aivis_db_mention_runs RENAME TO aivis_db_mention_runs_away");
    const errors = console.error;
    console.error = () => undefined;
    try {
      const res = await post({ property: "sc-domain:norecord.example", target: "", brand: "Svc", rows: 100, platforms: ["chat_gpt"], locationName: "United States", languageCode: "en", approved: plan.total });
      assert.equal(res.status, 200);
      assert.equal(((await res.json()) as { run: { rowsNew: number } }).run.rowsNew, 1);
    } finally {
      console.error = errors;
      await db.query("ALTER TABLE aivis_db_mention_runs_away RENAME TO aivis_db_mention_runs");
    }
    assert.equal((await storedStats("norecord.example", "norecord.example")).rows, 1);
  });
});

describe("rows are kept and bounded", () => {
  const who = whoOf("keep.example", "Keep");
  const rec = (q: string, over: Record<string, unknown> = {}) => recordOf(item(q, over), "chat_gpt", who)!;

  it("an emoji cut by the clip is stored, not refused by Postgres", async () => {
    const out = await upsertMentions("keep-emoji", "keep.example", [rec(`${"q".repeat(699)}😀`, { sources: [{ url: "https://a.com", title: `${"t".repeat(199)}😀` }], fan_out_queries: [`${"f".repeat(199)}😀`] })]);
    assert.equal(out.fresh, 1);
  });

  it("a refresh updates a row, keeps its first_seen, and keeps rows it didn't return", async () => {
    await upsertMentions("keep", "keep.example", [rec("one", { ai_search_volume: 10 }), rec("two")], new Date("2026-01-01T00:00:00Z"));
    const again = await upsertMentions("keep", "keep.example", [rec("ONE ", { ai_search_volume: 20 })], new Date("2026-06-01T00:00:00Z"));
    assert.equal(again.fresh, 0, "same folded question: not new");
    const [one] = await mentionDetail("keep", "keep.example", "one", "chatgpt");
    assert.equal(one.aiSearchVolume, 20);
    assert.equal(one.firstSeen, "2026-01-01T00:00:00.000Z");
    assert.equal(one.lastSeen, "2026-06-01T00:00:00.000Z");
    assert.equal((await mentionDetail("keep", "keep.example", "two", "chatgpt")).length, 1, "not returned this time, still kept");
    assert.deepEqual((await storedQuestions("keep", "keep.example")).sort(), ["ONE", "two"]);
  });

  it("past the cap, the least recently returned go first, and of those the least volume", async () => {
    const seed = async (n: number, at: string, volume: (i: number) => number, prefix: string) => {
      for (let i = 0; i < n; i += 500) {
        const rows = Array.from({ length: Math.min(500, n - i) }, (_, j) => recordOf(item(`${prefix} ${i + j}`, { answer: "", ai_search_volume: volume(i + j), monthly_searches: [] }), "google", who)!);
        await upsertMentions("cap", "keep.example", rows, new Date(at));
      }
    };
    await seed(MENTION_ROWS_KEPT, "2026-01-01T00:00:00Z", (i) => i, "old");
    const out = await upsertMentions("cap", "keep.example", [rec("newest")], new Date("2026-02-01T00:00:00Z"));
    assert.equal(out.dropped, 1);
    const stats = await storedStats("cap", "keep.example");
    assert.equal(stats.rows, MENTION_ROWS_KEPT);
    assert.equal((await mentionDetail("cap", "keep.example", "old 0", "google")).length, 0, "the least volume of the oldest made way");
    assert.equal((await mentionDetail("cap", "keep.example", "newest", "chatgpt")).length, 1);
  });

  it("stores a row and keeps its details across a run's retry: summary, brands, months", async () => {
    const dfs = fakeDfs(answerer({ domain: () => [item("summary row")] }));
    off = dfs.off;
    const plan = planMentions({ domain: "summary.example", brand: "Svc", rows: 100, platforms: ["chat_gpt"], brands: true, history: true, now: new Date() });
    assert.equal((await post({ property: "sc-domain:summary.example", target: "", brand: "Svc", rows: 100, platforms: ["chat_gpt"], locationName: "United States", languageCode: "en", brands: true, history: true, approved: plan.total })).status, 200);
    const s = await runSummary("summary.example", "summary.example");
    assert.equal(s.last?.rowsGot, 1);
    assert.equal(s.extras.brands?.rows.length, 5);
    assert.equal(s.extras.history[0].platform, "chat_gpt");
    assert.equal(s.extras.history[0].months.length, 12);
    const page = await (await route.GET(req(`/api/geo/ai-visibility/mentions?property=${encodeURIComponent("sc-domain:summary.example")}`))).json();
    assert.equal(page.last.rowsGot, 1);
  });

  it("a call that fails keeps what the others returned, and says which; if all fail nothing is claimed", async () => {
    const dfs = fakeDfs((path, body) => {
      if ((body.target as { keyword?: string }[]).some((t) => t.keyword)) return { status_code: 20000, cost: 0, tasks: [{ status_code: 40200, status_message: "Payment Required.", cost: 0, result: null }] };
      return answerer({ domain: () => [item("survivor")] })(path, body);
    });
    off = dfs.off;
    const plan = planMentions({ domain: "partial.example", brand: "Svc", rows: 100, platforms: ["chat_gpt"] });
    const res = await post({ property: "sc-domain:partial.example", target: "", brand: "Svc", rows: 100, platforms: ["chat_gpt"], locationName: "United States", languageCode: "en", approved: plan.total });
    const { run } = (await res.json()) as { run: { rowsGot: number; failed: string[] } };
    assert.equal(run.rowsGot, 1);
    assert.match(run.failed[0], /brand name search: 40200 Payment Required/);
    dfs.off();
    const bad = fakeDfs(() => ({ status_code: 20000, cost: 0, tasks: [{ status_code: 50000, status_message: "Down.", result: null }] }));
    off = bad.off;
    const none = await post({ property: "sc-domain:partial2.example", target: "", brand: "Svc", rows: 100, platforms: ["chat_gpt"], locationName: "United States", languageCode: "en", approved: plan.total });
    assert.equal(none.status, 502);
  });
});

describe("they join the merged table", () => {
  const who = whoOf("merge.example", "Merge");
  const rec = (q: string, over: Record<string, unknown> = {}) => recordOf(item(q, over), "chat_gpt", who)!;
  const SCOPE = "merge-brain";

  it("same dedupe with a keyword check and with a report's prompts; Source tags; New; detail flag; sorts", async () => {
    await upsertMentions(SCOPE, "merge.example", [rec("Both Found", { sources: [{ url: "https://merge.example/p", domain: "merge.example", rank: 3 }], ai_search_volume: 700 }), rec("fetched only", { answer: "Merge is named.", ai_search_volume: 50, first_response_at: "2025-09-01 00:00:00 +00:00", last_response_at: "2026-09-01 00:00:00 +00:00" })]);
    await db.query(
      `INSERT INTO aivis_mentions (scope, target, key, keyword, platform, cited, named, position, url, excerpt, first_found, last_seen) VALUES
        ($1,'merge.example','both found','both found','chatgpt',false,true,null,null,'x','2026-03-01T00:00:00Z','2026-10-20T00:00:00Z'),
        ($1,'merge.example','check only','check only','gemini',false,true,null,null,'y','2026-03-01T00:00:00Z','2026-10-20T00:00:00Z')`,
      [SCOPE],
    );
    const database = [{ question: "report only", platform: "ChatGPT", model: "m", volume: 9, cited: false, citedUrl: "", position: null, sources: 1 }, { question: "fetched only", platform: "ChatGPT", model: "older", volume: 1, cited: false, citedUrl: "", position: null, sources: 1 }];
    const t = await mentionsTable(SCOPE, "merge.example", { database, size: 50 });
    assert.equal(t.rows.length, 4, "a question and platform family is one row, whichever sources it came from");
    const by = new Map(t.rows.map((r) => [r.question.toLowerCase(), r]));
    const both = by.get("both found")!;
    assert.equal(both.found, "both");
    assert.equal(both.hasDetail, true);
    assert.equal(both.cited, true);
    assert.equal(both.named, true);
    assert.equal(both.position, 3);
    assert.equal(both.citedUrl, "https://merge.example/p");
    assert.equal(both.volume, 700);
    assert.equal(both.fkey, "both found");
    assert.equal(both.fam, "chatgpt");
    const fetched = by.get("fetched only")!;
    assert.equal(fetched.found, "database");
    assert.equal(fetched.model, "gpt-5", "the fetched row, richer than the report's prompt");
    assert.equal(fetched.named, true);
    assert.equal(fetched.hasDetail, true);
    assert.equal(by.get("report only")!.hasDetail, false);
    const check = by.get("check only")!;
    assert.equal(check.found, "check");
    assert.equal(check.isNew, true);
    assert.deepEqual({ total: t.counts.total, fresh: t.counts.fresh, own: t.counts.own, fetched: t.counts.fetched, rows: t.counts.rows }, { total: 2, fresh: 1, own: 2, fetched: 2, rows: 4 });
    // Without a report the fetched rows are the database: a check's find they lack is still New.
    const none = await mentionsTable(SCOPE, "merge.example", { database: null });
    assert.equal(none.counts.database, true);
    assert.equal(none.rows.find((r) => r.question === "check only")?.isNew, true);
    const byVolume = await mentionsTable(SCOPE, "merge.example", { database, sort: "volume", dir: "desc" });
    assert.equal(byVolume.rows[0].question, "Both Found");
    const byFirst = await mentionsTable(SCOPE, "merge.example", { database, sort: "first", dir: "asc" });
    assert.equal(byFirst.rows[0].question, "fetched only", "DataForSEO's first answer, the oldest");
    const byLast = await mentionsTable(SCOPE, "merge.example", { database, sort: "last", dir: "desc" });
    assert.equal(byLast.rows[0].lastSeen, "2026-10-20T00:00:00.000Z");
    const chat = await mentionsTable(SCOPE, "merge.example", { database, family: "chatgpt" });
    assert.ok(chat.rows.every((r) => r.fam === "chatgpt"));
  });

  it("one page of 5,000 fetched rows and 6,200 check finds stays well under a second or two (one pass, no planner statistics)", async () => {
    const big = "merge-big";
    for (let i = 0; i < 5000; i += 500) {
      await upsertMentions(big, "merge.example", Array.from({ length: 500 }, (_, j) => recordOf(item(`q ${i + j}`, { answer: "A".repeat(4000), sources: Array.from({ length: 10 }, (_, k) => ({ url: `https://s${k}.example/page`, snippet: "S".repeat(200), title: "T".repeat(100) })) }), "chat_gpt", who)!), new Date());
    }
    for (let i = 0; i < 6200; i += 500) {
      const params: unknown[] = [];
      const vals = Array.from({ length: Math.min(500, 6200 - i) }, (_, j) => {
        params.push(`q ${i + j}`);
        return `('${big}','merge.example',$${params.length},$${params.length},'chatgpt',false,true,'',now(),now())`;
      });
      await db.query(`INSERT INTO aivis_mentions (scope, target, key, keyword, platform, cited, named, excerpt, first_found, last_seen) VALUES ${vals.join(",")}`, params);
    }
    const started = performance.now();
    const page = await mentionsTable(big, "merge.example", { database: null, sort: "volume", dir: "desc", size: 50 });
    const took = performance.now() - started;
    assert.ok(took < 2500, `one page took ${Math.round(took)} ms`);
    assert.equal(page.rows.length, 50);
    assert.equal(page.counts.rows, 6200);
    assert.equal(page.counts.fetched, 5000);
    assert.ok(page.rows.every((r) => r.found === "both"));
  });

  it("the table route works with no keyword set at all, and a picked report", async () => {
    await upsertMentions("noset.example", "noset.example", [rec("from fetch only")]);
    const res = await tableRoute.GET(req(`/api/geo/ai-visibility/track/mentions?property=${encodeURIComponent("sc-domain:noset.example")}`));
    const json = (await res.json()) as { counts: { fetched: number; rows: number }; rows: { question: string }[] };
    assert.equal(json.counts.fetched, 1);
    assert.equal(json.rows[0].question, "from fetch only");
    const head = await (await route.GET(req(`/api/geo/ai-visibility/mentions?property=${encodeURIComponent("sc-domain:noset.example")}&view=headline`))).json();
    assert.equal(head.stored.rows, 1);
    assert.equal(head.report, null);
  });
});

describe("Query Fan-Out gets ChatGPT's searches, free", () => {
  it("as ChatGPT, with the row's brand state, only for the user's own site, and a re-run counts once", async () => {
    const domainRow = item("what is svc", { sources: [{ url: "https://fan.example/a", domain: "fan.example" }], fan_out_queries: ["svc pricing", "svc reviews"] });
    const namedRow = item("best tools", { answer: "Fan is great.", fan_out_queries: ["top tools 2026", { query: "object shape" }] });
    const absentRow = item("unrelated", { fan_out_queries: ["unrelated search"] });
    const googleRow = item("google one", { platform: "google", fan_out_queries: ["never recorded"] });
    const dfs = fakeDfs(answerer({ domain: () => [domainRow, googleRow], brand: () => [namedRow, absentRow] }));
    off = dfs.off;
    const plan = planMentions({ domain: "fan.example", brand: "Fan", rows: 100, platforms: ["chat_gpt"] });
    const body = { property: "sc-domain:fan.example", target: "", brand: "Fan", rows: 100, platforms: ["chat_gpt"], locationName: "United States", languageCode: "en", approved: plan.total };
    assert.equal((await post(body)).status, 200);
    const hits = await listHits("fan.example");
    const by = new Map(hits.map((h) => [h.query, h]));
    assert.equal(by.get("svc pricing")?.brand, "cited");
    assert.equal(by.get("svc pricing")?.engine, "chatgpt");
    assert.equal(by.get("svc pricing")?.keyword, "what is svc");
    assert.equal(by.get("top tools 2026")?.brand, "named");
    assert.equal(by.get("object shape")?.brand, "named");
    assert.equal(by.get("unrelated search")?.brand, "absent");
    assert.equal(by.has("never recorded"), false, "ChatGPT's only");

    // A competitor's answers say nothing about the user's brand.
    const competitor = planMentions({ domain: "rival.example", brand: "Rival", rows: 100, platforms: ["chat_gpt"] });
    assert.equal((await post({ property: "sc-domain:fan.example", target: "rival.example", brand: "Rival", rows: 100, platforms: ["chat_gpt"], locationName: "United States", languageCode: "en", approved: competitor.total })).status, 200);
    assert.equal((await listHits("fan.example")).length, hits.length);
    assert.ok((await storedStats("fan.example", "rival.example")).rows > 0, "its rows are stored under the competitor");
  });
});

describe("upgrading a data dir from before these tables", () => {
  it("the migration only adds: every row of what existed stays, and running it again changes nothing", async () => {
    // A private database that really goes through the app's migrate(), put in the state an older version left it in:
    // no new tables, a row in each thing a user has.
    const dir = path.join(scratch, "upgrade-data");
    const first = await openDatabaseAt(dir);
    await first.handle.query("DROP TABLE aivis_db_mentions");
    await first.handle.query("DROP TABLE aivis_db_mention_runs");
    await first.handle.query("DROP TABLE aivis_mention_state");
    await first.handle.query("ALTER TABLE aivis_mentions DROP COLUMN origins");
    await first.handle.query(`INSERT INTO history (id, tool, query, location, language, title, subtitle, data, created_at, scope) VALUES ('upgrade-1','aivis','up.example::up::united states::en','United States','en','up.example','Score 1','{"bundle":{"domain":"up.example","brand":"up","combined":{"mentions":7}}}'::jsonb,'2026-10-24T00:00:00Z','up.example')`);
    await first.handle.query(`INSERT INTO aivis_mentions (scope, target, key, keyword, platform, cited, named, excerpt) VALUES ('up.example','up.example','k','k','chatgpt',true,false,'')`);
    await first.handle.query(`INSERT INTO fanout_queries (scope, qkey, query, engine, kw_key, keyword) VALUES ('up.example','q','q','chatgpt','k','k')`);
    await first.close();
    for (let i = 0; i < 2; i++) {
      const db2 = await openDatabaseAt(dir);
      const { rows } = await db2.handle.query<{ a: number; b: number; c: number; m: number; r: number; s: number; mentions: string; origins: number }>(
        `SELECT (SELECT count(*)::int FROM history WHERE id='upgrade-1') a, (SELECT count(*)::int FROM aivis_mentions) b, (SELECT count(*)::int FROM fanout_queries) c,
                (SELECT count(*)::int FROM aivis_db_mentions) m, (SELECT count(*)::int FROM aivis_db_mention_runs) r, (SELECT count(*)::int FROM aivis_mention_state) s,
                (SELECT data->'bundle'->'combined'->>'mentions' FROM history WHERE id='upgrade-1') mentions,
                (SELECT origins FROM aivis_mentions LIMIT 1) origins`,
      );
      assert.deepEqual(rows[0], { a: 1, b: 1, c: 1, m: 0, r: 0, s: 0, mentions: "7", origins: 1 }, `opening ${i + 1}: the new tables are there and empty, nothing else moved, and a mention from before is a keyword check's`);
      await db2.close();
    }
  });

  it("a report as an older version saved it opens, and its merged table reads", async () => {
    await db.query(`INSERT INTO history (id, tool, query, location, language, title, subtitle, data, created_at, scope) VALUES ('old-report','aivis','old.example::old::united states::en','United States','en','old.example','Score 1',$1::jsonb,'2026-10-24T00:00:00Z','old.example')`, [
      JSON.stringify({ bundle: { domain: "old.example", brand: "old", locationName: "United States", languageCode: "en", google: { prompts: [{ question: "an old prompt", platform: "Google AI", model: "aio", volume: 3, cited: true, citedUrl: "https://old.example/", position: 1, sources: 2 }] }, chatgpt: { prompts: [] }, combined: { mentions: 7, citations: 6, citedPages: 2, audience: 10, prompts: [{}] } } }),
    ]);
    const page = await (await (await import("../../../../app/api/geo/ai-visibility/route")).GET(req("/api/geo/ai-visibility?domain=old.example"))).json();
    assert.equal(page.found, true);
    assert.deepEqual([page.reports[0].mentions, page.reports[0].citations, page.reports[0].citedPages], [7, 6, 2]);
    const table = await mentionsTable("old.example", "old.example", {});
    assert.equal(table.rows[0].question, "an old prompt");
    const head = await (await route.GET(req(`/api/geo/ai-visibility/mentions?property=${encodeURIComponent("sc-domain:old.example")}&view=headline`))).json();
    assert.equal(head.report.mentions, 7);
  });
});
