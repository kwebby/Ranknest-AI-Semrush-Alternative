/**
 * GET /api/overview?property=&range=&force=1 — the dashboard's combined
 * Search Console + Google Analytics payload for one property.
 *
 * `property` may be left out: the first connected site is read then, which is what makes the
 * dashboard work on first load before the user has picked anything. One that's named has to be the
 * account's, and `force=1`, which refreshes its data, has to name one.
 */

import { NextResponse, type NextRequest } from "next/server";
import { buildOverview } from "@/lib/overview/build";
import { siteToChange, siteToRead } from "@/lib/gsc/requestSite";
import { isRangeKey } from "@/lib/gsc/ranges";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;

  const force = params.get("force") === "1";
  const { property: siteUrl, refused } = await (force ? siteToChange : siteToRead)(params.get("property"));
  if (refused) return refused;

  const rangeParam = params.get("range");
  const range = isRangeKey(rangeParam) ? rangeParam : "28d";

  return NextResponse.json(await buildOverview(siteUrl, range, { force }));
}
