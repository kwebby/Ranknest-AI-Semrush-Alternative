import { NextResponse, type NextRequest } from "next/server";
import { activeScope } from "@/lib/brain/active";
import { exportCarouselPdf, type CarouselPdfFailure } from "@/lib/carousels/pdf";
import { refuseCrossSite } from "@/lib/http/sameOrigin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 150;

const NO_STORE = { "Cache-Control": "no-store" };

const STATUS: Record<CarouselPdfFailure, number> = {
  not_found: 404,
  no_painted_slides: 409,
  pdf_unavailable: 503,
  too_large: 413,
  failed: 500,
};

/**
 * POST /api/carousels/<id>/pdf[?siteUrl=…]  (JSON, same site; `{ siteUrl? }` or an empty body)
 *   → 200 { ok: true, libraryId, librarySeq, title, fileName, pages, bytes, downloadHref, viewHref, skipped, reused }
 *     (`reused`: nothing changed since the last export to this Library, so that PDF is handed back)
 *   → 404 not_found · 409 no_painted_slides · 413 too_large · 500 failed — { ok: false, reason, message }
 *   → 503 pdf_unavailable — { ok: false, reason, message, renderUrl }: no browser to print with
 *     on this computer; renderUrl opens the print view once, for the browser's own Save as PDF.
 *
 * The carousel's painted slides as a LinkedIn PDF, one slide per page at the ratio's size
 * (lib/carousels/pdf). `id` is the uuid or the #seq, as GET /api/carousels/<id> takes it. The PDF
 * is filed in the Library of the property selected now — `siteUrl` when the page sends it, else
 * the selection cookie — the way the audit report and CSV pack routes file theirs; the item keeps
 * the carousel's own property.
 *
 * The request's own abort is not passed on: a user who navigates away mid-print still finds the
 * PDF in the Library. The print gives up by itself after two minutes.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const { id } = await params;
  let siteUrl: string | null = req.nextUrl.searchParams.get("siteUrl");
  try {
    const text = await req.text();
    if (text.length > 16 * 1024) return NextResponse.json({ ok: false, reason: "too_large", message: "That request is too large." }, { status: 413 });
    const body = text ? (JSON.parse(text) as { siteUrl?: unknown } | null) : null;
    if (typeof body?.siteUrl === "string") siteUrl = body.siteUrl;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const scope = await activeScope(siteUrl ? siteUrl.trim().slice(0, 300) : null);
  try {
    const result = await exportCarouselPdf(id, { scope });
    return NextResponse.json(result, { status: result.ok ? 200 : STATUS[result.reason], headers: NO_STORE });
  } catch (err) {
    console.error("[carousels] PDF route failed:", (err as Error)?.message ?? err);
    return NextResponse.json({ ok: false, reason: "failed", message: "The PDF could not be made. Try again." }, { status: 500, headers: NO_STORE });
  }
}
