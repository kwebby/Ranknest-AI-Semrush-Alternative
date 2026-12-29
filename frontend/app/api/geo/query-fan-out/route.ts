import { type NextRequest, NextResponse } from "next/server";
import { hasDataForSeoCredentials } from "@/lib/dataforseo/client";
import { keywordKey } from "@/lib/geo/visibility/keywords";
import { addFanout, setFor } from "@/lib/geo/visibility/service";
import { loadKeywords } from "@/lib/geo/visibility/store";
import type { CoverageRow } from "@/lib/geo/fanout/model";
import { ROWS_KEPT, backfillStatus, backfillStep, latestCoverage, prunedCount } from "@/lib/geo/fanout/store";
import { queryTable, tableFor, tableQueryOf } from "@/lib/geo/fanout/table";
import { bad, failure, fanoutContext, marketFor } from "@/lib/geo/fanout/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Keywords listed per query in the response; the row still says how many led to it (and search reads them all). */
const FROM_MAX = 20;

/**
 * GET /api/geo/query-fan-out?property=…&page=&size=&sort=&dir=&engine=&brand=&coverage=&notTracked=1&search=
 * → ONE page of the header property's fan-out queries, filtered, searched and sorted here (the table
 * can hold tens of thousands): the engines that searched each, the keywords it came from, your brand
 * in those answers, whether AI Visibility tracks it, the latest Knowledge Base coverage, and totals.
 * Free: reads only. While the one-time copy of earlier AI Visibility checks is still running it says
 * so (`backfill`) and sends no rows: the page takes the copy's steps (POST action "backfill").
 */
export async function GET(req: NextRequest) {
  try {
    const p = req.nextUrl.searchParams;
    // Not a plain read: tableFor deletes the oldest searches past the limit. So this keeps the default,
    // which refuses a site that can't be checked.
    const ctx = await fanoutContext(p.get("property"));
    const [backfill, dfs, market, pruned] = await Promise.all([backfillStatus(ctx.scope), hasDataForSeoCredentials().catch(() => false), marketFor(ctx.set), prunedCount(ctx.scope).catch(() => 0)]);
    const head = { property: ctx.property, scope: ctx.scope, site: ctx.ownTarget, tracking: !!ctx.set, dfs, market, backfill, bound: { kept: ROWS_KEPT, pruned } };
    if (!backfill.done) return NextResponse.json({ ...head, coverage: null, totals: null, rows: [], total: 0, page: 1, pages: 1, untracked: 0 });
    const [table, coverage, keywords] = await Promise.all([
      tableFor(ctx.scope),
      latestCoverage(ctx.scope),
      ctx.set ? loadKeywords(ctx.set.id).catch(() => []) : Promise.resolve([]),
    ]);
    const tracked = new Set(keywords.map((k) => k.key));
    const covMap = new Map<string, CoverageRow>((coverage?.rows ?? []).map((r) => [r.key, r] as const));
    const page = queryTable(table, tableQueryOf(p), tracked, covMap);
    return NextResponse.json({
      ...head,
      coverage: coverage ? { id: coverage.id, createdAt: coverage.createdAt, counts: coverage.counts, kbPages: coverage.kbPages } : null,
      totals: table.totals,
      ...page,
      rows: page.rows.map((r) => ({ ...r, from: r.from.slice(0, FROM_MAX) })),
    });
  } catch (err) {
    return failure(err);
  }
}

/**
 * POST /api/geo/query-fan-out
 *   { property, action: "track", queries: string[] } → the queries join the property's AI Visibility
 *     keywords, tagged "From query fan-out", each kept whole. Free: nothing is checked until the user
 *     runs AI Visibility.
 *   { property, action: "backfill" } → one short step (about half a second) of copying the fan-out of
 *     earlier AI Visibility checks in; its progress. Free. A second request while a step runs waits for
 *     that step instead of starting another.
 */
export async function POST(req: NextRequest) {
  let body: { property?: unknown; action?: unknown; queries?: unknown } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return bad("invalid_json", "The request body is not JSON.");
  }
  try {
    const ctx = await fanoutContext(body.property, { change: true });
    if (body.action === "backfill") return NextResponse.json({ ok: true, backfill: await backfillStep(ctx.scope) });
    if (body.action !== "track") return bad("unknown_action", "Unknown action.");
    if (!ctx.ownTarget) return bad("no_property", "Pick a property in the header first.");
    const queries = (Array.isArray(body.queries) ? body.queries : []).map((q) => String(q ?? "")).filter((q) => keywordKey(q)).slice(0, 1000);
    if (!queries.length) return bad("no_queries", "Pick at least one query.");
    // An explicit action: the property's own set is made on the first one, as AI Visibility does.
    const set = ctx.set ?? (await setFor(ctx.scope, ctx.ownTarget, true));
    const out = await addFanout(set, queries);
    return NextResponse.json({ ok: true, ...out });
  } catch (err) {
    return failure(err);
  }
}
