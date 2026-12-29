import { NextResponse, type NextRequest } from "next/server";
import { demoAuditReport } from "@/lib/audit/demo";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { buildDigest } from "@/lib/reports/audit/digest";
import { defaultDirections } from "@/lib/reports/audit/directions";
import { builtInNarrative } from "@/lib/reports/audit/narrative";
import { renderAuditReportHtml } from "@/lib/reports/audit/template";
import { resolveReportBrand } from "@/lib/reports/brand/resolve";
import { sanitizeKit } from "@/lib/reports/brand/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/reports/brand/preview { kit }  (JSON, same site) → { html, missingFonts }
 *
 * The cover of a sample report wearing the kit as it stands in the form, saved or not: the
 * Settings page shows it in a sandboxed frame (srcdoc, no script) next to the form. It is the
 * report template itself, so the preview is what the PDF will look like, fonts included — the
 * first preview of a new font fetches it once (lib/reports/brand/fonts).
 */
export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const length = Number(req.headers.get("content-length"));
  if (Number.isFinite(length) && length > 32 * 1024) return NextResponse.json({ error: "too_large" }, { status: 413 });
  let body: { kit?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const kit = sanitizeKit(body?.kit);
  const brand = await resolveReportBrand("kit", { kit, signal: req.signal });
  const digest = buildDigest(demoAuditReport("yourclient.com"), { domain: "yourclient.com" });
  const directions = { ...defaultDirections({ brandSource: "kit", pageSize: kit.pageSize }), clientName: "Your client" };
  const html = renderAuditReportHtml({ ...digest, demo: false }, builtInNarrative(digest, directions), brand, {
    directions,
    coverOnly: true,
  });
  return NextResponse.json({ html, missingFonts: brand.missingFonts }, { headers: { "Cache-Control": "no-store" } });
}
