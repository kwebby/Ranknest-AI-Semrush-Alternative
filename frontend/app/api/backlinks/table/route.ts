/**
 * POST /api/backlinks/table — the paged tables under the backlink overview:
 * individual backlinks, referring domains, subnet networks, anchors, or pages.
 */

import { NextResponse, type NextRequest } from "next/server";
import { backlinksTable } from "@/lib/backlinks/service";
import type { DfsFilter } from "@/lib/dataforseo/client";
import type { BacklinkMode, BacklinkTableView } from "@/lib/backlinks/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VIEWS: BacklinkTableView[] = ["backlinks", "referring-domains", "networks", "anchors", "pages"];
const MODES: BacklinkMode[] = ["domain", "subdomain", "url"];

export async function POST(req: NextRequest) {
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const target = String(body.target ?? "").trim();
  if (!target) return NextResponse.json({ error: "empty_target" }, { status: 400 });

  const view = VIEWS.includes(body.view as BacklinkTableView) ? (body.view as BacklinkTableView) : null;
  if (!view) return NextResponse.json({ error: "invalid_view" }, { status: 400 });

  const mode = MODES.includes(body.mode as BacklinkMode) ? (body.mode as BacklinkMode) : "domain";

  try {
    const status = body.backlinksStatusType;
    const result = await backlinksTable({
      view,
      target,
      mode,
      limit: typeof body.limit === "number" ? body.limit : undefined,
      offset: typeof body.offset === "number" ? body.offset : undefined,
      filters: Array.isArray(body.filters) ? (body.filters as DfsFilter) : undefined,
      orderBy: Array.isArray(body.orderBy) ? (body.orderBy as string[]) : undefined,
      backlinksStatusType: status === "lost" || status === "new" || status === "live" ? status : undefined,
      includeSubdomains: body.includeSubdomains !== false,
      excludeInternal: body.excludeInternal !== false,
    });
    return NextResponse.json(result);
  } catch (err) {
    const message = (err as Error).message;
    const error = /not_configured/.test(message) ? "not_configured" : "fetch_failed";
    return NextResponse.json({ error, message }, { status: error === "not_configured" ? 409 : 502 });
  }
}
