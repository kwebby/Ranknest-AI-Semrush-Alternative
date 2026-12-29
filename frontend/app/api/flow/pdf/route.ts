import { NextResponse, type NextRequest } from "next/server";
import { activeScope } from "@/lib/brain/active";
import { exportFlowPdf, type FlowPdfFailure } from "@/lib/flow/pdf";
import { refuseCrossSite } from "@/lib/http/sameOrigin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 150;

const NO_STORE = { "Cache-Control": "no-store" };

const STATUS: Record<FlowPdfFailure, number> = {
  not_found: 404,
  empty: 409,
  pdf_unavailable: 503,
  too_large: 413,
  failed: 500,
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NODE_RE = /^[\w:.-]{1,120}$/;

/**
 * POST /api/flow/pdf  (JSON, same site: `{ flowId, nodeId, siteUrl? }`)
 *   → 200 { ok: true, libraryId, librarySeq, title, fileName, pages, bytes, downloadHref, viewHref, reused }
 *   → 400 bad_request · 404 not_found · 409 empty · 413 too_large · 500 failed — { ok: false, reason, message }
 *   → 503 pdf_unavailable — { ok: false, reason, message, renderUrl }: no browser to print
 *     with; renderUrl opens the print view once, for the browser's own Save as PDF.
 *
 * One AI Flow document (a node of a canvas) as a PDF (lib/flow/pdf), for the print view AI chat's
 * flow_export card offers where it could not print: each click asks for a fresh one-time link, as
 * the carousel PDF card does. Filed in the Library of the property selected now — `siteUrl` when
 * the page sends it, else the selection cookie — and only when the document belongs to it.
 *
 * The request's own abort is not passed on: a user who navigates away mid-print still finds the
 * PDF in the Library. The print gives up by itself after two minutes.
 */
export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  let body: { flowId?: unknown; nodeId?: unknown; siteUrl?: unknown } | null;
  try {
    const text = await req.text();
    if (text.length > 16 * 1024) return NextResponse.json({ ok: false, reason: "too_large", message: "That request is too large." }, { status: 413 });
    body = text ? (JSON.parse(text) as typeof body) : null;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const flowId = typeof body?.flowId === "string" ? body.flowId.trim() : "";
  const nodeId = typeof body?.nodeId === "string" ? body.nodeId.trim() : "";
  if (!UUID_RE.test(flowId) || !NODE_RE.test(nodeId)) {
    return NextResponse.json({ ok: false, reason: "bad_request", message: "Which document? Send its flowId and nodeId." }, { status: 400, headers: NO_STORE });
  }
  const siteUrl = typeof body?.siteUrl === "string" ? body.siteUrl.trim().slice(0, 300) : null;
  const scope = await activeScope(siteUrl || null);
  try {
    const result = await exportFlowPdf({ flowId, nodeId }, { scope });
    return NextResponse.json(result, { status: result.ok ? 200 : STATUS[result.reason], headers: NO_STORE });
  } catch (err) {
    console.error("[flow] PDF route failed:", (err as Error)?.message ?? err);
    return NextResponse.json({ ok: false, reason: "failed", message: "The PDF could not be made. Try again." }, { status: 500, headers: NO_STORE });
  }
}
