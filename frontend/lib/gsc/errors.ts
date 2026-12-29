/**
 * The shared failure mapping for Search Console routes.
 *
 * The service layer throws either the sentinel `not_connected` or an error whose
 * message is Google's raw response body, so classification is a string match on that
 * body — a 403/"does not have sufficient permission" means the account lost access to
 * the property (the user must fix it in Search Console, not retry), everything else
 * is an upstream fetch failure worth retrying.
 *
 * Server-only.
 */

import { NextResponse } from "next/server";

export function gscErrorResponse(err: unknown): NextResponse {
  const message = (err as Error).message;
  const forbidden = /sufficient permission|does not have|\b403\b/i.test(message);
  const error = message === "not_connected" ? "not_connected" : forbidden ? "no_permission" : "fetch_failed";
  return NextResponse.json(
    { error, message },
    { status: error === "not_connected" ? 409 : error === "no_permission" ? 403 : 502 },
  );
}
