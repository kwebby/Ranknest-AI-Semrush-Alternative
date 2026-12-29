import { type NextRequest, NextResponse } from "next/server";
import { activeScope, selectedPropertyFromCookie } from "@/lib/brain/active";
import { brainScopeOf } from "@/lib/brain/scope";
import { namesProperty } from "@/lib/gsc/resolve";
import { refuse, siteOrNone } from "@/lib/gsc/requestSite";
import { AllLookupsFailed, aiVisibility } from "@/lib/geo/aivis";
import { brandFromDomain, normalizeDomain } from "@/lib/geo/aivis-demo";
import { recordReport } from "@/lib/geo/mentions/local";
import { defaultReport, listReports, reportBundle, reportKey, saveReport } from "@/lib/geo/mentions/reports";
import { bundleHasContent } from "@/lib/geo/mentions/types";
import { historyDb } from "@/lib/history/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RunBody = {
  property?: unknown;
  domain?: unknown;
  brand?: unknown;
  locationName?: unknown;
  languageCode?: unknown;
};

/**
 * GET /api/geo/ai-visibility?domain=…  → { found, id?, savedAt?, bundle?, reports } — free, only reads.
 *
 * Opens the newest saved report of the DOMAIN, whatever brand or market it was saved under, and lists
 * them all for the page's "Report from" picker. `id` opens one of them; `exact=1` with brand / location
 * / language asks for that lookup only (Analyze: "a saved report of the same lookup opens free");
 * `list=1` answers the list alone.
 *
 * A database that could not be read answers `{ found: false, unavailable: true }`: the page then says
 * so, and never shows a sample in place of a report that may well exist.
 */
export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const domain = normalizeDomain(String(params.get("domain") ?? ""));
  if (!domain) return NextResponse.json({ found: false, reports: [] });
  // Offline, when the sites can't be checked, what's saved for exactly the one named still opens.
  const { refusal } = await siteOrNone(params.get("property"));
  if (refusal?.error === "unknown_property") return refuse(refusal, { found: false, reports: [] });
  try {
    const reports = await listReports(domain, await activeScope(params.get("property")));
    const defaultId = defaultReport(reports)?.id ?? null;
    if (params.get("list")) return NextResponse.json({ found: !!defaultId, reports, defaultId });
    let id: string | undefined = params.get("id") ?? defaultId ?? undefined;
    if (params.get("exact")) {
      const brand = String(params.get("brand") ?? "").trim() || brandFromDomain(domain);
      const key = reportKey(domain, brand, String(params.get("location") ?? "United States"), String(params.get("language") ?? "en"));
      id = reports.find((r) => r.key === key)?.id;
    }
    const opened = id ? await reportBundle(id, domain) : null;
    // Analyze pays when its lookup has no report. One that's listed but can't be opened, or a database that
    // can't be read, is never "none".
    if (params.get("exact") && !opened && (id || !(await historyDb()))) return NextResponse.json({ found: false, unavailable: true, reports: [] });
    if (!opened) return NextResponse.json({ found: false, reports, defaultId });
    return NextResponse.json({ found: true, id, savedAt: opened.at, bundle: opened.bundle, reports, defaultId });
  } catch {
    return NextResponse.json({ found: false, unavailable: true, reports: [] });
  }
}

/**
 * POST /api/geo/ai-visibility { property?, domain, … } → the full bundle. Saving to history is
 * best-effort; earlier reports stay. The property (the selected one, when none is named) is checked
 * before anything is paid for, and the report goes in its Brain. With none selected, it's General's.
 */
export async function POST(req: NextRequest) {
  let body: RunBody = {};
  try {
    body = (await req.json()) as RunBody;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const domain = String(body.domain ?? "").trim();
  if (!domain) return NextResponse.json({ error: "empty_target" }, { status: 400 });
  const locationName = body.locationName ? String(body.locationName) : "United States";
  const languageCode = body.languageCode ? String(body.languageCode) : "en";
  const { property, refused } = await siteOrNone(namesProperty(body.property) ? body.property : await selectedPropertyFromCookie());
  if (refused) return refused;

  try {
    const bundle = await aiVisibility({
      domain,
      brand: body.brand ? String(body.brand) : undefined,
      locationName,
      languageCode,
    });
    // Every run is kept: re-running a lookup used to delete the report before it (saveHistory dedupes).
    const scope = brainScopeOf(property);
    // A run that found nothing is said, not filed: the saved reports stay as they were.
    if (!bundle.demo && !bundleHasContent(bundle)) return NextResponse.json({ ...bundle, nothingFound: true });
    await saveReport(bundle, locationName, languageCode, scope);
    void recordReport(scope, bundle);
    return NextResponse.json(bundle);
  } catch (err) {
    const message = (err as Error).message;
    if (err instanceof AllLookupsFailed) return NextResponse.json({ error: err.code, message }, { status: 502 });
    // missing credentials is the user's problem to fix (409); anything else is upstream
    const error = /not_configured/.test(message) ? "not_configured" : "fetch_failed";
    return NextResponse.json({ error, message }, { status: error === "not_configured" ? 409 : 502 });
  }
}
