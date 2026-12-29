/**
 * POST /api/ai/plans/chatgpt/signin  { method: "browser" | "device" }
 *
 * Starts signing in to the user's ChatGPT plan on OpenAI's own page (replacing a sign-in already
 * waiting) and answers the ChatGptPlanStatus with `pending`:
 *   browser  { method: "browser", url }   the UI opens `url` in a new tab;
 *                                        OpenAI redirects to this server's loopback on 1455 (or 1457)
 *   device   { method: "device", url, userCode, expiresAt? }   the person types `userCode` at `url`
 * The UI then polls GET /api/ai/plans until `chatgpt.state` is "signed-in" (or "error").
 *
 * Failure: the status (state "error", `message`, `code`) merged with lib/ai/plans `planErrorBody`
 * ({ error, code, source, message }); 409 `port-busy` means another app holds both sign-in ports, so
 * the UI offers the code instead. 400 `bad_method`; 403 `cross_site`/`bad_host` (lib/http/sameOrigin).
 * Nothing here returns or logs a token.
 */

import { NextResponse, type NextRequest } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { isPlanError, planErrorBody, planErrorStatus } from "@/lib/ai/plans";
import { MESSAGES, planError } from "@/lib/ai/plans/chatgpt/errors";
import { chatgptPlanService } from "@/lib/ai/plans/chatgpt/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const body = (await req.json().catch(() => null)) as { method?: unknown } | null;
  const method = body?.method ?? "browser";
  if (method !== "browser" && method !== "device") {
    return NextResponse.json(
      { error: "bad_method", message: 'method must be "browser" or "device".' },
      { status: 400, headers: NO_STORE },
    );
  }
  try {
    const status = await chatgptPlanService.startSignIn(method);
    return NextResponse.json(status, { headers: NO_STORE });
  } catch (err) {
    const planErr = isPlanError(err) ? err : planError("internal", MESSAGES.signInFailed);
    const status = await chatgptPlanService.status().catch(() => null);
    return NextResponse.json(
      { ...(status ?? { state: "error" as const }), ...planErrorBody(planErr) },
      { status: planErrorStatus(planErr), headers: NO_STORE },
    );
  }
}
