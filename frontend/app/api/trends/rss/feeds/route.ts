import { NextResponse, type NextRequest } from "next/server";
import { addFeed, listFeeds } from "@/lib/trends/rss-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/trends/rss/feeds → the saved subscriptions ([] if the DB is down). */
export async function GET() {
  const feeds = await listFeeds().catch(() => []);
  return NextResponse.json({ feeds });
}

/**
 * POST /api/trends/rss/feeds  { url } → { feed }
 *
 * addFeed fetches the URL before storing it, so an unparseable feed fails here rather
 * than showing up as a permanently empty subscription.
 */
export async function POST(req: NextRequest) {
  let body: { url?: string } = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const url = String(body.url ?? "").trim();
  if (!/^https?:\/\//i.test(url)) return NextResponse.json({ error: "invalid_url" }, { status: 400 });

  try {
    const feed = await addFeed(url);
    return NextResponse.json({ feed });
  } catch (err) {
    const message = (err as Error).message;
    return NextResponse.json(
      {
        error:
          message === "invalid_feed"
            ? "Couldn't read that feed — check the URL is a valid RSS/Atom feed."
            : message,
      },
      { status: 400 },
    );
  }
}
