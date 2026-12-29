"use client";

import { useEffect, useRef, type ReactNode } from "react";
import {
  BadgeCheck,
  Bot,
  Braces,
  CodeXml,
  Files,
  Image as ImageIcon,
  LayoutDashboard,
  Link2,
  Network,
  ShieldCheck,
  Sparkles,
  TriangleAlert,
  Type,
} from "lucide-react";
import { Site } from "@/components/v2/SiteIcon";
import { leftOutLine, leftOutPages, unreadLine, unreadPages } from "@/lib/audit/outcome";
import type { AuditAnalysis, AuditReport as AuditReportData } from "@/lib/audit/types";
import { AnalysisTab } from "./AnalysisTab";
import { AnchorsTab } from "./AnchorsTab";
import { AiVisibilityTab } from "./AiVisibilityTab";
import { AuditDetails } from "./AuditDetails";
import { formatDuration } from "./AuditParts";
import { CoverageTab } from "./CoverageTab";
import { CustomJsTab } from "./CustomJsTab";
import { GeoTab } from "./GeoTab";
import { ImagesTab } from "./ImagesTab";
import { IssueBoard } from "./IssueBoard";
import { IssuesTab } from "./IssuesTab";
import { JsTab } from "./JsTab";
import { LinksTab } from "./LinksTab";
import { OverviewTab } from "./OverviewTab";
import { PagesTab } from "./PagesTab";
import { SiteMap } from "./SiteMap";
import { SitemapTab } from "./SitemapTab";
import { NothingRead, pluralOf } from "./reportParts";
import { AuditReportProvider, useReport, type AuditTabKey } from "./reportState";

/**
 * One audit report, in pieces: its tags, its thirteen-section strip, and whatever is open. The saved
 * report (/seo/audit/<id>) and the sample (/seo/audit/sample) put them in a page of their own
 * (AuditReportPage). A finished run that couldn't be saved is drawn inside Site Audits, by the
 * AuditReport component at the end.
 *
 * Everything they share, including the AI analysis, is in reportState.
 */

const SECTIONS: { key: AuditTabKey; label: string; icon: typeof LayoutDashboard }[] = [
  { key: "overview", label: "Overview", icon: LayoutDashboard },
  { key: "issues", label: "Issues", icon: TriangleAlert },
  { key: "pages", label: "Crawled Pages", icon: Files },
  { key: "links", label: "Internal Links", icon: Network },
  { key: "js", label: "JavaScript", icon: CodeXml },
  { key: "coverage", label: "GSC Coverage", icon: Link2 },
  { key: "images", label: "Images", icon: ImageIcon },
  { key: "anchors", label: "Anchors", icon: Type },
  { key: "sitemap", label: "Sitemap & Security", icon: ShieldCheck },
  { key: "customjs", label: "Custom JS", icon: Braces },
  { key: "geo", label: "GEO Report", icon: Bot },
  { key: "ai", label: "AI Visibility", icon: Sparkles },
  { key: "analysis", label: "AI Analysis", icon: BadgeCheck },
];

const SECTION: Record<AuditTabKey, () => ReactNode> = {
  overview: OverviewTab,
  issues: IssuesTab,
  pages: PagesTab,
  links: LinksTab,
  js: JsTab,
  coverage: CoverageTab,
  images: ImagesTab,
  anchors: AnchorsTab,
  sitemap: SitemapTab,
  customjs: CustomJsTab,
  geo: GeoTab,
  ai: AiVisibilityTab,
  analysis: AnalysisTab,
};

/** "JS-rendered", "HTML only (no JavaScript)", or nothing for a run that never recorded how it crawled. */
export function crawlKindLabel(report: AuditReportData): string | null {
  if (report.crawl.jsRendered) return "JS-rendered";
  return report.crawl.source !== "unknown" && report.crawl.source !== "demo" ? "HTML only (no JavaScript)" : null;
}

/** How the crawl was done, whether the AI analysis is written, and how much was crawled. */
export function ReportTags() {
  const { report, analysis } = useReport();
  const kind = crawlKindLabel(report);
  const unread = report.siteHealth === null ? null : unreadLine(unreadPages(report), report.pagesCrawled);
  const left = report.siteHealth === null ? null : leftOutLine(leftOutPages(report));
  return (
    <>
      {kind && <span className="rn-tag">{kind}</span>}
      {analysis && (
        <span className="rn-tag">
          <Sparkles className="size-3" aria-hidden /> AI analysis
        </span>
      )}
      <span className="text-xs text-ink2">
        {pluralOf(report.pagesCrawled, "page", "pages")}
        {report.crawl.durationMs > 0 ? ` · ${formatDuration(report.crawl.durationMs)}` : ""}
        {unread ? ` · ${unread}` : ""}
        {left ? ` · ${left}` : ""}
      </span>
    </>
  );
}

/** The thirteen sections. They wrap, so all of them can always be seen. */
export function ReportSections() {
  const { section, openSection, view } = useReport();
  if (view !== "report") return null;
  return (
    <div role="group" aria-label="Report sections" className="flex flex-wrap gap-x-1 gap-y-0.5 border-b border-line pb-1">
      {SECTIONS.map(({ key, label, icon: Icon }) => {
        const on = section === key;
        return (
          <button
            key={key}
            type="button"
            aria-pressed={on}
            onClick={() => openSection(key)}
            className={`inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs whitespace-nowrap focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-acc ${
              on ? "bg-tint font-semibold text-acc-ink" : "text-ink2 hover:bg-raise hover:text-ink"
            }`}
          >
            <Icon className="size-3.5 shrink-0" aria-hidden /> {label}
          </button>
        );
      })}
    </div>
  );
}

/** What an audit that read no page can still show: the addresses it tried, what AI answers say of the site, and an analysis already written. */
const NEEDS_NO_PAGE: ReadonlySet<AuditTabKey> = new Set(["pages", "ai"]);

/** What's open: a section of the report, the issue board or the site map. */
export function ReportBody() {
  const { report, analysis, section, view } = useReport();
  const nothing = report.siteHealth === null && !(view === "report" && (NEEDS_NO_PAGE.has(section) || (section === "analysis" && analysis)));

  // Another section or view starts at its top.
  const top = useRef<HTMLSpanElement>(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else top.current?.closest("[data-report-scroll],[data-frame-main]")?.scrollTo({ top: 0 });
  }, [section, view]);

  const Section = SECTION[section];
  return (
    <>
      <span ref={top} hidden />
      {nothing ? <NothingRead report={report} /> : view === "board" ? <IssueBoard /> : view === "map" ? <SiteMap /> : <Section />}
    </>
  );
}

/**
 * A report inside another page, for a finished run that couldn't be saved. Its details panel sits
 * beside it, or under it where there's no room.
 */
export function AuditReport({ report, onAnalysis }: { report: AuditReportData; onAnalysis?: (analysis: AuditAnalysis) => void }) {
  return (
    <AuditReportProvider report={report} onAnalysis={onAnalysis} inline>
      <div data-report-scroll className="flex flex-wrap items-start gap-3">
        <div className="flex min-w-0 flex-[1_1_560px] flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Site site={report.target} className="text-xs font-semibold text-ink" />
            <span className="rn-tag">Fresh crawl · not saved</span>
            <ReportTags />
          </div>
          <ReportSections />
          <ReportBody />
        </div>
        <section aria-label="Details" className="max-h-[600px] min-w-0 flex-[1_1_264px] overflow-y-auto rounded-lg border border-line bg-panel min-[1240px]:max-w-[280px]">
          <AuditDetails />
        </section>
      </div>
    </AuditReportProvider>
  );
}
