/**
 * GET ?business=<id> every place seen in the business's grid scans, with how each ranks in the latest
 * finished scan of every keyword (ARP, ATRP, SoLV, points in the top 3 and at #1), and `history`: the
 * same for each keyword's earlier scans (newest first, at most 12), for the page's timeline. Free: it
 * reads scans already bought.
 */
import { NextResponse } from "next/server";
import { competitorStats } from "@/lib/local/grid/metrics";
import { HISTORY } from "@/lib/local/grid/tracking";
import type { CompetitorScan, GridRunData } from "@/lib/local/grid/types";
import { getRun, listRuns } from "@/lib/local/store";
import type { Place } from "@/lib/local/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const businessId = new URL(req.url).searchParams.get("business") ?? "";
  if (!businessId) return NextResponse.json({ error: "business is required" }, { status: 400 });
  const history: Record<string, CompetitorScan[]> = {};
  const places: Record<string, Place> = {};
  for (const r of await listRuns(businessId, "grid")) {
    if (r.status !== "done") continue;
    const list = (history[r.label] ??= []);
    if (list.length >= HISTORY) continue;
    const run = await getRun<GridRunData>(r.id);
    const data = run?.data;
    if (!run || !data || !Array.isArray(data.points)) continue;
    for (const [cid, place] of Object.entries(data.places ?? {})) places[cid] ??= place;
    list.push({ runId: run.id, keyword: data.keyword, at: run.finishedAt ?? run.createdAt, size: data.size, radiusKm: data.radiusKm, shape: data.shape, stats: competitorStats(data) });
  }
  // Newest keyword first, as before: the latest scan of each.
  const scans = Object.values(history)
    .filter((l) => l.length)
    .map((l) => l[0])
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return NextResponse.json({ scans, places, history }, { headers: { "Cache-Control": "no-store" } });
}
