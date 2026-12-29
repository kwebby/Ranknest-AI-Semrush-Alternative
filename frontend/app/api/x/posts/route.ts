/**
 * Indexed posts for one namespace, plus the brain's view of them.
 *
 * GET /api/x/posts?property=…&handle=…&order=recent|likes&limit=…
 *
 * `stats` reports what actually made it into the vector index, because "indexed 20" and
 * "retrievable" are different claims and only the second one matters to generation.
 */

import { NextResponse } from "next/server";
import { listPosts } from "@/lib/x/store";
import { getKbStats } from "@/lib/kb/store";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const property = url.searchParams.get("property");
  if (!property) return NextResponse.json({ error: "property required" }, { status: 400 });

  const posts = await listPosts(property, {
    handle: url.searchParams.get("handle") ?? undefined,
    orderBy: url.searchParams.get("order") === "likes" ? "likes" : "recent",
    limit: Number(url.searchParams.get("limit") ?? 100),
  });

  return NextResponse.json({
    posts,
    stats: await getKbStats(property),
    // Which metrics the provider actually returned. The virality model needs views and
    // bookmarks; if the provider stops sending them, the saves lane silently degrades and
    // this is how the UI finds out.
    coverage: {
      withViews: posts.filter((p) => p.viewCount != null).length,
      withBookmarks: posts.filter((p) => p.bookmarkCount != null).length,
      withFollowers: posts.filter((p) => p.authorFollowers > 0).length,
      total: posts.length,
    },
  });
}
