import { NextResponse, type NextRequest } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { invalidateTeamStatus } from "@/lib/supabase/cache";
import { getSession } from "@/lib/supabase/client";
import { BadRequest, fail, readJsonObject } from "@/lib/supabase/http";
import { runSetupSql, setupSql } from "@/lib/supabase/setup";
import { getTeamStatus } from "@/lib/supabase/status";
import { configuredSupabase } from "@/lib/supabase/team";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/team/setup → `{ sql }` for the SQL-editor path. Needs a signed-in user: the SQL makes
 * that user the team's first admin.
 */
export async function GET() {
  try {
    const cfg = await configuredSupabase();
    const session = await getSession(cfg);
    return NextResponse.json({ sql: setupSql(session.user) });
  } catch (err) {
    return fail(err);
  }
}

/**
 * POST /api/team/setup `{ connectionString }` → SupabaseStatus after the setup ran.
 *
 * The connection string is used for this one run: never stored, never logged, never echoed in
 * an error (lib/supabase/setup.ts scrubs the password from anything it reports).
 */
export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  let body: Record<string, unknown> | null = null;
  try {
    body = await readJsonObject(req);
    const connectionString = body.connectionString;
    body = null;
    if (typeof connectionString !== "string" || !connectionString.trim()) {
      throw new BadRequest("Paste the Session pooler connection string.");
    }
    if (connectionString.length > 2048) throw new BadRequest("That connection string is too long.");
    const cfg = await configuredSupabase();
    const session = await getSession(cfg);
    await runSetupSql(connectionString, cfg, setupSql(session.user));
    invalidateTeamStatus();
    return NextResponse.json(await statusAfterSetup());
  } catch (err) {
    return fail(err);
  } finally {
    body = null;
  }
}

/**
 * The API reloads its schema cache a moment after the setup commits; until then the new
 * functions read as missing. Give it a few seconds before reporting "needs setup" again.
 */
async function statusAfterSetup() {
  let status = await getTeamStatus({ refresh: true });
  for (let i = 0; i < 5 && status.state === "needs_setup" && status.user?.role == null; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    status = await getTeamStatus({ refresh: true });
  }
  return status;
}
