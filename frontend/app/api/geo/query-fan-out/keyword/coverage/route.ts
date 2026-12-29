import { type NextRequest, NextResponse } from "next/server";
import { searchKnowledgeBase } from "@/lib/kb/retrieve";
import { keywordKey } from "@/lib/geo/visibility/keywords";
import { kbOf } from "@/lib/geo/fanout/analyze";
import { failure, fanoutContext } from "@/lib/geo/fanout/http";
import { coverageOf, type CoverageRow } from "@/lib/geo/fanout/model";
import { keywordView } from "@/lib/geo/fanout/runs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Searches one page looks up at most: a keyword's run holds a few, plus what checks recorded. */
const COVERAGE_MAX = 60;

/**
 * GET /api/geo/query-fan-out/keyword/coverage?property=…&q=&run= → which of the searches on the keyword's
 * page the user's Knowledge Base answers. Free: keyword search only (`queryVector: null`), so no
 * embeddings key is spent. Separate from the page's data so a large index never holds the page up.
 */
export async function GET(req: NextRequest) {
  try {
    const p = req.nextUrl.searchParams;
    const ctx = await fanoutContext(p.get("property"), { change: false });
    // Signed out of Search Console, an index that already exists for the property still counts (kbOf).
    const kb = await kbOf(ctx.property ?? p.get("property"));
    if (!kb.property || !kb.pages) return NextResponse.json({ kb, rows: [], skipped: 0 });
    const view = await keywordView(ctx.scope, p.get("q"), p.get("run"));
    const queries = new Map<string, string>();
    for (const q of [...(view.run?.answers ?? []).flatMap((a) => a.fanOut), ...view.seen.map((s) => s.query)]) {
      const key = keywordKey(q);
      if (key && !queries.has(key)) queries.set(key, q);
    }
    const todo = [...queries].slice(0, COVERAGE_MAX);
    const rows: CoverageRow[] = [];
    for (const [key, query] of todo) {
      const hits = await searchKnowledgeBase(kb.property, query, { k: 4, queryVector: null }).catch(() => []);
      rows.push(coverageOf(key, query, hits));
    }
    return NextResponse.json({ kb, rows, skipped: queries.size - todo.length });
  } catch (err) {
    return failure(err);
  }
}
