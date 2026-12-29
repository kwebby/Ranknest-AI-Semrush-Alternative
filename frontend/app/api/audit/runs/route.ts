import { NextResponse, type NextRequest } from "next/server";
import { listAuditRuns, MAX_RUNS_PAGE } from "@/lib/audit/runs";
import { activeScope } from "@/lib/brain/active";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/audit/runs[?siteUrl=…][&domain=…][&limit=…][&cursor=…]
 *   → { scope, runs: AuditRunSummary[], nextCursor, total, domains }
 *
 * Every saved audit in the Brain of the property selected in the header (one property picker:
 * `siteUrl`, when the page sends it, is that same selection, as GET /api/audit/job takes it).
 * Ad-hoc domains audited while that property was selected are its runs too. Each run carries
 * its summary (scores, counts, duration, crawl kind, analysis flag), the previous run of its
 * domain and the delta against it. Domains come newest-first with their runs together, so the
 * page can stack them; `cursor` is the previous answer's `nextCursor`.
 *
 * Reads summaries only — a run's report is GET /api/audit/runs/<id>. Always answers: with no
 * database the list is whatever the write buffer holds.
 */
export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams;
  const scope = await activeScope(p.get("siteUrl"));
  const limit = Number(p.get("limit"));
  try {
    const list = await listAuditRuns({
      scope,
      domain: p.get("domain"),
      limit: Number.isFinite(limit) && limit > 0 ? Math.min(limit, MAX_RUNS_PAGE) : undefined,
      cursor: p.get("cursor"),
    });
    return NextResponse.json({ scope, ...list }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json(
      { scope, runs: [], nextCursor: null, total: 0, domains: 0 },
      { headers: { "Cache-Control": "no-store" } },
    );
  }
}
