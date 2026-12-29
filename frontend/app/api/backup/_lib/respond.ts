/**
 * Shared answers for the /api/backup routes: every failure is `{ error, code }` with the status
 * the UI expects (lib/backup/jobs errorBody), a malformed request is 400 `bad_request`, and a
 * 409 `busy` carries the running job's id so the page can attach to it instead of failing.
 * Private to the routes (the `_lib` folder is not routable). Server-only.
 */

import { NextResponse } from "next/server";
import { BackupConfigInvalid } from "@/lib/backup/config";
import { BadRequest } from "@/lib/backup/create";
import { activeJob, errorBody } from "@/lib/backup/jobs";
import { hasForeignOrigin, isAllowedHost } from "@/lib/http/sameOrigin";

export function fail(err: unknown): NextResponse {
  if (err instanceof BadRequest || err instanceof BackupConfigInvalid) {
    return NextResponse.json({ error: err.message, code: "bad_request" }, { status: 400 });
  }
  const { body, status } = errorBody(err);
  if (body.code === "busy") {
    const running = activeJob();
    return NextResponse.json({ ...body, ...(running ? { jobId: running.id } : {}) }, { status });
  }
  if (status >= 500) console.error("[backup] request failed:", body.error);
  return NextResponse.json(body, { status });
}

/** The JSON body, or BadRequest. */
export async function readJson(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    throw new BadRequest("Send the request as JSON.");
  }
}

/**
 * True for a request a page on another site sent: browsers say so in Sec-Fetch-Site or Origin,
 * and a DNS-rebound page (which the browser calls same-origin) gives itself away by naming a
 * host other than this machine (lib/http/sameOrigin.ts). Repeats middleware.ts's host check so
 * the download and upload routes stay guarded if the middleware ever fails open.
 */
export function isCrossSite(req: Request): boolean {
  if (!isAllowedHost(req) || hasForeignOrigin(req)) return true;
  return (req.headers.get("sec-fetch-site") ?? "").trim().toLowerCase() === "cross-site";
}
