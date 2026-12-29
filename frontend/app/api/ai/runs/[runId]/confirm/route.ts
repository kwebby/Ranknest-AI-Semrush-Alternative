/**
 * POST /api/ai/runs/<runId>/confirm { confirmId, approve } → { ok: true }
 *
 * The user's answer to a run's `confirm` card: approve lets the tool spend, false skips that
 * action and the run carries on. The answer covers that one card: nothing turns asking off, and
 * a `remember` an older window still sends is ignored. AI chat, the Dock and X Master's chat (an
 * interactive legacy run, lib/ai/agent/legacy.ts) all answer here.
 * 404 not_found (no such live run) · 409 not_pending (already answered, timed out, or the run ended).
 *
 * Approving spends the user's credits, so only this app's own pages may send it (refuseCrossSite).
 */

import { type NextRequest, NextResponse } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { answerConfirm, RUN_ID_RE } from "@/lib/ai/agent/runs";
import type { ConfirmBody } from "@/lib/ai/agent/protocol";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, { params }: { params: Promise<{ runId: string }> }) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const { runId } = await params;
  if (!RUN_ID_RE.test(runId)) return NextResponse.json({ ok: false, error: "bad_id" }, { status: 400 });
  let body: Partial<ConfirmBody>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }
  if (typeof body?.confirmId !== "string" || !/^cf_[A-Za-z0-9]{4,64}$/.test(body.confirmId) || typeof body.approve !== "boolean") {
    return NextResponse.json({ ok: false, error: "bad_body", message: "Send { confirmId, approve: true | false }." }, { status: 400 });
  }
  const outcome = await answerConfirm(runId, body.confirmId, body.approve);
  if (outcome === "not_found") return NextResponse.json({ ok: false, error: "not_found" }, { status: 404 });
  if (outcome === "not_pending") {
    return NextResponse.json(
      { ok: false, error: "not_pending", message: "That question was already answered, or the run moved on." },
      { status: 409 },
    );
  }
  return NextResponse.json({ ok: true });
}
