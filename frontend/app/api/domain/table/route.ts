/**
 * POST /api/domain/table — the paged tables under the domain overview:
 * organic keywords, top pages, subdomains, or competitors.
 *
 * `filters` / `orderBy` are passed through to DataForSEO verbatim (the table UI
 * builds them), so they are only shape-checked here, not validated.
 */

import { NextResponse, type NextRequest } from "next/server";
import { domainTable } from "@/lib/domain/service";
import type { DfsFilter } from "@/lib/dataforseo/client";
import type { DomainTableView } from "@/lib/domain/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VIEWS: DomainTableView[] = ["organic", "pages", "subdomains", "competitors"];

export async function POST(req: NextRequest) {
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const target = String(body.target ?? "").trim();
  if (!target) return NextResponse.json({ error: "empty_target" }, { status: 400 });

  const view = VIEWS.includes(body.view as DomainTableView) ? (body.view as DomainTableView) : null;
  if (!view) return NextResponse.json({ error: "invalid_view" }, { status: 400 });

  try {
    const result = await domainTable({
      view,
      target,
      locationName: body.locationName ? String(body.locationName) : undefined,
      languageCode: body.languageCode ? String(body.languageCode) : undefined,
      limit: typeof body.limit === "number" ? body.limit : undefined,
      offset: typeof body.offset === "number" ? body.offset : undefined,
      filters: Array.isArray(body.filters) ? (body.filters as DfsFilter) : undefined,
      orderBy: Array.isArray(body.orderBy) ? (body.orderBy as string[]) : undefined,
      historicalSerpMode:
        body.historicalSerpMode === "lost" || body.historicalSerpMode === "all"
          ? body.historicalSerpMode
          : undefined,
    });
    return NextResponse.json(result);
  } catch (err) {
    const message = (err as Error).message;
    const error = /not_configured/.test(message) ? "not_configured" : "fetch_failed";
    return NextResponse.json({ error, message }, { status: error === "not_configured" ? 409 : 502 });
  }
}
