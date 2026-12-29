/**
 * POST /api/bing/submit {property, urls} → BingSubmitResult: sends up to 500 of the site's URLs to Bing
 * (SubmitUrlBatch), only within today's quota, and answers what was sent and the quota left. The page
 * asks the user to confirm first. Refused: 400 no_urls / too_many / bad_urls (with `invalid`), 409
 * over_quota (with `quota`); nothing is sent then. Bing problems answer as /api/bing/metrics.
 */

import { type NextRequest } from "next/server";
import { bingErrorResponse, bingJson } from "@/lib/bing/respond";
import { submitUrls } from "@/lib/bing/service";
import { siteToChange } from "@/lib/gsc/requestSite";
import { refuseCrossSite } from "@/lib/http/sameOrigin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const blocked = refuseCrossSite(req);
  if (blocked) return blocked;
  let body: { property?: unknown; urls?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return bingJson({ error: "invalid_json", message: "The request couldn't be read." }, 400);
  }
  const { property, refused } = await siteToChange(body?.property);
  if (refused) return refused;
  try {
    return bingJson(await submitUrls(property, body.urls));
  } catch (err) {
    return bingErrorResponse(err);
  }
}
