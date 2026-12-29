/**
 * GET /api/brain/search?q=&k= → { hits: BrainSearchHit[] }.
 *
 * Empty queries and a database that is down both return an empty list: this backs a search
 * box, where an error response is just noise.
 */

import { type NextRequest, NextResponse } from "next/server";
import { searchBrain } from "@/lib/brain/search";
import { readScope } from "@/lib/brain/scope-param";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const q = (req.nextUrl.searchParams.get("q") ?? "").trim().slice(0, 200);
  const rawK = Number(req.nextUrl.searchParams.get("k"));
  const k = Number.isFinite(rawK) && rawK > 0 ? Math.min(100, Math.floor(rawK)) : 20;
  if (!q) return NextResponse.json({ hits: [] });
  const hits = await searchBrain(q, k, { scope: readScope(req.nextUrl.searchParams) }).catch(() => []);
  return NextResponse.json({ hits });
}
