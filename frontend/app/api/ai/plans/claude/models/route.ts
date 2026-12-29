/**
 * GET /api/ai/plans/claude/models → { models: PlanModel[] }
 *
 * The models "Use my Claude plan" offers: "Claude Code default" (`default`, Claude
 * Code picks for the user's plan; isDefault), Sonnet, Opus and Haiku, any other alias the installed
 * Claude Code's `--help` names, and the saved AI_MODEL when it is none of those. Ids are bare
 * ("sonnet"), the form AI_MODEL stores for this source. Nothing is fetched from the network and no
 * model request is sent. Never fails: without Claude Code it is the built-in list.
 */

import { NextResponse } from "next/server";
import { claudePlan } from "@/lib/ai/plans/claude/provider";
import { claudeModelOptions } from "@/lib/ai/plans/claude/models";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const models = await claudePlan.models().catch(() => claudeModelOptions(""));
  return NextResponse.json({ models }, { headers: { "Cache-Control": "no-store" } });
}
