import { type NextRequest, NextResponse } from "next/server";
import { failure, reportRun } from "@/lib/geo/visibility/http";
import { PLATFORM_LABEL, STATE_LABEL, type VisPlatform } from "@/lib/geo/visibility/types";
import { isSetView } from "@/lib/geo/visibility/setview";
import { built, queryGaps, queryRows } from "@/lib/geo/visibility/views";
import { registerLibraryCsv } from "@/lib/library/store";
import { toCsv } from "@/lib/csv";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VIEWS = ["keywords", "gaps", "pages", "ideas", "competitors"] as const;
type View = (typeof VIEWS)[number];

/**
 * GET /api/geo/ai-visibility/track/export?property=…&target=…&run=…&view=keywords|gaps|pages|ideas|competitors
 * (no `run`: the whole set, the latest result of every keyword × platform) → the WHOLE table as CSV (not the page on screen — a 50,000-row set exports every row), also
 * kept in the Library under the property's Brain. Free.
 */
export async function GET(req: NextRequest) {
  try {
    const { run, error } = await reportRun(req);
    if (error) return error;
    if (!run) return NextResponse.json({ error: "no_run", message: "Nothing has been checked yet." }, { status: 404 });
    const p = req.nextUrl.searchParams;
    const view: View = (VIEWS as readonly string[]).includes(String(p.get("view"))) ? (p.get("view") as View) : "keywords";
    const b = await built(run);
    const platforms = run.platforms;
    let headers: string[] = [];
    let rows: (string | number | null)[][] = [];
    if (view === "keywords") {
      headers = ["Keyword", "Branded", "Impressions", "Clicks", "Avg position", "Search volume", "Cited on", ...platforms.flatMap((pl) => [PLATFORM_LABEL[pl], `${PLATFORM_LABEL[pl]} position`])];
      rows = queryRows(b, { sort: p.get("sort") ?? undefined, dir: p.get("dir") ?? undefined, search: p.get("search") ?? undefined, show: p.get("show") ?? undefined }).map((r) => [
        r.keyword,
        r.branded ? "yes" : "",
        r.impressions,
        r.clicks,
        r.position,
        r.volume,
        r.citedOn,
        ...platforms.flatMap((pl) => {
          const c = r.checks[pl];
          return [c ? (c.s == null ? "waiting" : STATE_LABEL[c.s]) : "", c?.p ?? ""];
        }),
      ]);
    } else if (view === "gaps") {
      headers = ["Keyword", "Platform", "Impressions", "Avg position", "Competitors cited (position)", "Competitor pages"];
      rows = queryGaps(b, { platform: p.get("platform") ?? undefined, search: p.get("search") ?? undefined }).map((g) => [
        g.keyword,
        PLATFORM_LABEL[g.platform],
        g.impressions,
        g.position,
        g.competitors.map((c) => `${c.d} (#${c.p})`).join("; "),
        g.competitors.map((c) => c.u).filter(Boolean).join(" "),
      ]);
    } else if (view === "pages") {
      headers = ["Page", "Citations", "Keywords", ...platforms.map((pl) => PLATFORM_LABEL[pl]), "Example keywords"];
      rows = b.pages.map((pg) => [pg.url, pg.citations, pg.keywords, ...platforms.map((pl: VisPlatform) => pg.byPlatform[pl] ?? 0), pg.sample.join("; ")]);
    } else if (view === "ideas") {
      headers = ["Fan-out query", "Keywords that led to it", "Already tracked", "Example keywords"];
      rows = b.ideas.map((i) => [i.query, i.count, i.tracked ? "yes" : "", i.from.join("; ")]);
    } else {
      headers = ["Domain", "Citations", "Share of citations", "Keywords", ...platforms.map((pl) => PLATFORM_LABEL[pl]), "You"];
      rows = b.summary.topDomains.map((d) => [d.domain, d.citations, `${(d.share * 100).toFixed(1)}%`, d.keywords, ...platforms.map((pl) => d.byPlatform[pl] ?? 0), d.isYou ? "yes" : ""]);
    }
    // The whole set is dated by its latest result; a single run by the day it ran.
    const day = (isSetView(run) ? (b.coverage?.latestAt ?? "") : run.createdAt).slice(0, 10);
    const title = `AI Visibility ${view} — ${run.target} (${isSetView(run) ? `all checks, latest ${day}` : day})`;
    // Kept in the Library (best-effort): an export the user made is a file they keep.
    await registerLibraryCsv({ title, headers, rows, origin: "export", sourceKind: "ai-visibility", sourceId: `aivis:${run.id}:${view}`, scope: run.scope }).catch(() => null);
    const csv = toCsv(headers, rows);
    const name = `ai-visibility-${view}-${run.target.replace(/[^a-z0-9.-]+/gi, "-")}-${isSetView(run) ? "all-" : ""}${day}.csv`;
    return new NextResponse(csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" } });
  } catch (err) {
    return failure(err);
  }
}
