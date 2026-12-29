/**
 * POST /api/brain/backfill { batch?, scope? } → BrainBackfillResult — one Brain's runs when a
 * scope is given (the Brain page passes the Brain it shows), else every Brain's.
 *
 * The client calls this in a loop until `done`, one small batch per request, so no single
 * request holds the database for long and the user can leave the screen at any point.
 */

import { type NextRequest, NextResponse } from "next/server";
import { brainScopeOf } from "@/lib/brain/scope";
import { backfillBrain } from "@/lib/brain/backfill";
import { withoutSpend } from "@/lib/ai/no-spend";
import { brainPaused } from "@/lib/brain/ingest";
import type { BrainBackfillResult } from "@/lib/brain/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  // Backfilling while paused would silently mark every row handled without recording any.
  if (await brainPaused()) {
    return NextResponse.json({ error: "Remembering is paused. Turn it back on to grow your brain from past runs." }, { status: 409 });
  }
  const body = (await req.json().catch(() => ({}))) as { batch?: unknown; scope?: unknown };
  const raw = Number(body?.batch);
  const batch = Number.isFinite(raw) && raw > 0 ? Math.min(100, Math.floor(raw)) : 25;
  try {
    const scope = typeof body?.scope === "string" ? brainScopeOf(body.scope.slice(0, 300)) : undefined;
    // Free: past runs are indexed for keyword search only. The user clicked "Grow them in", not
    // a spend; their vectors come with "Add meaning-based search" (POST /api/brain/embed), which
    // asks first and names the key it bills.
    return NextResponse.json(await withoutSpend(() => backfillBrain({ batch, scope })));
  } catch {
    const result: BrainBackfillResult = { processed: 0, skipped: 0, remaining: 0, done: true };
    return NextResponse.json(result);
  }
}
