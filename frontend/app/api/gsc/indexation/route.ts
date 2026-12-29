/**
 * GET /api/gsc/indexation?property=&force=1 → the coverage report: every known URL
 * with its index status, sitemap summaries, totals and today's inspection quota.
 *
 * Cached for 24h; `force=1` rebuilds it (refetching sitemaps, keeping every stored
 * inspection result). A rebuild, and the Brain's record of the visit, need the property to be named.
 */

import { NextResponse, type NextRequest } from "next/server";
import { recordIndexation } from "@/lib/brain/activity";
import { getIndexation } from "@/lib/gsc/indexation-service";
import { namesProperty } from "@/lib/gsc/resolve";
import { siteToChange, siteToRead } from "@/lib/gsc/requestSite";
import { gscErrorResponse } from "@/lib/gsc/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const force = params.get("force") === "1";
  const { property: siteUrl, refused } = await (force ? siteToChange : siteToRead)(params.get("property"));
  if (refused) return refused;

  try {
    const report = await getIndexation(siteUrl, { force });
    if (namesProperty(params.get("property"))) recordIndexation(report);
    return NextResponse.json(report);
  } catch (err) {
    return gscErrorResponse(err);
  }
}
