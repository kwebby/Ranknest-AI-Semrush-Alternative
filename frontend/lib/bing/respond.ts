/**
 * How a Bing route answers a failure: the state as JSON (not_connected 409, no_site 200, bad_key and
 * no_permission 403, throttled 429, failed 502), in this app's own words. Never a 500, never Bing's raw
 * text, never the key.
 *
 * Server-only.
 */

import { NextResponse } from "next/server";
import { SubmitRefused, toStateError } from "./service";

const NO_STORE = { "Cache-Control": "no-store" };

export function bingErrorResponse(err: unknown): NextResponse {
  if (err instanceof SubmitRefused) return NextResponse.json(err.body, { status: err.status, headers: NO_STORE });
  const { answer, status } = toStateError(err);
  return NextResponse.json(answer, { status, headers: NO_STORE });
}

export const bingJson = (body: unknown, status = 200): NextResponse => NextResponse.json(body, { status, headers: NO_STORE });
