/**
 * GET    /api/brand?property=… → the full Brand Voice profile for a property (null if none).
 * DELETE /api/brand?property=… → forget it entirely, so the next build starts clean.
 *
 * `property` is checked rather than trusted (./site). GET with none named answers for the first
 * site, for a cold load. DELETE has to name it. A site the account doesn't have is refused with 404
 * `unknown_property`: it used to fall back to the first site, so clearing a disconnected site's
 * Brand Voice deleted the first site's instead.
 */

import { type NextRequest, NextResponse } from "next/server";
import { deleteBrain, getBrain } from "@/lib/brand/store";
import { forgetBrandVoice } from "@/lib/brain/activity";
import { siteToChange, siteToRead } from "./site";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const { property, refused } = await siteToRead(req.nextUrl.searchParams.get("property"));
  if (refused) return refused;
  const brain = await getBrain(property);
  return NextResponse.json({ property, brain });
}

export async function DELETE(req: NextRequest) {
  const { property, refused } = await siteToChange(req.nextUrl.searchParams.get("property"));
  if (refused) return refused;
  await deleteBrain(property);
  await forgetBrandVoice(property);
  return NextResponse.json({ ok: true });
}
