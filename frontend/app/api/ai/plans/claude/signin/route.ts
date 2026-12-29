/**
 * POST /api/ai/plans/claude/signin → { opened: boolean, message: string | null }
 *
 * "Open Terminal to sign in" for "Use my Claude plan". Writes
 * `<data>/ai-plans/Sign in to Claude Code.command`, which runs the user's own `claude` in an empty
 * folder, and opens it with macOS `open` (Terminal). The user signs in on Anthropic's own screen;
 * RanknestAI never sees or stores that login. Nothing is polled: the user comes back and chooses
 * Check. `message` says in plain words why Terminal did not open (not installed, not a Mac, …); it is
 * null when it opened. 403 `cross_site` / `bad_host` for anything but a same-site JSON request (send
 * `{}` with Content-Type application/json).
 */

import { NextResponse, type NextRequest } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { claudePlanService } from "@/lib/ai/plans/claude/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const result = await claudePlanService.openSignIn();
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}
