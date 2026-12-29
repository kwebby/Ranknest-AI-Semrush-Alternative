import { type NextRequest, NextResponse } from "next/server";
import { hasDataForSeoCredentials } from "@/lib/dataforseo/client";
import { keywordKey } from "@/lib/geo/visibility/keywords";
import { failure, fanoutContext, marketFor } from "@/lib/geo/fanout/http";
import { answerLimits, keywordView, slimRun, trackedAmong } from "@/lib/geo/fanout/runs";
import { backfillStatus } from "@/lib/geo/fanout/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/geo/query-fan-out/keyword?property=…&q=<keyword>&run=<id> → everything saved for that keyword,
 * free, nothing is called: its runs (newest first), the one asked for as it was saved, what changed since
 * the previous run per engine, and the searches AI Visibility checks recorded for it.
 */
export async function GET(req: NextRequest) {
  try {
    const p = req.nextUrl.searchParams;
    const ctx = await fanoutContext(p.get("property"), { change: false });
    const [view, market, backfill, limits, dfs] = await Promise.all([keywordView(ctx.scope, p.get("q"), p.get("run")), marketFor(ctx.set), backfillStatus(ctx.scope), answerLimits(ctx.scope), hasDataForSeoCredentials().catch(() => false)]);
    const queries = [view.keyword, ...(view.run?.answers ?? []).flatMap((a) => a.fanOut), ...view.seen.map((s) => s.query)];
    const tracked = await trackedAmong(ctx.set?.id, [...new Set(queries.map(keywordKey).filter(Boolean))]);
    return NextResponse.json({ property: ctx.property, site: ctx.ownTarget, market, backfill, limits, dfs, ...view, runs: view.runs.map(slimRun), tracked });
  } catch (err) {
    return failure(err);
  }
}
