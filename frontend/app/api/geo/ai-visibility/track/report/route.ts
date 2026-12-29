import { type NextRequest, NextResponse } from "next/server";
import { bad, failure, reportRun } from "@/lib/geo/visibility/http";
import { sortRows } from "@/components/ui/tableSort";
import { pageOf } from "@/lib/geo/visibility/report";
import type { CitedPageRow, IdeaRow } from "@/lib/geo/visibility/types";
import { isPlatform } from "@/lib/geo/visibility/types";
import { checksOfKeyword } from "@/lib/geo/visibility/store";
import { isSetView, latestChecksOfKeyword } from "@/lib/geo/visibility/setview";
import { bestPages, built, queryGaps, queryRows } from "@/lib/geo/visibility/views";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/geo/ai-visibility/track/report?property=…&target=…&run=…&view=…
 *   (no `run`: the whole set — the latest result of every keyword × platform across its runs)
 *   keywords   the keyword × platform table (page, size, sort, dir, search, show)
 *   gaps       competitor cited, you not (platform, search, sort, dir, page, size); all=1 → every gap
 *              grouped by keyword with your best matching page (the LLM prompt export)
 *   pages      your cited pages · ideas  ChatGPT's fan-out queries · competitors  share of citations
 *   keyword    one keyword's checks with their facts (key)
 * Free: reads the stored facts only. Fills in while the run is still collecting.
 */
export async function GET(req: NextRequest) {
  try {
    const { run, error } = await reportRun(req);
    if (error) return error;
    if (!run) return NextResponse.json({ run: null });
    const p = req.nextUrl.searchParams;
    const size = Math.min(500, Math.max(10, Number(p.get("size")) || 50));
    const page = Number(p.get("page")) || 1;
    const b = await built(run);
    switch (p.get("view")) {
      case "keywords": {
        const rows = queryRows(b, { sort: p.get("sort") ?? undefined, dir: p.get("dir") ?? undefined, search: p.get("search") ?? undefined, show: p.get("show") ?? undefined });
        return NextResponse.json({ run, ...pageOf(rows, page, size) });
      }
      case "gaps": {
        const rows = queryGaps(b, { platform: p.get("platform") ?? undefined, search: p.get("search") ?? undefined, sort: p.get("sort") ?? undefined, dir: p.get("dir") ?? undefined });
        if (p.get("all") === "1") {
          const best = await bestPages(run, b);
          return NextResponse.json({ run, rows, best: Object.fromEntries(rows.map((r) => [r.key, best.get(r.key) ?? null])) });
        }
        return NextResponse.json({ run, ...pageOf(rows, page, size) });
      }
      case "pages": {
        // The app's one ordering (components/ui/tableSort) on the server, so a big list sorts whole, then pages.
        const col = p.get("sort") ?? "";
        const value: ((r: CitedPageRow) => unknown) | null =
          col === "url" ? (r) => r.url : col === "citations" ? (r) => r.citations : col === "keywords" ? (r) => r.keywords : isPlatform(col) ? (r) => r.byPlatform[col] ?? 0 : null;
        const rows = value ? sortRows(b.pages, value, p.get("dir") === "asc" ? "asc" : "desc") : b.pages;
        return NextResponse.json({ run, ...pageOf(rows, page, size) });
      }
      case "ideas": {
        const col = p.get("sort") ?? "";
        const value: ((r: IdeaRow) => unknown) | null = col === "query" ? (r) => r.query : col === "count" ? (r) => r.count : col === "tracked" ? (r) => (r.tracked ? 1 : 0) : null;
        const rows = value ? sortRows(b.ideas, value, p.get("dir") === "asc" ? "asc" : "desc") : b.ideas;
        return NextResponse.json({ run, ...pageOf(rows, page, size) });
      }
      case "competitors":
        return NextResponse.json({ run, summary: b.summary, ...pageOf(b.summary.topDomains, page, size) });
      case "keyword": {
        const key = String(p.get("key") ?? "");
        const k = b.keywords.get(key);
        if (!k) return bad("unknown_keyword", "That keyword is not in this run.", 404);
        return NextResponse.json({ run, keyword: k, checks: isSetView(run) ? await latestChecksOfKeyword(run.setId, key) : await checksOfKeyword(run.id, key) });
      }
      default:
        return NextResponse.json({ run, summary: b.summary, coverage: b.coverage ?? null });
    }
  } catch (err) {
    return failure(err);
  }
}
