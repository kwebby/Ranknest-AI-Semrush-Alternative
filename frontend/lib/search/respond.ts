/**
 * How an engine-aware route answers a failure: a Bing problem as lib/bing/respond does (not_connected
 * 409, no_site 200, bad_key and no_permission 403, throttled 429, failed 502), a Search Console one as
 * the gsc routes do (not_connected 409, no_permission 403, fetch_failed 502).
 *
 * Server-only.
 */

import { NextResponse } from "next/server";
import { BingError } from "@/lib/bing/client";
import { bingErrorResponse } from "@/lib/bing/respond";
import { BingStateError, SubmitRefused } from "@/lib/bing/service";

export function searchErrorResponse(err: unknown): NextResponse {
  if (err instanceof BingStateError || err instanceof BingError || err instanceof SubmitRefused) return bingErrorResponse(err);
  const message = String((err as Error)?.message ?? err);
  const forbidden = /sufficient permission|does not have|\b403\b/i.test(message);
  const error = message === "not_connected" ? "not_connected" : forbidden ? "no_permission" : "fetch_failed";
  return NextResponse.json({ error, message }, { status: error === "not_connected" ? 409 : error === "no_permission" ? 403 : 502 });
}
