/**
 * GET    /api/ai/runs/<runId> → { run: RunSummary } — one run, live or (after it left memory) stored.
 * DELETE /api/ai/runs/<runId> → { ok: true, status } — Stop: aborts the model call AND the tools
 *   (ctx.signal). Answers once the run has ended (normally a moment), so `status` is "cancelled";
 *   a run that already finished answers with its own status. 404 when the run is unknown.
 *
 * DELETE takes JSON from this app's own pages only (refuseCrossSite): send it with
 * `Content-Type: application/json` and any body or none, like every write in the app.
 */

import { type NextRequest, NextResponse } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { cancelRun, openRun, RUN_ID_RE, summaryOf } from "@/lib/ai/agent/runs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params;
  if (!RUN_ID_RE.test(runId)) return NextResponse.json({ error: "bad_id" }, { status: 400 });
  const source = await openRun(runId);
  if (!source) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const run = source.kind === "live" ? summaryOf(source.run) : source.summary;
  return NextResponse.json({ run }, { headers: { "Cache-Control": "no-store" } });
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ runId: string }> }) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const { runId } = await params;
  if (!RUN_ID_RE.test(runId)) return NextResponse.json({ ok: false, error: "bad_id" }, { status: 400 });
  const res = await cancelRun(runId);
  if (!res) return NextResponse.json({ ok: false, error: "not_found" }, { status: 404 });
  return NextResponse.json({ ok: true, status: res.status });
}
