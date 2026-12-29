import { NextResponse, type NextRequest } from "next/server";
import { fail } from "@/lib/supabase/http";
import { getTeamStatus } from "@/lib/supabase/status";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/team[?refresh=1] → SupabaseStatus: the connection's named state, usage when ready.
 * Cached for 60 s; `refresh=1` checks again now. Never includes a key, token or password.
 */
export async function GET(req: NextRequest) {
  try {
    const refresh = req.nextUrl.searchParams.get("refresh") === "1";
    return NextResponse.json(await getTeamStatus({ refresh }));
  } catch (err) {
    return fail(err);
  }
}
