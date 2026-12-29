/**
 * POST /api/gsc/sync → refetch a property from Google and rebuild every report from
 * the new 28-day dataset. Returns the new `rev` so the client can tell the data
 * actually changed.
 *
 * The property has to be named, in the JSON body or the query string. An unparseable body
 * is treated as empty, so `fetch(url, { method: "POST" })` works with one in the query string.
 */

import { NextResponse, type NextRequest } from "next/server";
import { syncProperty } from "@/lib/gsc/service";
import { siteToChange } from "@/lib/gsc/requestSite";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  let body: { property?: string } = {};
  try {
    body = await req.json();
  } catch {
    /* no body — fall back to the query string */
  }

  const { property: siteUrl, refused } = await siteToChange(body?.property ?? req.nextUrl.searchParams.get("property"));
  if (refused) return refused;

  try {
    const stored = await syncProperty(siteUrl);
    return NextResponse.json({
      ok: true,
      siteUrl,
      rev: stored.rev,
      generatedAt: stored.generatedAt,
      demo: stored.demo,
    });
  } catch (err) {
    const message = (err as Error).message;
    const forbidden = /sufficient permission|does not have|\b403\b/i.test(message);
    const error = message === "not_connected" ? "not_connected" : forbidden ? "no_permission" : "sync_failed";
    return NextResponse.json(
      { error, message },
      { status: error === "not_connected" ? 409 : error === "no_permission" ? 403 : 502 },
    );
  }
}
