// The client-report routes end to end, through their real handlers, on a REAL PGlite in the run's
// scratch data folder:
//   GET/POST /api/audit/runs/[id]/report → GET/DELETE /api/reports/jobs/[jobId] → the Library item
//   POST /api/reports/jobs/[jobId]/view (nothing to print with: the HTML report), the render route
//   POST /api/audit/runs/[id]/csv
//   generateAuditReport(runId, directions, scope) as AI chat calls it (a scope is required)
//   whose brand: two Brand Voice profiles, the audited domain's own wins over the header's
// The AI is a fake Claude plan (setPlanTestOverrides). The print service is a local HTTP
// server that does what the real one does — it loads the render document through the
// real render route with the one-time token it was handed — and answers a canned two-page PDF.
import assert from "node:assert/strict";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { NextRequest } from "next/server";
import { PlanError } from "@/lib/ai/plans/types";
import { saveBrain } from "@/lib/brand/store";
import type { AuditReport } from "@/lib/audit/types";
import { brainScopeOf } from "@/lib/brain/scope";
import { pg } from "@/lib/db/pg";
import { auditMetaOf } from "@/lib/history/meta";
import { libraryPath } from "@/lib/library/files";
import { getLibraryItem, storeLibraryAsset } from "@/lib/library/store";
import { TRICKY_PDF } from "@/lib/pdf/__tests__/pdf-fixtures";
import { renderDocsDir } from "@/lib/reports/docs";
import { buildDigest } from "../audit/digest";
import { defaultDirections } from "../audit/directions";
import { ensureCoverStored, generateAuditReport } from "../audit/generate";
import { latestAiFindings } from "../audit/latest";
import { NARRATIVE_SYSTEM_PROMPT } from "../audit/narrative";
import { resetFontMemory } from "../brand/fonts";
import { getReportBrandKit, saveReportBrandKit } from "../brand/store";
import { emptyKit } from "../brand/types";
import { brandProfile, fakePlan, goodNarrative, noPlan, previousReport, sampleReport, usePlan } from "./fixtures";

const reportRoute = await import("../../../app/api/audit/runs/[id]/report/route");
const csvRoute = await import("../../../app/api/audit/runs/[id]/csv/route");
const jobRoute = await import("../../../app/api/reports/jobs/[jobId]/route");
const viewRoute = await import("../../../app/api/reports/jobs/[jobId]/view/route");
const renderRoute = await import("../../../app/api/reports/render/[docId]/route");

const ORIGIN = "http://127.0.0.1:7171";
const PROPERTY = "sc-domain:acme-outdoor.example";
const SCOPE = brainScopeOf(PROPERTY);
const DOMAIN = "acme-outdoor.example";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

function req(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(`${ORIGIN}${url}`, {
    method,
    headers: {
      host: "127.0.0.1:7171",
      ...(method === "GET" ? {} : { "content-type": "application/json", origin: ORIGIN, "sec-fetch-site": "same-origin" }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
const idParams = (id: string) => ({ params: Promise.resolve({ id }) });
const jobParams = (jobId: string) => ({ params: Promise.resolve({ jobId }) });
const q = `?siteUrl=${encodeURIComponent(PROPERTY)}`;

/* ───────────────────────────── seed ───────────────────────────── */

let seq = 0;
async function seedRun(domain: string, scope: string, at: string, report: AuditReport): Promise<string> {
  const db = (await pg())!;
  const id = `00000000-0000-4000-9000-${String(++seq).padStart(12, "0")}`;
  await db.query(
    `INSERT INTO history (id, tool, query, engine, title, subtitle, data, created_at, scope, meta)
     VALUES ($1, 'audit', $2, NULL, $2, $3, $4::jsonb, $5, $6, $7::jsonb)`,
    [id, domain, `Health ${report.siteHealth}`, JSON.stringify({ report, config: { crawl: { maxPages: 500, maxDepth: 6, respectRobots: true } } }), at, scope, JSON.stringify(auditMetaOf(report))],
  );
  return id;
}

/* ───────────────────────────── the print service, played locally ───────────────────────────── */

const PRINT_TOKEN = "t".repeat(43);
type PrintMode = "ok" | "fail";
const printer: { server: Server | null; url: string; mode: PrintMode; calls: { pageSize: string; html: string; status: number; csp: string }[] } = {
  server: null,
  url: "",
  mode: "ok",
  calls: [],
};

before(async () => {
  printer.server = createServer((request, response) => {
    let raw = "";
    request.on("data", (c) => (raw += c));
    request.on("end", async () => {
      const send = (status: number, body: unknown) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(body));
      };
      if (request.url !== "/print" || request.headers.authorization !== `Bearer ${PRINT_TOKEN}`) return send(401, { error: "unauthorized" });
      const { docId, token, pageSize } = JSON.parse(raw) as { docId: string; token: string; pageSize: string };
      // What the hidden print window does: load the one URL, once, with the token it was given.
      const res = await renderRoute.GET(new NextRequest(`${ORIGIN}/api/reports/render/${docId}?t=${token}`, { headers: { host: "127.0.0.1:7171", "sec-fetch-site": "none" } }), {
        params: Promise.resolve({ docId }),
      });
      const html = await res.text();
      printer.calls.push({ pageSize, html, status: res.status, csp: res.headers.get("content-security-policy") ?? "" });
      if (printer.mode === "fail" || res.status !== 200) return send(500, { error: "render_failed", message: "the page crashed" });
      send(200, { pdfBase64: TRICKY_PDF.toString("base64"), coverPngBase64: PNG.toString("base64"), pages: 2 });
    });
  });
  await new Promise<void>((resolve) => printer.server!.listen(0, "127.0.0.1", resolve));
  printer.url = `http://127.0.0.1:${(printer.server!.address() as AddressInfo).port}/`;
});
after(() => printer.server?.close());

function desktop(on: boolean): void {
  if (on) {
    process.env.SEOFY_PRINT_URL = printer.url;
    process.env.SEOFY_PRINT_TOKEN = PRINT_TOKEN;
  } else {
    delete process.env.SEOFY_PRINT_URL;
    delete process.env.SEOFY_PRINT_TOKEN;
  }
}

afterEach(() => {
  noPlan();
  desktop(false);
  printer.mode = "ok";
  printer.calls = [];
});

type JobView = {
  id: string;
  status: "running" | "done" | "error";
  step: string;
  stepText: string;
  result?: { item: { id: string; seq: number; url: string; title: string; kind: string }; coverUrl: string | null; pages: number; writer: string; note: string | null };
  error?: { code: string; message: string; htmlFallback?: boolean; canUseBuiltIn?: boolean };
};

async function startReport(runId: string, directions: Record<string, unknown>): Promise<{ jobId: string; reused: boolean }> {
  const res = await reportRoute.POST(req("POST", `/api/audit/runs/${runId}/report${q}`, { directions, siteUrl: PROPERTY }), idParams(runId));
  assert.equal(res.status, 200, await res.clone().text());
  return (await res.json()) as { jobId: string; reused: boolean };
}

async function finished(jobId: string): Promise<JobView> {
  for (let i = 0; i < 400; i++) {
    const res = await jobRoute.GET(req("GET", `/api/reports/jobs/${jobId}`), jobParams(jobId));
    assert.equal(res.status, 200);
    const { job } = (await res.json()) as { job: JobView };
    if (job.status !== "running") return job;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("the job never finished");
}

const renderDocs = () => (existsSync(renderDocsDir()) ? readdirSync(renderDocsDir()) : []);

/* ───────────────────────────── tests ───────────────────────────── */

describe("client report routes", () => {
  const current = sampleReport(DOMAIN);
  const older = previousReport(current);
  const ids = { older: "", current: "", foreign: "" };

  before(async () => {
    await pg();
    ids.older = await seedRun(DOMAIN, SCOPE, "2026-09-01T09:00:00Z", older);
    ids.current = await seedRun(DOMAIN, SCOPE, "2026-10-01T09:00:00Z", current);
    // An ad-hoc domain audited while another property was selected: that property's, not ours.
    ids.foreign = await seedRun("third.example", "beta.example", "2026-10-02T09:00:00Z", sampleReport("third.example"));
    await saveReportBrandKit({ ...emptyKit(), name: "Northwind Digital", colors: ["#0b5d4b", "#475569", "#f2c94c"], preparedBy: "Jane Doe", pageSize: "A4" });
  });

  it("GET: what the sheet offers for this run", async () => {
    desktop(true);
    const res = await reportRoute.GET(req("GET", `/api/audit/runs/${ids.current}/report${q}`), idParams(ids.current));
    assert.equal(res.status, 200);
    const o = (await res.json()) as Record<string, any>;
    assert.equal(o.domain, DOMAIN);
    assert.deepEqual(o.previous, { id: ids.older, savedAt: "2026-09-01T09:00:00.000Z" });
    assert.equal(o.pdfAvailable, true);
    assert.equal(o.aiConfigured, false);
    assert.equal(o.brand.kitSet, true);
    assert.equal(o.brand.site.available, false);
    assert.equal(o.defaults.compare, true);
    assert.equal(o.defaults.brandSource, "kit");
    const chip = (k: string) => o.focus.find((f: { key: string }) => f.key === k);
    assert.equal(chip("onpage").issues, current.hints.filter((h) => h.group === "seo" && h.category === "onpage").length);
    assert.equal(chip("geo").issues, current.hints.filter((h) => h.group === "geo").length);
    assert.equal(o.job, null);
  });

  it("404 for a run filed under a third property's Brain, or an id that is not one", async () => {
    for (const id of [ids.foreign, "../../etc/passwd", "no-such-run"]) {
      assert.equal((await reportRoute.GET(req("GET", `/api/audit/runs/${id}/report${q}`), idParams(id))).status, 404);
      assert.equal((await reportRoute.POST(req("POST", `/api/audit/runs/${id}/report${q}`, { directions: {} }), idParams(id))).status, 404);
      assert.equal((await csvRoute.POST(req("POST", `/api/audit/runs/${id}/csv${q}`, {}), idParams(id))).status, 404);
    }
  });

  it("writes refuse a request another site could have sent", async () => {
    const plain = await reportRoute.POST(req("POST", `/api/audit/runs/${ids.current}/report${q}`, { directions: {} }, { "content-type": "text/plain" }), idParams(ids.current));
    assert.equal(plain.status, 403);
    const foreign = await csvRoute.POST(req("POST", `/api/audit/runs/${ids.current}/csv${q}`, {}, { origin: "https://evil.example", "sec-fetch-site": "cross-site" }), idParams(ids.current));
    assert.equal(foreign.status, 403);
    const del = await jobRoute.DELETE(req("DELETE", "/api/reports/jobs/x", undefined, { "content-type": "text/plain" }), jobParams("x"));
    assert.equal(del.status, 403);
  });

  it("the whole way: AI words, printed, filed in the Library with its cover, narrative and directions", async () => {
    desktop(true);
    const digest = buildDigest(current, { domain: DOMAIN });
    const plan = fakePlan([
      async () => {
        await new Promise((r) => setTimeout(r, 150)); // still running when the second press arrives
        return JSON.stringify(goodNarrative(digest));
      },
    ]);
    usePlan(plan);
    const directions = { clientName: "Acme </title><script>alert(1)</script> Ltd", audience: "marketing", depth: "standard", pageSize: "Letter", notes: "Keep it short.", brandSource: "kit", compare: true };
    const first = await startReport(ids.current, directions);
    assert.equal(first.reused, false);
    const second = await startReport(ids.current, directions);
    assert.deepEqual(second, { jobId: first.jobId, reused: true }, "a second press joins the running job");
    // The sheet reopened mid-way finds it.
    const reopened = (await (await reportRoute.GET(req("GET", `/api/audit/runs/${ids.current}/report${q}`), idParams(ids.current))).json()) as { job: JobView };
    assert.equal(reopened.job.id, first.jobId);
    assert.equal(reopened.job.status, "running");

    const job = await finished(first.jobId);
    assert.equal(job.status, "done", JSON.stringify(job.error));
    const r = job.result!;
    assert.equal(r.item.kind, "pdf");
    assert.ok(r.item.seq > 0);
    assert.match(r.item.title, /^Acme .* Ltd — acme-outdoor\.example audit \d{1,2} \w{3} \d{4}$/);
    assert.match(r.item.url, /^\/api\/library\/file\?name=/);
    assert.match(String(r.coverUrl), /^\/api\/library\/file\?name=/);
    assert.equal(r.pages, 2);
    assert.equal(r.writer, "ai");
    assert.equal(r.note, null);
    assert.equal(plan.calls.length, 1);
    assert.match(String(plan.calls[0].messages[1].content), /Keep it short\./);

    // Printed once, from the render route, at the size asked for; the document carried no script.
    assert.equal(printer.calls.length, 1);
    const printed = printer.calls[0];
    assert.equal(printed.status, 200);
    assert.equal(printed.pageSize, "Letter");
    assert.match(printed.csp, /default-src 'none'/);
    assert.ok(!/<script/i.test(printed.html));
    assert.match(printed.html, /Acme &lt;\/title&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt; Ltd/);
    assert.match(printed.html, /@page \{ size: letter;/);
    assert.match(printed.html, /Northwind Digital/);
    assert.match(printed.html, /Fixed since the last audit/, "compared with the previous run");
    assert.deepEqual(renderDocs(), [], "the render document is gone once the PDF is filed");

    // The Library item: under the selected property's Brain, with what made it.
    const item = (await getLibraryItem(r.item.id, SCOPE))!;
    assert.ok(item);
    assert.equal(item.kind, "pdf");
    assert.equal(item.origin, "audit");
    assert.equal(item.sourceKind, "audit");
    assert.equal(item.sourceId, ids.current);
    assert.equal(item.scope, SCOPE);
    assert.equal(item.preview.pages, 2);
    const coverRel = String(item.preview.cover);
    assert.ok(existsSync(libraryPath(coverRel)!), "the cover image is on disk");
    const meta = item.meta as Record<string, any>;
    assert.equal(meta.report, "audit-client");
    assert.equal(meta.runId, ids.current);
    assert.equal(meta.writer, "ai");
    assert.equal(meta.model, "claude:default");
    assert.equal(meta.brandSource, "kit");
    assert.equal(meta.directions.audience, "marketing");
    assert.equal(meta.directions.pageSize, "Letter");
    assert.equal(meta.narrative.keyFindings.length, 6);
    assert.deepEqual(
      meta.findings.map((f: { hintId: string }) => f.hintId),
      digest.hints.slice(0, 6).map((h) => h.id),
    );
    assert.deepEqual(meta.checks, { stripped: 0, droppedFindings: [], filledFindings: 0, fallbackFields: [] });
    const pdfAbs = libraryPath(item.url!.replace(/^.*name=([^&]+).*$/, (_, n) => decodeURIComponent(n)))!;
    assert.ok(existsSync(pdfAbs));
    assert.ok(pdfAbs.startsWith(process.env.SEOFY_DATA_DIR!));

    // The CSV pack made after it carries the report's priorities.
    assert.equal((await latestAiFindings(ids.current))?.length, 6);
  });

  it("CSV pack: zipped, filed with a preview, the same item on a second press", async () => {
    const res = await csvRoute.POST(req("POST", `/api/audit/runs/${ids.current}/csv${q}`, {}), idParams(ids.current));
    assert.equal(res.status, 200);
    const body = (await res.json()) as { item: { id: string; seq: number; kind: string; title: string }; files: { name: string; rows: number }[]; downloadUrl: string };
    assert.equal(body.item.kind, "zip");
    assert.ok(body.item.seq > 0);
    assert.match(body.item.title, /^acme-outdoor\.example audit CSV pack /);
    assert.deepEqual(body.files.slice(0, 3).map((f) => f.name), ["issues.csv", "issue-urls.csv", "pages.csv"]);
    assert.match(body.downloadUrl, /download=1/);
    const item = (await getLibraryItem(body.item.id, SCOPE))!;
    assert.equal(item.preview.file, "issues.csv");
    assert.ok(Array.isArray(item.preview.headers) && (item.preview.headers as string[]).includes("AI priority"));
    assert.equal((item.meta as { aiRanked: boolean }).aiRanked, true);
    const zip = unzipSync(new Uint8Array(await import("node:fs/promises").then((fs) => fs.readFile(libraryPath(item.url!.replace(/^.*name=([^&]+).*$/, (_, n) => decodeURIComponent(n)))!))));
    assert.ok(strFromU8(zip["issues.csv"]).split("\r\n")[0].includes("AI priority"));
    const again = (await (await csvRoute.POST(req("POST", `/api/audit/runs/${ids.current}/csv${q}`), idParams(ids.current))).json()) as { item: { id: string } };
    assert.equal(again.item.id, body.item.id, "identical bytes are one Library item");
  });

  it("a plan at its limit: the plan's own words, and the way round it (the built-in summary)", async () => {
    desktop(true);
    const plan = fakePlan([new PlanError("claude", "plan-limit", "You've reached your Claude plan's limit. It resets at 6 pm.")]);
    usePlan(plan);
    const { jobId } = await startReport(ids.current, { depth: "summary" });
    const failed = await finished(jobId);
    assert.equal(failed.status, "error");
    assert.deepEqual(failed.error, { code: "plan-limit", message: "You've reached your Claude plan's limit. It resets at 6 pm.", canUseBuiltIn: true });
    assert.equal(printer.calls.length, 0, "nothing printed");

    const retry = await startReport(ids.current, { depth: "summary", builtIn: true });
    const done = await finished(retry.jobId);
    assert.equal(done.status, "done");
    assert.equal(done.result!.writer, "builtin");
    assert.equal(plan.calls.length, 1, "the built-in summary makes no call");
  });

  it("nothing to print with: the job ends pdf_unavailable and hands out the HTML report, once per link", async () => {
    desktop(false);
    const { jobId } = await startReport(ids.current, { builtIn: true, clientName: "Acme" });
    const job = await finished(jobId);
    assert.equal(job.status, "error");
    assert.equal(job.error!.code, "pdf_unavailable");
    assert.equal(job.error!.message, "PDF printing needs Chrome, Edge, Brave or Chromium on this computer.");
    assert.equal(job.error!.htmlFallback, true);
    assert.ok(!("docId" in job), "the document id stays on the server");
    assert.equal(renderDocs().length, 1, "the document is kept for the HTML report");

    const refused = await viewRoute.POST(req("POST", `/api/reports/jobs/${jobId}/view`, {}, { "content-type": "text/plain" }), jobParams(jobId));
    assert.equal(refused.status, 403);
    const view = await viewRoute.POST(req("POST", `/api/reports/jobs/${jobId}/view`, {}), jobParams(jobId));
    assert.equal(view.status, 200);
    const { url } = (await view.json()) as { url: string };
    const m = /^\/api\/reports\/render\/([a-f0-9]{32})\?t=([A-Za-z0-9_-]{43})$/.exec(url)!;
    assert.ok(m, url);
    const open = (u: string) =>
      renderRoute.GET(new NextRequest(`${ORIGIN}${u}`, { headers: { host: "127.0.0.1:7171", "sec-fetch-site": "none" } }), { params: Promise.resolve({ docId: m[1] }) });
    const page = await open(url);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /<h1 class="cover-domain"[^>]*>acme-outdoor\.example<\/h1>/);
    assert.match(html, /Prepared for<\/div><div class="fact-v">Acme</);
    assert.equal((await open(url)).status, 401, "a link is spent by its first load");
    const fresh = (await (await viewRoute.POST(req("POST", `/api/reports/jobs/${jobId}/view`, {}), jobParams(jobId))).json()) as { url: string };
    assert.notEqual(fresh.url, url);
    assert.equal((await open(fresh.url)).status, 200);
    rmSync(path.join(renderDocsDir(), m[1]), { recursive: true, force: true });
  });

  it("with a printer that doesn't answer: the printer's own words, and still the HTML report", async () => {
    desktop(true);
    process.env.SEOFY_PRINT_URL = "http://127.0.0.1:1/"; // nothing listens on port 1
    const { jobId } = await startReport(ids.current, { builtIn: true });
    const job = await finished(jobId);
    assert.equal(job.status, "error");
    assert.equal(job.error!.code, "pdf_unavailable");
    assert.match(job.error!.message, /Restart RanknestAI/, "not told to get a browser it already has");
    assert.equal(job.error!.htmlFallback, true);
    const view = await viewRoute.POST(req("POST", `/api/reports/jobs/${jobId}/view`, {}), jobParams(jobId));
    assert.equal(view.status, 200);
    for (const d of renderDocs()) rmSync(path.join(renderDocsDir(), d), { recursive: true, force: true });
  });

  it("a finished job has no HTML report to hand out; an unknown job is 404", async () => {
    desktop(true);
    const { jobId } = await startReport(ids.current, { builtIn: true });
    assert.equal((await finished(jobId)).status, "done");
    assert.equal((await viewRoute.POST(req("POST", `/api/reports/jobs/${jobId}/view`, {}), jobParams(jobId))).status, 404);
    const unknown = "0".repeat(24);
    assert.equal((await jobRoute.GET(req("GET", `/api/reports/jobs/${unknown}`), jobParams(unknown))).status, 404);
    assert.equal((await jobRoute.GET(req("GET", "/api/reports/jobs/x"), jobParams("../x"))).status, 404);
  });

  it("Stop: the job ends 'canceled' and nothing is filed", async () => {
    desktop(true);
    const plan = fakePlan([
      (r) =>
        new Promise<string>((_, reject) => {
          r.signal?.addEventListener("abort", () => reject(r.signal?.reason ?? new Error("aborted")), { once: true });
        }),
    ]);
    usePlan(plan);
    const db = (await pg())!;
    const count = async () => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM library_items WHERE source_id = $1", [ids.current])).rows[0].n;
    const before = await count();
    const { jobId } = await startReport(ids.current, { clientName: "Stopped Co" });
    await new Promise((r) => setTimeout(r, 50));
    const stop = await jobRoute.DELETE(req("DELETE", `/api/reports/jobs/${jobId}`, {}), jobParams(jobId));
    assert.equal(stop.status, 200);
    const job = await finished(jobId);
    assert.equal(job.status, "error");
    assert.equal(job.error!.code, "canceled");
    assert.equal(await count(), before);
    assert.equal(printer.calls.length, 0);
  });

  it("a print that fails is said in plain words and leaves no document behind", async () => {
    desktop(true);
    printer.mode = "fail";
    const { jobId } = await startReport(ids.current, { builtIn: true });
    const job = await finished(jobId);
    assert.equal(job.status, "error");
    assert.equal(job.error!.code, "render_failed");
    assert.match(job.error!.message, /could not be printed/);
    assert.deepEqual(renderDocs(), []);
  });

  it("AI chat: generateAuditReport(runId, directions, scope) with the model's unchecked directions", async () => {
    desktop(true);
    const steps: string[] = [];
    const out = await generateAuditReport(
      ids.current,
      { clientName: "Chat Client", depth: "summary", tone: "sarcastic", language: "Klingon", brandSource: "site", builtIn: true, extra: "ignored" },
      [SCOPE],
      { libraryScope: "chat-brain.example", onStep: (s) => steps.push(s) },
    );
    assert.deepEqual(steps, ["reading", "writing", "layout", "printing"]);
    assert.equal(out.item.kind, "pdf");
    assert.equal(out.libraryItem.scope, "chat-brain.example");
    const meta = out.libraryItem.meta as { directions: Record<string, unknown>; brandSource: string };
    assert.equal(meta.directions.clientName, "Chat Client");
    assert.equal(meta.directions.depth, "summary");
    assert.equal(meta.directions.tone, "formal", "an unknown tone falls back");
    assert.equal(meta.directions.language, "English");
    assert.equal(meta.brandSource, "plain", "no Brand Voice for this site: plain");
    await assert.rejects(generateAuditReport(ids.foreign, {}, [SCOPE]), (e: Error & { code?: string }) => e.code === "not_found");
  });

  it("AI chat: a scope left out is refused, never read as every Brain", async () => {
    desktop(true);
    const refused = (e: Error & { code?: string; status?: number }) => e.code === "scope_required" && e.status === 400;
    // The foreign run is filed under a third property's Brain: null would have read it.
    for (const scope of [null, undefined]) {
      await assert.rejects(generateAuditReport(ids.foreign, { builtIn: true }, scope as unknown as string[]), refused);
    }
    await assert.rejects(
      generateAuditReport({ runId: ids.foreign, directions: defaultDirections({ brandSource: "plain" }), scope: null as unknown as string[] }),
      refused,
    );
    assert.equal(printer.calls.length, 0, "nothing was read, so nothing printed");
  });

  it("the cover is put back when it vanished before the item named it", async () => {
    const { rel } = await storeLibraryAsset(PNG, { fileName: "cover.png", mime: "image/png", kind: "image" });
    rmSync(libraryPath(rel)!);
    assert.equal(await ensureCoverStored(PNG, rel), true);
    assert.ok(existsSync(libraryPath(rel)!));
    assert.equal(await ensureCoverStored(PNG, "../../escape.png"), false);
  });
});

/* ───────────────────────────── whose brand ───────────────────────────── */

describe("whose brand: the audited domain's Brand Voice, never the header property's", () => {
  // The header is on acme-outdoor.example throughout (q, PROPERTY). Both sites have a Brand Voice.
  const OTHER = "sc-domain:other-client.example";
  const ids = { current: "", other: "", prospect: "" };

  before(async () => {
    const db = (await pg())!;
    // Acme's own run, seeded by the suite above.
    const { rows } = await db.query<{ id: string }>(
      "SELECT id FROM history WHERE tool = 'audit' AND query = $1 AND scope = $2 ORDER BY created_at DESC LIMIT 1",
      [DOMAIN, SCOPE],
    );
    ids.current = rows[0]?.id ?? (await seedRun(DOMAIN, SCOPE, "2026-10-01T09:00:00Z", sampleReport(DOMAIN)));
    await saveBrain(brandProfile(PROPERTY, "Acme Outdoor", "#c2410c", "ACME-VOICE-MARKER"));
    await saveBrain(brandProfile(OTHER, "Other Client", "#1d4ed8", "OTHER-VOICE-MARKER"));
    // A run of the other connected property, filed in its own Brain: visible from Acme's header.
    ids.other = await seedRun("other-client.example", brainScopeOf(OTHER), "2026-10-03T09:00:00Z", sampleReport("other-client.example"));
    // A prospect audited while Acme was selected: Acme's run, of a site with no Brand Voice.
    ids.prospect = await seedRun("prospect.example", SCOPE, "2026-10-04T09:00:00Z", sampleReport("prospect.example"));
  });

  it("GET names whose brand 'This site's brand' is: the audited site's", async () => {
    const other = (await (await reportRoute.GET(req("GET", `/api/audit/runs/${ids.other}/report${q}`), idParams(ids.other))).json()) as Record<string, any>;
    assert.equal(other.found, true);
    assert.deepEqual(other.brand.site, { available: true, name: "Other Client", domain: "other-client.example", hasVoice: true });
    const prospect = (await (await reportRoute.GET(req("GET", `/api/audit/runs/${ids.prospect}/report${q}`), idParams(ids.prospect))).json()) as Record<string, any>;
    assert.deepEqual(prospect.brand.site, { available: false, name: "", domain: "prospect.example", hasVoice: false }, "never Acme's");
    const own = (await (await reportRoute.GET(req("GET", `/api/audit/runs/${ids.current}/report${q}`), idParams(ids.current))).json()) as Record<string, any>;
    assert.equal(own.brand.site.name, "Acme Outdoor", "Acme's own audit wears Acme's brand");
  });

  it("the PDF of another property's run wears that property's look and writes in its voice", async () => {
    desktop(true);
    const digest = buildDigest(sampleReport("other-client.example"), { domain: "other-client.example" });
    const plan = fakePlan([JSON.stringify(goodNarrative(digest))]);
    usePlan(plan);
    const { jobId } = await startReport(ids.other, { brandSource: "site", tone: "brand", clientName: "Other Client Ltd" });
    const job = await finished(jobId);
    assert.equal(job.status, "done", JSON.stringify(job.error));
    const html = printer.calls[0].html;
    assert.match(html, /--primary: #1d4ed8;/);
    assert.match(html, /cover-wordmark">Other Client</);
    assert.ok(!html.includes("#c2410c") && !html.includes("Acme Outdoor"), "nothing of Acme's on another client's report");
    const system = String(plan.calls[0].messages[0].content);
    assert.match(system, /OTHER-VOICE-MARKER/);
    assert.ok(!system.includes("ACME-VOICE-MARKER"));
  });

  it("a prospect with no Brand Voice: plain look, formal words — never the selected client's", async () => {
    desktop(true);
    const digest = buildDigest(sampleReport("prospect.example"), { domain: "prospect.example" });
    const plan = fakePlan([JSON.stringify(goodNarrative(digest))]);
    usePlan(plan);
    const { jobId } = await startReport(ids.prospect, { brandSource: "site", tone: "brand" });
    const job = await finished(jobId);
    assert.equal(job.status, "done", JSON.stringify(job.error));
    const html = printer.calls[0].html;
    assert.ok(!html.includes("#c2410c") && !html.includes("Acme Outdoor"));
    assert.equal(plan.calls[0].messages[0].content, NARRATIVE_SYSTEM_PROMPT, "no brand voice block at all");
    assert.match(String(plan.calls[0].messages[1].content), /Tone: Formal and precise/);
  });

  it("a font that could not be downloaded is named in the job's result, for the sheet to say", async () => {
    desktop(true);
    const kit = await getReportBrandKit();
    const realFetch = globalThis.fetch;
    // Google Fonts is unreachable; everything else (the print service) is not.
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
      String(input).startsWith("https://fonts.googleapis.com/") ? Promise.reject(new TypeError("fetch failed")) : realFetch(input, init)) as typeof fetch;
    resetFontMemory();
    try {
      await saveReportBrandKit({ ...kit, headingFont: "merriweather", bodyFont: "merriweather" });
      const { jobId } = await startReport(ids.current, { builtIn: true, brandSource: "kit" });
      const job = await finished(jobId);
      assert.equal(job.status, "done", JSON.stringify(job.error));
      assert.deepEqual((job.result as { missingFonts?: string[] }).missingFonts, ["Merriweather"]);
      assert.match(printer.calls[0].html, /font-family|--heading/, "printed all the same, in the system font");
      assert.ok(!printer.calls[0].html.includes("@font-face"), "nothing embedded");
    } finally {
      globalThis.fetch = realFetch;
      resetFontMemory();
      await saveReportBrandKit(kit);
    }
  });
});
