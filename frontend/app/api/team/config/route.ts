import { NextResponse, type NextRequest } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { fail, readJsonObject } from "@/lib/supabase/http";
import { disconnectSupabase, saveSupabaseConfig } from "@/lib/supabase/status";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * PUT /api/team/config `{ url?, anonKey?, email?, password?, accessToken?, plan? }` → SupabaseStatus.
 *
 * Blank fields keep what is saved; `accessToken: null` removes the token. When the URL, key,
 * e-mail or password changes, the sign-in is tried first and nothing is saved unless Supabase
 * accepts it — the error's `code` names why (supabase_signed_out, supabase_paused, …).
 * A service_role key is refused, never stored.
 */
export async function PUT(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  try {
    const body = await readJsonObject(req);
    return NextResponse.json(
      await saveSupabaseConfig({
        url: body.url,
        anonKey: body.anonKey,
        email: body.email,
        password: body.password,
        accessToken: body.accessToken,
        plan: body.plan,
      }),
    );
  } catch (err) {
    return fail(err);
  }
}

/** DELETE /api/team/config → `{ ok: true }`: forget the project on this computer only. */
export async function DELETE() {
  try {
    await disconnectSupabase();
    return NextResponse.json({ ok: true });
  } catch (err) {
    return fail(err);
  }
}
