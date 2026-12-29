import { type NextRequest, NextResponse } from "next/server";
import { activeScope } from "@/lib/brain/active";
import { bad, failure, trackContext } from "@/lib/geo/visibility/http";
import { continueRun, getAivisJob, remainingPrice, resumeRuns, stopRun } from "@/lib/geo/visibility/runner";
import { getRun, skippedAndFailed } from "@/lib/geo/visibility/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A run of another Brain reads as missing: one property never sees or stops another's. */
async function ownRun(req: NextRequest, id: string) {
  const run = await getRun(id);
  if (!run) return null;
  const scope = await activeScope(req.nextUrl.searchParams.get("property"));
  return run.scope === scope ? run : null;
}

/** GET /api/geo/ai-visibility/track/runs/<id> → progress ("2,340 of 40,000 checks back"), cost so far, and skipped/failed checks. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    void resumeRuns().catch(() => undefined);
    const { id } = await params;
    const run = await ownRun(req, id);
    if (!run) return bad("unknown_run", "No such run for this property.", 404);
    const job = getAivisJob(id);
    const listed = req.nextUrl.searchParams.get("skipped") ? await skippedAndFailed(id, 500) : undefined;
    // What Continue would send and cost, for its card (a paused run).
    const remaining = run.status === "paused" ? await remainingPrice(id) : undefined;
    return NextResponse.json({ run, phase: job?.phase ?? null, skipped: listed, remaining });
  } catch (err) {
    return failure(err);
  }
}

/** POST { action: "stop" | "continue" }: Stop sends nothing more (what is paid for is still collected); Continue sends what a restart left unsent. Continue spends, so the property has to be one the account has. Stop always works. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const run = await ownRun(req, id);
    if (!run) return bad("unknown_run", "No such run for this property.", 404);
    const body = (await req.json().catch(() => ({}))) as { action?: string; approvedRemaining?: unknown };
    // Continue sends what is left at the price its card showed (remainingPrice); a changed price is refused.
    const approved = Number(body.approvedRemaining);
    if (body.action === "continue" && !Number.isFinite(approved)) return bad("not_approved", "Approve what is left to send first.", 409);
    if (body.action === "continue" && (await trackContext({ property: req.nextUrl.searchParams.get("property") }, { change: true })).scope !== run.scope) {
      return bad("unknown_run", "No such run for this property.", 404);
    }
    const next = body.action === "stop" ? await stopRun(id) : body.action === "continue" ? await continueRun(id, approved) : null;
    if (!next) return bad("unknown_action", "Unknown action.");
    return NextResponse.json({ run: next, phase: getAivisJob(id)?.phase ?? null });
  } catch (err) {
    return failure(err);
  }
}
