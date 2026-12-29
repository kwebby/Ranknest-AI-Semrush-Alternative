/**
 * GET /api/gsc/hourly?property=&hours=24 → the last N hours of Search traffic.
 *
 * Always answers 200 with a typed HourlyTraffic body once a property resolves, because
 * this is a dashboard panel: "Google hasn't published these hours yet" and "your token
 * expired" are both states the panel should render, not failures that blank the screen.
 * A property that's refused is answered as every GSC route does (lib/gsc/requestSite), except
 * when the account's sites can't be checked, which happens when the grant is revoked or the
 * machine is offline: that's one of the states the panel renders.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getHourlyTraffic } from "@/lib/gsc/hourly";
import { siteToRead } from "@/lib/gsc/requestSite";
import type { HourlyTraffic } from "@/lib/gsc/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const { property: siteUrl, refused, refusal } = await siteToRead(req.nextUrl.searchParams.get("property"));
    if (refused && refusal.error === "sites_unavailable") throw new Error(refusal.message);
    if (refused) return refused;

    const requested = Number(req.nextUrl.searchParams.get("hours"));
    const hours = Number.isFinite(requested) && requested > 0 ? requested : 24;

    const result = await getHourlyTraffic(siteUrl, { hours });
    return NextResponse.json({ property: siteUrl, ...result });
  } catch (err) {
    const body: HourlyTraffic = {
      status: "failed",
      points: [],
      completeThrough: null,
      timeZone: "America/Los_Angeles",
      message: (err as Error).message,
    };
    return NextResponse.json(body);
  }
}
