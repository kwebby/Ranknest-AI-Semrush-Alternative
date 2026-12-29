/**
 * POST /api/domain/page-keywords — the keywords ONE url ranks for, used by the
 * top-pages drill-down. → { rows: DomainKeywordRow[] }
 *
 * Unlike the other domain routes this one has no not_configured branch: without
 * credentials the service quietly returns demo rows instead of throwing.
 */

import { NextResponse, type NextRequest } from "next/server";
import { pageKeywords } from "@/lib/domain/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const url = String(body.url ?? "").trim();
  if (!url) return NextResponse.json({ error: "empty_url" }, { status: 400 });

  try {
    const rows = await pageKeywords({
      url,
      locationName: body.locationName ? String(body.locationName) : undefined,
      languageCode: body.languageCode ? String(body.languageCode) : undefined,
      limit: typeof body.limit === "number" ? body.limit : undefined,
    });
    return NextResponse.json({ rows });
  } catch (err) {
    return NextResponse.json({ error: "fetch_failed", message: (err as Error).message }, { status: 502 });
  }
}
