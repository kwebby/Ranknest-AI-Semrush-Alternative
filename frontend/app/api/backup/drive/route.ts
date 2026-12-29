/**
 * GET /api/backup/drive[?refresh=1] → DriveStatus for the Google Drive destination.
 *
 * Named states (not_connected, needs_scope, api_disabled, ready, error) with the account,
 * the Drive quota (about.get) and the "RanknestAI Backups" folder link when ready.
 * `connectUrl` is absolute, on the localhost origin Google redirects to: the page opens it in a
 * new tab. A ready answer is cached for 30 s; `refresh=1` skips it.
 */

import { NextResponse, type NextRequest } from "next/server";
import { driveStatus } from "@/lib/backup/destinations/drive";
import { errorBody } from "@/lib/backup/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const status = await driveStatus({
      origin: req.nextUrl.origin,
      fresh: req.nextUrl.searchParams.get("refresh") === "1",
    });
    return NextResponse.json(status, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    const { body, status } = errorBody(err);
    return NextResponse.json(body, { status });
  }
}
