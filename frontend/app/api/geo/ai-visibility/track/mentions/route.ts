import { type NextRequest, NextResponse } from "next/server";
import { contextSet, failure, trackContext } from "@/lib/geo/visibility/http";
import { syncLocal } from "@/lib/geo/mentions/local";
import { mentionsTable, syncFindings } from "@/lib/geo/visibility/findings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/geo/ai-visibility/track/mentions?property=…&target=…&family=all|google|chatgpt&q=&sort=&dir=&page=&size=
 * → the Mentions tab's "Prompts mentioning {brand}": one sorted page of what the user's own AI
 * Visibility checks found (cited or named) merged with the AI mentions database (a saved report, `report`
 * picks which, and every row "Get every mention" fetched), and the counts the Overview, the banner and
 * the table header all show (lib/geo/visibility/findings.ts mentionsTable). `q` is the search box: a plain
 * string over the question, cited URL, excerpt, platform and source. `cited=own`: only the rows the checks and
 * searches still find citing you (the Mention Keywords tab). Free: it only reads.
 */
export async function GET(req: NextRequest) {
  try {
    const p = req.nextUrl.searchParams;
    const ctx = await trackContext({ property: p.get("property"), target: p.get("target") }, { change: false });
    const empty = { rows: [], page: 1, pages: 1, total: 0, counts: { total: 0, totalCited: 0, fresh: 0, freshCited: 0, own: 0, database: false, fetched: 0, rows: 0, cited: 0, dropped: 0 }, catchingUp: false };
    if (!ctx.target) return NextResponse.json({ target: "", ...empty });
    // No keyword set is fine: a saved report and fetched rows don't need one.
    const set = await contextSet(ctx);
    const checks = set ? await syncFindings(set.id).catch(() => ({ catchingUp: false })) : { catchingUp: false };
    const target = set?.target ?? (ctx.own ? ctx.ownTarget : ctx.target);
    const local = await syncLocal(ctx.scope, target, ctx.own);
    const catchingUp = checks.catchingUp || local.catchingUp;
    const family = p.get("family");
    const table = await mentionsTable(ctx.scope, target, {
      reportId: p.get("report"),
      q: p.get("q"),
      family: family === "google" || family === "chatgpt" ? family : "all",
      sort: p.get("sort") ?? undefined,
      dir: p.get("dir") ?? undefined,
      page: Number(p.get("page")) || 1,
      size: Number(p.get("size")) || 50,
      ownCited: p.get("cited") === "own",
    });
    return NextResponse.json({ target, ...table, catchingUp });
  } catch (err) {
    return failure(err);
  }
}
