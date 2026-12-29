import { type NextRequest, NextResponse } from "next/server";
import { runningBrandPerfJobs } from "@/lib/geo/brandperf-jobs";
import { waitingIn } from "@/lib/geo/brandperf-unsaved";
import { refusal, siteOf } from "../shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/geo/brand-performance/running?property=…
 * → { jobs: [{ id, phase, done, total, choices }], unsaved: [{ id, choices, onDisk }] }
 *
 * This property's Brain's running analyses, so a page that was left, or opened in another tab, can
 * follow one, and its paid reports that aren't saved yet, so they can be. Both are newest first. It's
 * free, never starts one and never lists another Brain's. If it can't tell, it's a 503, not an empty list.
 */
export async function GET(req: NextRequest) {
  const { scope, refused } = await siteOf(req.nextUrl.searchParams.get("property"));
  if (refused) return refused;
  try {
    return NextResponse.json({
      jobs: runningBrandPerfJobs(scope).map(({ id, phase, done, total, choices }) => ({ id, phase, done, total, choices })),
      unsaved: waitingIn(scope).map(({ kept, onDisk }) => ({ id: kept.id, choices: kept.choices, onDisk })),
    });
  } catch (err) {
    return refusal(err);
  }
}
