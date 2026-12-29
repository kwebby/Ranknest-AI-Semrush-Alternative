/**
 * GET /api/brand/properties → every Brand Voice profile, ready ones first, plus whether the
 * embedded Postgres actually came up.
 *
 * `configured: false` is how the UI tells "no brands yet" apart from "the database
 * isn't available", which would otherwise both look like an empty list.
 */

import { NextResponse } from "next/server";
import { dbReady } from "@/lib/db/pg";
import { listBrains } from "@/lib/brand/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const properties = await listBrains();
  return NextResponse.json({ configured: await dbReady(), properties });
}
