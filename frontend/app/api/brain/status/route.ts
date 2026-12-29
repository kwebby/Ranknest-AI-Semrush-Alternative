/**
 * GET /api/brain/status?scope= → BrainStats for one Brain (General when no scope is given).
 *
 * Cheap enough to poll: counts only, no graph. Zeroed stats when the database is down.
 */

import { type NextRequest, NextResponse } from "next/server";
import { emptyStats, getBrainStats } from "@/lib/brain/graph";
import { readScope } from "@/lib/brain/scope-param";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const stats = await getBrainStats(readScope(req.nextUrl.searchParams)).catch(() => emptyStats());
  return NextResponse.json(stats);
}
