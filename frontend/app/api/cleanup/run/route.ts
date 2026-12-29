/**
 * POST /api/cleanup/run  CleanupRunRequest → { jobId }
 *
 * Starts the cleanup job (kind "cleanup", result CleanupRunResult): an optional local backup
 * first — the cleanup is abandoned if it fails — then each filter in order, then compaction.
 * Poll GET /api/backup/jobs/<jobId>; POST { action: "cancel" } there stops it between items.
 * The header picker's property is captured now: the job outlives this request and its cookie.
 * 409 { code: "busy", jobId } while another backup, restore or cleanup runs.
 * 409 { code: "property_changed" } when a filter was counted for another property than the
 * cookie names now (the header was switched after the preview): nothing is deleted.
 */

import { NextResponse, type NextRequest } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { BackupError, activeJob, errorBody } from "@/lib/backup/jobs";
import { CleanupRequestError, PropertyChangedError, checkProperty, parseRunRequest, startCleanupJob } from "@/lib/cleanup/engine";
import { currentPropertyFromRequest } from "@/lib/cleanup/property";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  let input: unknown;
  try {
    input = await req.json();
  } catch {
    return NextResponse.json({ error: "The request body is not valid JSON.", code: "invalid_request" }, { status: 400 });
  }
  try {
    const request = parseRunRequest(input);
    const current = await currentPropertyFromRequest();
    checkProperty(
      request.filters,
      current,
      (now) => `The property picked in the header changed to ${now} after this was counted, so nothing was deleted. Check the count for ${now}, then try again.`,
    );
    const job = startCleanupJob(request, current);
    return NextResponse.json({ jobId: job.id });
  } catch (err) {
    if (err instanceof CleanupRequestError) return NextResponse.json({ error: err.message, code: err.code }, { status: 400 });
    if (err instanceof PropertyChangedError) {
      return NextResponse.json({ error: err.message, code: err.code, property: err.current.siteUrl }, { status: 409 });
    }
    const { body, status } = errorBody(err);
    const busy = err instanceof BackupError && err.code === "busy" ? activeJob() : null;
    return NextResponse.json(busy ? { ...body, jobId: busy.id } : body, { status });
  }
}
