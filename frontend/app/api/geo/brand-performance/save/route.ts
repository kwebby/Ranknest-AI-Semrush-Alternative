import { type NextRequest, NextResponse } from "next/server";
import { saveBrandPerfJob } from "@/lib/geo/brandperf-jobs";
import { SavedUnavailable } from "@/lib/geo/brandperf-saved";
import { KeptUnavailable, SaveRefused } from "@/lib/geo/brandperf-unsaved";
import { siteOf } from "../shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STATUS = { not_kept: 404, other_property: 404, still_saving: 409 } as const;
const MESSAGE = {
  not_kept: "That report isn’t waiting to be saved any more.",
  other_property: "That report belongs to another property. Select it in the sidebar to save it.",
  still_saving: "It’s still being saved. Check again in a moment.",
} as const;

/**
 * POST /api/geo/brand-performance/save { id, property } → { reportId }
 * Saves a paid report that couldn't be saved when it finished. `id` is its job's id.
 *
 * It's free: nothing here can start an analysis. The report must belong to `property`, and it's only
 * ever saved once, even if an earlier save worked without saying so (lib/geo/brandperf-unsaved). If it
 * can't be saved, it's still kept, so this can be tried again.
 */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as { id?: unknown; property?: unknown } | null;
  if (typeof body?.id !== "string") return NextResponse.json({ error: "not_kept", message: MESSAGE.not_kept }, { status: 404 });
  const { scope, refused } = await siteOf(body.property);
  if (refused) return refused;

  try {
    return NextResponse.json({ reportId: await saveBrandPerfJob(body.id, scope) });
  } catch (err) {
    if (err instanceof SaveRefused) return NextResponse.json({ error: err.code, message: MESSAGE[err.code] }, { status: STATUS[err.code] });
    const unknown = err instanceof SavedUnavailable || err instanceof KeptUnavailable;
    console.error("[brandperf] a kept report couldn't be saved:", String((err as Error)?.cause ?? err).slice(0, 200));
    return NextResponse.json(
      {
        error: unknown ? "saved_unavailable" : "save_failed",
        message: `${unknown ? "RanknestAI couldn’t check whether it’s already saved" : "It couldn’t be saved"}. It’s still being kept, and nothing was charged. Please try again.`,
      },
      { status: unknown ? 503 : 500 },
    );
  }
}
