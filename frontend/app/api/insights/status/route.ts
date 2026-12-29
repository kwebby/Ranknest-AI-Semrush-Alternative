/**
 * GET /api/insights/status?property=<siteUrl> → the same InsightsResponse as GET /api/insights,
 * for polling while a recompute runs (`computing` / `stale`, with `stage`). Read-only: it never
 * starts a recompute or spends anything, so it needs no same-site check.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getInsightsStatus } from "@/lib/gsc/insights/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const result = await getInsightsStatus(req.nextUrl.searchParams.get("property"));
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}
