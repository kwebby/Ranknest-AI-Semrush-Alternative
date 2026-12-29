/**
 * GET /api/kb/pages?property=… → the indexed pages of one property, newest fetch first.
 *
 * Takes the property verbatim rather than resolving it against GSC: the caller is
 * the KB screen, which already knows which property's index it is showing (and a
 * property can have an index without still being connected in GSC).
 */

import { NextResponse, type NextRequest } from "next/server";
import { isBrainKbNamespace } from "@/lib/brain/scope";
import { listKbPages } from "@/lib/kb/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const property = (req.nextUrl.searchParams.get("property") ?? "").trim();
  if (!property || isBrainKbNamespace(property)) return NextResponse.json({ pages: [] });
  const pages = await listKbPages(property);
  return NextResponse.json({ property, pages });
}
