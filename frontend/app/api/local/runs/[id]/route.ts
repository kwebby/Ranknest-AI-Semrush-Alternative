/**
 * GET one run with its data. DELETE removes that one run (by its exact id), unless it's still running or
 * belongs to a scheduled run that's still going (lib/local/schedule).
 */
import { NextResponse } from "next/server";
import { localRunDeleted } from "@/lib/local/brain";
import { deleteRun, getRun } from "@/lib/local/store";
import { isOwned } from "@/lib/local/paid";
import { inRunningSchedule } from "@/lib/local/schedule/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Ctx) {
  const { id } = await params;
  const run = await getRun(id);
  return run ? NextResponse.json({ run }) : NextResponse.json({ error: "not_found" }, { status: 404 });
}

export async function DELETE(_req: Request, { params }: Ctx) {
  const { id } = await params;
  if (isOwned(id)) return NextResponse.json({ error: "running", message: "It's still running. Wait for it to finish." }, { status: 409 });
  // Part of a scheduled run that's still going: its cost counts against the monthly cap once it's settled.
  if (await inRunningSchedule(id)) return NextResponse.json({ error: "scheduled", message: "It's part of a scheduled run that's still going. Delete it once that run has finished." }, { status: 409 });
  // Read first: its Brain item is brought into line with the runs that are left once it's gone.
  const run = await getRun(id);
  if (!(await deleteRun(id))) return NextResponse.json({ error: "not_found" }, { status: 404 });
  if (run) await localRunDeleted({ id: run.id, businessId: run.businessId, kind: run.kind });
  return NextResponse.json({ ok: true });
}
