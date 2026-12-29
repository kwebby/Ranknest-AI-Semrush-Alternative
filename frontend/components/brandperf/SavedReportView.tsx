"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowLeft, ChartScatter, FileText, SquareKanban } from "lucide-react";
import { Blank } from "@/components/airesponses/parts";
import { useProperty } from "@/components/providers/PropertyProvider";
import { useTopOnChange, useUrlChoice, useWide } from "@/components/reports/kit";
import { Frame } from "@/components/v2/Frame";
import { PageTools, usePageTitle, type PageView } from "@/components/v2/PageTools";
import { SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { brainScopeOf } from "@/lib/brain/scope";
import { downloadCsv } from "@/lib/export";
import type { BrandPerfReport } from "@/lib/geo/types";
import { BrandDetails } from "./BrandDetails";
import { UsedCompetitors } from "./Competitors";
import { Priorities } from "./Priorities";
import { CompetitorTable, PositionCard, Report } from "./Report";
import { competitorRows, exportName, opensHere, plottable, type BrandPick } from "./model";

/**
 * A saved report on its own page. The server reads it (app/(app)/geo/brand-performance/[id]), so
 * opening it, or going back to its tab, makes no request of its own and can never spend.
 *
 * The toolbar has two more views of the same report: Position (the chart and its table) and Priorities
 * (the opportunities by urgency).
 */

const LAYOUTS = ["report", "position", "priorities"] as const;
type Layout = (typeof LAYOUTS)[number];
const VIEWS: PageView<Layout>[] = [
  { value: "report", label: "Report", icon: FileText },
  { value: "position", label: "Position", icon: ChartScatter },
  { value: "priorities", label: "Priorities", icon: SquareKanban },
];

const BACK = "/geo/brand-performance";

/**
 * A saved report, only while its own property is selected, so nobody takes one client's report for
 * another's. Nothing is lost: selecting its property shows it. `scope` is its Brain ("" when it isn't
 * filed under a property, so it always opens). Until the selected property is known, it's only shown if
 * the server saw that same one (`sameProperty`), so another's never flashes up.
 */
export function SavedReportView({ scope, sameProperty, tab, ...view }: { scope: string; sameProperty: boolean; /** The name of its tab. */ tab: string } & Parameters<typeof OpenReport>[0]) {
  const { selected, loading } = useProperty();
  usePageTitle(tab);
  if (loading ? sameProperty : opensHere(scope, brainScopeOf(selected?.siteUrl ?? ""))) return <OpenReport {...view} />;
  return (
    <Frame title="Brand Performance" subtitle="Saved report">
      {loading ? (
        <p role="status" className="px-4 py-8 text-center text-xs text-ink2">
          Checking the selected property…
        </p>
      ) : (
        <Blank
          action={
            <Link href={BACK} className="rn-btn">
              <ArrowLeft aria-hidden /> Back to Brand Performance
            </Link>
          }
        >
          This report was saved for <SiteText untrusted>{scope}</SiteText>, which isn’t the selected property. Select it in the sidebar to open this report.
        </Blank>
      )}
    </Frame>
  );
}

function OpenReport({ report, used, saved }: { report: BrandPerfReport; /** The competitors it was asked for. Null: not known. */ used: string[] | null; /** "Saved report · 24/11/2026, 09:20:11 · United States", in the server's words. */ saved: string }) {
  const [layout, setLayout] = useUrlChoice("view", LAYOUTS, "report");
  useTopOnChange(layout);
  const wide = useWide();
  const [picked, setPicked] = useState<BrandPick | null>(null);

  const usual: BrandPick =
    layout === "priorities" && report.opportunities.length
      ? { kind: "opportunity", index: 0 }
      : layout === "position" && plottable(report).length
        ? { kind: "brand", brand: (report.competitors.find((c) => c.brand === report.brand) ?? report.competitors.find((c) => c.isYou) ?? plottable(report)[0]).brand }
        : { kind: "summary" };
  const current = picked ?? (wide ? usual : null);
  const showView = (next: Layout) => {
    setLayout(next);
    setPicked(null);
  };

  return (
    <>
      <PageTools
        views={VIEWS}
        view={layout}
        onView={showView}
        onExport={() => {
          const { headers, rows } = competitorRows(report);
          downloadCsv(exportName(report), headers, rows);
        }}
        exportLabel="Export the competitor comparison as CSV"
        ask={() => askAbout(report)}
      />
      <Frame
        title={
          <span className="inline-flex items-center gap-2">
            <SiteIcon site={report.domain} size={18} untrusted /> {report.brand} — Brand Performance
          </span>
        }
        subtitle={
          <>
            {saved} · <UsedCompetitors used={used} />
          </>
        }
        actions={
          <Link href={BACK} className="rn-btn">
            <ArrowLeft aria-hidden /> New report
          </Link>
        }
        inspector={current ? <BrandDetails report={report} pick={current} onClose={wide ? undefined : () => setPicked(null)} /> : null}
        inspectorLabel="Report details"
        flush={layout === "priorities"}
      >
        {layout === "report" && <Report report={report} picked={current} onPick={setPicked} />}
        {layout === "position" && (
          <>
            <PositionCard report={report} picked={current} onPick={setPicked} className="h-[max(280px,calc(var(--page-h)-420px))]" />
            <CompetitorTable report={report} picked={current} onPick={setPicked} />
          </>
        )}
        {layout === "priorities" && <Priorities report={report} picked={current} onPick={setPicked} />}
      </Frame>
    </>
  );
}

/** What Ask AI starts with. It's never sent for the user. */
export const askAbout = (report: BrandPerfReport): string =>
  `How does AI describe ${report.brand} (${report.domain})? Its Share of Voice is ${report.sov}% and its sentiment is ${report.sentiment.score}. What should I do first to improve both?`;

/** A report that was deleted, or never existed. */
export function ReportMissing() {
  usePageTitle("Report not found");
  return (
    <Frame title="Brand Performance" subtitle="Saved report">
      <Blank
        action={
          <Link href={BACK} className="rn-btn">
            <ArrowLeft aria-hidden /> Back to Brand Performance
          </Link>
        }
      >
        This report doesn’t exist or was cleared.
      </Blank>
    </Frame>
  );
}
