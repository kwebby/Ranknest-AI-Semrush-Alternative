/**
 * GET /api/insights?property=<siteUrl> → the dashboard's AI Insights (lib/gsc/insights/types
 * InsightsResponse), answered at once from the stored cards.
 *
 * When Search Console has a newer day than the stored cards (or there are none), this also starts
 * the property's one background recompute — Google calls, a little URL Inspection quota and,
 * when one is configured, an AI call. Starting work that spends is why it sits behind
 * refuseCrossSite like a write: the dashboard's own fetch sends `Content-Type: application/json`;
 * a page on another site cannot (that would need a CORS preflight nothing here answers), so an
 * `<img src>` or a no-cors fetch from elsewhere is refused with 403 before anything starts.
 *
 * The client then polls GET /api/insights/status?property= (read-only) while the status is
 * `computing` or `stale`.
 *
 * `&retry=1` is the dashboard's "Try again" on an error: after a failed recompute, opens answer
 * the error for 10 minutes without trying again, but a user who asks gets a new attempt at once
 * (it still joins a recompute that is already running).
 */

import { NextResponse, type NextRequest } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { getInsights } from "@/lib/gsc/insights/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const params = req.nextUrl.searchParams;
  const result = await getInsights(params.get("property"), undefined, { retry: params.get("retry") === "1" });
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}
