import { NextResponse, type NextRequest } from "next/server";
import { auditScopesFor, getAuditRun, listAuditRuns, MAX_RUNS_PAGE } from "@/lib/audit/runs";
import { normalizeDomain } from "@/lib/audit/domain";
import { activeScope } from "@/lib/brain/active";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/audit/history?target=example.com[&siteUrl=…]
 *   → every past run for that domain, newest first (summaries only — a full report is
 *     megabytes, so the list stays light and the client fetches one on demand).
 *
 * GET /api/audit/history?id=<runId>[&siteUrl=…]
 *   → the full saved report for one run.
 *
 * Audits are stored with `dedupe: false`, so this is a real timeline rather than a
 * single latest row.
 *
 * Both are limited to the Brains the domain's runs can be filed under, seen from the selected
 * property (lib/audit/runs auditScopesFor): that property's own, and the domain's when it is a
 * connected property of its own. This used to read the newest 200 audit rows of EVERY Brain and
 * filter by domain in JS, so a domain audited under another property showed up here, and a
 * domain's older runs fell off the list once 200 audits of other sites were saved after them.
 */
export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id");
  const selected = await activeScope(req.nextUrl.searchParams.get("siteUrl"));

  if (id) {
    try {
      const run = await getAuditRun(id, null);
      if (!run || !auditScopesFor(selected, run.domain).includes(run.scope)) return NextResponse.json({ found: false });
      return NextResponse.json({
        found: true,
        savedAt: run.savedAt,
        report: run.report,
        analysis: run.analysis,
        config: run.config,
      });
    } catch {
      return NextResponse.json({ found: false });
    }
  }

  const target = String(req.nextUrl.searchParams.get("target") ?? "").trim();
  if (!target) return NextResponse.json({ runs: [] });

  // A target that is no domain ("/", "https://", "?q") has no runs. It used to normalize to "",
  // which listAuditRuns read as "every domain" and auditScopesFor as General: every run of the
  // selected Brain and of General came back.
  const domain = normalizeDomain(target);
  if (!domain) return NextResponse.json({ runs: [] });

  try {
    const { runs } = await listAuditRuns({ scope: auditScopesFor(selected, domain), domain, limit: MAX_RUNS_PAGE });
    return NextResponse.json({
      runs: runs.map((run) => ({
        id: run.id,
        savedAt: run.savedAt,
        title: run.title,
        subtitle: run.subtitle,
        meta: run.meta,
      })),
    });
  } catch {
    return NextResponse.json({ runs: [] });
  }
}
