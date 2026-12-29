// An audit that read no page has no score, anywhere: it says what went wrong instead. A site that never answered
// used to score 97, "Excellent", because every rule passes on a page nobody could open. An audit that read only
// some pages keeps its score and says how many it could not read. Against a real database in a scratch folder.
// The one crawl here is of a `.invalid` name whose lookup the test answers itself; nothing reaches the network.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { NextRequest } from "next/server";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-audit-unread-"));
process.env.SEOFY_DATA_DIR = path.join(scratch, "live");
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "no-config.env.local");
for (const key of ["AI_PROVIDER", "AI_MODEL", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "DATAFORSEO_USERNAME", "DATAFORSEO_PASSWORD"]) delete process.env[key];

const { openDatabaseAt, pg } = await import("../../db/pg");
const { bufferCount } = await import("../../history/buffer");
const { auditMetaOf, readAuditMeta } = await import("../../history/meta");
const { eventFromHistory } = await import("../../brain/extract");
const { setPublicUrlTestHooks } = await import("../../http/publicUrl");
const { runAudit } = await import("../service");
const { demoAuditReport } = await import("../demo");
const { normalizeReport } = await import("../report");
const { fullAuditExport } = await import("../export");
const { analyzeAudit } = await import("../analysis");
const { buildAuditBriefPrompt } = await import("../../llm-prompt/audit");
const { prepareAuditReport, ReportError } = await import("../../reports/audit/generate");
const { buildDigest, digestPrompt } = await import("../../reports/audit/digest");
const { defaultDirections } = await import("../../reports/audit/directions");
const runs = await import("../runs");
const analyzeRoute = await import("../../../app/api/audit/analyze/route");
type AuditReport = import("../types").AuditReport;

const live = (await pg())!;
bufferCount();
after(async () => {
  await new Promise((resolve) => setTimeout(resolve, 1500));
  setPublicUrlTestHooks(null);
  await live.end().catch(() => undefined);
  rmSync(scratch, { recursive: true, force: true });
});

/** A report as an older version saved it: scored whatever the pages answered. `statuses` are its pages', one each. */
function saved(domain: string, statuses: number[], o: Partial<AuditReport> = {}): AuditReport {
  const d = demoAuditReport(domain);
  return { ...d, demo: false, siteHealth: 97, geoScore: 91, grade: "Excellent", generatedAt: "2026-10-04T10:00:00.000Z", pagesCrawled: statuses.length, pages: statuses.map((statusCode, i) => ({ ...d.pages[i % d.pages.length], url: `https://${domain}/${i}`, statusCode })), ...o };
}
const cell = (r: AuditReport, name: string) => fullAuditExport(r).rows.map((row) => row.map(String)).find((row) => row.includes(name))?.filter(Boolean).join(" | ");

let seq = 0;
async function seed(rep: AuditReport, at: string, meta: unknown = auditMetaOf(rep)): Promise<string> {
  const id = `00000000-0000-4000-8000-0000000077${String(++seq).padStart(2, "0")}`;
  await live.query(
    `INSERT INTO history (id, tool, query, title, subtitle, data, created_at, scope, meta) VALUES ($1, 'audit', $2, $2, 'Health 97', $3::jsonb, $4, 'unread.example', $5::jsonb)`,
    [id, rep.target, JSON.stringify({ report: rep, config: null }), at, meta === null ? null : JSON.stringify(meta)],
  );
  return id;
}

describe("an audit that read no page", () => {
  it("has no score, no grade and no issues when the site never answers", async () => {
    setPublicUrlTestHooks({ resolve: async (host) => { throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND" }); } });
    const r = await runAudit({ target: "never-answers.invalid", siteUrl: null, maxPages: 5 });
    assert.deepEqual([r.siteHealth, r.geoScore, r.grade, r.hints, r.categories, r.geoCategories, r.aiBots], [null, null, null, [], [], [], []]);
    assert.deepEqual(r.counts, { errors: 0, warnings: 0, notices: 0 });
  });

  it("loses the score an older version gave it when it is read", () => {
    for (const statuses of [[0], [], [503, 503], [403], [301]]) {
      const r = normalizeReport(saved("old.example", statuses));
      assert.deepEqual([r.siteHealth, r.geoScore, r.grade], [null, null, null], JSON.stringify(statuses));
      assert.equal(r.pages.length, statuses.length, "the pages it tried stay, with what each answered");
    }
    assert.equal(normalizeReport(saved("old.example", [200, 0])).siteHealth, 97, "one page read is a score");
    assert.equal(normalizeReport(saved("old.example", [], { pagesCrawled: 12 })).siteHealth, 97, "a page list that wasn't kept says nothing");
    assert.notEqual(normalizeReport(demoAuditReport("sample.example")).siteHealth, null);
  });

  it("says what went wrong, by what the site answered", async () => {
    const { whyNothingRead } = await import("../outcome");
    const why = (s: number[]) => whyNothingRead(saved("w.example", s), "w.example");
    assert.match(why([0]), /^w\.example didn't answer\..*only runs on plain http can't be read\.$/);
    assert.match(why([403, 403, 0]), /refused the audit \(HTTP 403\)/);
    assert.match(why([502]), /server error \(HTTP 502\)/);
    assert.match(why([301]), /another address \(HTTP 301\)/);
    assert.match(why([404]), /no page at any address the audit tried \(HTTP 404\)/);
  });

  it("is listed without a score, whichever version saved its summary, and no later audit is compared with it", async () => {
    const early = await seed(saved("unread.example", [200, 200], { siteHealth: 70 }), "2026-10-01T10:00:00Z");
    // As the older version left it: a summary of version 1 that says 97.
    const old = await seed(saved("unread.example", [0]), "2026-10-02T10:00:00Z", { v: 1, siteHealth: 97, geoScore: 91, grade: "Excellent", pagesCrawled: 1, errors: 0, warnings: 0, notices: 0, hasAnalysis: false });
    const late = await seed(saved("unread.example", [200, 200, 0], { siteHealth: 75 }), "2026-10-03T10:00:00Z");
    const listed = (await runs.listAuditRuns({ scope: "unread.example" })).runs;
    const of = (id: string) => listed.find((r) => r.id === id)!;
    assert.deepEqual([of(old).meta.siteHealth, of(old).meta.geoScore, of(old).meta.grade, of(old).meta.nothingRead], [null, null, null, true]);
    assert.equal(of(old).meta.why, null, "an old run's reason is in its report, which opening it shows");
    assert.match(auditMetaOf(saved("unread.example", [0])).why ?? "", /^unread\.example didn't answer/, "a new run's is in its summary");
    assert.deepEqual([of(late).meta.siteHealth, of(late).meta.unread, of(late).previous?.id, of(late).delta?.siteHealth], [75, 1, early, 5]);
    assert.equal((await runs.getAuditRun(old, "unread.example"))!.report.siteHealth, null);
  });

  it("gets the same summary from the upgrade of the database as from the app", async () => {
    const dir = path.join(scratch, "upgrade");
    const reports = [[0], [], [200, 404, 500, 0, 429], [403, 301]].map((s, i) => saved(`up${i}.example`, s));
    const first = await openDatabaseAt(dir);
    for (const [i, r] of reports.entries())
      await first.handle.query(`INSERT INTO history (id, tool, query, title, subtitle, data, scope, meta) VALUES ($1, 'audit', $2, $2, 'Health 97 · GEO 91', $3::jsonb, '', $4::jsonb)`, [`up-${i}`, r.target, JSON.stringify({ report: r, config: null }), i % 2 ? null : JSON.stringify({ v: 1, siteHealth: 97 })]);
    await first.close();
    const second = await openDatabaseAt(dir);
    try {
      const { rows } = await second.handle.query<{ meta: Record<string, unknown>; subtitle: string }>("SELECT meta, subtitle FROM history WHERE tool = 'audit' ORDER BY id");
      const none = "No score · no page could be read";
      assert.deepEqual(rows.map((r) => r.subtitle), [none, none, "Health 97 · GEO 91", none], "the line under the run's name, too");
      assert.deepEqual(rows.map((r) => ({ ...readAuditMeta(r.meta), why: null })), reports.map((r) => ({ ...auditMetaOf(r), why: null })));
      assert.deepEqual(rows.map((r) => [r.meta.siteHealth, r.meta.nothingRead, r.meta.unread]), [[null, true, 1], [null, true, 0], [97, false, 3], [null, true, 1]]);
    } finally {
      await second.close();
    }
  });

  it("is exported, remembered and handed to an AI without a score", () => {
    const r = normalizeReport(saved("gone.example", [0]));
    assert.match(cell(r, "Site Health") ?? "", /No score/);
    assert.match(cell(r, "What went wrong") ?? "", /No page could be read\. gone\.example didn't answer/);
    assert.match(cell(r, "Pages that could not be read") ?? "", /1$/);
    // The Brain reads the row as it was saved, old scores and all.
    const event = eventFromHistory({ id: "b1", tool: "audit", query: "gone.example", title: "gone.example", subtitle: "Health 97", data: { report: saved("gone.example", [0]), config: null }, scope: "", engine: null, location: null, language: null, createdAt: "2026-10-04T10:00:00.000Z" } as unknown as Parameters<typeof eventFromHistory>[0]);
    assert.match(event.summary ?? "", /No page could be read, so it has no score\. gone\.example didn't answer/);
    assert.doesNotMatch(JSON.stringify(event), /97|91|null\/100/);
    const prompt = JSON.stringify(buildAuditBriefPrompt(r));
    assert.match(prompt, /no page could be read, so it has no score/);
    assert.doesNotMatch(prompt, /0\/100|null/);
  });

  it("has nothing to analyse and nothing to report to a client: refused before anything is paid for", async () => {
    const r = saved("gone.example", [0]);
    const real = globalThis.fetch;
    let asked = 0;
    globalThis.fetch = (async () => { asked++; return new Response("{}", { status: 500 }); }) as typeof fetch;
    try {
      const res = await analyzeRoute.POST(new NextRequest("http://127.0.0.1:7171/api/audit/analyze", { method: "POST", headers: { host: "127.0.0.1:7171", "content-type": "application/json", origin: "http://127.0.0.1:7171", "sec-fetch-site": "same-origin" }, body: JSON.stringify({ report: r }) }));
      const body = (await res.json()) as { error?: string; message?: string };
      assert.deepEqual([res.status, body.error], [422, "nothing_read"]);
      assert.match(body.message ?? "", /gone\.example didn't answer/);
      await assert.rejects(analyzeAudit(normalizeReport(r)), /nothing to analyse/);
      const id = await seed(r, "2026-10-05T10:00:00Z");
      const run = (await runs.getAuditRun(id, "unread.example"))!;
      const directions = defaultDirections({ hasPrevious: false, brandSource: "kit" as never, pageSize: "A4" });
      await assert.rejects(prepareAuditReport({ runId: id, run, directions, scope: "unread.example" } as never), (e: unknown) => e instanceof ReportError && e.code === "nothing_read" && /didn't answer/.test(e.message));
    } finally {
      globalThis.fetch = real;
    }
    assert.equal(asked, 0, "nothing was asked of any service");
  });
});

describe("an audit that read only some pages", () => {
  const r = normalizeReport(saved("partly.example", [200, 200, 404, 500, 0, 403]));

  it("keeps its score and says how many it could not read. A missing page is known, so it isn't one of them", async () => {
    const { auditLine, unreadPages } = await import("../outcome");
    assert.equal(r.siteHealth, 97);
    assert.equal(unreadPages(r), 3);
    assert.match(auditLine(r), /^Health 97 · GEO 91 · 6 pages · .* · 3 of 6 pages could not be read$/);
    assert.match(cell(r, "Pages that could not be read") ?? "", /3$/);
    assert.equal(cell(r, "What went wrong"), undefined);
    assert.match(JSON.stringify(buildAuditBriefPrompt(r)), /3 of 6 pages could not be read/);
  });

  it("says so in the client report and in what the AI writes it from", () => {
    const d = buildDigest(r, { domain: "partly.example" } as never);
    assert.equal(d.unread, 3);
    assert.match(digestPrompt(d), /3 of 6 pages could not be read/);
  });
});
