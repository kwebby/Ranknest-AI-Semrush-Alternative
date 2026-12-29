/**
 * GET /api/gsc/metrics?property=&force=1 → the dashboard headline block
 * (clicks/impressions/CTR/position + deltas, daily series, position buckets,
 * top queries) for the resolved property.
 *
 * `force=1` re-syncs the property from Google before reading, which also regenerates
 * every report — that's the "Refresh" button on the dashboard. It has to name the property.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getMetrics, syncProperty } from "@/lib/gsc/service";
import { siteToChange, siteToRead } from "@/lib/gsc/requestSite";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const force = req.nextUrl.searchParams.get("force") === "1";
  const { property: siteUrl, refused } = await (force ? siteToChange : siteToRead)(req.nextUrl.searchParams.get("property"));
  if (refused) return refused;

  try {
    if (force) await syncProperty(siteUrl);
    const result = await getMetrics(siteUrl);
    return NextResponse.json(result);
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
