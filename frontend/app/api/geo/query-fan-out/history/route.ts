import { type NextRequest, NextResponse } from "next/server";
import { failure, fanoutContext } from "@/lib/geo/fanout/http";
import { groupRuns, historyRowOfCheck, historyRowOfRun, queryHistory } from "@/lib/geo/fanout/history";
import { isEngine } from "@/lib/geo/fanout/model";
import { answerLimits, answerSummaries, checkKeywordRows, runRecords } from "@/lib/geo/fanout/runs";
import { backfillStatus } from "@/lib/geo/fanout/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/geo/query-fan-out/history?property=…&page=&size=&sort=&dir=&search=&engine=&checks=1 → one page of
 * the Brain's lookups, one row per lookup (and with `checks=1`, a row per keyword AI Visibility checks
 * recorded searches for; no answer text exists for those). Free: reads only.
 */
export async function GET(req: NextRequest) {
  try {
    const p = req.nextUrl.searchParams;
    const ctx = await fanoutContext(p.get("property"), { change: false });
    const withChecks = p.get("checks") === "1";
    const [summaries, records, limits, backfill, checks] = await Promise.all([
      answerSummaries(ctx.scope),
      runRecords(ctx.scope),
      answerLimits(ctx.scope),
      backfillStatus(ctx.scope),
      withChecks ? checkKeywordRows(ctx.scope) : Promise.resolve([]),
    ]);
    const lookups = groupRuns(summaries, records);
    const rows = [...lookups.map(historyRowOfRun), ...checks.map(historyRowOfCheck)];
    const engine = p.get("engine");
    const page = queryHistory(rows, { search: (p.get("search") ?? "").slice(0, 200), engine: isEngine(engine) ? engine : "", sort: p.get("sort"), dir: p.get("dir"), page: Number(p.get("page")) || 1, size: Number(p.get("size")) || 50 });
    return NextResponse.json({ property: ctx.property, site: ctx.ownTarget, backfill, limits, lookups: lookups.length, checks: checks.length, ...page });
  } catch (err) {
    return failure(err);
  }
}
