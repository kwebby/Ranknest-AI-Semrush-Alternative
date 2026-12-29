/**
 * POST /api/cleanup/compact  { mode: "full" } → { jobId }
 *
 * "Reclaim disk space": compacts the whole database on its own (kind "compact", result
 * { mode, beforeBytes, afterBytes }). It rewrites every table and gives the space back to the
 * disk, and needs about the database's size free while it runs. "vacuum" is refused (400): a
 * plain VACUUM only marks space reusable and grows the write-ahead log, so it could not show the
 * user a benefit — a cleanup already compacts or tidies the tables it changed (lib/cleanup/compact).
 * Not cancelable. 409 { code: "busy", jobId } while another heavy job runs.
 */

import { NextResponse, type NextRequest } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { BackupError, activeJob, errorBody } from "@/lib/backup/jobs";
import { CleanupRequestError, parseCompactMode, startCompactJob } from "@/lib/cleanup/engine";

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
    const job = startCompactJob(parseCompactMode(input));
    return NextResponse.json({ jobId: job.id });
  } catch (err) {
    if (err instanceof CleanupRequestError) return NextResponse.json({ error: err.message, code: err.code }, { status: 400 });
    const { body, status } = errorBody(err);
    const busy = err instanceof BackupError && err.code === "busy" ? activeJob() : null;
    return NextResponse.json(busy ? { ...body, jobId: busy.id } : body, { status });
  }
}
