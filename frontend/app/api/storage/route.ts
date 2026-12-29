/**
 * GET /api/storage[?refresh=1] → StorageSummary
 *
 * What the data folder holds, by area, plus free disk space. Walking the folder (a crawler
 * venv alone is ~700 MB of small files) is cached for a minute; ?refresh=1 walks again.
 */

import { NextResponse, type NextRequest } from "next/server";
import { errorBody } from "@/lib/backup/jobs";
import { storageSummary } from "@/lib/cleanup/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const refresh = req.nextUrl.searchParams.get("refresh") === "1";
    return NextResponse.json(await storageSummary({ refresh }));
  } catch (err) {
    const { body, status } = errorBody(err);
    return NextResponse.json(body, { status });
  }
}
