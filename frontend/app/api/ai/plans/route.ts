/**
 * GET /api/ai/plans[?refresh=1] — where text AI runs, and both plans' status, for Settings → AI
 * Model and the chat's "no live tools here" line.
 *
 *   { active: AiProvider,                       "openrouter" | "openai" | "chatgpt" | "claude"
 *     capabilities: { tools, vision },          of the active source (lib/ai/provider aiCapabilities)
 *     chatgpt: ChatGptPlanStatus,               signed out / signing in / signed in as <email>
 *     claude: ClaudePlanStatus }                not installed / installed / ready / not signed in
 *
 * `refresh=1` makes the Claude side look for `claude` again instead of answering from its cache.
 * Token-free by construction: the statuses are the services' own client-safe shapes
 * (lib/ai/plans/types.ts), and nothing here reads a login. Switching the active source is the
 * existing POST /api/settings/env with AI_PROVIDER / AI_MODEL.
 *
 * Server-only.
 */

import { NextResponse, type NextRequest } from "next/server";
import { aiCapabilities } from "@/lib/ai/provider";
import { planStatuses } from "@/lib/ai/plans";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const refresh = req.nextUrl.searchParams.get("refresh") === "1";
  const [caps, statuses] = await Promise.all([aiCapabilities(), planStatuses({ refresh })]);
  return NextResponse.json(
    {
      active: caps.provider,
      capabilities: { tools: caps.tools, vision: caps.vision },
      chatgpt: statuses.chatgpt,
      claude: statuses.claude,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
