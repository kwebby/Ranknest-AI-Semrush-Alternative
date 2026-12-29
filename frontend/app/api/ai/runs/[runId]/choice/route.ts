/**
 * POST /api/ai/runs/<runId>/choice { choiceId, values } | { choiceId, values: {}, cancel: true } → { ok: true }
 *
 * The user's answer to a run's `choice` card (a carousel's template, colours, brand; an outline
 * to approve): one value per field key, each an option id of that field, for a palette that takes
 * custom colours "custom:#rrggbb,…", or for a text field the user's words (the edited draft, the
 * notes) within its limit. A field the card is not showing (showWhen) keeps its default whatever
 * is sent for it. `cancel: true` closes the card without choosing — the tool does not go on.
 * AI chat, the Dock and X Master's chat (an interactive legacy run, lib/ai/agent/legacy.ts) all
 * answer here.
 * 400 bad_body (not that shape) · 400 bad_values (a key that is not one of the card's fields, or a
 * showing field's value it did not offer or that runs past its limit — the card keeps waiting) ·
 * 404 not_found (no such live run) · 409 not_pending (already answered, timed out, or the run ended).
 *
 * The answer sets up work that then asks to spend, so only this app's own pages may send it
 * (refuseCrossSite), as with the confirm route.
 */

import { type NextRequest, NextResponse } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { answerChoice, RUN_ID_RE } from "@/lib/ai/agent/runs";
import type { ChoiceBody } from "@/lib/ai/agent/protocol";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * A card has at most 6 fields; keys are 1–32 chars, values at most 20,000 — a text field's longest
 * (protocol.ts choiceTextMax: an edited draft). Each field's own limit is answerChoice's to check.
 */
const MAX_KEYS = 6;
const MAX_VALUE = 20_000;

function boundedValues(values: unknown): values is Record<string, string> {
  if (!values || typeof values !== "object" || Array.isArray(values)) return false;
  const entries = Object.entries(values);
  return (
    entries.length <= MAX_KEYS &&
    entries.every(([key, value]) => key.length >= 1 && key.length <= 32 && typeof value === "string" && value.length <= MAX_VALUE)
  );
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ runId: string }> }) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const { runId } = await params;
  if (!RUN_ID_RE.test(runId)) return NextResponse.json({ ok: false, error: "bad_id" }, { status: 400 });
  let body: Partial<ChoiceBody>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }
  const cancel = body?.cancel === true;
  if (
    typeof body?.choiceId !== "string" ||
    !/^ch_[A-Za-z0-9]{4,64}$/.test(body.choiceId) ||
    (body.cancel !== undefined && typeof body.cancel !== "boolean") ||
    (!cancel && !boundedValues(body.values))
  ) {
    return NextResponse.json(
      { ok: false, error: "bad_body", message: "Send { choiceId, values: { field: option id } }, or { choiceId, cancel: true }." },
      { status: 400 },
    );
  }
  const outcome = await answerChoice(runId, body.choiceId, cancel ? { cancel: true } : { values: body.values });
  if (outcome === "not_found") return NextResponse.json({ ok: false, error: "not_found" }, { status: 404 });
  if (outcome === "not_pending") {
    return NextResponse.json(
      { ok: false, error: "not_pending", message: "That choice was already made, or the run moved on." },
      { status: 409 },
    );
  }
  if (outcome === "bad_values") {
    return NextResponse.json(
      { ok: false, error: "bad_values", message: "That answer isn't one the card takes: a choice it didn't offer, or text past its limit. Check it and send again." },
      { status: 400 },
    );
  }
  return NextResponse.json({ ok: true });
}
