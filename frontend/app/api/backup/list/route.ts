/**
 * GET    /api/backup/list?destination=local|drive|supabase — { records: BackupRecord[] }, newest first.
 * DELETE /api/backup/list?destination=…&ref=… — delete one backup there → { ok: true }.
 */

import { type NextRequest, NextResponse } from "next/server";
import { BadRequest } from "@/lib/backup/create";
import { getDestination, isDestinationId } from "@/lib/backup/destinations";
import type { DestinationId } from "@/lib/backup/types";
import { fail } from "../_lib/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function destinationOf(req: NextRequest): DestinationId {
  const d = req.nextUrl.searchParams.get("destination");
  if (!isDestinationId(d)) throw new BadRequest("Choose where to list backups from.");
  return d;
}

export async function GET(req: NextRequest) {
  try {
    const records = await getDestination(destinationOf(req)).list();
    const time = (s: string) => Date.parse(s) || 0;
    return NextResponse.json({ records: [...records].sort((a, b) => time(b.createdAt) - time(a.createdAt)) });
  } catch (err) {
    return fail(err);
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const dest = destinationOf(req);
    const ref = req.nextUrl.searchParams.get("ref");
    if (!ref) throw new BadRequest("Choose a backup to delete.");
    await getDestination(dest).remove(ref);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return fail(err);
  }
}
