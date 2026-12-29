/**
 * GET /api/locations — the country + language options every keyword/SERP tool uses.
 *
 * The list, its cache and the demo-mode fallback live in lib/dataforseo/locations, which AI
 * chat's research tools read too: a chat lookup is checked against the very list the pickers show.
 */

import { NextResponse } from "next/server";
import { loadLocations } from "@/lib/dataforseo/locations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export type { LocationOption, Locations } from "@/lib/dataforseo/locations";

export async function GET() {
  try {
    return NextResponse.json(await loadLocations());
  } catch (err) {
    return NextResponse.json({ error: "fetch_failed", message: (err as Error).message }, { status: 502 });
  }
}
