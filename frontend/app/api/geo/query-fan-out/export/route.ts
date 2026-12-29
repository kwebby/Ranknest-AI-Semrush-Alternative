import { type NextRequest, NextResponse } from "next/server";
import { CSV_MIME, toCsv } from "@/lib/csv";
import type { CoverageRow } from "@/lib/geo/fanout/model";
import { loadKeywords } from "@/lib/geo/visibility/store";
import { latestCoverage } from "@/lib/geo/fanout/store";
import { PAGE_MAX, csvRows, queryTable, tableFor, tableQueryOf } from "@/lib/geo/fanout/table";
import { failure, fanoutContext } from "@/lib/geo/fanout/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Rows a CSV may hold: the whole bounded table. */
const CSV_MAX = 60_000;

/**
 * GET /api/geo/query-fan-out/export?format=csv|json&<the table's filters and sort> → every row the
 * Queries table's filters match, in its order: a CSV file, or (json) the first PAGE_MAX rows for the
 * LLM prompt, with the full count so the prompt can say what it leaves out. Free.
 */
export async function GET(req: NextRequest) {
  try {
    const p = req.nextUrl.searchParams;
    // Not a plain read: tableFor deletes the oldest searches past the limit (../route.ts).
    const ctx = await fanoutContext(p.get("property"));
    const [table, coverage, keywords] = await Promise.all([tableFor(ctx.scope), latestCoverage(ctx.scope), ctx.set ? loadKeywords(ctx.set.id).catch(() => []) : Promise.resolve([])]);
    const tracked = new Set(keywords.map((k) => k.key));
    const covMap = new Map<string, CoverageRow>((coverage?.rows ?? []).map((r) => [r.key, r] as const));
    const csv = p.get("format") !== "json";
    const q = { ...tableQueryOf(p), page: 1, size: csv ? CSV_MAX : PAGE_MAX };
    const out = queryTable(table, q, tracked, covMap);
    if (!csv) return NextResponse.json({ site: ctx.ownTarget, property: ctx.property, total: out.total, rows: out.rows });
    const { headers, rows } = csvRows(out.rows);
    const name = `query-fan-out-${(ctx.ownTarget || "site").replace(/[^a-z0-9.-]/gi, "-")}.csv`;
    return new NextResponse(toCsv(headers, rows, { bom: true }), { headers: { "Content-Type": CSV_MIME, "Content-Disposition": `attachment; filename="${name}"` } });
  } catch (err) {
    return failure(err);
  }
}
