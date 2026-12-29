import { type NextRequest, NextResponse } from "next/server";
import { bad, contextSet, failure, trackContext } from "@/lib/geo/visibility/http";
import { estimate, filterOf, marketOf, platformsOf, queueOf, selectionOf } from "@/lib/geo/visibility/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/geo/ai-visibility/track/estimate → both options priced side by side ("Top N keywords" /
 * "All N keywords") for the platforms and queue picked, the chosen one's approval card, what the
 * language check skips (never charged), and the free DataForSEO balance. Spends nothing.
 */
export async function POST(req: NextRequest) {
  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return bad("invalid_json", "The request body is not JSON.");
  }
  try {
    const ctx = await trackContext(body, { change: true });
    const set = await contextSet(ctx);
    if (!ctx.target) return bad("no_target", "Pick a property in the header, or type a competitor's domain.");
    // Nothing saved for this target yet (pricing never creates a set): the page asks for keywords first.
    if (!set) return NextResponse.json({ set: null, empty: true });
    const result = await estimate({
      set,
      platforms: platformsOf(body.platforms),
      queue: queueOf(body.queue),
      filter: filterOf(body.filter),
      selection: selectionOf(body.selection, set.selection),
      kind: body.kind === "changed" ? "changed" : "all",
      market: marketOf(body),
      // Off unless the user ticked "Re-check keywords already checked": the next unchecked batch.
      recheck: body.recheck === true,
    });
    return NextResponse.json({ set, ...result });
  } catch (err) {
    return failure(err);
  }
}
