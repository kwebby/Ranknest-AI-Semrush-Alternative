import { NextResponse, type NextRequest } from "next/server";
import { activeScope } from "@/lib/brain/active";
import { hasDataForSeoCredentials } from "@/lib/dataforseo/client";
import { normalizeDomain } from "@/lib/audit/domain";
import { indexedPages, suggestSections } from "@/lib/audit/mentions/pages";
import type { AuditReport } from "@/lib/audit/types";
import { findHistoryEntry } from "@/lib/history/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/audit/ai-plan?target=example.com[&siteUrl=…] → what the AI Visibility settings need before a
 * run, without sending the saved report to the page:
 *   - `dataforseo`: whether DataForSEO is set up (the scopes are unavailable without it);
 *   - `sections`: the site's biggest top-level folders in its last saved audit, with their page counts,
 *     for the Sections scope to suggest;
 *   - `indexed`: how many indexed pages that audit knew of, and from which list (Search Console pages
 *     with impressions, or the crawl's indexable 200 pages).
 * Free: it reads this app's own history and settings, never DataForSEO. Always answers 200.
 */
export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams;
  const domain = normalizeDomain(String(p.get("target") ?? ""));
  const dataforseo = await hasDataForSeoCredentials().catch(() => false);
  if (!domain) return NextResponse.json({ dataforseo, sections: [], indexed: null, savedAt: null });
  try {
    const scope = await activeScope(p.get("siteUrl"));
    const saved = (await findHistoryEntry("audit", domain, null, scope)) as { createdAt: string; data: { report?: AuditReport } | null } | null;
    const report = saved?.data?.report;
    if (!report?.pages?.length) return NextResponse.json({ dataforseo, sections: [], indexed: null, savedAt: null }, { headers: { "Cache-Control": "no-store" } });
    const live = report.pages.filter((page) => page.statusCode >= 200 && page.statusCode < 300).map((page) => page.url);
    const gsc = report.gscCoverage?.connected ? report.gscCoverage.rows.filter((r) => r.inGsc).map((r) => ({ url: r.url, impressions: r.impressions })) : null;
    const list = indexedPages(report.pages, gsc, domain, Number.MAX_SAFE_INTEGER);
    return NextResponse.json(
      { dataforseo, sections: suggestSections(live, domain), indexed: { count: list.size, source: list.source }, savedAt: saved?.createdAt ?? null },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return NextResponse.json({ dataforseo, sections: [], indexed: null, savedAt: null });
  }
}
