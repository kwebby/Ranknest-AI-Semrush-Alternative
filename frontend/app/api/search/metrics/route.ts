/**
 * GET /api/search/metrics?property=&engine=google|bing|both&force=1 → SearchMetricsResponse: the
 * Performance page's numbers for one engine or both merged, with each engine's part.
 *
 * engine=google (the default) carries exactly /api/gsc/metrics' `metrics`. engine=both without Bing
 * answers Google's numbers with `bing.state` saying why. Google failures answer as /api/gsc/metrics
 * (409/403/502), Bing ones as /api/bing/metrics. `force=1` fetches again and must name the property.
 */

import { NextResponse, type NextRequest } from "next/server";
import { siteToChange, siteToRead } from "@/lib/gsc/requestSite";
import { isEngine } from "@/lib/search/engine";
import { searchErrorResponse } from "@/lib/search/respond";
import { getSearchMetrics } from "@/lib/search/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const raw = (params.get("engine") ?? "google").trim().toLowerCase();
  if (!isEngine(raw)) return NextResponse.json({ error: "bad_engine", message: "The engine must be google, bing or both." }, { status: 400 });
  const force = params.get("force") === "1";
  const { property, refused } = await (force ? siteToChange : siteToRead)(params.get("property"));
  if (refused) return refused;
  try {
    return NextResponse.json(await getSearchMetrics(property, raw, { force }));
  } catch (err) {
    return searchErrorResponse(err);
  }
}
