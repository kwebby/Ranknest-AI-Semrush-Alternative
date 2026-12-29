/**
 * GET /api/settings/models?provider=openrouter|openai|chatgpt|claude[&refresh=1]
 * Lists the chat models the user's saved key can actually reach, so the Settings
 * model picker is populated from the live catalogue rather than a hardcoded list.
 * For a plan ("Use my ChatGPT plan" / "Use my Claude plan") the list is that plan's own
 * (lib/ai/plans), `tools` says whether AI chat keeps its tools there, and `live: false` marks
 * an entry from the built-in list that may not be on the user's plan.
 *
 * Status codes are meaningful to the UI: 400 + "no_key" means "add a key first"
 * (a user problem, shown inline), anything else is 502 "fetch_failed" (an upstream
 * problem, shown as a retryable error). A plan that cannot list its models answers with its
 * PlanError (`error` = the code, `message` in plain words).
 */

import { NextResponse, type NextRequest } from "next/server";
import { listModels, type AiProvider } from "@/lib/ai/provider";
import { isPlanError, isPlanSource, planErrorBody, planErrorStatus } from "@/lib/ai/plans";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const asked = req.nextUrl.searchParams.get("provider");
  // anything that isn't an explicit "openai" or a plan is OpenRouter, the default provider
  const provider: AiProvider = asked === "openai" ? "openai" : isPlanSource(asked) ? asked : "openrouter";
  try {
    const models = isPlanSource(provider)
      ? await listModels(provider, undefined, { refresh: req.nextUrl.searchParams.get("refresh") === "1" })
      : await listModels(provider);
    return NextResponse.json({ provider, models });
  } catch (err) {
    if (isPlanError(err)) return NextResponse.json(planErrorBody(err), { status: planErrorStatus(err) });
    // A plan's unexpected failure is reported in fixed words: its raw text is not ours to echo.
    if (isPlanSource(provider)) {
      return NextResponse.json(
        { error: "fetch_failed", message: "Could not list this plan's models. Try again in a moment." },
        { status: 502 },
      );
    }
    const message = (err as Error).message;
    const noKey = message === "no_key";
    return NextResponse.json(
      { error: noKey ? "no_key" : "fetch_failed", message },
      { status: noKey ? 400 : 502 },
    );
  }
}
