/**
 * GET /api/brain/graph?kinds=a,b&q=&limit=&since=&property= → BrainGraph.
 *
 * The Brain screen polls this with `since` to animate growth, so it must never fail loudly:
 * a database that is still starting (or failed to) yields an empty graph with zeroed stats
 * and a 200, and the screen shows its empty state instead of an error.
 */

import { type NextRequest, NextResponse } from "next/server";
import { emptyStats, getBrainGraph, isNodeKind, DEFAULT_LIMIT, MAX_LIMIT } from "@/lib/brain/graph";
import type { BrainGraph, BrainGraphQuery } from "@/lib/brain/types";
import { readScope } from "@/lib/brain/scope-param";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const kinds = (params.get("kinds") ?? "")
    .split(",")
    .map((k) => k.trim())
    .filter(isNodeKind);
  const rawLimit = Number(params.get("limit"));
  const since = params.get("since");
  const query: BrainGraphQuery = {
    kinds: kinds.length ? kinds : undefined,
    q: (params.get("q") ?? "").trim().slice(0, 200) || undefined,
    limit: Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(MAX_LIMIT, Math.floor(rawLimit)) : DEFAULT_LIMIT,
    since: since && Number.isFinite(Date.parse(since)) ? since : undefined,
    scope: readScope(params),
  };

  try {
    return NextResponse.json(await getBrainGraph(query));
  } catch {
    const empty: BrainGraph = {
      nodes: [],
      edges: [],
      stats: emptyStats(),
      cursor: query.since ?? null,
      truncated: false,
    };
    return NextResponse.json(empty);
  }
}
