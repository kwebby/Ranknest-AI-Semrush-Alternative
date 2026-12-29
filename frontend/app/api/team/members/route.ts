import { NextResponse, type NextRequest } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { BadRequest, fail, readJsonObject } from "@/lib/supabase/http";
import { addMember, isUserId, listMembers, removeMember } from "@/lib/supabase/team";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/team/members → `{ members }` (anyone on the team). */
export async function GET() {
  try {
    return NextResponse.json({ members: await listMembers() });
  } catch (err) {
    return fail(err);
  }
}

/**
 * POST /api/team/members `{ email, role }` → `{ members }`. Admins only. The teammate must already
 * exist as a user in Supabase → Authentication → Users (code `not_found` otherwise); an existing
 * member gets the new role. Demoting the last admin is refused (`forbidden`).
 */
export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  try {
    const body = await readJsonObject(req);
    const email = typeof body.email === "string" ? body.email.trim() : "";
    if (!/^[^\s@]+@[^\s@]+$/.test(email) || email.length > 320) throw new BadRequest("Enter your teammate's e-mail address.");
    const role = body.role === undefined ? "member" : body.role;
    if (role !== "admin" && role !== "member") throw new BadRequest("The role must be admin or member.");
    return NextResponse.json({ members: await addMember(email, role) });
  } catch (err) {
    return fail(err);
  }
}

/** DELETE /api/team/members?userId=<uuid> → `{ members }`. Admins only; never the last admin. */
export async function DELETE(req: NextRequest) {
  try {
    const userId = req.nextUrl.searchParams.get("userId");
    if (!isUserId(userId)) throw new BadRequest("That member id is not valid.");
    return NextResponse.json({ members: await removeMember(userId) });
  } catch (err) {
    return fail(err);
  }
}
