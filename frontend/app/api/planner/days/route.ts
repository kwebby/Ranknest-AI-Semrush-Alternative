import { type NextRequest, NextResponse } from "next/server";
import { dayRange, plannerDays } from "@/lib/planner/store";
import type { PlannerDaysResponse } from "@/lib/planner/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/planner/days?from=2026-08-31&to=2026-10-11 → PlannerDaysResponse
 *
 * What the month cells and week columns print: per day, how many items are dated that day on
 * any page, how many are document cards, and the day page's notes as one-line titles. Days
 * with nothing on them are absent. At most 62 days per call (`bad_range` otherwise).
 */
export async function GET(req: NextRequest) {
  const days = dayRange(req.nextUrl.searchParams.get("from"), req.nextUrl.searchParams.get("to"));
  if (!days) return NextResponse.json({ error: "bad_range" }, { status: 400 });
  const summary = await plannerDays(days).catch((err: Error) => err);
  if (summary instanceof Error) {
    return NextResponse.json({ error: "db_error", message: summary.message }, { status: 500 });
  }
  if (!summary) return NextResponse.json({ error: "no_db" }, { status: 503 });
  return NextResponse.json({ days: summary } satisfies PlannerDaysResponse);
}
