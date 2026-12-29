import { NextResponse, type NextRequest } from "next/server";
import { removeFeed } from "@/lib/trends/rss-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * DELETE /api/trends/rss/feeds/[id] → drop a subscription.
 *
 * `id` may be the row UUID or the feed URL (which is why it is decoded first), and the
 * response is always { ok: true } — deleting something that isn't there is a success.
 */
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await removeFeed(decodeURIComponent(id));
  return NextResponse.json({ ok: true });
}
