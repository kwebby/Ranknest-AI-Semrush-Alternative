/**
 * POST /api/bing/test {property?} → BingStatus from a fresh GetUserSites with the saved key: Settings'
 * "Test key" ("2 sites found · example.com matches the property you picked"). Guarded like every write
 * (it spends one Bing request). The key itself is never sent back.
 */

import { type NextRequest } from "next/server";
import { bingJson } from "@/lib/bing/respond";
import { statusProperty } from "@/lib/bing/requestProperty";
import { bingStatus } from "@/lib/bing/service";
import { refuseCrossSite } from "@/lib/http/sameOrigin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const blocked = refuseCrossSite(req);
  if (blocked) return blocked;
  let body: Record<string, unknown> = {};
  try {
    const json = await req.json();
    if (json && typeof json === "object" && !Array.isArray(json)) body = json as Record<string, unknown>;
  } catch {
    /* no body: test the key alone */
  }
  const { property, refused } = await statusProperty(body.property);
  if (refused) return refused;
  return bingJson(await bingStatus(property, { fresh: true }));
}
