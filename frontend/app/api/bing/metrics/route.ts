/**
 * GET /api/bing/metrics?property=&force=1 → BingMetricsResponse: everything the Bing page shows for
 * the property's matching Bing site (daily totals, weekly queries and pages, crawl, issues, links,
 * sitemaps, quota, imported AI Performance, notes), cached for a day.
 *
 * Instead of data, a state the page shows (BingStateAnswer): 409 not_connected, 200 no_site, 403
 * bad_key / no_permission, 429 throttled, 502 failed. `force=1` fetches again and must name the property.
 */

import { type NextRequest } from "next/server";
import { bingErrorResponse, bingJson } from "@/lib/bing/respond";
import { getBingMetrics } from "@/lib/bing/service";
import { siteToChange, siteToRead } from "@/lib/gsc/requestSite";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const force = req.nextUrl.searchParams.get("force") === "1";
  const { property, refused } = await (force ? siteToChange : siteToRead)(req.nextUrl.searchParams.get("property"));
  if (refused) return refused;
  try {
    return bingJson(await getBingMetrics(property, { force }));
  } catch (err) {
    return bingErrorResponse(err);
  }
}
