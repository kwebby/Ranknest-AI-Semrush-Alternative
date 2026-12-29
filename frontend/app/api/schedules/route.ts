import { type NextRequest, NextResponse } from "next/server";
import { badHostResponse, crossSiteResponse, isAllowedHost, isCrossSiteRequest } from "@/lib/http/sameOrigin";
import { listSchedules } from "@/lib/schedule/store";
import { ensureScheduleTicker } from "@/lib/schedule/ticker";
import type { SchedulesResponse } from "@/lib/schedule/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/schedules — every scheduled task and reminder, of every property, for Settings →
 * Schedules & reminders (the one place the user sees and cancels them all; a chat sees only its
 * own property's). Same-origin only. → SchedulesResponse. 503 `no_db`.
 */
export async function GET(req: NextRequest) {
  if (!isAllowedHost(req)) return badHostResponse();
  if (isCrossSiteRequest(req)) return crossSiteResponse();
  ensureScheduleTicker();
  const schedules = await listSchedules();
  if (!schedules) return NextResponse.json({ error: "no_db" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  return NextResponse.json({ schedules } satisfies SchedulesResponse, { headers: { "Cache-Control": "no-store" } });
}
