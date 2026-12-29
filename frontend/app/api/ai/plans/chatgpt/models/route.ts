/**
 * GET /api/ai/plans/chatgpt/models[?refresh=1] → { models: PlanModel[] }
 *
 * The models the user's ChatGPT plan offers, best first; the first (`isDefault`) is the plan's own
 * default. The live list is kept an hour (`refresh=1` reads it again). Signed out, or when the list
 * cannot be read, it is the built-in list with `live: false` ("may not be on your plan"). Ids are bare
 * ("gpt-6-sol"), the form AI_MODEL stores for this source. Never fails: the fallback is always there.
 */

import { NextResponse, type NextRequest } from "next/server";
import { chatgptPlan } from "@/lib/ai/plans/chatgpt/provider";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const refresh = req.nextUrl.searchParams.get("refresh") === "1";
  const models = await chatgptPlan.models({ refresh });
  return NextResponse.json({ models }, { headers: { "Cache-Control": "no-store" } });
}
