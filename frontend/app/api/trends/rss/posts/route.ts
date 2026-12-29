import { NextResponse } from "next/server";
import { archiveEntries, FIRST_PAGE_SIZE, firstPages, listFeeds } from "@/lib/trends/rss-store";
import { fetchFeed } from "@/lib/trends/rss";
import type { RssFeedTotals, TrendItem } from "@/lib/trends/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/trends/rss/posts → refresh every subscription in one round-trip.
 *
 * Response: { feeds, items, totals, failed }
 *  - items  — the first FIRST_PAGE_SIZE posts of each feed, read back from the ARCHIVE
 *  - totals — { [feedId]: { total, hasMore } } so each column can offer Load more
 *  - failed — feed ids whose live fetch failed this time (their archived posts still show)
 *
 * The live fetch is only there to feed the archive. Answering from the archive is what
 * lets a feed that ships 10 entries show history, and what gives every item a stable,
 * unique id (the rss_items row id) that Load more pages can be de-duplicated against. The
 * old global 300-item cap is gone: each feed now gets its own first page instead of the
 * busiest publishers crowding the quiet ones out.
 *
 * allSettled, not all: one dead feed must not blank the whole tab. A failed archive write
 * for one feed is likewise swallowed — its column just shows what was archived before.
 *
 * When the database is down there is no archive, so this falls back to the pre-archive
 * behaviour: the live items merged newest-first with per-feed ids and a 300 cap.
 */
export async function GET() {
  const feeds = await listFeeds().catch(() => []);
  if (!feeds.length) return NextResponse.json({ feeds, items: [], totals: {}, failed: [] });

  const settled = await Promise.allSettled(feeds.map((feed) => fetchFeed(feed.url)));
  const failed = feeds.filter((_, i) => settled[i].status === "rejected").map((feed) => feed.id);

  // Sequential on purpose: PGlite serialises anyway, and each call is one statement.
  for (const [i, feed] of feeds.entries()) {
    const outcome = settled[i];
    if (outcome.status !== "fulfilled") continue;
    await archiveEntries(feed.id, outcome.value.items).catch(() => 0);
  }

  const archived = await firstPages(feeds, FIRST_PAGE_SIZE).catch(() => null);
  if (archived) return NextResponse.json({ feeds, items: archived.items, totals: archived.totals, failed });

  const items: TrendItem[] = settled.flatMap((r, i) => {
    if (r.status !== "fulfilled") return [];
    const feed = feeds[i];
    // Strip the archive-only fields; the client renders plain TrendItems.
    return r.value.items.map(({ guid: _guid, author: _author, ...item }, index) => ({
      ...item,
      id: `rss-${feed.id}-${index}`,
      subtitle: feed.title,
      feedId: feed.id,
    }));
  });
  items.sort((a, b) => new Date(b.publishedAt || 0).getTime() - new Date(a.publishedAt || 0).getTime());
  const shown = items.slice(0, 300);

  // Without an archive there is nothing to page through, so no feed claims more.
  const totals: Record<string, RssFeedTotals> = {};
  for (const feed of feeds) totals[feed.id] = { total: 0, hasMore: false };
  for (const item of shown) if (item.feedId) totals[item.feedId].total += 1;

  return NextResponse.json({ feeds, items: shown, totals, failed });
}
