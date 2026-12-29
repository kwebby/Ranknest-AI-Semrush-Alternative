import { NextResponse, type NextRequest } from "next/server";
import { analyzeAudit } from "@/lib/audit/analysis";
import { attachAuditAnalysis } from "@/lib/audit/jobs";
import { markAuditAnalyzed } from "@/lib/audit/runs";
import { auditLine, NO_PAGE_READ, readNothing, whyNothingRead } from "@/lib/audit/outcome";
import type { AuditAnalysis, AuditReport } from "@/lib/audit/types";
import { activeScope } from "@/lib/brain/active";
import { ingestHistoryRow } from "@/lib/brain/ingest";
import { auditMetaOf } from "@/lib/history/meta";
import { pruneToolHistory, saveHistory } from "@/lib/history/store";
import { refuseCrossSite } from "@/lib/http/sameOrigin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/audit/analyze → written SEO + GEO verdict for an already-crawled report.
 *
 * Split from the crawl so the user sees the numbers immediately and can re-run just
 * the (cheap, model-dependent) analysis afterwards. The report comes back from the
 * client rather than being re-read server-side, which also lets the demo report be
 * analyzed — demo results are deliberately NOT written to history.
 *
 * Same-site JSON only (refuseCrossSite), checked before the body is read. Because the report
 * comes from the caller, a page on another site could otherwise post a forged one as
 * text/plain: it would spend the user's AI credits, be saved as an audit run, and put its
 * text into the Brain that AI chat reads. The audit page sends `Content-Type: application/json`.
 */
export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  let body: { report?: AuditReport } = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const report = body.report;
  if (!report?.target) return NextResponse.json({ error: "no_report" }, { status: 400 });
  // Nothing was read, so there is nothing to judge, and nothing to pay for.
  if (readNothing(report)) return NextResponse.json({ error: "nothing_read", message: `${NO_PAGE_READ}, so there is nothing to analyse. ${whyNothingRead(report, report.target)}` }, { status: 422 });

  try {
    const analysis = await analyzeAudit(report);
    if (!report.demo) await remember(report, analysis);
    return NextResponse.json(analysis);
  } catch (err) {
    return NextResponse.json(
      { error: "analyze_failed", message: (err as Error).message },
      { status: 502 },
    );
  }
}

/**
 * Attach the analysis to the run it analyses. This used to re-save the report with the default
 * dedupe, which deleted EVERY earlier audit of the domain — the run history lib/audit/jobs
 * keeps on purpose. Now the run's own row gains the analysis, and only a report that has no
 * stored run (history was down when it finished) is saved as a run of its own.
 */
async function remember(report: AuditReport, analysis: AuditAnalysis): Promise<void> {
  try {
    const run = await attachAuditAnalysis(report, analysis);
    if (run) {
      // The run's card shows an "AI analysis" badge from its summary, not from the report.
      await markAuditAnalyzed(run.id);
      // The run's Brain node picks up the verdicts (same history id, so a refresh, not a new run).
      void ingestHistoryRow({
        id: run.id,
        tool: "audit",
        query: report.target,
        engine: null,
        title: report.target,
        subtitle: run.subtitle,
        createdAt: run.createdAt,
        scope: run.scope,
        data: { report, analysis },
      });
      return;
    }
    const scope = await activeScope(report.siteUrl);
    await saveHistory({
      tool: "audit",
      query: report.target,
      engine: null,
      title: report.target,
      subtitle: auditLine(report),
      dedupe: false,
      data: { report, analysis },
      scope,
      meta: auditMetaOf(report, { analysis }),
    });
    await pruneToolHistory("audit", report.target, 20, scope);
  } catch {
    // History is a convenience; never fail the analysis over it.
  }
}
