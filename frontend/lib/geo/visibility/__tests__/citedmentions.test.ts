// A keyword check whose answer CITES the site (CheckFacts c) is a mention, even when the answer
// never names the brand, and cited wins over named. On a REAL PGlite with the simulated DataForSEO queue
// (./fakeDfs), nothing paid and the network off:
//  - a cited-only answer is saved to aivis_mentions with its cited URL, position and excerpt, the moment its
//    result is saved and by the findings pass;
//  - it is counted in every count: the Mentions tab's table and counts (cited / named split), the Overview's
//    headline, the report's platform numbers, the Results rows, the exports, the search, the family filter,
//    and the Mention Keywords list of what the checks found cited;
//  - it stays after pruneOldChecks and after every check row is gone (it lives in the database, not memory);
//  - gone_at is set only when a later check of the same keyword × platform neither cites nor names, and a
//    later citation brings it back;
//  - a subdomain site counts only its own citations, unless its opt-in counts the main domain;
//  - checks saved before the findings pass are brought in once;
//  - a merged row reads "Cited" only while a platform still cites (a citation a later check lost doesn't).
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { connectSites, db } from "./setup";
import { FakeDfs, type Platform, type Scenario } from "./fakeDfs";

const store = await import("../store");
const runner = await import("../runner");
const findings = await import("../findings");
const views = await import("../views");
const { setViewRun } = await import("../setview");
const { mergeKeywords, brandTermsFor } = await import("../keywords");
const { STATE, STATE_LABEL } = await import("../types");
const { recordCheckMention } = await import("../../mentions/local");
const { mentionHeadline } = await import("../../mentions/headline");
const { MENTION_CSV_HEADERS, mentionCsvRow } = await import("../../mentions/csv");
const { setCountsMain } = await import("../../siteOption");
const { forgetSiteOptions } = await import("../../owns");
const route = await import("../../../../app/api/geo/ai-visibility/track/mentions/route");
const exportRoute = await import("../../../../app/api/geo/ai-visibility/track/mentions/export/route");

const BRAND = "kelmio";
/** An answer that never says the brand or the domain: only its sources can make it a mention. */
const SILENT = "An answer that recommends a few good guides.";
const NAMING = "Kelmio explains it well.";

async function makeSet(scope: string, target: string, keywords: string[]) {
  const set = await store.ensureSet({ scope, target, own: true, brand: BRAND });
  const rows = mergeKeywords(new Map(), keywords.map((keyword, i) => ({ keyword, source: "gsc" as const, impressions: 1000 - i, clicks: 5, position: 4 })), brandTermsFor(target, BRAND));
  await store.saveKeywords(set.id, [...rows.values()]);
  return (await store.getSetById(set.id))!;
}

function useFake(scenario: (p: Platform, k: string) => Scenario) {
  let clock = 1_000_000;
  runner.setRunnerTestDeps({
    transport: new FakeDfs(scenario),
    languages: (async () => null) as never,
    sleep: async () => {
      clock += 1000;
      await new Promise((r) => setImmediate(r));
    },
    now: () => clock,
    pollMs: { standard: 1000, priority: 1000 },
    staleMs: { standard: 60 * 60_000, priority: 60 * 60_000 },
    lostMs: { standard: 60 * 60_000, priority: 60 * 60_000 },
    answer: async () => ({ answer: "", sources: [], cost: 0 }),
  });
}

async function until(fn: () => Promise<boolean>, what: string, ms = 20_000) {
  const start = Date.now();
  while (!(await fn())) {
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** Every keyword of the set on these platforms, checked again even when it already was. */
async function runAll(setId: string, platforms: Platform[]) {
  const set = (await store.getSetById(setId))!;
  const keywords = await store.loadKeywords(set.id);
  const plan = await runner.planRun(
    { keywords, filter: {}, selection: { mode: "all", top: 100 }, kind: "all", platforms, queue: "standard", languageCode: "en", skipChecked: false },
    { languages: (async () => null) as never },
  );
  const id = await runner.startRun({ set, plan, platforms, queue: "standard", locationName: "United States", languageCode: "en", kind: "all" });
  await until(async () => {
    const run = await store.getRun(id);
    return !!run && ["done", "stopped", "error", "paused"].includes(run.status) && !runner.getAivisJob(id)?.driving;
  }, "the run to finish");
  assert.equal((await store.getRun(id))!.status, "done");
  // Runs a second apart, so a later sighting is always later.
  await new Promise((r) => setTimeout(r, 15));
  return id;
}

const one = async (scope: string, target: string, key: string, platform: string) => (await findings.listMentions(scope, target)).find((m) => m.key === key && m.platform === platform);

beforeEach(() => runner.forgetJobsForTest());
afterEach(() => runner.setRunnerTestDeps(null));

describe("a keyword check that cites the site without naming it is a mention", () => {
  it("is saved the moment its result is saved, with its cited URL, position and excerpt", async () => {
    const set = await makeSet("cited-now", "kelmio.example", ["best seo tool"]);
    await recordCheckMention({ id: "run-x", scope: set.scope, target: set.target, setId: set.id }, "gemini", "best seo tool", {
      a: true,
      c: true,
      m: false,
      p: 2,
      y: ["https://kelmio.example/guide"],
      d: [{ d: "rival.com", p: 1, u: "https://rival.com/" }, { d: "kelmio.example", p: 2, u: "https://kelmio.example/guide" }],
      x: SILENT,
    });
    const m = await one(set.scope, set.target, "best seo tool", "gemini");
    assert.ok(m, "saved with no findings pass and no page opened");
    assert.deepEqual({ cited: m.cited, named: m.named, position: m.position, url: m.url, excerpt: m.excerpt, gone: m.goneAt }, { cited: true, named: false, position: 2, url: "https://kelmio.example/guide", excerpt: SILENT, gone: null });
    assert.equal(m.keyword, "best seo tool");
  });

  it("is found through a real run, saved per platform, and counted in every count", async () => {
    const set = await makeSet("cited-run", "kelmio.example", ["cited only", "named only", "absent"]);
    useFake((_p, k) =>
      k === "cited only" ? { cite: ["rival.com", "kelmio.example"], text: SILENT } : k === "named only" ? { cite: ["rival.com"], text: NAMING } : { cite: ["rival.com"], text: SILENT },
    );
    const runId = await runAll(set.id, ["ai_mode", "chatgpt", "gemini"]);

    // What the parser saw: cited, never named.
    const facts = await store.factsOfRun(runId);
    for (const f of facts.filter((x) => x.key === "cited only")) {
      assert.deepEqual([f.facts.c, f.facts.m, f.state], [true, false, STATE.cited], f.platform);
      assert.equal(STATE_LABEL[f.state], "Cited");
    }
    assert.equal(STATE_LABEL[STATE.mentioned], "Named", "a CSV never says only a named answer is 'mentioned'");

    // Saved: one row per platform, cited, with the page and its place.
    const saved = (await findings.listMentions(set.scope, set.target)).filter((m) => m.key === "cited only");
    assert.deepEqual(saved.map((m) => m.platform).sort(), ["ai_mode", "chatgpt", "gemini"]);
    for (const m of saved) {
      assert.equal(m.cited, true);
      assert.equal(m.named, false);
      assert.equal(m.position, 2);
      assert.equal(m.url, "https://kelmio.example/page-2");
      assert.equal(m.goneAt, null);
    }
    assert.equal((await findings.listMentions(set.scope, set.target)).filter((m) => m.key === "absent").length, 0, "an answer with neither adds nothing");

    // The Mentions tab: the row says Cited, and the counts split cited from named.
    const t = await findings.mentionsTable(set.scope, set.target, { database: null, size: 50 });
    const google = t.rows.find((r) => r.fkey === "cited only" && r.fam === "google")!;
    assert.deepEqual({ cited: google.cited, named: google.named, found: google.found, url: google.citedUrl, position: google.position, gone: google.gone }, { cited: true, named: false, found: "check", url: "https://kelmio.example/page-2", position: 2, gone: false });
    assert.equal(t.rows.find((r) => r.fkey === "cited only" && r.fam === "chatgpt")?.cited, true);
    // cited only: google, chatgpt, gemini (3) · named only: the same three families (3).
    assert.deepEqual({ total: t.counts.total, totalCited: t.counts.totalCited, own: t.counts.own, cited: t.counts.cited, fresh: t.counts.fresh }, { total: 6, totalCited: 3, own: 6, cited: 3, fresh: 0 });

    // A saved AI mentions database report that has the named question only: the cited ones are the "more".
    const database = [{ question: "named only", platform: "ChatGPT", model: "", volume: 10, cited: false, citedUrl: "", position: null, sources: 1 }] as never;
    const withDb = await findings.mentionsTable(set.scope, set.target, { database, size: 50 });
    assert.deepEqual({ fresh: withDb.counts.fresh, freshCited: withDb.counts.freshCited }, { fresh: 5, freshCited: 3 });

    // The Overview's headline reads the same counts.
    const headline = await mentionHeadline(set.scope, set.target);
    assert.deepEqual({ total: headline.own?.total, totalCited: headline.own?.totalCited }, { total: 6, totalCited: 3 });

    // The report's numbers (Overview's platform charts, the Results rows and the CSV): cited, never "absent".
    const view = setViewRun(set, await store.listRuns(set.id, 10));
    const b = await views.built(view);
    for (const p of b.summary.platforms) assert.deepEqual([p.platform, p.cited, p.mentioned, p.absent], [p.platform, 1, 1, 1]);
    const row = views.queryRows(b, { show: "cited" }).find((r) => r.key === "cited only")!;
    assert.equal(row.citedOn, 3);
    assert.equal(row.checks.chatgpt?.s, STATE.cited);

    // Search finds it by its page; each family filter keeps its own.
    const byPage = await findings.mentionsTable(set.scope, set.target, { database: null, q: "page-2" });
    assert.deepEqual(byPage.rows.map((r) => r.fam).sort(), ["chatgpt", "gemini", "google"]);
    assert.equal((await findings.mentionsTable(set.scope, set.target, { database: null, family: "google" })).rows.filter((r) => r.cited).length, 1);
    assert.equal((await findings.mentionsTable(set.scope, set.target, { database: null, family: "chatgpt" })).rows.filter((r) => r.cited).length, 1);

    // The export: "Cites you" yes, not named.
    const exported: ReturnType<typeof mentionCsvRow>[] = [];
    for await (const batch of findings.exportMentions(set.scope, set.target, {})) exported.push(...batch.rows.map(mentionCsvRow));
    const col = (name: string) => MENTION_CSV_HEADERS.indexOf(name);
    const cells = exported.filter((r) => r[0] === "cited only");
    assert.equal(cells.length, 3);
    for (const r of cells) assert.deepEqual([r[col("Cites you")], r[col("Named")]], ["yes", ""]);

    // The Mention Keywords list of what the checks still find citing you: the cited ones only.
    const ownCited = await findings.mentionsTable(set.scope, set.target, { database: null, ownCited: true, size: 50 });
    assert.deepEqual(ownCited.rows.map((r) => `${r.fkey}|${r.fam}`).sort(), ["cited only|chatgpt", "cited only|gemini", "cited only|google"]);
    assert.equal(ownCited.total, 3);
    const ownCitedGoogle = await findings.mentionsTable(set.scope, set.target, { database: null, ownCited: true, family: "google" });
    assert.deepEqual(ownCitedGoogle.rows.map((r) => r.fkey), ["cited only"]);
  });

  it("stays saved after pruneOldChecks and after every check row is gone", async () => {
    const set = await makeSet("cited-prune", "kelmio.example", ["kept citation"]);
    useFake(() => ({ cite: ["kelmio.example"], text: SILENT }));
    const first = await runAll(set.id, ["chatgpt"]);
    const before = await one(set.scope, set.target, "kept citation", "chatgpt");
    assert.ok(before?.cited);
    // Four more runs: the first run's rows are past the newest three and get pruned.
    for (let i = 0; i < 4; i++) await runAll(set.id, ["chatgpt"]);
    assert.equal((await db.query("SELECT 1 FROM aivis_checks WHERE run_id=$1", [first])).rows.length, 0, "the first run's rows were pruned");
    const after = await one(set.scope, set.target, "kept citation", "chatgpt");
    assert.equal(after?.cited, true);
    assert.equal(after?.firstFound, before.firstFound, "first found is kept");
    // Every check row gone (as if pruned away entirely): the mention is in its own table.
    const runs = await store.listRuns(set.id, 50);
    await db.query("DELETE FROM aivis_checks WHERE run_id = ANY($1::text[])", [runs.map((r) => r.id)]);
    const kept = await one(set.scope, set.target, "kept citation", "chatgpt");
    assert.deepEqual({ cited: kept?.cited, url: kept?.url, gone: kept?.goneAt }, { cited: true, url: "https://kelmio.example/page-1", gone: null });
    assert.equal((await findings.mentionSummary(set.scope, set.target)).totalCited, 1);
  });

  it("goes 'gone' only when a later check of the same keyword and platform neither cites nor names, and comes back when cited again", async () => {
    const set = await makeSet("cited-gone", "kelmio.example", ["moving target"]);
    // 1: cited (not named) on both platforms.
    useFake(() => ({ cite: ["kelmio.example", "rival.com"], text: SILENT }));
    await runAll(set.id, ["chatgpt", "gemini"]);
    const first = (await one(set.scope, set.target, "moving target", "gemini"))!;
    // 2: ChatGPT only names it now; Gemini has neither.
    useFake((p) => (p === "chatgpt" ? { cite: ["rival.com"], text: NAMING } : { cite: ["rival.com"], text: SILENT }));
    await runAll(set.id, ["chatgpt", "gemini"]);
    let chat = (await one(set.scope, set.target, "moving target", "chatgpt"))!;
    let gem = (await one(set.scope, set.target, "moving target", "gemini"))!;
    assert.deepEqual({ cited: chat.cited, named: chat.named, gone: chat.goneAt }, { cited: false, named: true, gone: null }, "named is still a mention: not gone");
    assert.ok(gem.goneAt, "neither cited nor named: gone");
    assert.equal(gem.lastSeen, first.lastSeen, "last seen stays at the last time it was found");
    assert.equal(gem.cited, true, "it keeps what it was");
    // The merged row for Gemini says so; ChatGPT's reads Named, not Cited.
    let t = await findings.mentionsTable(set.scope, set.target, { database: null });
    assert.equal(t.rows.find((r) => r.fam === "gemini")?.gone, true);
    assert.deepEqual([t.rows.find((r) => r.fam === "chatgpt")?.cited, t.rows.find((r) => r.fam === "chatgpt")?.named], [false, true]);
    assert.deepEqual({ total: t.counts.total, totalCited: t.counts.totalCited }, { total: 1, totalCited: 0 });
    // 3: both cite again, without naming: Gemini's mention comes back, ChatGPT's is cited again.
    useFake(() => ({ cite: ["rival.com", "kelmio.example"], text: SILENT }));
    await runAll(set.id, ["chatgpt", "gemini"]);
    chat = (await one(set.scope, set.target, "moving target", "chatgpt"))!;
    gem = (await one(set.scope, set.target, "moving target", "gemini"))!;
    assert.deepEqual({ cited: chat.cited, named: chat.named, gone: chat.goneAt, position: chat.position }, { cited: true, named: false, gone: null, position: 2 });
    assert.deepEqual({ cited: gem.cited, gone: gem.goneAt, first: gem.firstFound }, { cited: true, gone: null, first: first.firstFound });
    t = await findings.mentionsTable(set.scope, set.target, { database: null });
    assert.deepEqual({ total: t.counts.total, totalCited: t.counts.totalCited }, { total: 2, totalCited: 2 });
  });

  it("a subdomain site counts only its own citations, unless its option counts the main domain", async () => {
    const set = await makeSet("cited-sub", "blog.kelmio.example", ["main cited", "own cited", "sibling cited"]);
    const scenario = (_p: Platform, k: string): Scenario => ({ cite: [k === "main cited" ? "kelmio.example" : k === "own cited" ? "blog.kelmio.example" : "shop.kelmio.example"], text: SILENT });
    useFake(scenario);
    await runAll(set.id, ["chatgpt"]);
    let saved = (await findings.listMentions(set.scope, set.target)).map((m) => m.key);
    assert.deepEqual(saved, ["own cited"], "the main domain and its other subdomains aren't this site");
    try {
      await setCountsMain("blog.kelmio.example", true);
      forgetSiteOptions();
      useFake(scenario);
      await runAll(set.id, ["chatgpt"]);
      saved = (await findings.listMentions(set.scope, set.target)).map((m) => m.key).sort();
      assert.deepEqual(saved, ["main cited", "own cited"], "with the option, the main domain counts; its other subdomains never do");
      assert.equal((await one(set.scope, set.target, "main cited", "chatgpt"))?.url, "https://kelmio.example/page-1");
    } finally {
      await setCountsMain("blog.kelmio.example", false);
      forgetSiteOptions();
    }
  });

  it("checks saved before the findings pass existed are brought in once", async () => {
    const set = await makeSet("cited-backfill", "kelmio.example", ["old check"]);
    const id = await store.createRun({
      setId: set.id, scope: set.scope, target: set.target, brand: BRAND, queue: "standard", platforms: ["ai_overview"], locationName: "United States", languageCode: "en", kind: "all", keywordCount: 1, estimate: 0, models: {},
      checks: [{ platform: "ai_overview", key: "old check", status: "pending" }],
    });
    // Saved the way an older build saved it: the check row only (no recordCheckMention).
    await store.saveResult(id, "ai_overview", "old check", { a: true, c: true, m: false, p: 3, y: ["https://kelmio.example/old"], d: [], x: SILENT }, STATE.cited);
    await store.setRunStatus(id, "done", { finished: true });
    assert.equal((await findings.listMentions(set.scope, set.target)).length, 0);
    const pass = await findings.recordFindings(set.id);
    assert.equal(pass.mentions, 1);
    const m = (await one(set.scope, set.target, "old check", "ai_overview"))!;
    assert.deepEqual({ cited: m.cited, named: m.named, position: m.position, url: m.url }, { cited: true, named: false, position: 3, url: "https://kelmio.example/old" });
    assert.equal((await findings.recordFindings(set.id)).runs, 0, "once");
    assert.equal((await db.query("SELECT 1 FROM aivis_mentions WHERE scope=$1 AND target=$2", [set.scope, set.target])).rows.length, 1);
  });
});

describe("the merged row says Cited only while a platform still cites", () => {
  const seed = async (scope: string, rows: { key: string; platform: string; cited: boolean; named: boolean; gone?: boolean; position?: number | null }[]) => {
    for (const r of rows)
      await db.query(
        `INSERT INTO aivis_mentions (scope, target, key, keyword, platform, cited, named, position, url, excerpt, first_found, last_seen, gone_at)
         VALUES ($1,$1,$2,$2,$3,$4,$5,$6,$7,'an excerpt','2026-11-01T10:00:00Z','2026-11-02T10:00:00Z',$8)`,
        [scope, r.key, r.platform, r.cited, r.named, r.position ?? null, r.cited ? `https://${scope}/${r.key.replace(/\s+/g, "-")}` : null, r.gone ? "2026-11-03T10:00:00Z" : null],
      );
  };

  it("a citation a later check lost doesn't make a named row read Cited; cited wins over named; a row every platform lost keeps what it was", async () => {
    const scope = "merged-cited.example";
    await seed(scope, [
      // Google: AI Mode cited it once (gone since), AI Overviews still names it.
      { key: "lost citation", platform: "ai_mode", cited: true, named: false, gone: true, position: 1 },
      { key: "lost citation", platform: "ai_overview", cited: false, named: true },
      // Google: one platform cites, the other names: Cited.
      { key: "both kinds", platform: "ai_mode", cited: false, named: true },
      { key: "both kinds", platform: "ai_overview", cited: true, named: false, position: 4 },
      // Every platform lost it: it keeps what it was, and is gone.
      { key: "all gone", platform: "chatgpt", cited: true, named: false, gone: true, position: 2 },
    ]);
    const t = await findings.mentionsTable(scope, scope, { database: null, size: 50 });
    const row = (k: string) => t.rows.find((r) => r.fkey === k)!;
    assert.deepEqual([row("lost citation").cited, row("lost citation").named, row("lost citation").gone], [false, true, false]);
    assert.deepEqual([row("both kinds").cited, row("both kinds").position, row("both kinds").citedUrl], [true, 4, `https://${scope}/both-kinds`]);
    assert.deepEqual([row("all gone").cited, row("all gone").gone], [true, true]);
    assert.deepEqual({ total: t.counts.total, totalCited: t.counts.totalCited, own: t.counts.own }, { total: 2, totalCited: 1, own: 3 });
    const listed = await findings.mentionsTable(scope, scope, { database: null, ownCited: true });
    assert.deepEqual(listed.rows.map((r) => r.fkey), ["both kinds"], "only what the checks still find citing you");
  });
});

describe("the Mentions routes: cited=own and the new counts", () => {
  const scope = "cited-route.example";
  connectSites(`sc-domain:${scope}`);
  const req = (url: string) => {
    const r = new Request(`http://localhost${url}`);
    return Object.assign(r, { nextUrl: new URL(r.url) }) as unknown as import("next/server").NextRequest;
  };

  it("lists only the rows your checks still find citing you, and its export does too", async () => {
    await db.query(
      `INSERT INTO aivis_mentions (scope, target, key, keyword, platform, cited, named, position, url, excerpt, first_found, last_seen, gone_at) VALUES
        ($1,$1,'cited q','cited q','gemini',true,false,1,'https://${scope}/a','x','2026-11-01','2026-11-02',NULL),
        ($1,$1,'named q','named q','gemini',false,true,NULL,NULL,'x','2026-11-01','2026-11-02',NULL),
        ($1,$1,'gone q','gone q','chatgpt',true,false,2,'https://${scope}/b','x','2026-11-01','2026-11-02','2026-11-03')`,
      [scope],
    );
    const property = encodeURIComponent(`sc-domain:${scope}`);
    const all = (await (await route.GET(req(`/api/geo/ai-visibility/track/mentions?property=${property}`))).json()) as { rows: { question: string }[]; counts: Record<string, number> };
    assert.equal(all.rows.length, 3);
    assert.deepEqual({ total: all.counts.total, totalCited: all.counts.totalCited }, { total: 2, totalCited: 1 });
    const cited = (await (await route.GET(req(`/api/geo/ai-visibility/track/mentions?property=${property}&cited=own`))).json()) as { rows: { question: string; cited: boolean }[]; total: number };
    assert.deepEqual(cited.rows.map((r) => r.question), ["cited q"]);
    assert.equal(cited.total, 1);
    const exported = (await (await exportRoute.GET(req(`/api/geo/ai-visibility/track/mentions/export?property=${property}&cited=own&format=json`))).json()) as { rows: { question: string }[]; total: number };
    assert.deepEqual([exported.rows.map((r) => r.question), exported.total], [["cited q"], 1]);
  });
});
