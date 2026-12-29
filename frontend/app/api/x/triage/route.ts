/**
 * Decide whether a question actually needs tools.
 *
 * Every tool round costs a model call, and some tools cost money on top. Most questions people
 * ask an assistant are conversational ("what does saves mean?", "rewrite this shorter") and are
 * answered better and faster from what the model already knows. Looking things up for
 * those is pure waste and makes the agent feel slow.
 *
 * Cheap by construction: one short completion, low temperature, single word out. If it fails or
 * is ambiguous it returns `tools` — being wrong towards doing MORE work is recoverable, being
 * wrong towards doing less means answering without the data the user asked for.
 *
 * POST /api/x/triage  { text }  ->  { mode: "simple" | "tools", reason }
 *
 * On an engine without function tools (the Claude plan) there is nothing to triage: the chat
 * route answers every turn without tools there, so no model call is spent deciding. A plan that
 * cannot answer returns a 4xx with its own words and `mode: "tools"`, so the chat still goes ahead
 * (and shows the same reason) — triage stays an optimisation, never a gate.
 */

import { NextResponse } from "next/server";
import { aiCapabilities, complete } from "@/lib/ai/provider";
import { isPlanError, planErrorBody, planErrorStatus } from "@/lib/ai/plans";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { xData } from "@/lib/x/data-provider";
import { hashOf, sharedCheck } from "@/lib/x/paid";

export const dynamic = "force-dynamic";

/** Obvious cases handled without a model call at all. */
const NEEDS_TOOLS = /\b(search|find|latest|today|right now|trending|what'?s happening|look up|check|analyse|analyze|score|competitor|news)\b/i;
const OBVIOUSLY_SIMPLE = /^\s*(hi|hey|hello|thanks|thank you|ok|okay|got it|nice|cool)\b/i;

export async function POST(req: Request) {
  // A page on another site must not be able to start AI runs (which may spend the user's own
  // plan): lib/http/sameOrigin. Every in-app caller sends JSON from the same origin.
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const { text } = (await req.json().catch(() => ({}))) as { text?: string };
  const q = (text ?? "").trim();
  if (!q) return NextResponse.json({ mode: "simple", reason: "empty" });
  // No tools on this engine (the Claude plan): every turn is answered directly, so the chat's
  // "used tools" badge must not say otherwise, and no plan call is spent deciding.
  if (!(await aiCapabilities()).tools) return NextResponse.json({ mode: "simple", reason: "no_tools" });

  if (OBVIOUSLY_SIMPLE.test(q)) return NextResponse.json({ mode: "simple", reason: "greeting" });
  if (NEEDS_TOOLS.test(q)) return NextResponse.json({ mode: "tools", reason: "keyword" });

  const readsX = !!(await xData());
  let out: string | null;
  try {
    // The same question at the same moment, or sent again because its reply couldn't start, is only
    // asked once.
    out = await sharedCheck(`x triage ${hashOf(q.slice(0, 500))}`, 10 * 60_000, () => complete(
      [
        {
          role: "system",
          content:
            `Classify whether answering needs live data or app tools (${readsX ? "searching X, " : ""}reading a page, ` +
            "scoring a draft, looking at the user's indexed posts) or can be answered from general " +
            "knowledge and the conversation alone. Reply with exactly one word: TOOLS or SIMPLE.",
        },
        { role: "user", content: q.slice(0, 500) },
      ],
      // Reasoning models spend the completion budget on reasoning tokens before emitting a
      // single visible character, so a 4-token cap returned empty every time and every question
      // silently fell through to "tools". The answer is still one word; the budget is not.
      { maxTokens: 2000, temperature: 0 },
    ), Boolean);
  } catch (err) {
    if (isPlanError(err)) {
      return NextResponse.json({ mode: "tools", reason: "plan_error", ...planErrorBody(err) }, { status: planErrorStatus(err) });
    }
    throw err;
  }

  // Default to tools: doing extra work is recoverable, missing the data is not.
  const mode = /simple/i.test(out ?? "") ? "simple" : "tools";
  return NextResponse.json({ mode, reason: out ? "model" : "no_ai_default" });
}
