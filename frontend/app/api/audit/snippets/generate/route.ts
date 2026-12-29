/**
 * Write a custom JavaScript snippet from a plain-words description (Audit settings → Custom
 * JavaScript → Write with AI). The work is in lib/audit/snippet-ai; this handler guards the door
 * and checks the request.
 *
 * POST /api/audit/snippets/generate  { prompt, existingNames?, model? }
 *   200 { snippet: { name, columns, about, code }, warnings, repaired, model }
 *   422 { error: "unsupported", message }        the request can't be done from one page
 *   422 { error: "invalid_output", message, issues, code }   still failing after one repair
 *   400 { error: "no_ai" | "empty_prompt" | "prompt_too_long" | "invalid_json", message? }
 *   4xx/5xx a plan's own error (planErrorBody), or { error: "ai_failed" | "timeout", message }
 */

import { NextResponse } from "next/server";
import type { AiProvider } from "@/lib/ai/provider";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { SNIPPET_LIMITS } from "@/lib/audit/config";
import { generateSnippet } from "@/lib/audit/snippet-ai";
import { SNIPPET_PROMPT_MAX, SNIPPET_PROMPT_MIN } from "@/lib/audit/snippet-lint";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;

/** Both calls (the answer and its one repair) share this budget. */
const DEADLINE_MS = 170_000;

const PROVIDERS: AiProvider[] = ["openrouter", "openai", "chatgpt", "claude"];

export async function POST(req: Request) {
  // A page on another site must not be able to start AI runs (which may spend the user's own
  // plan): lib/http/sameOrigin. The settings panel sends JSON from the same origin.
  const refused = refuseCrossSite(req);
  if (refused) return refused;

  let body: { prompt?: unknown; existingNames?: unknown; model?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
  if (prompt.length < SNIPPET_PROMPT_MIN) {
    return NextResponse.json(
      { error: "empty_prompt", message: "Describe what the snippet should find on each page." },
      { status: 400 },
    );
  }
  if (prompt.length > SNIPPET_PROMPT_MAX) {
    return NextResponse.json(
      { error: "prompt_too_long", message: `Keep the description under ${SNIPPET_PROMPT_MAX} characters.` },
      { status: 400 },
    );
  }

  const existingNames = Array.isArray(body.existingNames)
    ? body.existingNames
        .filter((n): n is string => typeof n === "string")
        .map((n) => n.trim().slice(0, 60))
        .filter(Boolean)
        .slice(0, SNIPPET_LIMITS.maxSnippets)
    : [];

  // Same override shape as the x routes, for a future model picker. Anything malformed is ignored
  // rather than guessed at, so the Settings choice runs.
  const m = body.model as { provider?: unknown; model?: unknown } | null | undefined;
  const override =
    m && PROVIDERS.includes(m.provider as AiProvider) && typeof m.model === "string" && m.model.trim()
      ? { provider: m.provider as AiProvider, model: m.model.trim() }
      : null;

  // Cancel (the user pressed Cancel or left) and the deadline both stop the model run, so an
  // abandoned generation doesn't keep one of the Claude plan's two slots busy.
  const signal =
    typeof AbortSignal.any === "function"
      ? AbortSignal.any([req.signal, AbortSignal.timeout(DEADLINE_MS)])
      : req.signal;

  const outcome = await generateSnippet({ prompt, existingNames, override, signal });
  return NextResponse.json(outcome.body, { status: outcome.status, headers: { "Cache-Control": "no-store" } });
}
