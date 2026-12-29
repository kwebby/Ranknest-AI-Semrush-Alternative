/**
 * POST /api/ai/plans/chatgpt/cancel → ChatGptPlanStatus
 *
 * Stops a ChatGPT sign-in that is waiting for the user (closes the loopback, stops polling the code)
 * and clears the last sign-in error. A sign-in that already finished is kept. 403 `cross_site` /
 * `bad_host` for anything but a same-site JSON request (send `{}` with Content-Type application/json).
 */

import { NextResponse, type NextRequest } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { chatgptPlanService } from "@/lib/ai/plans/chatgpt/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const status = await chatgptPlanService.cancelSignIn();
  return NextResponse.json(status, { headers: { "Cache-Control": "no-store" } });
}
