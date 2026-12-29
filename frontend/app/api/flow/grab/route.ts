import { NextRequest, NextResponse } from "next/server";
import { fetchPage } from "@/lib/kb/fetch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type GrabBody = { url?: string };

/**
 * POST /api/flow/grab → { title, markdown, url }
 *
 * Drop a URL on the canvas and get its article back as Markdown. A page that fetches
 * but yields no text is a 502, not an empty node — an empty document on the canvas
 * looks like a bug, whereas the error tells the user the page didn't render.
 */
export async function POST(req: NextRequest) {
  const { url } = (await req.json().catch(() => ({}))) as GrabBody;
  if (!url || !/^https?:\/\//i.test(url)) {
    return NextResponse.json({ error: "bad_url" }, { status: 400 });
  }

  const page = await fetchPage(url).catch(() => null);
  return page?.markdown?.trim()
    ? NextResponse.json({ title: page.title || url, markdown: page.markdown, url: page.finalUrl })
    : NextResponse.json({ error: "fetch_failed" }, { status: 502 });
}
