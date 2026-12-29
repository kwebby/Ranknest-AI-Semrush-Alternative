import { NextResponse, type NextRequest } from "next/server";
import { readRun, writeRun, clearRun, type CacheTab } from "@/lib/trends/run-cache";
import type { TrendItem } from "@/lib/trends/types";
import { withoutRemoved } from "@/lib/x/removed";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The Trends dashboard's last-run cache.
 *
 *   GET    /api/trends/cache?tab=news   → the cached run, or {run:null}
 *   POST   /api/trends/cache            → replace that tab's run
 *   DELETE /api/trends/cache?tab=news   → drop it (the Refresh button)
 *
 * The panels own the caching decision rather than the data routes, because a panel knows
 * whether a fetch was a fresh search (replace the cache) or a "load more" (extend it),
 * and the data routes do not.
 */

const TABS: CacheTab[] = ["trends", "news", "x", "x-topics", "youtube", "rss"];

function tabOf(req: NextRequest): CacheTab | null {
  const tab = req.nextUrl.searchParams.get("tab");
  return TABS.includes(tab as CacheTab) ? (tab as CacheTab) : null;
}

export async function GET(req: NextRequest) {
  const tab = tabOf(req);
  if (!tab) return NextResponse.json({ error: "unknown_tab" }, { status: 400 });
  const run = await readRun(tab);
  // A page may have put back a post that was removed while it was open.
  return NextResponse.json({ run: run && tab === "x" ? { ...run, items: await withoutRemoved(run.items) } : run });
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as {
    tab?: string;
    query?: string;
    params?: Record<string, unknown>;
    items?: TrendItem[];
    meta?: Record<string, unknown>;
  } | null;

  const tab = body?.tab;
  if (!tab || !TABS.includes(tab as CacheTab)) {
    return NextResponse.json({ error: "unknown_tab" }, { status: 400 });
  }
  // An empty result is a legitimate answer ("no articles today") and worth caching, but a
  // missing items array means the caller malformed the request — don't wipe a good cache.
  if (!Array.isArray(body?.items)) {
    return NextResponse.json({ error: "items_required" }, { status: 400 });
  }

  await writeRun({
    tab: tab as CacheTab,
    query: body?.query ?? "",
    params: body?.params ?? {},
    items: tab === "x" ? await withoutRemoved(body.items) : body.items,
    meta: body?.meta ?? {},
  });
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest) {
  const tab = tabOf(req);
  if (!tab) return NextResponse.json({ error: "unknown_tab" }, { status: 400 });
  await clearRun(tab);
  return NextResponse.json({ ok: true });
}
