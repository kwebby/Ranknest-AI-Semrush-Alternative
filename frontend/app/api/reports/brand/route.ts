import { NextResponse, type NextRequest } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { ReportBrandError, getReportBrandKit, saveReportBrandKit } from "@/lib/reports/brand/store";
import { REPORT_FONTS, kitIsSet, type ReportBrandKit } from "@/lib/reports/brand/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

const logoUrl = (kit: ReportBrandKit) => (kit.logo ? `/api/reports/brand/logo?file=${encodeURIComponent(kit.logo.file)}` : null);

/**
 * GET /api/reports/brand → { kit, kitSet, logoUrl, fonts }
 *   The user's report-branding kit (Settings → Report branding) and the fonts it may use.
 *
 * POST /api/reports/brand { kit } → { kit, kitSet, logoUrl }  (JSON, same site)
 *   Saves the whole kit. Its logo must be one POST /api/reports/brand/logo stored.
 */
export async function GET() {
  const kit = await getReportBrandKit();
  return NextResponse.json({ kit, kitSet: kitIsSet(kit), logoUrl: logoUrl(kit), fonts: REPORT_FONTS }, { headers: NO_STORE });
}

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
  try {
    const kit = await saveReportBrandKit(body?.kit);
    return NextResponse.json({ kit, kitSet: kitIsSet(kit), logoUrl: logoUrl(kit) }, { headers: NO_STORE });
  } catch (err) {
    if (err instanceof ReportBrandError) return NextResponse.json({ error: err.code, message: err.message }, { status: err.status });
    console.error("[report-brand] save failed:", (err as Error)?.message ?? err);
    return NextResponse.json({ error: "save_failed", message: "Report branding could not be saved. Try again." }, { status: 500 });
  }
}
