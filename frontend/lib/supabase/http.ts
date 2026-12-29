/**
 * Shared bits of the /api/team/** route handlers: one JSON error shape (`{ error, code }`, the
 * BackupError code the Team page switches on) and a body reader that turns a malformed request
 * into a 400 instead of a 500.
 *
 * Server-only.
 */

import { NextResponse } from "next/server";
import { errorBody } from "@/lib/backup/jobs";

export class BadRequest extends Error {}

export function fail(err: unknown): NextResponse {
  if (err instanceof BadRequest) return NextResponse.json({ error: err.message, code: "internal" }, { status: 400 });
  const { body, status } = errorBody(err);
  if (status >= 500) console.error("[team]", body.error);
  return NextResponse.json(body, { status });
}

export async function readJsonObject(req: Request): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw new BadRequest("The request body is not valid JSON.");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new BadRequest("The request body must be a JSON object.");
  return body as Record<string, unknown>;
}
