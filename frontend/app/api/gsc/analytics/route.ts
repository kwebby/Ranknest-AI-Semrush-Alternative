/**
 * GET /api/gsc/analytics?property=&range=&force=1 → the full Search Analytics
 * explorer for one range: totals + deltas, daily series (both windows), country /
 * device / search-appearance breakdowns and the four keyword views.
 *
 * `force=1` refreshes the property's data, so it has to name the property.
 *
 * An unknown or missing `range` silently becomes "28d" rather than a 400 — the range
 * is a UI control, not something a user types.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getAnalytics } from "@/lib/gsc/service";
import { siteToChange, siteToRead } from "@/lib/gsc/requestSite";
import { isRangeKey } from "@/lib/gsc/ranges";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const force = params.get("force") === "1";
  const { property: siteUrl, refused } = await (force ? siteToChange : siteToRead)(params.get("property"));
  if (refused) return refused;

  const requested = params.get("range");
  const range = isRangeKey(requested) ? requested : "28d";

  try {
    const report = await getAnalytics(siteUrl, range, { force });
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
