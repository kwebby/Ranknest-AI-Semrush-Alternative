/**
 * POST /api/ai/plans/claude/check → ClaudePlanStatus
 *
 * "Check" for "Use my Claude plan": looks for `claude` again, then asks it whether it is signed in.
 * When the installed Claude Code has `claude auth status`, that answer is the check (free: no model
 * request). An older one is asked with one tiny request instead ("Reply with the word OK." on
 * Haiku, up to 60 s), which counts against the user's plan like any other. The status carries the
 * outcome (ready, not-signed-in, a limit, …) in plain words; never a token or an e-mail. 403
 * `cross_site` / `bad_host` for anything but a same-site JSON request (send `{}` with Content-Type
 * application/json).
 */

import { NextResponse, type NextRequest } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { claudePlanService } from "@/lib/ai/plans/claude/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const status = await claudePlanService.check();
  return NextResponse.json(status, { headers: { "Cache-Control": "no-store" } });
}
