import { usedCompetitors } from "@/components/brandperf/model";
import { ReportMissing, SavedReportView } from "@/components/brandperf/SavedReportView";
import { selectedPropertyFromCookie } from "@/lib/brain/active";
import { brainScopeOf } from "@/lib/brain/scope";
import { getHistoryEntry } from "@/lib/history/store";
import type { BrandPerfReport } from "@/lib/geo/types";

/**
 * Permalink for a saved Brand Performance report (the "Permalink" link, the History
 * dropdown and the saved reports all point here).
 *
 * Server-rendered and force-dynamic: the record lives in the local PGlite/history
 * store, so it must be read per request rather than baked into the build. It only reads
 * that record, so opening a report never runs one. It only shows while its own property is selected
 * (SavedReportView). The cookie can be wrong or missing, so it only decides what shows until the page
 * knows which one is.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function SavedBrandPerformancePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const entry = await getHistoryEntry(id);
  // Other tools keep their saved runs in the same place, and some call theirs "report" too.
  const report = entry?.tool === "brandperf" ? (entry.data as { report?: BrandPerfReport } | undefined)?.report : undefined;

  if (!entry || !report) return <ReportMissing />;

  const scope = brainScopeOf(entry.scope ?? "");
  const cookie = await selectedPropertyFromCookie();

  // Written here once, so the server's page and the browser's can't differ.
  const at = new Date(entry.createdAt);
  return (
    <SavedReportView
      key={entry.id}
      scope={scope}
      sameProperty={!scope || (cookie !== null && brainScopeOf(cookie) === scope)}
      report={report}
      used={usedCompetitors(entry.meta)}
      saved={`Saved report · ${at.toLocaleString()} · ${report.locationName}`}
      tab={`${report.brand}, ${at.toLocaleDateString("en-US", { month: "short", day: "numeric" })}`}
    />
  );
}
