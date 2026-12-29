"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ExternalLink,
  LayoutGrid,
  LoaderCircle,
  RefreshCw,
  ScanSearch,
  Sparkles,
  SquareKanban,
  Table2,
  TriangleAlert,
  X,
} from "lucide-react";
import type { Column } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { CountUp } from "@/components/charts/Charts";
import { ExportButtons } from "@/components/data/ExportButtons";
import { LlmPromptButton } from "@/components/ui/LlmPromptButton";
import { buildIndexationPrompt } from "@/lib/llm-prompt/searchConsole";
import { RowActions } from "@/components/actions/RowActions";
import type { RowActionItem } from "@/components/actions/actionItems";
import { useProperty } from "@/components/providers/PropertyProvider";
import { Frame } from "@/components/v2/Frame";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { Site, SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import { formatNumber } from "@/lib/gsc/core";
import type { IndexStatus, IndexationPage, IndexationReport, SitemapSummary } from "@/lib/gsc/types";
import { askRoute, postJson, type Problem } from "@/lib/gsc/ask";
import { timeAgo } from "@/lib/hooks/useReports";
import { useSiteData } from "@/lib/hooks/useSiteData";
import { noteSiteError } from "@/lib/siteData";
import { useReducedMotion } from "@/lib/ui/useReducedMotion";
import {
  ReasonsMap,
  ReasonsSmall,
  STATUS_LABELS,
  STATUS_MEANING,
  STATUS_ORDER,
  STATUS_TONE,
  StatusBar,
  StatusBoard,
  reasonKey,
  reasonsOf,
  type Reason,
} from "./charts/Indexation";
import {
  Facts,
  Figure,
  Figures,
  InspectorActions,
  InspectorHead,
  InspectorSection,
  Loading,
  PageBlock,
  Panel,
  num,
  pathOf,
  useTopOnChange,
  useUrlChoice,
  useWide,
} from "./kit";
import { PickTable } from "./PickTable";
import { BingIndexPanel } from "./engines/BingIndexPanel";

/**
 * /reports/indexation — what Google has indexed, and AI recommendations for the
 * pages it hasn't.
 *
 * Indexing status comes from the URL Inspection API, which is quota-limited per
 * property per day; pages start as "unknown" and are inspected in batches, which is
 * why "Inspect pages" is a separate action from "Rebuild" (the latter only re-reads
 * sitemaps + Search Analytics and costs no quota).
 *
 * Every view keeps the table of pages. Picking a reason filters the table to its pages, and picking
 * a page marks its reason.
 */

const VIEWS: PageView[] = [
  { value: "report", label: "Report", icon: Table2 },
  { value: "map", label: "Reasons", icon: LayoutGrid },
  { value: "board", label: "Board", icon: SquareKanban },
];

/** "BLOCKED_BY_META_TAG" from Google reads "Blocked by meta tag". Anything else is shown as it came. */
const words = (value: string | undefined): string | undefined =>
  value && /^[A-Z][A-Z_]+$/.test(value) ? value.charAt(0) + value.slice(1).toLowerCase().replace(/_/g, " ") : value;

/** A date without its time, or the text as it came when it isn't one. */
function day(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

/** An inspected page for Add to notes · Copy · Ask AI, including the AI's "why" once it has one. */
function pageItem(page: IndexationPage): RowActionItem {
  return {
    source: "Indexation",
    title: pathOf(page.url),
    fields: [
      ["Status", STATUS_LABELS[page.status]],
      ["GSC coverage", page.coverageState],
      ["Impressions", formatNumber(num(page.impressions))],
      ["In sitemap", page.inSitemap],
      ["Last crawled", page.lastCrawlTime],
      ["Why not indexed", page.ai?.whyNotIndexed],
    ],
    url: page.url,
  };
}

function sitemapItem(sitemap: SitemapSummary): RowActionItem {
  return {
    source: "Sitemaps",
    title: pathOf(sitemap.path),
    fields: [
      ["URLs submitted", formatNumber(sitemap.submitted)],
      ["Errors", sitemap.errors],
      ["Warnings", sitemap.warnings],
      ["Last downloaded", sitemap.lastDownloaded],
      ["Pending", sitemap.isPending ? true : null],
    ],
    url: sitemap.path,
  };
}

function reasonItem(reason: Reason): RowActionItem {
  return {
    source: "Indexation",
    title: reason.label,
    fields: [
      ["Status", STATUS_LABELS[reason.status]],
      ["Pages", reason.pages.length],
    ],
    text: reason.pages.slice(0, 20).map((page) => pathOf(page.url)).join("; "),
  };
}

/** Report + the two quota-spending actions (batch inspect, single-page recommend). */
const FAILED = "Something went wrong with the last action.";

/** What one page's diagnosis costs (POST /api/gsc/indexation/recommend with `quote`), and the approval for it. */
interface RecommendQuote {
  ai: { ready: boolean; label: string; plan: boolean };
  /** "1 AI call (OpenAI · gpt-4o, billed to your key) · about 5,000 tokens…", or why it's free. */
  price: string;
  /** Its diagnosis is running already: asking for it joins that one, and nothing more is spent. */
  running: boolean;
  /** Sent back on yes. Only with an AI model, and good for this page, site and model, once. */
  card?: string;
}
type Recommended = { page: IndexationPage; joined: boolean } | { problem: Problem };

function useIndexation() {
  const { selected, loading: propertyLoading, connected } = useProperty();
  const siteUrl = selected?.siteUrl;
  // Each site's own: an answer that comes after another site is selected is never shown under its name.
  const { data: report, keep: keepReport, isCurrent } = useSiteData<IndexationReport>(siteUrl);
  const { data: problem, keep: keepProblem } = useSiteData<Problem>(siteUrl);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [inspecting, setInspecting] = useState(false);

  /** Something that failed, for the site it was about. A site the account doesn't have has nothing to show. */
  const failed = useCallback(
    (site: string, why: Problem) => {
      noteSiteError(why.code, site);
      if (!why.again) keepReport(site, null);
      keepProblem(site, why);
    },
    [keepReport, keepProblem],
  );

  const load = useCallback(
    async (force: boolean) => {
      if (!siteUrl) return;
      if (force) setRefreshing(true);
      else setLoading(true);
      keepProblem(siteUrl, null);
      const { data, problem: why } = await askRoute<IndexationReport & { error?: string }>(
        `/api/gsc/indexation?property=${encodeURIComponent(siteUrl)}${force ? "&force=1" : ""}`,
        FAILED,
        { cache: "no-store", valid: (json) => !json.error },
      );
      if (why) failed(siteUrl, why);
      else keepReport(siteUrl, data);
      if (isCurrent(siteUrl)) {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [siteUrl, failed, keepReport, keepProblem, isCurrent],
  );

  useEffect(() => {
    if (!siteUrl) {
      if (!propertyLoading) setLoading(false);
      return;
    }
    void load(false);
  }, [siteUrl, propertyLoading, load]);

  const inspect = useCallback(
    async (options: { max?: number; urls?: string[] } = {}) => {
      if (!siteUrl) return;
      setInspecting(true);
      keepProblem(siteUrl, null);
      const { data, problem: why } = await askRoute<{ report: IndexationReport }>("/api/gsc/indexation/inspect", FAILED, {
        ...postJson({ property: siteUrl, ...options }),
        valid: (json) => !!json.report,
      });
      if (why) failed(siteUrl, why);
      else keepReport(siteUrl, data.report);
      setInspecting(false);
    },
    [siteUrl, failed, keepReport, keepProblem],
  );

  /** What diagnosing `url` costs. Free: the route crawls and asks nothing for this. */
  const quoteRecommend = useCallback(
    async (url: string): Promise<{ quote: RecommendQuote } | { problem: Problem } | null> => {
      if (!siteUrl) return null;
      const { data, problem: why } = await askRoute<{ quote: RecommendQuote }>("/api/gsc/indexation/recommend", "Couldn't check the price. Try again.", {
        ...postJson({ property: siteUrl, url, quote: true }),
        valid: (json) => !!json.quote,
      });
      if (why && !why.again) failed(siteUrl, why);
      if (!isCurrent(siteUrl)) return null;
      return why ? { problem: why } : { quote: data.quote };
    },
    [siteUrl, failed, isCurrent],
  );

  /** The diagnosis itself, with the approval the user gave for its price (`card`). */
  const recommend = useCallback(
    async (url: string, card?: string): Promise<Recommended | null> => {
      if (!siteUrl) return null;
      const { data, problem: why } = await askRoute<{ report: IndexationReport; page: IndexationPage; joined?: boolean }>("/api/gsc/indexation/recommend", FAILED, {
        ...postJson({ property: siteUrl, url, ...(card ? { card } : {}) }),
        valid: (json) => !!json.report && !!json.page,
      });
      if (why) {
        if (!why.again) failed(siteUrl, why);
        return isCurrent(siteUrl) ? { problem: why } : null;
      }
      keepReport(siteUrl, data.report);
      return isCurrent(siteUrl) ? { page: data.page, joined: !!data.joined } : null;
    },
    [siteUrl, failed, keepReport, isCurrent],
  );

  return {
    report,
    // With neither yet, this site's is about to load. It hasn't failed.
    loading: loading || (!!siteUrl && !report && !problem),
    refreshing,
    inspecting,
    problem,
    error: problem ? (problem.code ?? "fetch_failed") : null,
    refresh: () => void load(true),
    inspect,
    quoteRecommend,
    recommend,
    property: selected,
    connected,
  };
}

const EXPORT_COLUMNS: Column<IndexationPage>[] = [
  { key: "url", label: "URL", value: (row) => String(row.url ?? "") },
  { key: "status", label: "Status", value: (row) => STATUS_LABELS[row.status] },
  {
    key: "coverageState",
    label: "GSC coverage",
    value: (row) => String(row.coverageState ?? ""),
  },
  {
    key: "impressions",
    label: "Impressions",
    align: "right",
    value: (row) => num(row.impressions),
  },
  { key: "inSitemap", label: "In sitemap", value: (row) => (row.inSitemap ? "yes" : "no") },
  {
    key: "lastCrawlTime",
    label: "Last crawled",
    value: (row) => String(row.lastCrawlTime ?? ""),
  },
];

type Pick = { kind: "page"; url: string } | { kind: "reason"; key: string } | { kind: "sitemap"; path: string };

export function IndexationView() {
  const {
    report,
    loading,
    refreshing,
    inspecting,
    error,
    problem,
    refresh,
    inspect,
    quoteRecommend,
    recommend,
    property,
    connected,
  } = useIndexation();

  const wide = useWide();
  const reducedMotion = useReducedMotion();
  const [view, setView] = useUrlChoice("view", VIEWS.map((v) => v.value), "report");
  useTopOnChange(view);
  const [filter, setFilter] = useUrlChoice<IndexStatus | "all">("status", ["all", ...STATUS_ORDER], "all");
  const [only, setOnly] = useState<string | null>(null);
  const [picked, setPicked] = useState<Pick | null>(null);
  const [turnTo, setTurnTo] = useState(0);
  const [whyPage, setWhyPage] = useState<IndexationPage | null>(null);
  const tableBox = useRef<HTMLDivElement>(null);

  const pages = useMemo(() => report?.pages ?? [], [report]);
  const reasons = useMemo(() => reasonsOf(pages.filter((page) => page.status !== "indexed")), [pages]);
  // A reason that has gone (its pages were inspected again, or another status was picked) stops filtering.
  const reason = only ? reasons.find((r) => r.key === only && r.status === filter) : undefined;
  const rows = useMemo(
    () => (reason ? reason.pages : filter === "all" ? pages : pages.filter((page) => page.status === filter)),
    [pages, filter, reason],
  );

  const quotaLeft = report ? Math.max(0, report.quota.limit - report.quota.usedToday) : 0;

  const showStatus = (status: IndexStatus | "all") => {
    setFilter(status);
    setOnly(null);
  };
  const toTable = () => requestAnimationFrame(() => tableBox.current?.scrollIntoView({ block: "start", behavior: reducedMotion ? "auto" : "smooth" }));
  const pickReason = (next: Reason) => {
    setPicked({ kind: "reason", key: next.key });
    setFilter(next.status);
    setOnly(next.key);
  };
  const pickPage = (url: string) => {
    const page = pages.find((p) => p.url === url);
    // The table must be able to show the page that's picked.
    if (page && (reason ? reasonKey(page) !== reason.key : filter !== "all" && page.status !== filter)) showStatus("all");
    setPicked({ kind: "page", url });
    setTurnTo((n) => n + 1);
  };

  const columns = useMemo<Column<IndexationPage>[]>(
    () => [
      {
        key: "url",
        label: "Page (URL)",
        render: (row) => pathOf(row.url),
        value: (row) => String(row.url ?? ""),
        sortValue: (row) => String(row.url ?? ""),
      },
      {
        key: "status",
        label: "Status",
        render: (row) => <StatusMark tone={STATUS_TONE[row.status]}>{STATUS_LABELS[row.status]}</StatusMark>,
        value: (row) => STATUS_LABELS[row.status],
        sortValue: (row) => STATUS_LABELS[row.status],
      },
      {
        key: "impressions",
        label: "Impr.",
        align: "right",
        render: (row) => formatNumber(num(row.impressions)),
        value: (row) => num(row.impressions),
        sortValue: (row) => num(row.impressions),
      },
      {
        key: "inSitemap",
        label: "Sitemap",
        render: (row) => (row.inSitemap ? "Yes" : "No"),
        value: (row) => (row.inSitemap ? "yes" : "no"),
        sortValue: (row) => +!!row.inSitemap,
      },
      {
        key: "actions",
        label: "Next step",
        noSort: true,
        render: (row) => (
          <span className="flex items-center gap-1.5">
            {row.status === "unknown" && (
              <button type="button" onClick={() => void inspect({ urls: [row.url] })} disabled={inspecting} aria-label={`Inspect ${pathOf(row.url)}`} className="rn-btn rn-btn-sm">
                Inspect
              </button>
            )}
            {row.status !== "indexed" && (
              <button type="button" onClick={() => setWhyPage(row)} aria-label={`Why isn't ${pathOf(row.url)} indexed?`} className="rn-btn rn-btn-sm">
                <Sparkles /> Why?
              </button>
            )}
          </span>
        ),
        value: () => "",
      },
    ],
    [inspect, inspecting],
  );

  const frame = {
    title: "Indexation",
    subtitle: "Which pages Google has indexed — and why the rest aren’t",
    meta: report ? (
      <span className="flex flex-wrap items-center justify-end gap-x-1.5 text-ink2">
        <Site site={report.siteUrl} size={14}>
          {report.displayName}
        </Site>
        <span>· Synced {timeAgo(report.generatedAt)}</span>
      </span>
    ) : undefined,
  };
  const rebuild = (
    <button type="button" onClick={refresh} disabled={refreshing} aria-busy={refreshing || undefined} title="Re-reads your sitemaps and Search Console. Uses no quota." className="rn-btn">
      <RefreshCw className={refreshing ? "animate-spin motion-reduce:animate-none" : ""} /> Rebuild
    </button>
  );

  if (!property && !loading) {
    return (
      <Frame {...frame}>
        <EmptyState />
      </Frame>
    );
  }
  if (loading && !report) {
    return (
      <Frame {...frame}>
        <Loading label="Loading indexation" heights={[66, 260, 200]} />
      </Frame>
    );
  }
  if (!report) {
    return (
      <Frame {...frame} actions={rebuild}>
        <EmptyState
          title="Couldn't load indexation"
          message={
            error === "not_connected"
              ? "Connect Google Search Console on the Properties page first."
              : "We couldn't build the indexation report. Try Rebuild, or reconnect on the Properties page."
          }
        />
      </Frame>
    );
  }

  const totals = report.totals;

  /* ── what's selected ── */

  const pickedPage = picked?.kind === "page" ? pages.find((page) => page.url === picked.url) : undefined;
  const pickedMap = picked?.kind === "sitemap" ? report.sitemaps.find((map) => map.path === picked.path) : undefined;
  // Beside the page there's room for the biggest reason from the start. In a small window the
  // details open under the page, so they wait for a pick.
  const pickedReason =
    pickedPage || pickedMap ? undefined : ((picked?.kind === "reason" ? reasons.find((r) => r.key === picked.key) : undefined) ?? (wide ? reasons[0] : undefined));
  const marked = pickedPage ? reasonKey(pickedPage) : (pickedReason?.key ?? null);
  const onClose = wide ? undefined : () => setPicked(null);

  let details: ReactNode = null;
  if (pickedPage) {
    details = (
      <>
        <InspectorHead kind={<StatusMark tone={STATUS_TONE[pickedPage.status]}>{STATUS_LABELS[pickedPage.status]}</StatusMark>} onClose={onClose}>
          {pathOf(pickedPage.url)}
        </InspectorHead>
        <InspectorSection title="From Google">
          {pickedPage.status === "unknown" ? (
            <p className="text-ink2">Not inspected yet.</p>
          ) : (
            pickedPage.status === "indexed" &&
            !pickedPage.coverageState && <p className="text-ink2">This page gets impressions in Google, so it is indexed. No inspection was needed.</p>
          )}
          <Facts
            rows={[
              ["GSC coverage", pickedPage.coverageState],
              ["Impressions", formatNumber(num(pickedPage.impressions))],
              ["In sitemap", pickedPage.inSitemap ? "Yes" : "No"],
              ["Last crawled", day(pickedPage.lastCrawlTime)],
              ["Why not indexed", pickedPage.ai ? <SiteText untrusted>{pickedPage.ai.whyNotIndexed}</SiteText> : null],
            ]}
          />
          {pickedPage.status === "unknown" && (
            <button type="button" disabled={inspecting} onClick={() => void inspect({ urls: [pickedPage.url] })} className="rn-btn w-full">
              {inspecting ? <LoaderCircle className="animate-spin motion-reduce:animate-none" /> : <ScanSearch />}
              {inspecting ? "Inspecting…" : "Inspect"}
            </button>
          )}
          {pickedPage.status !== "indexed" && (
            <button type="button" onClick={() => setWhyPage(pickedPage)} className="rn-btn w-full">
              <Sparkles /> Why?
            </button>
          )}
        </InspectorSection>
        <InspectorSection title="Page">
          <PageBlock url={pickedPage.url} />
        </InspectorSection>
        <InspectorActions item={() => pageItem(pickedPage)} />
      </>
    );
  } else if (pickedMap) {
    details = (
      <>
        <InspectorHead kind="Sitemap" onClose={onClose}>
          {pathOf(pickedMap.path)}
        </InspectorHead>
        <InspectorSection title="From Search Console">
          <Facts
            rows={[
              ["URLs submitted", formatNumber(pickedMap.submitted)],
              ["Errors", formatNumber(pickedMap.errors)],
              ["Warnings", formatNumber(pickedMap.warnings)],
              ["Last downloaded", day(pickedMap.lastDownloaded)],
              ["Pending", pickedMap.isPending ? "Yes" : "No"],
            ]}
          />
        </InspectorSection>
        <InspectorSection title="Sitemap">
          <PageBlock url={pickedMap.path} label="Open sitemap" />
        </InspectorSection>
        <InspectorActions item={() => sitemapItem(pickedMap)} />
      </>
    );
  } else if (pickedReason) {
    details = (
      <>
        <InspectorHead kind={<StatusMark tone={STATUS_TONE[pickedReason.status]}>{STATUS_LABELS[pickedReason.status]}</StatusMark>} onClose={onClose}>
          {pickedReason.label}
        </InspectorHead>
        <InspectorSection title={`${formatNumber(pickedReason.pages.length)} ${pickedReason.pages.length === 1 ? "page" : "pages"}`}>
          <p className="text-ink2">{STATUS_MEANING[pickedReason.status]}</p>
        </InspectorSection>
        <InspectorSection title="Pages">
          <ul className="flex flex-col gap-1.5">
            {pickedReason.pages.slice(0, 5).map((page) => (
              <li key={page.url}>
                <button
                  type="button"
                  onClick={() => pickPage(page.url)}
                  className="w-full cursor-pointer rounded-md bg-raise px-2.5 py-2 text-left [overflow-wrap:anywhere] hover:bg-line focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc"
                >
                  {pathOf(page.url)}
                </button>
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={() => {
              pickReason(pickedReason);
              toTable();
            }}
            className="rn-btn w-full"
          >
            Show all {formatNumber(pickedReason.pages.length)} in the table
          </button>
        </InspectorSection>
        <InspectorActions item={() => reasonItem(pickedReason)} />
      </>
    );
  }

  return (
    <>
      <Frame
        {...frame}
        actions={
          <>
            {rebuild}
            <button
              type="button"
              onClick={() => void inspect({ max: 12 })}
              disabled={inspecting || quotaLeft === 0}
              aria-busy={inspecting || undefined}
              title={
                quotaLeft === 0
                  ? "Daily inspection quota reached"
                  : "Inspect the next batch of uninspected pages (URL Inspection API)"
              }
              className="rn-btn rn-btn-pri"
            >
              {inspecting ? <LoaderCircle className="animate-spin motion-reduce:animate-none" /> : <ScanSearch />}
              {inspecting ? "Inspecting…" : "Inspect pages"}
            </button>
          </>
        }
        inspector={details}
        inspectorLabel="Selection"
      >
        {error && (
          <div role="alert" className="flex items-center gap-2 rounded-lg border border-line2 bg-raise px-3 py-2.5 text-xs text-ink">
            <TriangleAlert aria-hidden className="size-4 shrink-0 text-mid" />
            {error === "not_connected" ? "Reconnect Google to inspect pages." : problem?.text}
          </div>
        )}

        {view === "report" && (
          <>
            <Figures label="Totals">
              <Figure label="Pages found">
                <CountUp value={totals.universe} format={formatNumber} />
              </Figure>
              <Figure label="Indexed">
                <CountUp value={totals.indexed} format={formatNumber} />
              </Figure>
              <Figure label="Not indexed">
                <CountUp value={totals.notIndexed} format={formatNumber} />
              </Figure>
              <Figure label="Coverage">
                {/* To one decimal place, as the total is worked out: 77.2%, not 77%. */}
                <CountUp value={totals.coveragePct} format={(n) => String(Math.round(10 * n) / 10)} />%
              </Figure>
            </Figures>

            <div className="flex flex-wrap items-start gap-3">
              <div className="min-w-0 flex-[2_1_440px]">
                <Panel
                  title="Index status breakdown"
                  subtitle={`${formatNumber(totals.inspected)} of ${formatNumber(totals.universe)} pages inspected · ${formatNumber(report.quota.usedToday)}/${formatNumber(report.quota.limit)} daily quota used`}
                >
                  <div className="flex flex-col gap-1.5 px-4 py-2.5">
                    <StatusBar pages={pages} />
                    <ReasonsSmall reasons={reasons} picked={marked} onPick={pickReason} />
                  </div>
                </Panel>
              </div>
              <div className="min-w-0 flex-[1_1_280px]">
                <Panel
                  title="Sitemaps"
                  subtitle={`${formatNumber(totals.submitted)} URLs submitted across ${report.sitemaps.length} sitemap${report.sitemaps.length === 1 ? "" : "s"}`}
                >
                  {report.sitemaps.length === 0 ? (
                    <p className="px-5 py-8 text-center text-xs text-ink2">No sitemaps registered in Search Console.</p>
                  ) : (
                    <ul className="max-h-[300px] overflow-y-auto">
                      {report.sitemaps.map((sitemap) => {
                        const on = pickedMap?.path === sitemap.path;
                        return (
                          <li key={sitemap.path} className={`group flex items-center gap-2 border-t border-line py-1.5 pl-4 pr-2 text-xs first:border-t-0 ${on ? "bg-tint" : "hover:bg-sunk"}`}>
                            <div className="min-w-0 flex-1">
                              <span className="flex min-w-0 items-center gap-1.5">
                                <button
                                  type="button"
                                  aria-pressed={on}
                                  title={sitemap.path}
                                  onClick={() => setPicked({ kind: "sitemap", path: sitemap.path })}
                                  className="min-h-6 min-w-0 cursor-pointer rounded text-left text-ink [overflow-wrap:anywhere] hover:text-acc-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc"
                                >
                                  {pathOf(sitemap.path)}
                                </button>
                                <a
                                  href={sitemap.path}
                                  target="_blank"
                                  rel="noreferrer"
                                  aria-label={`Open ${sitemap.path}`}
                                  title={sitemap.path}
                                  className="shrink-0 rounded p-1 text-ink2 hover:text-acc-ink focus-visible:outline-2 focus-visible:outline-acc"
                                >
                                  <ExternalLink aria-hidden className="size-3" />
                                </a>
                              </span>
                              <span className="flex flex-wrap items-center gap-x-3 text-[11px] text-ink2">
                                <span className="tabular-nums">{formatNumber(sitemap.submitted)} URLs</span>
                                {sitemap.errors > 0 && <StatusMark tone="bad">{sitemap.errors} err</StatusMark>}
                              </span>
                            </div>
                            <RowActions className="shrink-0" item={() => sitemapItem(sitemap)} />
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </Panel>
              </div>
            </div>

            <BingIndexPanel google={totals} />
          </>
        )}

        {view === "map" && <ReasonsMap pages={pages} reasons={reasons} picked={marked} onPick={pickReason} />}

        {view === "board" && (
          <StatusBoard
            pages={pages}
            picked={pickedPage?.url ?? null}
            filter={filter}
            onPick={pickPage}
            onFilter={(status) => {
              showStatus(status);
              toTable();
            }}
          />
        )}

        <div ref={tableBox} className="flex flex-col gap-3">
          <div role="group" aria-label="Status" className="flex flex-wrap items-center gap-1.5">
            <button type="button" aria-pressed={filter === "all"} onClick={() => showStatus("all")} className="rn-chip">
              All <span className="tabular-nums">{formatNumber(pages.length)}</span>
            </button>
            {STATUS_ORDER.map((status) => {
              const n = pages.filter((page) => page.status === status).length;
              return n ? (
                <button key={status} type="button" aria-pressed={filter === status} onClick={() => showStatus(status)} className="rn-chip">
                  <StatusMark tone={STATUS_TONE[status]}>{STATUS_LABELS[status]}</StatusMark>
                  <span className="tabular-nums">{formatNumber(n)}</span>
                </button>
              ) : null;
            })}
          </div>

          <Panel
            title="Pages"
            count={rows.length}
            actions={
              <>
                <ExportButtons name={`indexation-${report.displayName}`} columns={EXPORT_COLUMNS} rows={report.pages} />
                <LlmPromptButton
                  siteUrl={report.siteUrl}
                  disabled={!report.pages.some((p) => p.status !== "indexed" && p.status !== "unknown")}
                  disabledReason="Nothing to fix: no inspected page is unindexed"
                  hint="Every page Google hasn't indexed, with its verdict and how to fix it, as a Markdown prompt — for ChatGPT, Claude, a coding agent or your developer"
                  build={() => buildIndexationPrompt(report, { demo: !connected })}
                />
              </>
            }
          >
            {reason && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-1.5 text-xs text-ink">
                <span>Only: {reason.label}</span>
                <button type="button" onClick={() => setOnly(null)} className="rn-btn rn-btn-quiet rn-btn-sm">
                  <X /> Show every reason
                </button>
              </div>
            )}
            <PickTable
              columns={columns}
              rows={rows}
              rowKey={(row) => row.url}
              picked={pickedPage?.url ?? null}
              onPick={(row) => setPicked({ kind: "page", url: row.url })}
              turnTo={turnTo}
              link={(row) => row.url}
              emptyMessage="No pages in this bucket."
              actions={pageItem}
            />
          </Panel>
        </div>

        {!connected && (
          <p className="text-center text-xs text-ink2">Read-only demo view — connect Google for live inspection.</p>
        )}
      </Frame>

      <PageTools
        views={VIEWS}
        view={view}
        onView={setView}
        ask={() => (pickedPage ? `Why might Google not index ${pathOf(pickedPage.url)}, and what should I check first?` : "Which of my unindexed pages should I fix first, and how?")}
      />

      {whyPage && (
        <WhyModal
          page={whyPage}
          property={property?.siteUrl}
          onClose={() => setWhyPage(null)}
          quoteRecommend={quoteRecommend}
          recommend={recommend}
        />
      )}
    </>
  );
}

const PRIORITY: Record<"high" | "medium" | "low", { label: string; tone: StatusTone }> = {
  high: { label: "High priority", tone: "bad" },
  medium: { label: "Medium priority", tone: "mid" },
  low: { label: "Low priority", tone: "off" },
};

function WhyModal({
  page,
  property,
  onClose,
  quoteRecommend,
  recommend,
}: {
  page: IndexationPage;
  property?: string;
  onClose: () => void;
  quoteRecommend: (url: string) => Promise<{ quote: RecommendQuote } | { problem: Problem } | null>;
  recommend: (url: string, card?: string) => Promise<Recommended | null>;
}) {
  const [current, setCurrent] = useState(page);
  const [generating, setGenerating] = useState(false);
  /** The price question, open: with no saved diagnosis, or after Regenerate. */
  const [asking, setAsking] = useState(!page.ai);
  const [quote, setQuote] = useState<RecommendQuote | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });

  // Focus moves in and stays in, Escape closes, and focus goes back to what opened it.
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeButton.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close.current();
        return;
      }
      if (e.key !== "Tab" || !panel.current) return;
      const all = [...panel.current.querySelectorAll<HTMLElement>("a[href],button:not([disabled])")].filter((el) => el.offsetParent !== null);
      const first = all[0];
      const last = all[all.length - 1];
      const at = document.activeElement;
      if (!first) return;
      if (!panel.current.contains(at) || (e.shiftKey && at === first)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (!e.shiftKey && at === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (before && document.contains(before)) before.focus();
    };
  }, []);

  // Opening the modal never spends: with no saved diagnosis it only asks what one would cost, and the
  // user decides. The diagnosis is one call to their AI model.
  const ask = useCallback(() => {
    setAsking(true);
    setQuote(null);
    if (!property) return;
    void quoteRecommend(current.url).then((got) => {
      if (!got) return;
      if ("problem" in got) setNote(got.problem.text);
      else setQuote(got.quote);
    });
  }, [property, quoteRecommend, current.url]);

  useEffect(() => {
    if (!page.ai) ask();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page.url]);

  const go = () => {
    if (!property || !quote) return;
    setGenerating(true);
    setNote(null);
    void recommend(current.url, quote.card).then((got) => {
      setGenerating(false);
      if (!got) return;
      if ("problem" in got) {
        // The model changed, or the approval was used or ran out: the price is asked again.
        if (got.problem.code === "approval_required") {
          setNote("The price had to be checked again. Nothing was spent.");
          ask();
        } else setNote(got.problem.text);
        return;
      }
      setCurrent(got.page);
      setAsking(false);
      setQuote(null);
      if (got.joined) setNote("This page was already being diagnosed, so this waited for that one. Nothing more was spent.");
    });
  };

  const ai = current.ai;

  const facts: [string, string | undefined][] = (
    [
      ["GSC coverage", current.coverageState],
      ["Verdict", words(current.verdict)],
      ["Robots.txt", words(current.robotsTxtState)],
      ["Indexing", words(current.indexingState)],
      ["Google canonical", current.googleCanonical],
      ["Declared canonical", current.userCanonical],
      ["Last crawled", day(current.lastCrawlTime)],
    ] as [string, string | undefined][]
  ).filter(([, value]) => value);

  const priority = ai ? PRIORITY[ai.priority] ?? PRIORITY.medium : null;

  return (
    <div className="rn-scrim z-[60] flex items-center justify-center p-4" onClick={onClose}>
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
        className="rn-dialog flex max-h-[85vh] w-full max-w-[660px] flex-col gap-3 overflow-y-auto px-4 py-3.5 text-xs"
      >
        <div className="flex items-center justify-between gap-2">
          <StatusMark tone={STATUS_TONE[current.status]}>{STATUS_LABELS[current.status]}</StatusMark>
          <button ref={closeButton} type="button" onClick={onClose} aria-label="Close" title="Close" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm -mr-1.5">
            <X />
          </button>
        </div>
        <h2 id={titleId} className="text-[13px] font-bold leading-5">
          <a
            href={current.url}
            target="_blank"
            rel="noreferrer"
            className="flex items-start gap-1.5 rounded hover:text-acc-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc"
          >
            <SiteIcon site={current.url} className="mt-0.5" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{current.url}</span>
            <ExternalLink aria-hidden className="mt-1 size-3 shrink-0" />
          </a>
        </h2>

        {facts.length > 0 ? (
          <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {facts.map(([label, value]) => (
              <div key={label} className="flex min-w-0 flex-col gap-0.5 rounded-[5px] bg-raise px-2 py-1.5">
                <dt className="text-[11px] text-ink2">{label}</dt>
                <dd className="flex min-w-0 items-start gap-1.5">
                  {/canonical/i.test(label) && <SiteIcon site={value} size={14} className="mt-px" />}
                  <span className="min-w-0 [overflow-wrap:anywhere]">{value}</span>
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="rounded-md bg-raise px-2.5 py-2">
            Not inspected yet — recommendations below are based on a live crawl of the page.
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-xs font-bold">AI recommendations</h3>
          {ai && ai.model !== "heuristic" && <span className="rn-tag">{ai.model}</span>}
          {ai && !generating && !asking && ai.generatedAt && <span className="text-[11px] text-ink2">Saved {day(ai.generatedAt)}</span>}
          {ai && !generating && !asking && (
            <RowActions
              alwaysVisible
              className="ml-auto"
              item={() => ({
                ...pageItem(current),
                fields: [
                  ["Status", STATUS_LABELS[current.status]],
                  ...facts,
                  ["Priority", ai.priority],
                ],
                text: [
                  `Why: ${ai.whyNotIndexed}`,
                  ...ai.recommendations.map((r, i) => `${i + 1}. ${r}`),
                ].join(" "),
              })}
            />
          )}
        </div>

        {/* An AI wrote these from the page's own text: `untrusted`, so no site it names is ever contacted. */}
        {note && <p role="status" className="rounded-md bg-raise px-2.5 py-2 leading-[18px]">{note}</p>}
        {asking && !generating ? (
          <div className="flex flex-col gap-2 rounded-lg border border-line px-3 py-2.5 leading-[18px]">
            <p>
              Crawls the page (no URL Inspection quota) and asks your AI model why it isn’t indexed and how to fix it. Saved on this
              report.
            </p>
            {quote ? (
              <p className="font-semibold">{quote.running ? "Already being diagnosed: waiting for it costs nothing more." : quote.price}</p>
            ) : (
              !note && (
                <p role="status" className="flex items-center gap-2 text-ink2">
                  <LoaderCircle aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" /> Checking the price…
                </p>
              )
            )}
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={quote ? go : ask} disabled={!property || (!quote && !note)} className="rn-btn rn-btn-pri rn-btn-sm">
                {!quote ? "Check the price again" : current.ai ? "Get new recommendations" : "Get recommendations"}
              </button>
              {current.ai && (
                <button
                  type="button"
                  onClick={() => {
                    setAsking(false);
                    setQuote(null);
                    setNote(null);
                  }}
                  className="rn-btn rn-btn-sm"
                >
                  Cancel
                </button>
              )}
            </div>
          </div>
        ) : generating ? (
          <p role="status" className="flex items-center gap-2 py-4 text-ink2">
            <LoaderCircle aria-hidden className="size-4 animate-spin motion-reduce:animate-none" /> Crawling the page and generating
            recommendations…
          </p>
        ) : ai && priority ? (
          <>
            <div className="flex flex-col gap-1.5 rounded-md bg-raise px-2.5 py-2 leading-[18px]">
              <p>
                <b className="font-medium">Why:</b> <SiteText untrusted>{ai.whyNotIndexed}</SiteText>
              </p>
              <StatusMark tone={priority.tone}>{priority.label}</StatusMark>
            </div>

            {ai.note && (
              <p className="flex items-start gap-2 rounded-lg border border-line2 px-2.5 py-2 leading-[18px]">
                <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-mid" />
                <span>
                  <SiteText untrusted>{ai.note}</SiteText>
                </span>
              </p>
            )}

            <ul className="flex list-disc flex-col gap-1.5 pl-4 leading-[18px] marker:text-acc-ink">
              {ai.recommendations.map((item, i) => (
                <li key={i}>
                  <SiteText untrusted>{item}</SiteText>
                </li>
              ))}
            </ul>

            {current.crawl && (
              <p className="text-[11px] text-ink2 [overflow-wrap:anywhere]">
                Crawled: HTTP {current.crawl.statusCode} ·{" "}
                {formatNumber(current.crawl.wordCount)} words
                {current.crawl.hasNoindex ? " · noindex present" : ""}
                {current.crawl.title ? ` · “${current.crawl.title.slice(0, 60)}”` : ""}
              </p>
            )}

            <div>
              <button type="button" onClick={ask} disabled={!property} className="rn-btn rn-btn-sm">
                <RefreshCw /> Regenerate
              </button>
            </div>
          </>
        ) : (
          <p className="py-2 text-ink2">Couldn’t generate recommendations. Try again.</p>
        )}
      </div>
    </div>
  );
}
