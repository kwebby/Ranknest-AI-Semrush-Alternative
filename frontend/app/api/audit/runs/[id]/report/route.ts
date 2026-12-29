import { NextResponse, type NextRequest } from "next/server";
import { aiConfigured } from "@/lib/ai/provider";
import { listAuditRuns } from "@/lib/audit/runs";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { pdfAvailable } from "@/lib/pdf/print";
import { runForRequest } from "@/lib/reports/audit/access";
import { CATEGORY_LABELS } from "@/lib/reports/audit/digest";
import { EXTRA_FOCUS, SEO_FOCUS_LABELS, defaultDirections, sanitizeDirections } from "@/lib/reports/audit/directions";
import { ReportError, generateAuditReport } from "@/lib/reports/audit/generate";
import { siteBrandFor } from "@/lib/reports/brand/resolve";
import { getReportBrandKit } from "@/lib/reports/brand/store";
import { defaultBrandSource, kitIsSet } from "@/lib/reports/brand/types";
import {
  createReportJob,
  failReportJob,
  finishReportJob,
  latestReportJobFor,
  runningReportJobFor,
  setReportStep,
  viewReportJob,
} from "@/lib/reports/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** The user's body is a few KB of directions; anything near this is not. */
const MAX_BODY_BYTES = 64 * 1024;

/**
 * GET /api/audit/runs/<id>/report[?siteUrl=…]
 *   → what the Client report sheet offers for this run: its focus chips (the report's categories
 *     with their issue counts, plus GEO), whether a previous run exists to compare with, which
 *     brand sources are available, the default directions, whether a PDF can be printed here,
 *     and the newest report job for the run (so a reopened sheet picks a running one back up).
 *   → 404 { found: false } for no such run, or one this property can't see.
 *
 * POST /api/audit/runs/<id>/report[?siteUrl=…]  { directions }
 *   → { jobId, reused } — starts a report job (lib/reports/jobs), or joins the one already running
 *     for this run. Poll GET /api/reports/jobs/<jobId>. JSON only, same site only. The PDF is filed
 *     in the Library of the property selected now.
 *
 * Which runs a property can see is the rule GET /api/audit/runs/<id> and /api/audit/history?id=
 * use (lib/reports/audit/access runForRequest → lib/audit/runs auditScopesFor): a run filed under
 * the selected property's Brain, or under the audited domain's own Brain — an audit of a connected
 * property is that property's, wherever it was started from. A run filed under a third property's
 * Brain (an ad-hoc domain audited while that property was selected) stays out.
 *
 * "This site's brand" and the Brand Voice tone are the AUDITED domain's own Brand Voice
 * (siteBrandFor), never the selected property's: brand.site names whose it is, and is unavailable
 * when the audited domain has no ready profile.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const access = await runForRequest(id, req.nextUrl.searchParams.get("siteUrl"));
  if (!access) return NextResponse.json({ found: false }, { status: 404, headers: NO_STORE });
  const { run, property } = access;

  const issuesBy = new Map<string, number>();
  let geoIssues = 0;
  for (const h of run.report.hints) {
    if (h.group === "geo") geoIssues++;
    else issuesBy.set(h.category, (issuesBy.get(h.category) ?? 0) + 1);
  }
  const reportKeys = new Set(run.report.categories.map((c) => c.key as string));
  // The report's own categories, plus Performance and Links even when the run had them off.
  const focus = Object.keys(SEO_FOCUS_LABELS)
    .filter((k) => reportKeys.has(k) || k === "performance" || k === "links")
    .map((k) => ({ key: k, label: SEO_FOCUS_LABELS[k], issues: issuesBy.get(k) ?? 0 }));
  focus.push(...EXTRA_FOCUS.map((f) => ({ key: f.key as string, label: f.label as string, issues: geoIssues })));

  const [kit, site, list, ai] = await Promise.all([
    getReportBrandKit(),
    siteBrandFor(property, run.domain),
    listAuditRuns({ scope: [run.scope], domain: run.domain, limit: 200 }).catch(() => null),
    aiConfigured().catch(() => false),
  ]);
  const previous = list?.runs.find((r) => r.id === run.id)?.previous ?? null;
  const latest = latestReportJobFor(run.id);

  return NextResponse.json(
    {
      found: true,
      runId: run.id,
      domain: run.domain,
      savedAt: run.savedAt,
      focus,
      categoryLabels: CATEGORY_LABELS,
      previous: previous ? { id: previous.id, savedAt: previous.savedAt } : null,
      brand: {
        kitSet: kitIsSet(kit),
        kitName: kit.name,
        site: site
          ? { available: true, name: site.name, domain: run.domain, hasVoice: !!site.voice }
          : { available: false, name: "", domain: run.domain, hasVoice: false },
      },
      pdfAvailable: pdfAvailable(),
      aiConfigured: ai,
      defaults: defaultDirections({ hasPrevious: !!previous, brandSource: defaultBrandSource(kit), pageSize: kit.pageSize }),
      job: latest ? viewReportJob(latest) : null,
    },
    { headers: NO_STORE },
  );
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const { id } = await params;

  const length = Number(req.headers.get("content-length"));
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "too_large", message: "Those directions are too long." }, { status: 413 });
  }
  let body: { directions?: unknown; siteUrl?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const siteUrl = typeof body?.siteUrl === "string" ? body.siteUrl : req.nextUrl.searchParams.get("siteUrl");
  const access = await runForRequest(id, siteUrl);
  if (!access) return NextResponse.json({ error: "not_found", message: "That audit is no longer saved." }, { status: 404 });
  const { run, selectedScope, property } = access;

  const running = runningReportJobFor(run.id);
  if (running) return NextResponse.json({ jobId: running.id, reused: true }, { headers: NO_STORE });

  const kit = await getReportBrandKit();
  const directions = sanitizeDirections(body?.directions, defaultDirections({ brandSource: defaultBrandSource(kit), pageSize: kit.pageSize }));

  const job = createReportJob(run.id);
  // Not awaited: the sheet polls. The job holds the scope and property captured now, so it files
  // its PDF where the user was working even if the header changes meanwhile.
  void generateAuditReport({
    runId: run.id,
    run,
    directions,
    scope: [run.scope],
    libraryScope: selectedScope,
    property,
    signal: job.controller.signal,
    onStep: (s) => setReportStep(job, s),
  })
    .then((done) =>
      finishReportJob(job, {
        item: done.item,
        coverUrl: done.coverUrl,
        pages: done.pages,
        writer: done.writer,
        note: done.note,
        missingFonts: done.missingFonts,
      }),
    )
    .catch((err) => {
      if (err instanceof ReportError) {
        failReportJob(
          job,
          { code: err.code, message: err.message, htmlFallback: err.extra.htmlFallback, canUseBuiltIn: err.extra.canUseBuiltIn },
          err.extra.docId,
        );
        return;
      }
      console.error("[reports] audit report failed:", (err as Error)?.message ?? err);
      failReportJob(job, { code: "report_failed", message: "The report could not be made. Try again." });
    });

  return NextResponse.json({ jobId: job.id, reused: false }, { headers: NO_STORE });
}
