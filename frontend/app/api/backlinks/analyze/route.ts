/**
 * POST /api/backlinks/analyze — the AI pass over an already-fetched backlink
 * overview. The client posts back the overview it is showing so the analysis
 * costs no extra DataForSEO credits.
 *
 * On success the history row is rewritten with overview + analysis together, so
 * reopening the run restores both.
 */

import { NextResponse, type NextRequest } from "next/server";
import { analyzeBacklinkProfile } from "@/lib/backlinks/analyze";
import type { BacklinkOverview } from "@/lib/backlinks/types";
import { saveHistory } from "@/lib/history/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const overview = body.overview as BacklinkOverview | undefined;
  if (!overview || !overview.target) {
    return NextResponse.json({ error: "invalid_overview" }, { status: 400 });
  }

  try {
    const analysis = await analyzeBacklinkProfile(overview);

    try {
      await saveHistory({
        tool: "backlinks",
        query: overview.target,
        engine: overview.mode,
        title: overview.target,
        subtitle: `${overview.referringDomains.toLocaleString()} ref domains · rank ${overview.rank ?? "—"} · ${analysis.opportunities.length} opportunities`,
        data: { overview, analysis },
      });
    } catch {
      // History is a convenience; never fail a finished analysis over it.
    }

    return NextResponse.json(analysis);
  } catch (err) {
    return NextResponse.json({ error: "analyze_failed", message: (err as Error).message }, { status: 502 });
  }
}
