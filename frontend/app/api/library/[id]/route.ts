import { NextResponse, type NextRequest } from "next/server";
import { activeScope } from "@/lib/brain/active";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { deleteLibraryItem, getLibraryItem } from "@/lib/library/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A Library uuid or its #seq; nothing else is looked up. */
const ID_RE = /^(?:\d{1,12}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/**
 * GET /api/library/<id or #seq>[?siteUrl=…] → { found: true, item } | 404 { found: false }
 *
 * One file registered in the Library of the selected property — what a chat deliverable link
 * ("#12") opens. Carousels, thumbnails and flows are not Library items; they open on their pages.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!ID_RE.test(id)) return NextResponse.json({ found: false, error: "bad_id" }, { status: 400 });
  const scope = await activeScope(req.nextUrl.searchParams.get("siteUrl"));
  const item = await getLibraryItem(id, scope).catch(() => null);
  return item
    ? NextResponse.json({ found: true, item }, { headers: { "Cache-Control": "no-store" } })
    : NextResponse.json({ found: false }, { status: 404 });
}

/**
 * DELETE /api/library/<id or #seq>[?siteUrl=…] → { ok: true, fileRemoved } | 404 { ok: false }
 *
 * Takes a file out of the selected property's Library. The row stays as a tombstone; the file is
 * removed once no other item uses the same bytes (`fileRemoved`). Only Library files — a carousel,
 * flow or thumbnail is deleted on its own page. Send it as JSON (`Content-Type: application/json`,
 * any body or none) like every write: refuseCrossSite turns away anything another site could send.
 */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const { id } = await params;
  if (!ID_RE.test(id)) return NextResponse.json({ ok: false, error: "bad_id" }, { status: 400 });
  const scope = await activeScope(req.nextUrl.searchParams.get("siteUrl"));
  try {
    const res = await deleteLibraryItem(id, scope);
    return res.ok
      ? NextResponse.json({ ok: true, fileRemoved: res.fileRemoved })
      : NextResponse.json({ ok: false, error: "not_found" }, { status: 404 });
  } catch (err) {
    console.error("[library] delete failed:", (err as Error).message);
    return NextResponse.json({ ok: false, error: "delete_failed" }, { status: 500 });
  }
}
