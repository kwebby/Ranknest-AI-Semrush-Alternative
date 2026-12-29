// history.meta and the audit-runs API against a REAL PGlite in scratch data folders:
//   - migrate() from an empty database, and from one that already holds audit history saved before
//     `meta` existed (the one-time backfill, idempotent on the next boot);
//   - listAuditRuns / getAuditRun / deleteAuditRun / markAuditAnalyzed with Brain isolation,
//     grouping, deltas, paging and the write buffer;
//   - the routes: /api/audit/runs, /api/audit/runs/[id], /api/audit/history (a target that is no
//     domain included), /api/audit/job GET, and the analyze route's same-site guard and its
//     hasAnalysis mark.
// Nothing reaches the network or an AI source: no key is configured, so the analysis is heuristic.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { NextRequest } from "next/server";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-audit-runs-"));
process.env.SEOFY_DATA_DIR = path.join(scratch, "live");
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "no-config.env.local");
for (const key of ["AI_PROVIDER", "AI_MODEL", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "DATAFORSEO_USERNAME", "DATAFORSEO_PASSWORD"]) {
  delete process.env[key];
}

const g = globalThis as typeof globalThis & { __seofyPg?: unknown };
const { PGlite } = await import("@electric-sql/pglite");
const { openDatabaseAt, pg } = await import("../../db/pg");
const { bufferCount } = await import("../../history/buffer");
const { saveHistory } = await import("../../history/store");
const { auditMetaOf, readAuditMeta } = await import("../../history/meta");
const runs = await import("../runs");
const runsRoute = await import("../../../app/api/audit/runs/route");
const runRoute = await import("../../../app/api/audit/runs/[id]/route");
const historyRoute = await import("../../../app/api/audit/history/route");
const jobRoute = await import("../../../app/api/audit/job/route");
const analyzeRoute = await import("../../../app/api/audit/analyze/route");
type AuditReport = import("../types").AuditReport;

// Open the live database and the write buffer NOW, in this file's scratch folder: the runner
// imports the next test file (which points SEOFY_DATA_DIR elsewhere) while these tests run.
const live = (await pg())!;
assert.ok(live, "PGlite should start in the scratch folder");
bufferCount();

after(async () => {
  // Saves and deletes hand work to the Brain on a timer; let it finish before the database goes.
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await live.end().catch(() => undefined);
  rmSync(scratch, { recursive: true, force: true });
});

/* ───────────────────────────── fixtures ───────────────────────────── */

/** A report shaped like a real saved run, with enough pages to be a real-sized payload. */
function report(domain: string, o: Partial<AuditReport> & { durationMs?: number; noCrawl?: boolean } = {}): AuditReport {
  const pages = Array.from({ length: 300 }, (_, i) => ({
    url: `https://${domain}/page-${i}`,
    statusCode: i % 37 === 0 ? 404 : 200,
    bucket: i % 37 === 0 ? "broken" : "healthy",
    depth: i % 4,
    title: `Page ${i} — ${domain}`,
    titleLen: 20,
    metaDescription: "A page about things. ".repeat(4),
    h1Count: 1,
    wordCount: 800 + i,
    indexable: true,
    canonical: `https://${domain}/page-${i}`,
    inSitemap: true,
    linkScore: 0.5,
    inbound: 3,
    issueIds: ["title-too-long", "missing-alt"],
  }));
  const base = {
    target: domain,
    siteUrl: null,
    generatedAt: o.generatedAt ?? new Date().toISOString(),
    demo: false,
    tier: "full",
    pagesCrawled: pages.length,
    buckets: { healthy: 290, broken: 9, issues: 1, redirects: 0, blocked: 0 },
    siteHealth: 80,
    geoScore: 60,
    grade: "Good",
    counts: { errors: 9, warnings: 21, notices: 40 },
    categories: [],
    geoCategories: [],
    hints: [
      {
        id: "title-too-long",
        label: "Title too long",
        severity: "warning",
        category: "content",
        group: "seo",
        why: "Truncated in results.",
        how: "Shorten it.",
        count: 21,
        coverage: 7,
        indexable: 21,
        nonIndexable: 0,
        siteLevel: false,
        sample: [`https://${domain}/page-1`],
      },
    ],
    pages,
    crawl: { jsRendered: true, durationMs: o.durationMs ?? 184_000, source: "crawl4ai" },
    ...o,
  } as unknown as AuditReport & { noCrawl?: boolean; durationMs?: number };
  delete base.noCrawl;
  delete base.durationMs;
  if (o.noCrawl) delete (base as Partial<AuditReport>).crawl;
  return base as AuditReport;
}

let idSeq = 0;
const newId = () => `00000000-0000-4000-8000-${String(++idSeq).padStart(12, "0")}`;

/** An audit row as saveRun writes it, at a chosen time and with or without meta. */
async function seedRun(
  db: { query: (sql: string, params?: unknown[]) => Promise<unknown> },
  r: { domain: string; scope: string; at: string; report?: AuditReport; data?: unknown; meta?: "write" | "none" },
): Promise<string> {
  const id = newId();
  const rep = r.report ?? report(r.domain);
  const data = r.data ?? { report: rep, config: { crawl: { maxPages: 500 } } };
  await db.query(
    `INSERT INTO history (id, tool, query, engine, title, subtitle, data, created_at, scope${r.meta === "write" ? ", meta" : ""})
     VALUES ($1, 'audit', $2, NULL, $2, $3, $4::jsonb, $5, $6${r.meta === "write" ? ", $7::jsonb" : ""})`,
    [
      id,
      r.domain,
      `Health ${rep.siteHealth} · GEO ${rep.geoScore}`,
      JSON.stringify(data),
      r.at,
      r.scope,
      ...(r.meta === "write" ? [JSON.stringify(auditMetaOf(rep))] : []),
    ],
  );
  return id;
}

const ORIGIN = "http://127.0.0.1:7171";
const KW = "sc-domain:kelmio.example";
function request(method: string, url: string, init: { json?: unknown; headers?: Record<string, string>; bare?: boolean } = {}): NextRequest {
  return new NextRequest(`${ORIGIN}${url}`, {
    method,
    headers: {
      host: "127.0.0.1:7171",
      ...(method !== "GET" && !init.bare ? { "content-type": "application/json", origin: ORIGIN, "sec-fetch-site": "same-origin" } : {}),
      ...init.headers,
    },
    body: init.json !== undefined ? JSON.stringify(init.json) : undefined,
  });
}
const params = (id: string) => ({ params: Promise.resolve({ id }) });

/* ───────────────────────────── migrations ───────────────────────────── */

describe("migrate()", () => {
  it("builds history.meta and library_items on an empty database", async () => {
    const dir = path.join(scratch, "empty");
    const { handle, close } = await openDatabaseAt(dir);
    try {
      const cols = await handle.query<{ table_name: string; column_name: string }>(
        `SELECT table_name, column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name IN ('history', 'library_items')`,
      );
      const has = (t: string, c: string) => cols.rows.some((r) => r.table_name === t && r.column_name === c);
      assert.ok(has("history", "meta"));
      assert.ok(has("history", "scope"));
      for (const c of ["id", "seq", "scope", "property", "kind", "title", "origin", "source_kind", "source_id", "file_name", "rel_path", "url", "mime", "bytes", "sha256", "preview", "meta", "status", "pinned", "deleted_at", "created_at", "updated_at"]) {
        assert.ok(has("library_items", c), `library_items.${c}`);
      }
      const idx = await handle.query<{ indexname: string }>("SELECT indexname FROM pg_indexes WHERE tablename = 'library_items'");
      const names = idx.rows.map((r) => r.indexname);
      for (const n of ["idx_library_items_seq", "idx_library_items_scope", "idx_library_items_kind", "idx_library_items_source", "idx_library_items_live_sha"]) {
        assert.ok(names.includes(n), n);
      }
    } finally {
      await close();
    }
  });

  it("backfills meta once for audits saved before the column existed, and leaves it alone after", async () => {
    const dir = path.join(scratch, "upgrade");
    // A database as an older build left it: history without `meta`, holding real audit rows.
    const old = await PGlite.create({ dataDir: dir });
    await old.exec(`
      CREATE TABLE history (
        id TEXT PRIMARY KEY, tool TEXT NOT NULL, query TEXT NOT NULL, engine TEXT, location TEXT,
        language TEXT, title TEXT, subtitle TEXT, data JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      ALTER TABLE history ADD COLUMN scope TEXT;
    `);
    const ids = {
      full: await seedRun(old, { domain: "kelmio.example", scope: "kelmio.example", at: "2026-09-01T10:00:00Z", report: report("kelmio.example", { siteHealth: 71, geoScore: 44, grade: "Fair" }) }),
      analysed: await seedRun(old, {
        domain: "kelmio.example",
        scope: "kelmio.example",
        at: "2026-09-02T10:00:00Z",
        data: { report: report("kelmio.example", { siteHealth: 75 }), analysis: { target: "kelmio.example", seoVerdict: "ok", geoVerdict: "ok", priorities: [], geoActions: [], model: "heuristic" }, config: null },
      }),
      // Saved before `crawl` was recorded: no duration, no crawl source.
      oldShape: await seedRun(old, { domain: "old.example", scope: "", at: "2026-01-05T10:00:00Z", report: report("old.example", { noCrawl: true, tier: "dfs" }) }),
      // A score some build wrote as text, and a duration of 0: both must read as unknown, not fail.
      odd: await seedRun(old, { domain: "odd.example", scope: "", at: "2026-02-05T10:00:00Z", report: report("odd.example", { siteHealth: "82" as unknown as number, durationMs: 0 }) }),
      noReport: await seedRun(old, { domain: "broken.example", scope: "", at: "2026-03-05T10:00:00Z", data: { config: null } }),
    };
    await old.query(
      "INSERT INTO history (id, tool, query, title, data, scope) VALUES ('kw-1', 'keyword', 'seo', 'seo', '{\"rows\":[]}', '')",
    );
    await old.close();

    const first = await openDatabaseAt(dir);
    try {
      const { rows } = await first.handle.query<{ id: string; tool: string; meta: Record<string, unknown> | null }>("SELECT id, tool, meta FROM history");
      const meta = (id: string) => rows.find((r) => r.id === id)?.meta ?? null;
      assert.deepEqual(meta(ids.full), {
        v: 2,
        siteHealth: 71,
        geoScore: 44,
        grade: "Fair",
        pagesCrawled: 300,
        errors: 9,
        warnings: 21,
        notices: 40,
        durationMs: 184000,
        jsRendered: true,
        source: "crawl4ai",
        tier: "full",
        demo: false,
        hasAnalysis: false,
        nothingRead: false,
        unread: 0,
      });
      // The SQL backfill and the JS writer produce the same summary for the same report.
      assert.deepEqual(readAuditMeta(meta(ids.full)), auditMetaOf(report("kelmio.example", { siteHealth: 71, geoScore: 44, grade: "Fair" })));
      assert.equal(meta(ids.analysed)?.hasAnalysis, true);
      assert.equal(meta(ids.oldShape)?.durationMs, null);
      assert.equal(meta(ids.oldShape)?.source, null);
      assert.equal(meta(ids.oldShape)?.tier, "dfs");
      assert.equal(meta(ids.odd)?.siteHealth, null);
      assert.equal(meta(ids.odd)?.durationMs, null);
      assert.equal(meta(ids.odd)?.geoScore, 60);
      assert.deepEqual(meta(ids.noReport), {}, "a row with no report gets an empty summary, so it is never re-read");
      assert.equal(meta("kw-1"), null, "other tools keep no summary");
      // A later save writes its own summary; the next boot must not overwrite it.
      await first.handle.query(`UPDATE history SET meta = '{"v":2,"siteHealth":99}' WHERE id = $1`, [ids.full]);
    } finally {
      await first.close();
    }
    const second = await openDatabaseAt(dir);
    try {
      const { rows } = await second.handle.query<{ meta: Record<string, unknown> }>("SELECT meta FROM history WHERE id = $1", [ids.full]);
      assert.deepEqual(rows[0].meta, { v: 2, siteHealth: 99 });
    } finally {
      await second.close();
    }
  });
});

/* ───────────────────────────── runs ───────────────────────────── */

const at = (day: number) => `2026-09-${String(day).padStart(2, "0")}T12:00:00.000Z`;
const ids: Record<string, string> = {};

describe("audit runs", () => {
  it("seeds runs in three Brains", async () => {
    ids.k1 = await seedRun(live, { domain: "kelmio.example", scope: "kelmio.example", at: at(1), report: report("kelmio.example", { siteHealth: 70, geoScore: 50 }), meta: "write" });
    // Saved before meta existed and not yet backfilled: summarised from its report on read.
    ids.k3 = await seedRun(live, { domain: "kelmio.example", scope: "kelmio.example", at: at(3), report: report("kelmio.example", { siteHealth: 80, geoScore: 55, generatedAt: "2026-09-03T11:59:00.000Z" }), meta: "none" });
    ids.k5 = await seedRun(live, { domain: "kelmio.example", scope: "kelmio.example", at: at(5), report: report("kelmio.example", { siteHealth: 78, geoScore: 60 }), meta: "write" });
    // An ad-hoc domain audited while kelmio.example was selected: kelmio.example's run.
    ids.e4 = await seedRun(live, { domain: "example.org", scope: "kelmio.example", at: at(4), report: report("example.org", { siteHealth: 60, geoScore: 30 }), meta: "write" });
    // kelmio.example audited while other.com was selected: other.com's run.
    ids.k2other = await seedRun(live, { domain: "kelmio.example", scope: "other.com", at: at(2), report: report("kelmio.example", { siteHealth: 10, geoScore: 10 }), meta: "write" });
    ids.o6 = await seedRun(live, { domain: "other.com", scope: "other.com", at: at(6), meta: "write" });
    ids.g7 = await seedRun(live, { domain: "general.example", scope: "", at: at(7), meta: "write" });
    // Through the store, as saveRun does: meta written with the row.
    const rep = report("kelmio.example", { siteHealth: 83, geoScore: 58 });
    ids.k8 = await saveHistory({ tool: "audit", query: "kelmio.example", title: "kelmio.example", dedupe: false, data: { report: rep, config: null }, scope: "kelmio.example", meta: auditMetaOf(rep), trigger: "auto" });
    const { rows } = await live.query<{ meta: Record<string, unknown> }>("SELECT meta FROM history WHERE id = $1", [ids.k8]);
    assert.equal(rows[0].meta.siteHealth, 83);
  });

  it("lists one Brain's runs, grouped by domain, newest domain first, with previous runs and deltas", async () => {
    const list = await runs.listAuditRuns({ scope: "kelmio.example" });
    assert.equal(list.total, 5);
    assert.equal(list.domains, 2);
    assert.deepEqual(list.runs.map((r) => r.id), [ids.k8, ids.k5, ids.k3, ids.k1, ids.e4]);
    const [k8, k5, k3, k1, e4] = list.runs;
    assert.deepEqual(k8.previous, { id: ids.k5, savedAt: at(5), siteHealth: 78, geoScore: 60 });
    assert.deepEqual(k8.delta, { siteHealth: 5, geoScore: -2 });
    assert.deepEqual(k5.delta, { siteHealth: -2, geoScore: 5 });
    assert.equal(k3.meta.siteHealth, 80, "summarised from the report when meta is missing");
    assert.equal(k3.meta.durationMs, 184000);
    assert.deepEqual(k3.delta, { siteHealth: 10, geoScore: 5 });
    assert.equal(k1.previous, null);
    assert.equal(k1.delta, null);
    assert.deepEqual([k8.domainRuns, k8.domainIndex, k1.domainIndex, e4.domainRuns], [4, 0, 3, 1]);
    assert.equal(e4.domain, "example.org");
    assert.ok(!list.runs.some((r) => r.id === ids.k2other), "another Brain's run of the same domain stays out");
  });

  it("keeps Brains apart, and can read several", async () => {
    assert.deepEqual((await runs.listAuditRuns({ scope: "other.com" })).runs.map((r) => r.id), [ids.o6, ids.k2other]);
    assert.deepEqual((await runs.listAuditRuns({ scope: "" })).runs.map((r) => r.id), [ids.g7]);
    assert.equal((await runs.listAuditRuns({ scope: "nobody.example" })).total, 0);
    const both = await runs.listAuditRuns({ scope: ["kelmio.example", "other.com"], domain: "https://www.KELMIO.example/x" });
    assert.deepEqual(both.runs.map((r) => r.id), [ids.k8, ids.k5, ids.k3, ids.k2other, ids.k1]);
    assert.deepEqual(both.runs[3].delta, { siteHealth: -60, geoScore: -40 }, "deltas follow the runs the caller can see");
    assert.deepEqual(runs.auditScopesFor("other.com", "https://www.kelmio.example/"), ["other.com", "kelmio.example"]);
    assert.deepEqual(runs.auditScopesFor("kelmio.example", "kelmio.example"), ["kelmio.example"]);
  });

  it("pages by cursor without gaps or repeats, and treats a bad cursor as the first page", async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: Awaited<ReturnType<typeof runs.listAuditRuns>> = await runs.listAuditRuns({ scope: "kelmio.example", limit: 2, cursor });
      seen.push(...page.runs.map((r) => r.id));
      cursor = page.nextCursor;
      pages++;
    } while (cursor);
    assert.equal(pages, 3);
    assert.deepEqual(seen, [ids.k8, ids.k5, ids.k3, ids.k1, ids.e4]);
    assert.deepEqual((await runs.listAuditRuns({ scope: "kelmio.example", limit: 2, cursor: "%%%" })).runs.map((r) => r.id), [ids.k8, ids.k5]);
  });

  it("opens one run, normalized, only from its own Brain", async () => {
    const run = await runs.getAuditRun(ids.k3, "kelmio.example");
    assert.ok(run);
    assert.equal(run.domain, "kelmio.example");
    assert.equal(run.report.pages.length, 300);
    assert.deepEqual(run.report.images, { total: 0, missingAlt: 0, emptyAlt: 0, rows: [] }, "sections newer builds render are filled in");
    assert.deepEqual(run.config, { crawl: { maxPages: 500 } });
    assert.equal(run.meta.siteHealth, 80);
    assert.equal(await runs.getAuditRun(ids.k3, "other.com"), null);
    assert.ok(await runs.getAuditRun(ids.k3, ["other.com", "kelmio.example"]));
    assert.ok(await runs.getAuditRun(ids.k3, null));
    await live.query("INSERT INTO history (id, tool, query, data, scope) VALUES ('kw-x', 'keyword', 'seo', '{}', 'kelmio.example')");
    assert.equal(await runs.getAuditRun("kw-x", "kelmio.example"), null, "not an audit");
    assert.equal(await runs.getAuditRun("missing", "kelmio.example"), null);
  });

  it("marks a run analysed, filling in a missing summary first", async () => {
    await runs.markAuditAnalyzed(ids.k3);
    const { rows } = await live.query<{ meta: Record<string, unknown> }>("SELECT meta FROM history WHERE id = $1", [ids.k3]);
    assert.equal(rows[0].meta.hasAnalysis, true);
    assert.equal(rows[0].meta.siteHealth, 80);
    await runs.markAuditAnalyzed("kw-x");
    const kw = await live.query<{ meta: unknown }>("SELECT meta FROM history WHERE id = 'kw-x'");
    assert.equal(kw.rows[0].meta, null, "only audits");
  });

  it("deletes only from its own Brain", async () => {
    assert.equal(await runs.deleteAuditRun(ids.k1, "other.com"), false);
    assert.equal(await runs.deleteAuditRun("kw-x", "kelmio.example"), false);
    assert.ok(await runs.getAuditRun(ids.k1, "kelmio.example"));
    assert.equal(await runs.deleteAuditRun(ids.k1, "kelmio.example"), true);
    assert.equal(await runs.getAuditRun(ids.k1, null), null);
    assert.equal(await runs.deleteAuditRun(ids.k1, "kelmio.example"), false);
  });

  it("lists a run saved while the database was down, from the write buffer, then from Postgres", async () => {
    const rep = report("kelmio.example", { siteHealth: 90, geoScore: 70 });
    g.__seofyPg = null;
    let buffered = "";
    try {
      buffered = await saveHistory({ tool: "audit", query: "kelmio.example", title: "kelmio.example", dedupe: false, data: { report: rep, config: null }, scope: "kelmio.example", meta: auditMetaOf(rep), trigger: "auto" });
      assert.equal(bufferCount("audit"), 1);
      const list = await runs.listAuditRuns({ scope: "kelmio.example" });
      assert.equal(list.runs[0].id, buffered);
      assert.equal(list.runs[0].meta.siteHealth, 90);
      assert.equal(list.total, 1, "only the buffer is readable while the database is down");
      assert.equal((await runs.getAuditRun(buffered, "kelmio.example"))?.meta.siteHealth, 90);
    } finally {
      g.__seofyPg = live;
    }
    const list = await runs.listAuditRuns({ scope: "kelmio.example" });
    assert.equal(bufferCount("audit"), 0, "flushed on the next read");
    assert.deepEqual(list.runs.slice(0, 2).map((r) => r.id), [buffered, ids.k8]);
    assert.deepEqual(list.runs[0].delta, { siteHealth: 7, geoScore: 12 });
    const { rows } = await live.query<{ meta: Record<string, unknown> }>("SELECT meta FROM history WHERE id = $1", [buffered]);
    assert.equal(rows[0].meta.siteHealth, 90, "meta travelled with the buffered row");
  });
});

/* ───────────────────────────── routes ───────────────────────────── */

describe("audit routes", () => {
  it("GET /api/audit/runs lists the selected property's Brain", async () => {
    let res = await runsRoute.GET(request("GET", `/api/audit/runs?siteUrl=${encodeURIComponent(KW)}&limit=2`));
    let body = (await res.json()) as { scope: string; runs: { id: string; meta: { siteHealth: number } }[]; nextCursor: string | null; total: number };
    assert.equal(body.scope, "kelmio.example");
    assert.equal(body.runs.length, 2);
    assert.ok(body.nextCursor);
    assert.equal(body.total, 5);
    res = await runsRoute.GET(request("GET", `/api/audit/runs?siteUrl=${encodeURIComponent(KW)}&cursor=${body.nextCursor}`));
    body = (await res.json()) as typeof body;
    assert.equal(body.runs.length, 3);
    // No property sent and no cookie: General.
    res = await runsRoute.GET(request("GET", "/api/audit/runs"));
    body = (await res.json()) as typeof body;
    assert.equal(body.scope, "");
    assert.deepEqual(body.runs.map((r) => r.id), [ids.g7]);
  });

  it("GET /api/audit/runs/<id> opens a run of the selected Brain or the domain's own, never a third", async () => {
    let res = await runRoute.GET(request("GET", `/api/audit/runs/${ids.k5}?siteUrl=${encodeURIComponent(KW)}`), params(ids.k5));
    assert.equal(res.status, 200);
    const body = (await res.json()) as { found: boolean; domain: string; report: { pages: unknown[] }; meta: { siteHealth: number } };
    assert.equal(body.found, true);
    assert.equal(body.domain, "kelmio.example");
    assert.equal(body.report.pages.length, 300);
    assert.equal(body.meta.siteHealth, 78);
    // The rule of /api/audit/history?id= (auditScopesFor): an audit of a connected property is
    // that property's wherever it is opened from, so the Brain's link to it keeps working.
    const status = async (id: string, siteUrl: string) =>
      (await runRoute.GET(request("GET", `/api/audit/runs/${id}?siteUrl=${encodeURIComponent(siteUrl)}`), params(id))).status;
    assert.equal(await status(ids.k5, "https://other.com/"), 200, "kelmio.example's own Brain, seen from anywhere");
    assert.equal(await status(ids.k2other, "https://other.com/"), 200, "other.com's run of kelmio.example, seen from other.com");
    assert.equal(await status(ids.k2other, KW), 404, "filed under other.com: not kelmio.example's to show");
    assert.equal(await status(ids.e4, "https://other.com/"), 404, "example.org filed under kelmio.example: a third Brain");
    assert.equal(await status(ids.g7, KW), 404, "General is not kelmio.example's");
    res = await runRoute.GET(request("GET", "/api/audit/runs/..%2F..%2Fetc"), params("../../etc"));
    assert.equal(res.status, 400);
  });

  it("DELETE /api/audit/runs/<id> needs a same-site JSON request and the run's own Brain", async () => {
    let res = await runRoute.DELETE(request("DELETE", `/api/audit/runs/${ids.e4}`, { bare: true }), params(ids.e4));
    assert.equal(res.status, 403);
    res = await runRoute.DELETE(request("DELETE", `/api/audit/runs/${ids.e4}?siteUrl=${encodeURIComponent(KW)}`, { headers: { "sec-fetch-site": "cross-site" } }), params(ids.e4));
    assert.equal(res.status, 403);
    res = await runRoute.DELETE(request("DELETE", `/api/audit/runs/${ids.e4}?siteUrl=https://other.com/`), params(ids.e4));
    assert.equal(res.status, 404);
    res = await runRoute.DELETE(request("DELETE", `/api/audit/runs/${ids.e4}?siteUrl=${encodeURIComponent(KW)}`), params(ids.e4));
    assert.deepEqual(await res.json(), { ok: true });
    assert.equal(await runs.getAuditRun(ids.e4, null), null);
  });

  it("GET /api/audit/history lists a domain from its own Brain and the selected one, never a third", async () => {
    const list = async (target: string, siteUrl: string) =>
      ((await (await historyRoute.GET(request("GET", `/api/audit/history?target=${encodeURIComponent(target)}&siteUrl=${encodeURIComponent(siteUrl)}`))).json()) as {
        runs: { id: string; subtitle: string; meta: { siteHealth: number } }[];
      }).runs.map((r) => r.id);
    // kelmio.example seen from other.com: other.com's own run of it, plus kelmio.example's Brain.
    const fromOther = await list("kelmio.example", "https://other.com/");
    assert.ok(fromOther.includes(ids.k2other) && fromOther.includes(ids.k5));
    // other.com seen from kelmio.example: only other.com's Brain holds it.
    assert.deepEqual(await list("other.com", KW), [ids.o6]);
    // A domain filed under a third Brain is not visible from here.
    assert.deepEqual(await list("general.example", KW), []);
    const found = async (id: string, siteUrl: string) =>
      ((await (await historyRoute.GET(request("GET", `/api/audit/history?id=${id}&siteUrl=${encodeURIComponent(siteUrl)}`))).json()) as { found: boolean }).found;
    // One run by id follows the same rule: the selected Brain, or the domain's own.
    assert.equal(await found(ids.k2other, "https://other.com/"), true, "other.com's run, seen from other.com");
    assert.equal(await found(ids.k5, "https://other.com/"), true, "kelmio.example's own Brain, seen from anywhere");
    assert.equal(await found(ids.k2other, KW), false, "filed under other.com: not kelmio.example's to show");
    assert.equal(await found(ids.g7, KW), false);
  });

  it("GET /api/audit/history with a target that is no domain lists nothing, not every run", async () => {
    for (const target of ["/", "https://", "?q", "#x", "sc-domain:", "www."]) {
      const res = await historyRoute.GET(request("GET", `/api/audit/history?target=${encodeURIComponent(target)}&siteUrl=${encodeURIComponent(KW)}`));
      assert.deepEqual(await res.json(), { runs: [] }, `target ${JSON.stringify(target)}`);
    }
    // The same rule in the store: a domain asked for must name one; blank still means "all".
    const every = ["kelmio.example", "other.com", ""];
    assert.equal((await runs.listAuditRuns({ scope: every, domain: "https://" })).total, 0);
    assert.equal((await runs.listAuditRuns({ scope: every, domain: "/" })).domains, 0);
    assert.ok((await runs.listAuditRuns({ scope: every, domain: "  " })).total > 1);
    assert.ok((await runs.listAuditRuns({ scope: every, domain: null })).total > 1);
  });

  it("GET /api/audit/job opens the newest run of the domain in THIS Brain", async () => {
    const open = async (siteUrl: string) =>
      (await (await jobRoute.GET(request("GET", `/api/audit/job?target=kelmio.example&siteUrl=${encodeURIComponent(siteUrl)}`))).json()) as {
        found: boolean;
        report?: { siteHealth: number };
      };
    assert.equal((await open(KW)).report?.siteHealth, 90);
    assert.equal((await open("https://other.com/")).report?.siteHealth, 10, "other.com's own run, not kelmio.example's newer one");
    assert.equal((await open("https://nobody.example/")).found, false);
  });

  it("POST /api/audit/analyze refuses what another site could send, before reading the report", async () => {
    const forged = report("forged.example", { siteHealth: 1, geoScore: 1 });
    const body = JSON.stringify({ report: forged });
    const cases: [NextRequest, string][] = [
      // A no-cors fetch from any page: text/plain is the only type it can send.
      [new NextRequest(`${ORIGIN}/api/audit/analyze`, { method: "POST", headers: { host: "127.0.0.1:7171", "content-type": "text/plain;charset=UTF-8" }, body }), "cross_site"],
      [request("POST", "/api/audit/analyze", { json: { report: forged }, headers: { origin: "https://evil.example" } }), "cross_site"],
      [request("POST", "/api/audit/analyze", { json: { report: forged }, headers: { "sec-fetch-site": "cross-site" } }), "cross_site"],
      [request("POST", "/api/audit/analyze", { json: { report: forged }, headers: { host: "attacker.example:7171" } }), "bad_host"],
    ];
    for (const [req, code] of cases) {
      const res = await analyzeRoute.POST(req);
      assert.equal(res.status, 403, code);
      assert.equal(((await res.json()) as { error: string }).error, code);
    }
    const { rows } = await live.query<{ n: number }>("SELECT count(*)::int AS n FROM history WHERE query = 'forged.example'");
    assert.equal(rows[0].n, 0, "nothing saved, nothing for the Brain to ingest");
  });

  it("POST /api/audit/analyze marks the analysed run's summary", async () => {
    const run = await runs.getAuditRun(ids.k3, "kelmio.example");
    assert.ok(run);
    assert.equal(run.report.generatedAt, "2026-09-03T11:59:00.000Z");
    await live.query("UPDATE history SET meta = meta - 'hasAnalysis' WHERE id = $1", [ids.k3]);
    const res = await analyzeRoute.POST(request("POST", "/api/audit/analyze", { json: { report: run.report } }));
    assert.equal(res.status, 200);
    const analysis = (await res.json()) as { model: string };
    assert.equal(analysis.model, "heuristic");
    const { rows } = await live.query<{ meta: Record<string, unknown>; has: boolean }>(
      "SELECT meta, jsonb_typeof(data->'analysis') = 'object' AS has FROM history WHERE id = $1",
      [ids.k3],
    );
    assert.equal(rows[0].has, true);
    assert.equal(rows[0].meta.hasAnalysis, true);
    const listed = (await runs.listAuditRuns({ scope: "kelmio.example" })).runs.find((r) => r.id === ids.k3);
    assert.equal(listed?.meta.hasAnalysis, true);
  });
});
