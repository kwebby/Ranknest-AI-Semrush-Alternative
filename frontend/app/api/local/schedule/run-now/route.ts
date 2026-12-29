/**
 * POST /api/local/schedule/run-now { business } — demo mode only (404 otherwise): makes the
 * business's schedule due now and runs one tick of the Local schedules, so the demo can show a
 * scheduled run without waiting for its day. Everything after "due" is the real path: the claim, the
 * quotes, the cap, the balance, the orders inside the grant, the ledger and the notification. It only
 * works on a schedule that is on, has a cap and isn't paused; the run itself spends made-up money.
 *
 * → { started, ledger } (ledger: the row once its orders are placed, or null). 409 when it can't be due.
 */
import { NextResponse } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { bodyOf } from "@/lib/local/paid";
import { getSchedule, listLedger, saveSchedule } from "@/lib/local/schedule/store";
import { dayWords } from "@/lib/local/schedule/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (process.env.RANKNEST_SAMPLE !== "1") return new NextResponse(null, { status: 404 });
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const body = await bodyOf(req);
  const id = typeof body.business === "string" ? body.business : "";
  const schedule = id ? await getSchedule(id) : null;
  if (!schedule?.enabled || !schedule.settings.capUsd) return NextResponse.json({ error: "off", message: "Turn the schedule on, with a cap, first." }, { status: 409 });
  if (schedule.paused?.by === "member") return NextResponse.json({ error: "paused", message: "The schedule is paused." }, { status: 409 });
  const { services } = await import("@/lib/ai/tools/services");
  const now = services().now();
  if (schedule.paused?.by === "cap" && Date.parse(schedule.paused.until) > now) {
    return NextResponse.json({ error: "capped", message: `Paused by the cap until ${dayWords(schedule.paused.until)}. Raise the cap to run it sooner.` }, { status: 409 });
  }
  await saveSchedule(id, { nextRun: new Date(now) });
  const { tickLocalSchedules, whenOrdered } = await import("@/lib/local/schedule/runner");
  const report = await tickLocalSchedules(now);
  const started = report.started.includes(id);
  // The run goes on in the background (its runs are followed to the end); answer once its orders are placed.
  const placed = started ? await Promise.race([whenOrdered(id), new Promise<null>((r) => setTimeout(() => r(null), 30_000))]) : null;
  const ledger = placed ?? (await listLedger(id, 1))[0] ?? null;
  return NextResponse.json({ started, ledger }, { headers: { "Cache-Control": "no-store" } });
}
