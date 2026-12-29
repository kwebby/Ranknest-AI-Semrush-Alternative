/**
 * POST /api/ai/plans/chatgpt/signout → { revoked: boolean }
 *
 * Signs out of the ChatGPT plan: asks OpenAI to revoke the sign-in (best effort, 10 s; `revoked` says
 * whether OpenAI confirmed), then ALWAYS forgets it on this computer (the encrypted file and the memory
 * copy). It does not change AI_PROVIDER: Settings decides what runs text AI next. 403 `cross_site` /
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
  const result = await chatgptPlanService.signOut();
  return NextResponse.json({ revoked: result.revoked }, { headers: { "Cache-Control": "no-store" } });
}
