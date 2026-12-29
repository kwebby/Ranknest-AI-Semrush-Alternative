import { type NextRequest, NextResponse } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { nextRunAfter } from "@/lib/schedule/cadence";
import { deleteSchedules, getSchedule, updateSchedule } from "@/lib/schedule/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * PATCH /api/schedules/:id `{ enabled: boolean }` — pause or resume, from Settings → Schedules &
 * reminders. A resumed schedule's next run is worked out from now, so one paused for a month does
 * not run the moment it is switched back on. → `{ schedule }`. 404 `not_found`; 409 `passed` for a
 * one-time schedule whose moment has gone; 403 for anything but a same-site JSON request.
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const { id } = await params;
  const body = (await req.json().catch(() => null)) as { enabled?: unknown } | null;
  if (typeof body?.enabled !== "boolean") return NextResponse.json({ error: "bad_request" }, { status: 400, headers: NO_STORE });
  const current = await getSchedule(id);
  if (!current) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
  let next: Date | null | undefined;
  if (body.enabled && !current.enabled) {
    const now = (await import("@/lib/ai/tools/services")).services().now();
    next = nextRunAfter(current.cadence, now);
    if (!next) return NextResponse.json({ error: "passed" }, { status: 409, headers: NO_STORE });
  }
  const schedule = await updateSchedule(current.id, { enabled: body.enabled, ...(next !== undefined ? { nextRun: next } : {}) });
  if (!schedule) return NextResponse.json({ error: "no_db" }, { status: 503, headers: NO_STORE });
  return NextResponse.json({ schedule }, { headers: NO_STORE });
}

/**
 * DELETE /api/schedules/:id — the schedule (or reminder) goes; what its runs made stays where it is
 * (the audit runs, the backups, the planner note). The page asks first (ConfirmDialog).
 * → `{ ok: true }`. 404 `not_found`; 403 for anything but a same-site JSON request.
 */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const { id } = await params;
  const current = await getSchedule(id);
  if (!current) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
  const gone = await deleteSchedules([current.id]);
  if (!gone) return NextResponse.json({ error: "no_db" }, { status: 503, headers: NO_STORE });
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
