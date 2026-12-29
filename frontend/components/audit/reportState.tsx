"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { RowActionItem } from "@/components/actions/actionItems";
import { useUrlChoice } from "@/components/reports/kit";
import type { AuditAnalysis, AuditHint, AuditPage, AuditReport, PageBucket, RuleGroup, Severity } from "@/lib/audit/types";

/**
 * What one open report shares between its sections, its other views and its details panel: what's
 * open, what's picked, the filters, and the AI analysis.
 *
 * On a report's own page the open view and section are in its address (?view=board&section=issues),
 * so its tab comes back to them. A report that couldn't be saved has no address of its own, so it
 * keeps its section to itself and has no other views (`inline`).
 */

/** The thirteen sections of a report. */
export const SECTION_KEYS = [
  "overview",
  "issues",
  "pages",
  "links",
  "js",
  "coverage",
  "images",
  "anchors",
  "sitemap",
  "customjs",
  "geo",
  "ai",
  "analysis",
] as const;
export type AuditTabKey = (typeof SECTION_KEYS)[number];

export const REPORT_VIEWS = ["report", "board", "map"] as const;
export type ReportViewKey = (typeof REPORT_VIEWS)[number];

/** What the details panel shows. An issue and a crawled page have panels of their own; anything else shows its row's facts. */
export type AuditPick =
  | { kind: "issue"; id: string }
  | { kind: "page"; url: string }
  | { kind: "row"; key: string; item: RowActionItem };

export const pickKey = (p: AuditPick | null): string => (!p ? "" : p.kind === "issue" ? `issue:${p.id}` : p.kind === "page" ? `page:${p.url}` : `row:${p.key}`);

export type SeverityFilter = "all" | Severity;
export type GroupFilter = "all" | RuleGroup;
export type BucketFilter = "all" | PageBucket;

interface ReportState {
  report: AuditReport;
  inline: boolean;
  view: ReportViewKey;
  setView: (view: ReportViewKey) => void;
  section: AuditTabKey;
  /** Opens a section of the report, from any view. */
  openSection: (section: AuditTabKey) => void;

  picked: AuditPick | null;
  /** pickKey(picked), to compare a row with. */
  pickedKey: string;
  pick: (next: AuditPick) => void;
  clearPick: () => void;

  /** The page-level issue whose pages are highlighted. It stays while its pages are looked at one by one. */
  lit: AuditHint | null;
  isLit: (page: AuditPage) => boolean;
  clearLit: () => void;

  /**
   * Rule id → page-level issue, so a page can explain itself from its own complete `issueIds`.
   * Rebuilding this from `hint.sample` used to silently drop every page past a rule's 60th failure.
   */
  hintById: Map<string, AuditHint>;
  hintsOf: (page: AuditPage) => AuditHint[];
  pageByUrl: Map<string, AuditPage>;

  /** The Issues section's filters, shared with the issue board. */
  severity: SeverityFilter;
  setSeverity: (next: SeverityFilter) => void;
  group: GroupFilter;
  setGroup: (next: GroupFilter) => void;
  shownHints: AuditHint[];

  /** The Crawled Pages section's filters, shared with the site map. */
  bucket: BucketFilter;
  setBucket: (next: BucketFilter) => void;
  query: string;
  setQuery: (next: string) => void;
  matchesPage: (page: AuditPage) => boolean;

  analysis: AuditAnalysis | null;
  analyzing: boolean;
  analysisFailed: boolean;
  analyze: () => void;
}

const ReportContext = createContext<ReportState | null>(null);

export function useReport(): ReportState {
  const state = useContext(ReportContext);
  if (!state) throw new Error("useReport needs an <AuditReportProvider> around it");
  return state;
}

/**
 * The AI analysis for one report. A model call takes tens of seconds and the user can leave for
 * another run meanwhile (the property picker, Back, a Re-run), so an answer is only accepted for the
 * report it was asked about: `reportToken` is bumped whenever the report changes, and a late answer
 * for an earlier one is dropped instead of landing on this one.
 *
 * `initial` is what the saved run already holds; it is put back whenever a different report arrives.
 */
function useReportAnalysis(report: AuditReport, initial: AuditAnalysis | null, onAnalysis?: (a: AuditAnalysis) => void) {
  const [analysis, setAnalysis] = useState<AuditAnalysis | null>(initial);
  const [analyzing, setAnalyzing] = useState(false);
  const [failed, setFailed] = useState(false);
  const reportToken = useRef(0);
  const latest = useRef(onAnalysis);
  useEffect(() => {
    latest.current = onAnalysis;
  });

  // A different report (another run, a refetch after the property changed): its own analysis,
  // and nothing still in flight for the old one may land.
  useEffect(() => {
    reportToken.current++;
    setAnalysis(initial);
    setAnalyzing(false);
    setFailed(false);
  }, [report, initial]);

  useEffect(
    () => () => {
      reportToken.current++;
    },
    [],
  );

  const analyze = useCallback(async () => {
    const token = reportToken.current;
    setAnalyzing(true);
    setFailed(false);
    setAnalysis(null);
    try {
      // JSON, same-site: the analyze route turns away anything else (refuseCrossSite).
      const res = await fetch("/api/audit/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ report }),
      });
      const json = await res.json().catch(() => null);
      if (token !== reportToken.current) return;
      if (res.ok && json && !json.error) {
        setAnalysis(json as AuditAnalysis);
        latest.current?.(json as AuditAnalysis);
      } else {
        setFailed(true);
      }
    } catch {
      if (token === reportToken.current) setFailed(true);
    } finally {
      if (token === reportToken.current) setAnalyzing(false);
    }
  }, [report]);

  return { analysis, analyzing, failed, analyze };
}

export function AuditReportProvider({
  report,
  initialAnalysis = null,
  onAnalysis,
  inline = false,
  children,
}: {
  report: AuditReport;
  /** The analysis the saved run already holds. */
  initialAnalysis?: AuditAnalysis | null;
  /** A new analysis was written (and attached to the run server-side). */
  onAnalysis?: (analysis: AuditAnalysis) => void;
  /** For a report inside another page: its section isn't kept in the address, and it has no other views. */
  inline?: boolean;
  children: ReactNode;
}) {
  const [urlView, setView] = useUrlChoice("view", REPORT_VIEWS, "report");
  const [urlSection, setUrlSection] = useUrlChoice<AuditTabKey>("section", SECTION_KEYS, "overview");
  const [ownSection, setOwnSection] = useState<AuditTabKey>("overview");
  const view = inline ? "report" : urlView;
  const section = inline ? ownSection : urlSection;
  const openSection = useCallback(
    (next: AuditTabKey) => {
      if (inline) {
        setOwnSection(next);
        return;
      }
      setUrlSection(next);
      setView("report");
    },
    [inline, setUrlSection, setView],
  );

  const [picked, setPicked] = useState<AuditPick | null>(null);
  const [litId, setLitId] = useState<string | null>(null);
  const pick = useCallback((next: AuditPick) => {
    setPicked(next);
    if (next.kind === "issue") setLitId(next.id);
  }, []);
  const clearPick = useCallback(() => setPicked(null), []);
  const clearLit = useCallback(() => setLitId(null), []);

  const hintById = useMemo(() => new Map(report.hints.filter((h) => !h.siteLevel).map((h) => [h.id, h])), [report.hints]);
  const hintsOf = useCallback(
    (page: AuditPage) => (page.issueIds ?? []).map((id) => hintById.get(id)).filter((h): h is AuditHint => Boolean(h)),
    [hintById],
  );
  const pageByUrl = useMemo(() => new Map(report.pages.map((p) => [p.url, p])), [report.pages]);
  const lit = (litId && hintById.get(litId)) || null;
  const isLit = useCallback((page: AuditPage) => !!lit && (page.issueIds ?? []).includes(lit.id), [lit]);

  const [severity, setSeverity] = useState<SeverityFilter>("all");
  const [group, setGroup] = useState<GroupFilter>("all");
  const shownHints = useMemo(
    () => report.hints.filter((h) => (severity === "all" || h.severity === severity) && (group === "all" || h.group === group)),
    [report.hints, severity, group],
  );

  const [bucket, setBucket] = useState<BucketFilter>("all");
  const [query, setQuery] = useState("");
  const matchesPage = useCallback(
    (page: AuditPage) => {
      const q = query.trim().toLowerCase();
      return (bucket === "all" || page.bucket === bucket) && (!q || page.url.toLowerCase().includes(q) || page.title.toLowerCase().includes(q));
    },
    [bucket, query],
  );

  const { analysis, analyzing, failed, analyze } = useReportAnalysis(report, initialAnalysis, onAnalysis);

  return (
    <ReportContext.Provider
      value={{
        report,
        inline,
        view,
        setView,
        section,
        openSection,
        picked,
        pickedKey: pickKey(picked),
        pick,
        clearPick,
        lit,
        isLit,
        clearLit,
        hintById,
        hintsOf,
        pageByUrl,
        severity,
        setSeverity,
        group,
        setGroup,
        shownHints,
        bucket,
        setBucket,
        query,
        setQuery,
        matchesPage,
        analysis,
        analyzing,
        analysisFailed: failed,
        analyze: () => void analyze(),
      }}
    >
      {children}
    </ReportContext.Provider>
  );
}
