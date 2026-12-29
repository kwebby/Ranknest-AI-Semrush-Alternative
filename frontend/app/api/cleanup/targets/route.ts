/**
 * GET /api/cleanup/targets → { targets: CleanupTargetDef[], tools: { id, label }[] }
 *
 * What Storage & cleanup can remove, which filters each target honours, and the history tools
 * the tool filter offers.
 */

import { NextResponse } from "next/server";
import { CLEANUP_TARGETS, HISTORY_TOOLS } from "@/lib/cleanup/targets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ targets: CLEANUP_TARGETS, tools: HISTORY_TOOLS });
}
