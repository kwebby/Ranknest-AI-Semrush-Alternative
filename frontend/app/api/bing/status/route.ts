/**
 * GET /api/bing/status?property= → BingStatus: whether a Bing Webmaster Tools key is saved, whether
 * Bing accepts it, the key's sites, and which one matches the property. Always 200 with `state`
 * saying what's wrong; only a property the account doesn't have is refused (400/404/503). The key's
 * value is never in the answer. The site list is one from the last half hour, when there is one.
 */

import { type NextRequest } from "next/server";
import { bingJson } from "@/lib/bing/respond";
import { statusProperty } from "@/lib/bing/requestProperty";
import { bingStatus } from "@/lib/bing/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const { property, refused } = await statusProperty(req.nextUrl.searchParams.get("property"));
  if (refused) return refused;
  return bingJson(await bingStatus(property));
}
