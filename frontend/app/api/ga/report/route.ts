/**
 * GET /api/ga/report?property=&range=&force=1&view= — the standalone Google Analytics view.
 *
 * The GA builder returns its own `{ ok: false, reason, message }` for every
 * configuration failure, so this route answers 200 in those cases. A Search Console property
 * that's refused (lib/gsc/requestSite) is said in the same shape, with the refusal's own status.
 * `force=1` refreshes the property's data, so it has to name the property.
 *
 * `view` (ai | social | referral) names the traffic report the user opened. The payload is
 * the same for all three; the view only decides which report is remembered in the property's
 * Brain. Without it, or with no property named, nothing is recorded.
 */

import { NextResponse, type NextRequest } from "next/server";
import { recordGaReport, type GaView } from "@/lib/brain/activity";
import { buildGaReport } from "@/lib/ga/report";
import { namesProperty } from "@/lib/gsc/resolve";
import { refuse, siteToChange, siteToRead } from "@/lib/gsc/requestSite";
import { isRangeKey } from "@/lib/gsc/ranges";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;

  const force = params.get("force") === "1";
  const { property: siteUrl, refusal } = await (force ? siteToChange : siteToRead)(params.get("property"));
  if (refusal) return refuse(refusal, { ok: false, reason: refusal.error === "sites_unavailable" ? "error" : "no_property" });

  const rangeParam = params.get("range");
  const range = isRangeKey(rangeParam) ? rangeParam : "28d";

  const report = await buildGaReport(siteUrl, range, { force });
  const view = params.get("view");
  if (report.ok && namesProperty(params.get("property")) && (view === "ai" || view === "social" || view === "referral")) {
    recordGaReport(siteUrl, report, view as GaView);
  }
  return NextResponse.json(report);
}
