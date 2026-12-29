/**
 * POST /api/serp/analyze — the AI pass over an already-fetched SERP. The client
 * posts back the report it is showing, so the analysis costs no extra SERP call.
 *
 * This is also where a SERP run enters history (report + analysis together).
 *
 * `property` (optional) is whose Brand Voice goes to the model, and whose Brain the run is filed in. It
 * has to be the account's (lib/gsc/requestSite), which is checked before anything is spent. With none,
 * there's no brand, and the run is filed under the property selected in the app.
 */

import { NextResponse, type NextRequest } from "next/server";
import { activeScope } from "@/lib/brain/active";
import { brandMeta } from "@/lib/brand/used";
import { siteOrNone } from "@/lib/gsc/requestSite";
import { analyzeSerpReport } from "@/lib/serp/analyze";
import { engineLabel } from "@/lib/serp/mappers";
import type { SerpReport } from "@/lib/serp/types";
import { pruneHistoryRuns, saveHistory } from "@/lib/history/store";

/**
 * Google AI Mode answers kept per keyword, market and device: each is a paid answer that changes between
 * runs, so it is kept (dedupe off) — but only beside other answers of the same lookup, so runs of another
 * engine, market or device never push it out. Other engines keep their one newest run per engine and
 * market, as they always did (saveHistory's dedupe).
 */
const KEEP_AI_MODE_RUNS = 10;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const report = body.report as SerpReport | undefined;
  if (!report || !Array.isArray(report.rows) || !report.engine) {
    return NextResponse.json({ error: "invalid_report" }, { status: 400 });
  }

  const { property, refused } = await siteOrNone(body.property);
  if (refused) return refused;

  try {
    const analysis = await analyzeSerpReport(report, property);

    try {
      const scope = await activeScope(property);
      await saveHistory({
        tool: "serp",
        query: report.keyword,
        engine: report.engine,
        location: report.locationName,
        language: report.languageCode,
        title: report.keyword,
        subtitle: `${engineLabel(report.engine)}${report.engine === "ai_mode" && report.device === "mobile" ? " · mobile" : ""} · ${report.rows.length} ${report.engine === "ai_mode" ? "sources" : "results"} · ${analysis.topicIdeas.length} topic ideas`,
        data: { report, analysis },
        dedupe: report.engine !== "ai_mode",
        scope,
        meta: brandMeta(property),
      });
      if (report.engine === "ai_mode") {
        await pruneHistoryRuns("serp", report.keyword, KEEP_AI_MODE_RUNS, {
          scope,
          engine: "ai_mode",
          location: report.locationName,
          language: report.languageCode,
          device: report.device === "mobile" ? "mobile" : "desktop",
        });
      }
    } catch {
      // History is a convenience; never fail a finished analysis over it.
    }

    return NextResponse.json(analysis);
  } catch (err) {
    return NextResponse.json({ error: "analyze_failed", message: (err as Error).message }, { status: 502 });
  }
}
