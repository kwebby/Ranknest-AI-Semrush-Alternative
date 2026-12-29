import { NextResponse, type NextRequest } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { LibraryError } from "@/lib/library/store";
import { runForRequest } from "@/lib/reports/audit/access";
import { ReportError, generateAuditCsvPack } from "@/lib/reports/audit/generate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * POST /api/audit/runs/<id>/csv[?siteUrl=…]  (JSON, any body or none)
 *   → { item: { id, seq, url, title, kind: "zip" }, files: [{ name, rows }], downloadUrl }
 *
 * The run's CSV pack (lib/reports/audit/csvpack): issues, the issue × URL to-do list, pages and
 * every other section, zipped and filed in the Library under the property selected in the header.
 * A second press with nothing changed hands back the same item (the Library dedupes identical
 * bytes).
 *
 * 404 for no such run, or one this property can't see. The rule is the one every run route uses
 * (lib/reports/audit/access runForRequest → lib/audit/runs auditScopesFor): a run filed under the
 * selected property's Brain, or under the audited domain's own Brain (an audit of a connected
 * property is that property's, wherever it was started from). A run filed under a third
 * property's Brain stays out.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const { id } = await params;
  let siteUrl: string | null = req.nextUrl.searchParams.get("siteUrl");
  try {
    const text = await req.text();
    if (text.length > 16 * 1024) return NextResponse.json({ error: "too_large" }, { status: 413 });
    const body = text ? (JSON.parse(text) as { siteUrl?: unknown }) : null;
    if (typeof body?.siteUrl === "string") siteUrl = body.siteUrl;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const access = await runForRequest(id, siteUrl);
  if (!access) return NextResponse.json({ error: "not_found", message: "That audit is no longer saved." }, { status: 404 });
  try {
    const pack = await generateAuditCsvPack({
      runId: access.run.id,
      run: access.run,
      scope: [access.run.scope],
      libraryScope: access.selectedScope,
      property: access.property,
    });
    return NextResponse.json(
      { item: pack.item, files: pack.files, downloadUrl: pack.downloadUrl },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    if (err instanceof ReportError) return NextResponse.json({ error: err.code, message: err.message }, { status: err.status });
    if (err instanceof LibraryError) return NextResponse.json({ error: err.code, message: err.message }, { status: err.status });
    console.error("[reports] csv pack failed:", (err as Error)?.message ?? err);
    return NextResponse.json({ error: "csv_failed", message: "The CSV pack could not be made. Try again." }, { status: 500 });
  }
}
