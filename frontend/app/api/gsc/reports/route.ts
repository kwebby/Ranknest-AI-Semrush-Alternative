/**
 * GET /api/gsc/reports?property=&type=&force=1&engine=
 *
 * Without `type` it returns the reports index (every stored summary, no rebuilding).
 * With `type` it returns that one report in full, building it if it isn't cached. `force=1`, and
 * the Brain's record of the visit, need the property to be named.
 *
 * `engine`: missing or "google" is Search Console alone, exactly as before. "bing" and
 * "both" build the same reports on Bing's data, or on Google + Bing merged (lib/search/service), with
 * each row's engine split; Bing problems answer as /api/bing/metrics does.
 */

import { NextResponse, type NextRequest } from "next/server";
import { recordGscReport } from "@/lib/brain/activity";
import { REPORT_TYPES } from "@/lib/gsc/core";
import { getReport, getReportsOverview } from "@/lib/gsc/service";
import { namesProperty } from "@/lib/gsc/resolve";
import { siteToChange, siteToRead } from "@/lib/gsc/requestSite";
import type { ReportType } from "@/lib/gsc/types";
import { searchErrorResponse } from "@/lib/search/respond";
import { getEngineReport, getEngineReportsOverview } from "@/lib/search/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const force = params.get("force") === "1";
  const { property: siteUrl, refused } = await (force ? siteToChange : siteToRead)(params.get("property"));
  if (refused) return refused;

  const type = params.get("type");
  const engine = (params.get("engine") ?? "google").trim().toLowerCase();
  if (engine === "bing" || engine === "both") {
    try {
      if (!type) return NextResponse.json(await getEngineReportsOverview(siteUrl, engine));
      if (!REPORT_TYPES.includes(type as ReportType)) {
        return NextResponse.json({ error: "bad_type" }, { status: 400 });
      }
      return NextResponse.json(await getEngineReport(siteUrl, type as ReportType, engine, { force }));
    } catch (err) {
      return searchErrorResponse(err);
    }
  }
  if (engine !== "google") return NextResponse.json({ error: "bad_engine" }, { status: 400 });

  try {
    if (!type) return NextResponse.json(await getReportsOverview(siteUrl));
    if (!REPORT_TYPES.includes(type as ReportType)) {
      return NextResponse.json({ error: "bad_type" }, { status: 400 });
    }
    const report = await getReport(siteUrl, type as ReportType, { force });
    // The user opened this report: one node per report in the property's Brain, counted once
    // per rebuilt dataset. The index above (no type) is a listing, not a visit.
    if (namesProperty(params.get("property"))) recordGscReport(report);
    return NextResponse.json(report);
  } catch (err) {
    const message = (err as Error).message;
    const forbidden = /sufficient permission|does not have|\b403\b/i.test(message);
    const error = message === "not_connected" ? "not_connected" : forbidden ? "no_permission" : "fetch_failed";
    return NextResponse.json(
      { error, message },
      { status: error === "not_connected" ? 409 : error === "no_permission" ? 403 : 502 },
    );
  }
}
