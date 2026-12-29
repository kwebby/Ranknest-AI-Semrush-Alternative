/**
 * POST /api/gsc/export/sheets → push any table in the app to a new Google Sheet on
 * the connected account. Body: { title?, headers: string[], rows: (string|number)[][] }.
 *
 * The Sheets scope is requested during the normal Search Console sign-in, but an
 * account connected before that scope existed will 403 here — hence the distinct
 * `needs_scope` error, which the UI turns into a "reconnect Google" prompt rather
 * than a generic failure.
 */

import { NextResponse, type NextRequest } from "next/server";
import { exportToSheet } from "@/lib/gsc/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  let body: { title?: string; headers?: unknown; rows?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const title = (body.title ?? "RanknestAI export").slice(0, 120);
  const headers = Array.isArray(body.headers) ? (body.headers as string[]) : [];
  const rows = Array.isArray(body.rows) ? (body.rows as (string | number)[][]) : [];
  if (!headers.length) return NextResponse.json({ error: "no_columns" }, { status: 400 });

  try {
    const url = await exportToSheet(title, headers, rows);
    return NextResponse.json({ ok: true, url });
  } catch (err) {
    const message = (err as Error).message;
    const scope = /insufficient|scope|PERMISSION_DENIED|forbidden|\b403\b/i.test(message);
    const error = message === "not_connected" ? "not_connected" : scope ? "needs_scope" : "export_failed";
    return NextResponse.json(
      { error, message },
      { status: error === "not_connected" ? 409 : error === "needs_scope" ? 403 : 502 },
    );
  }
}
