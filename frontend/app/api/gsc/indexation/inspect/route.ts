/**
 * POST /api/gsc/indexation/inspect → spend URL Inspection quota.
 *
 * Body: { property, urls?: string[], max?: number }. With `urls` it inspects exactly
 * those; without, it auto-picks the highest-value candidates. Always answers 200 with
 * `{ report, inspected, quotaExhausted, errors }` — per-URL failures are reported in
 * `errors`, not raised, so a partially successful run isn't thrown away.
 */

import { NextResponse, type NextRequest } from "next/server";
import { recordInspection } from "@/lib/brain/activity";
import { inspectUrls } from "@/lib/gsc/indexation-service";
import { siteToChange } from "@/lib/gsc/requestSite";
import { gscErrorResponse } from "@/lib/gsc/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  let body: { property?: string; urls?: string[]; max?: number } = {};
  try {
    body = await req.json();
  } catch {
    /* refused below: the property has to be named */
  }

  const { property: siteUrl, refused } = await siteToChange(body?.property);
  if (refused) return refused;

  try {
    const since = Date.now();
    const result = await inspectUrls(siteUrl, { urls: body.urls, max: body.max });
    recordInspection(siteUrl, result, since);
    return NextResponse.json(result);
  } catch (err) {
    return gscErrorResponse(err);
  }
}
