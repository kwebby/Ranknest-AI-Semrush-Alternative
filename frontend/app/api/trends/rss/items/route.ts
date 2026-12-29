import { NextResponse, type NextRequest } from "next/server";
import { getFeedState, isUuid, loadArchivePage } from "@/lib/trends/rss-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/trends/rss/items?feed=<uuid>&offset=<n>&limit=<n>
 *   → { items, total, hasMore, source }
 *
 * One feed's Load more. Pages come newest-first from the local archive; only when the
 * request runs past the end of it (and the feed isn't marked exhausted) does this reach
 * out to the publisher, and then for exactly ONE older page — a user hammering the
 * button costs at most one remote fetch per click, never a crawl.
 *
 * Status codes the panel relies on: 400 bad params, 404 feed gone (removed in another
 * window), 503 database down, 502 publisher unreachable with nothing archived to show.
 */
const DEFAULT_LIMIT = 15;
const MAX_LIMIT = 50;

const intParam = (value: string | null, fallback: number): number => {
  if (value === null || value.trim() === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? Math.floor(n) : Number.NaN;
};

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const feedId = (params.get("feed") ?? "").trim();
  if (!isUuid(feedId)) return NextResponse.json({ error: "invalid_feed_id" }, { status: 400 });

  const offset = intParam(params.get("offset"), 0);
  const limit = intParam(params.get("limit"), DEFAULT_LIMIT);
  if (Number.isNaN(offset) || offset < 0) return NextResponse.json({ error: "invalid_offset" }, { status: 400 });
  if (Number.isNaN(limit) || limit < 1) return NextResponse.json({ error: "invalid_limit" }, { status: 400 });

  try {
    const feed = await getFeedState(feedId);
    if (!feed) return NextResponse.json({ error: "feed_not_found" }, { status: 404 });
    const page = await loadArchivePage(feed, offset, Math.min(limit, MAX_LIMIT));
    return NextResponse.json(page);
  } catch (err) {
    const message = (err as Error).message || "failed";
    if (message === "db_unavailable") {
      return NextResponse.json({ error: "The local database isn't available." }, { status: 503 });
    }
    if (message === "remote_unavailable") {
      return NextResponse.json({ error: "Couldn't reach this feed's publisher." }, { status: 502 });
    }
    return NextResponse.json({ error: message.slice(0, 200) }, { status: 500 });
  }
}
