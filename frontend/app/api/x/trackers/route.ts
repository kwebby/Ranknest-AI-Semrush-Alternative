/**
 * Profile and topic trackers, with their refresh cadence.
 *
 * `intervalMinutes` runs ONLY while the app is open. It runs on this computer, so nothing can fire
 * while the computer is off — the UI states that plainly rather than implying a reliability it
 * cannot deliver.
 *
 * A tracker reads live posts, so adding one needs an X data provider (lib/x/data-provider). Those
 * already saved can still be listed and deleted without one.
 */

import { NextResponse } from "next/server";
import { listTrackers, upsertTracker, deleteTracker } from "@/lib/x/profiles";
import { failed, noDatabase, noXData } from "@/lib/x/http";
import { forgetXTracker, recordXTracker } from "@/lib/brain/x-activity";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const property = new URL(req.url).searchParams.get("property");
  if (!property) return NextResponse.json({ error: "property required" }, { status: 400 });
  return NextResponse.json({ trackers: await listTrackers(property) });
}

export async function POST(req: Request) {
  const b = (await req.json().catch(() => ({}))) as {
    property?: string; kind?: "profile" | "topic"; target?: string;
    label?: string; enabled?: boolean; intervalMinutes?: number;
  };
  if (!b.property || !b.target?.trim()) {
    return NextResponse.json({ error: "property and target required" }, { status: 400 });
  }
  const off = await noXData();
  if (off) return off;
  const tracker = await upsertTracker({
    property: b.property,
    kind: b.kind === "profile" ? "profile" : "topic",
    target: b.target.replace(/^@/, "").trim(),
    label: b.label ?? null,
    enabled: b.enabled ?? true,
    // Floor of 5 minutes: every tick costs real money on a metered API, and a 1-minute
    // tracker on 10 targets is $200+/month without the user ever seeing why.
    intervalMinutes: Math.max(5, b.intervalMinutes ?? 1440),
  });
  recordXTracker(tracker);
  return NextResponse.json({ tracker });
}

export async function DELETE(req: Request) {
  const id = new URL(req.url).searchParams.get("id");
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  try {
    const down = await noDatabase();
    if (down) return down;
    forgetXTracker(await deleteTracker(id));
    return NextResponse.json({ ok: true });
  } catch (err) {
    return failed(err);
  }
}
