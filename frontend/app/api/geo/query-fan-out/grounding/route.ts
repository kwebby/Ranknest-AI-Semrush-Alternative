import { type NextRequest, NextResponse } from "next/server";
import { pageOf } from "@/lib/geo/visibility/report";
import { contextSet, failure, trackContext } from "@/lib/geo/visibility/http";
import { bestPagesOf, groundingData, groundingDetail } from "@/lib/geo/grounding/server";
import { isFixable, queryGroundingRows, summarize } from "@/lib/geo/grounding/rows";
import { GROUNDING_SORT_COLS, isGroundingState, type GroundingSortCol } from "@/lib/geo/grounding/types";
import { kbOf } from "@/lib/geo/fanout/analyze";
import { isPlatform } from "@/lib/geo/visibility/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The fix list the LLM prompt exports: every fixable row, capped so a 50,000-keyword set stays one file. */
const FIXES_MAX = 5000;

/**
 * GET /api/geo/query-fan-out/grounding?property=…            the summary per platform + a page of rows
 *   &platform=chatgpt&state=retrieved|fixable&search=…&sort=…&dir=…&page=1&size=100
 * GET …?view=detail&id=<platform>:<key>                     one row's drawer
 * GET …?view=fixes                                           every Retrieved-not-cited / Not-retrieved row (LLM prompt)
 *
 * Always the header property's OWN site (grounding is where you stand). Free: reads only — the
 * Knowledge Base passage is a keyword search, no embeddings.
 */
export async function GET(req: NextRequest) {
  try {
    const p = req.nextUrl.searchParams;
    const ctx = await trackContext({ property: p.get("property"), target: null }, { change: false });
    const set = ctx.target ? await contextSet(ctx) : null;
    const base = { property: ctx.property, scope: ctx.scope, target: ctx.target };
    const view = p.get("view") ?? "rows";

    // The Knowledge Base of this site, under its own property or another form of it (sc-domain: or https://).
    const kbProperty = ctx.property ?? (p.get("property") || null);

    if (view === "detail") {
      const kb = await kbOf(kbProperty).catch(() => ({ property: null, pages: 0 }));
      const detail = await groundingDetail({ scope: ctx.scope, target: ctx.target, property: kb.property, set, id: String(p.get("id") ?? "") });
      if (!detail) return NextResponse.json({ error: "unknown_row", message: "That keyword has no answer to show any more. Reload the page." }, { status: 404 });
      return NextResponse.json({ ...base, ...detail });
    }

    const data = await groundingData({ scope: ctx.scope, target: ctx.target, set });

    if (view === "fixes") {
      const fixes = data.rows.filter(isFixable).slice(0, FIXES_MAX);
      const best = bestPagesOf(data.checks, data.keywords);
      return NextResponse.json({ ...base, fixes, total: data.rows.filter(isFixable).length, bestPages: Object.fromEntries(fixes.map((f) => [f.key, best.get(f.key) ?? null])) });
    }

    const platform = p.get("platform") ?? "";
    const state = p.get("state") ?? "";
    const sort = (GROUNDING_SORT_COLS as readonly string[]).includes(String(p.get("sort"))) ? (p.get("sort") as GroundingSortCol) : undefined;
    const rows = queryGroundingRows(data.rows, {
      platform: isPlatform(platform) ? platform : "",
      state: state === "fixable" || isGroundingState(state) ? state : "",
      search: p.get("search") ?? "",
      sort,
      dir: p.get("dir") === "asc" ? "asc" : "desc",
    });
    const size = Math.min(200, Math.max(10, Number(p.get("size")) || 100));
    const kb = await kbOf(kbProperty).catch(() => ({ pages: 0 }));
    return NextResponse.json({
      ...base,
      hasSet: !!set,
      checks: data.checks.length,
      answers: data.answers.filter((a) => !a.predicted).length,
      chatgptPool: data.rows.some((r) => r.platform === "chatgpt" && r.pool != null),
      summary: summarize(data.rows),
      totalAll: data.rows.length,
      fixable: data.rows.filter(isFixable).length,
      kbPages: kb.pages,
      ...pageOf(rows, Number(p.get("page")) || 1, size),
    });
  } catch (err) {
    return failure(err);
  }
}
