import { NextResponse, type NextRequest } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { ReportBrandError, readReportLogo, storeReportLogo } from "@/lib/reports/brand/store";
import { KIT_LIMITS, LOGO_FILE_RE } from "@/lib/reports/brand/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** base64 costs a third: a 2 MB logo is under 3 MB of JSON. */
const MAX_BODY_BYTES = Math.ceil((KIT_LIMITS.logoBytes * 4) / 3) + 16 * 1024;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * GET /api/reports/brand/logo?file=logo-<sha256>.<ext>
 *   The report-branding logo, from <data>/reports-brand (never public/). Only names this feature
 *   writes are served; an SVG is sandboxed (it can carry script, which an <img> never runs but a
 *   tab opened on the URL would). Content-addressed, so it may be cached for good.
 *
 * POST /api/reports/brand/logo { data: <base64> }  (JSON, same site)
 *   → { logo: { file, mime, bytes }, url } — stages the image; the kit points at it once saved.
 *   415 for anything that is not PNG, JPG, WebP or SVG by its own bytes; 413 over 2 MB.
 */
export async function GET(req: NextRequest) {
  const file = req.nextUrl.searchParams.get("file") ?? "";
  if (!LOGO_FILE_RE.test(file)) return NextResponse.json({ error: "bad_name" }, { status: 400 });
  const found = await readReportLogo(file);
  if (!found) return NextResponse.json({ error: "not_found" }, { status: 404 });
  return new NextResponse(new Uint8Array(found.buf), {
    headers: {
      "Content-Type": found.mime,
      "Content-Length": String(found.buf.length),
      "Cache-Control": "private, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
      "Cross-Origin-Resource-Policy": "same-origin",
    },
  });
}

export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const length = Number(req.headers.get("content-length"));
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "too_large", message: "Use a logo under 2 MB." }, { status: 413 });
  }
  let body: { data?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const data = typeof body?.data === "string" ? body.data.replace(/^data:[^,]*,/, "").replace(/\s+/g, "") : "";
  if (!data || !BASE64_RE.test(data)) return NextResponse.json({ error: "bad_data", message: "That file could not be read." }, { status: 400 });
  try {
    const logo = await storeReportLogo(Buffer.from(data, "base64"));
    return NextResponse.json({ logo, url: `/api/reports/brand/logo?file=${encodeURIComponent(logo.file)}` }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    if (err instanceof ReportBrandError) return NextResponse.json({ error: err.code, message: err.message }, { status: err.status });
    console.error("[report-brand] logo upload failed:", (err as Error)?.message ?? err);
    return NextResponse.json({ error: "upload_failed", message: "The logo could not be saved. Try again." }, { status: 500 });
  }
}
