/** GET one grid scan or spot check with its points and places (the page polls this while it runs). Free. */
import { NextResponse } from "next/server";
import { resumeGridRuns } from "@/lib/local/grid/runner";
import type { GridRunData } from "@/lib/local/grid/types";
import { isOwned } from "@/lib/local/paid";
import { getRun } from "@/lib/local/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Ctx) {
  const { id } = await params;
  let run = await getRun<GridRunData>(id);
  // Grid scans and spot checks (one place, many keywords) share this shape.
  if (!run || (run.kind !== "grid" && String(run.kind) !== "spot")) return NextResponse.json({ error: "not_found" }, { status: 404 });
  if (run.status === "running" && !isOwned(id)) {
    // A restart left it: settle it (queued scans carry on collecting) and read it again.
    await resumeGridRuns().catch(() => undefined);
    run = (await getRun<GridRunData>(id)) ?? run;
  }
  return NextResponse.json({ run }, { headers: { "Cache-Control": "no-store" } });
}
