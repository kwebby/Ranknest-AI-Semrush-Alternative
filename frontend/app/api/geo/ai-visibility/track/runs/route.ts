import { type NextRequest, NextResponse } from "next/server";
import { bad, contextSet, failure, trackContext } from "@/lib/geo/visibility/http";
import { filterOf, marketOf, platformsOf, queueOf, selectionOf, startApprovedRun } from "@/lib/geo/visibility/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/geo/ai-visibility/track/runs → { runId }: start the run the user approved on the cost
 * card. `approvedTotal` is the card's total; the server prices the run again and refuses (409) when
 * it changed, or (402) when the DataForSEO balance cannot cover it. The run is long (queued tasks):
 * poll GET …/runs/<id>.
 */
export async function POST(req: NextRequest) {
  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return bad("invalid_json", "The request body is not JSON.");
  }
  const approvedTotal = Number(body.approvedTotal);
  if (!Number.isFinite(approvedTotal) || approvedTotal < 0) return bad("not_approved", "Approve the cost card first.", 409);
  try {
    const ctx = await trackContext(body, { change: true });
    const set = await contextSet(ctx);
    if (!set) return bad("no_keywords", "Choose keywords first.");
    const platforms = platformsOf(body.platforms);
    const out = await startApprovedRun({
      set,
      platforms,
      queue: queueOf(body.queue),
      filter: filterOf(body.filter),
      selection: selectionOf(body.selection, set.selection),
      kind: body.kind === "changed" ? "changed" : "all",
      market: marketOf(body),
      // Off unless the user ticked "Re-check keywords already checked": the next unchecked batch.
      recheck: body.recheck === true,
      approvedTotal,
    });
    return NextResponse.json(out);
  } catch (err) {
    return failure(err);
  }
}
