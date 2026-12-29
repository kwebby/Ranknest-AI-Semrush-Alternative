"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ChartBarStacked, ChartScatter, Info, LayoutGrid, RefreshCw, Table2, TriangleAlert } from "lucide-react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import type { Column } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { CountUp } from "@/components/charts/Charts";
import { ExportButtons } from "@/components/data/ExportButtons";
import { RANGE_KEYS, RangeToggle, rangeLabel } from "@/components/data/RangeToggle";
import { SourceIcon } from "@/components/data/SourceIcon";
import { DetectedBy, EngagementPlot, ShareTreemap, SourceBubbles, SourceFlow, SourceGrid, SourcePanels } from "@/components/data/TrafficCharts";
import { DETECTION_LABEL, pagesFor, sessionsFrom, sourceName, type SourceTrafficKind, type TrafficPick } from "@/components/data/traffic";
import { useProperty } from "@/components/providers/PropertyProvider";
import { useSiteData } from "@/lib/hooks/useSiteData";
import { noteSiteError } from "@/lib/siteData";
import {
  Facts,
  Figure,
  Figures,
  InspectorActions,
  InspectorHead,
  InspectorSection,
  Loading,
  Meter,
  PageBlock,
  Panel,
  num,
  pathOf,
  useShort,
  useTopOnChange,
  useUrlChoice,
  useWide,
} from "@/components/reports/kit";
import { PickTable } from "@/components/reports/PickTable";
import { Frame } from "@/components/v2/Frame";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { Segmented } from "@/components/v2/Segmented";
import { Site } from "@/components/v2/SiteIcon";
import { AI_BRANDS, SOCIAL_BRANDS, detectBrand, type BrandKey } from "@/lib/brand-icons";
import { formatNumber } from "@/lib/gsc/core";
import type { RangeKey } from "@/lib/gsc/types";
import { timeAgo } from "@/lib/hooks/useReports";
import type { GaPageRow, GaReport, GaReportOk, GaSourceRow } from "@/lib/reports/types";
import type { RowActionItem } from "@/components/actions/actionItems";

/**
 * One screen behind three routes: /reports/ai-traffic, /reports/social-traffic
 * and /reports/referrals. They differ only in which slice of the GA4 report they
 * read, in their second chart and extra view, and in the copy, so `kind` selects them all.
 *
 * Each chart sits above its own table: the bubbles with the sources, and the chart of landing pages
 * with the pages. Picking something in any of them selects it in all of them.
 */

export type { SourceTrafficKind };

function metricColumn(key: string, label: string): Column<GaSourceRow> {
  return {
    key,
    label,
    align: "right",
    render: (row) => formatNumber(num((row as unknown as Record<string, unknown>)[key])),
    value: (row) => num((row as unknown as Record<string, unknown>)[key]),
    sortValue: (row) => num((row as unknown as Record<string, unknown>)[key]),
  };
}

const SOURCE_COLUMNS: Column<GaSourceRow>[] = [
  {
    key: "source",
    label: "Source",
    render: (row) => {
      const label = sourceName(row);
      return (
        <span className="flex items-center gap-2" title={String(row.source)}>
          <SourceIcon source={String(row.source)} size={18} showTitle={false} />
          {label}
        </span>
      );
    },
    value: (row) => String(row.source),
    sortValue: (row) => String(row.source),
  },
  metricColumn("sessions", "Sessions"),
  metricColumn("totalUsers", "Users"),
  {
    key: "engagementRate",
    label: "Engagement",
    align: "right",
    render: (row) => (100 * num(row.engagementRate)).toFixed(1) + "%",
    value: (row) => +(100 * num(row.engagementRate)).toFixed(1),
    sortValue: (row) => num(row.engagementRate),
  },
  metricColumn("keyEvents", "Key events"),
];

const DETECTION_COLUMN: Column<GaSourceRow> = {
  key: "detection",
  label: "Detected by",
  render: (row) => {
    // Older cached reports have no detection field. Say so rather than
    // defaulting to a claim we can't support.
    const badge = row.detection ? DETECTION_LABEL[row.detection] : null;
    if (!badge) return <span className="text-ink3">—</span>;
    return (
      <span className="rn-tag" title={badge.hint}>
        {badge.text}
      </span>
    );
  },
  value: (row) => (row.detection ? DETECTION_LABEL[row.detection]?.text ?? "" : ""),
  sortValue: (row) => (row.detection ? DETECTION_LABEL[row.detection]?.text ?? "" : ""),
};

const AI_SOURCE_COLUMNS = [...SOURCE_COLUMNS, DETECTION_COLUMN];
const sourceColumns = (kind: SourceTrafficKind): Column<GaSourceRow>[] => (kind === "ai" ? AI_SOURCE_COLUMNS : SOURCE_COLUMNS);

/**
 * One line above the AI table saying where the classification came from.
 *
 * Four distinct states, and they must not collapse into each other: no data at all (an
 * old cached report), the medium filter refused, Google queried but silent on this
 * window, and Google labelling some of it. The third and fourth look identical unless we
 * print them differently, and the difference is the whole point of the panel.
 */
function AiProvenanceNote({ data }: { data: Extract<GaReport, { ok: true }> }) {
  const info = data.aiClassification;

  let text: string;
  if (!info) {
    text =
      "Sources RanknestAI recognises as AI assistants. Refresh to also pick up GA4's own AI Assistant label.";
  } else if (!info.googleLabelQueried) {
    // Phrased as a failed attempt, not a property-level limitation: the underlying catch
    // swallows a 429 or a dropped socket just as readily as a genuine refusal, and the
    // report is cached for 24h — so "this property can't do it" would be a sticky lie.
    text =
      "GA4's AI Assistant label couldn't be read for this window, so these rows are RanknestAI's referrer detection alone. Refresh to try again.";
  } else if (!info.googleLabelSeen) {
    text =
      "GA4 tagged nothing ai-assistant in this window, so every row here is RanknestAI's own referrer detection. GA4's label only exists from 13 May 2026.";
  } else {
    text = `GA4 tagged ${formatNumber(info.googleSessions)} sessions ai-assistant. Rows below show each source's full session count, so the totals run a little higher.`;
  }

  return (
    <p className="flex items-start gap-1.5 border-b border-line px-4 py-2 text-[11px] leading-4 text-ink2">
      <Info aria-hidden className="mt-0.5 h-3 w-3 shrink-0" />
      <span>
        {text}
        {info?.googlePagesQueried === false && (
          <> The landing pages below were matched by RanknestAI&rsquo;s list only.</>
        )}{" "}
        Google&rsquo;s AI Overviews and AI Mode are <em>not</em> counted here — GA4 files those under
        Organic Search.
      </span>
    </p>
  );
}

/** `total` is the grand total across pages, used for the Share column. */
function pageColumns(total: number): Column<GaPageRow>[] {
  return [
    {
      key: "page",
      label: "Page (URL)",
      render: (row) => pathOf(row.page) || String(row.page ?? ""),
      value: (row) => String(row.page ?? ""),
      sortValue: (row) => String(row.page ?? ""),
    },
    {
      key: "sources",
      label: "From",
      noSort: true,
      render: (row) => {
        const sources = row.sources ?? [];
        return (
          <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-ink2">
            {sources.slice(0, 8).map((entry, i) => {
              const words = `${entry.source} · ${formatNumber(entry.sessions)} sessions`;
              return (
                <span key={i} role="img" aria-label={words} title={words} className="inline-flex items-center gap-1 tabular-nums">
                  <SourceIcon source={entry.source} size={16} showTitle={false} />
                  {formatNumber(entry.sessions)}
                </span>
              );
            })}
            {sources.length > 8 && (
              <span title={sources.slice(8).map((entry) => `${entry.source} · ${formatNumber(entry.sessions)} sessions`).join("\n")}>
                +{sources.length - 8}
              </span>
            )}
          </span>
        );
      },
      value: (row) => (row.sources ?? []).map((entry) => entry.source).join("; "),
    },
    {
      key: "total",
      label: "Sessions",
      align: "right",
      render: (row) => formatNumber(num(row.total)),
      value: (row) => num(row.total),
      sortValue: (row) => num(row.total),
    },
    {
      key: "share",
      label: "Share",
      align: "right",
      render: (row) => (total ? ((num(row.total) / total) * 100).toFixed(1) : "0.0") + "%",
      value: (row) => (total ? +((num(row.total) / total) * 100).toFixed(1) : 0),
      sortValue: (row) => num(row.total),
    },
  ];
}

/** The screen each kind is, as a user names it — the row actions' source. */
const ACTION_SOURCE: Record<SourceTrafficKind, string> = {
  ai: "AI traffic",
  social: "Social traffic",
  referral: "Referral traffic",
};

/** A source row as the table reads it: the brand label as title, its hostname kept beside it. */
function sourceItem(kind: SourceTrafficKind, range: RangeKey, row: GaSourceRow): RowActionItem {
  const label = sourceName(row);
  return {
    source: ACTION_SOURCE[kind],
    title: label,
    fields: [
      ["Source", label === row.source ? null : String(row.source)],
      ["Sessions", formatNumber(num(row.sessions))],
      ["Users", formatNumber(num(row.totalUsers))],
      ["Engagement", (100 * num(row.engagementRate)).toFixed(1) + "%"],
      ["Key events", formatNumber(num(row.keyEvents))],
      ["Detected by", kind === "ai" && row.detection ? DETECTION_LABEL[row.detection]?.text : null],
      ["Range", rangeLabel(range)],
    ],
  };
}

/** A landing page: its path as title, the sources that sent the traffic spelled out. */
function pageItem(kind: SourceTrafficKind, range: RangeKey, row: GaPageRow, total: number): RowActionItem {
  const page = String(row.page ?? "");
  return {
    source: ACTION_SOURCE[kind],
    title: pathOf(page) || page,
    fields: [
      [
        "From",
        (row.sources ?? []).map((entry) => `${entry.source} (${formatNumber(entry.sessions)})`).join(", "),
      ],
      ["Sessions", formatNumber(num(row.total))],
      ["Share", (total ? ((num(row.total) / total) * 100).toFixed(1) : "0.0") + "%"],
      ["Range", rangeLabel(range)],
    ],
    url: page.startsWith("http") ? page : null,
  };
}

/**
 * Loads /api/ga/report for the selected property + range. `view` tells the server which
 * traffic report this is, so the property's Brain remembers the one the user opened.
 */
function useGaReport(range: RangeKey, view: SourceTrafficKind) {
  const { selected, loading: propertyLoading } = useProperty();
  // Each answer is kept with the site it's for, so one site's report never shows under another's.
  const { data, keep, isCurrent } = useSiteData<GaReport>(selected?.siteUrl);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(
    async (force: boolean) => {
      if (!selected) return;
      const site = selected.siteUrl;
      if (force) setRefreshing(true);
      else setLoading(true);
      try {
        const url = `/api/ga/report?property=${encodeURIComponent(site)}&range=${range}&view=${view}${
          force ? "&force=1" : ""
        }`;
        const res = await fetch(url, { cache: "no-store" });
        const json = (await res.json()) as GaReport & { error?: string };
        noteSiteError(json.error, site);
        keep(site, json);
      } catch {
        keep(site, { ok: false, reason: "error", message: "Failed to load GA4 data." });
      } finally {
        if (isCurrent(site)) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [selected, range, view, keep, isCurrent],
  );

  useEffect(() => {
    if (!selected) {
      if (!propertyLoading) setLoading(false);
      return;
    }
    void load(false);
  }, [selected, propertyLoading, load]);

  return { data, loading, refreshing, refresh: () => void load(true) };
}

/** The referral report's own filter. GA4's Referral channel also holds AI assistants and social platforms. */
type From = "all" | "sites" | "ai" | "social";

const REPORT_VIEW: PageView = { value: "report", label: "Report", icon: Table2 };
const KINDS: Record<
  SourceTrafficKind,
  { title: string; tagline: string; label: string; keys: BrandKey[]; views: PageView[]; ask: string }
> = {
  ai: {
    title: "AI Traffic",
    tagline: "Visits from AI assistants (ChatGPT, Perplexity, Gemini…) — by source & landing page",
    label: "AI",
    keys: AI_BRANDS,
    views: [REPORT_VIEW, { value: "who", label: "Detected by", icon: ChartBarStacked }],
    ask: "Which AI assistants send me the best visits, and how can I get more from them?",
  },
  social: {
    title: "Social Traffic",
    tagline: "Visits from social platforms — by source & landing page",
    label: "Social",
    keys: SOCIAL_BRANDS,
    views: [REPORT_VIEW, { value: "engagement", label: "Engagement", icon: ChartScatter }],
    ask: "Which social platforms send people who stay, and where should I post more?",
  },
  referral: {
    title: "Referral Traffic",
    tagline: "Visits from other websites — which domains send traffic & to which pages",
    label: "Referral",
    keys: [],
    views: [REPORT_VIEW, { value: "share", label: "Source share", icon: LayoutGrid }],
    ask: "Which websites send me the best visits, and how can I get more links like theirs?",
  },
};

const NO_SOURCES: GaSourceRow[] = [];
const NO_PAGES: GaPageRow[] = [];
const PAGE_KEY = (row: GaPageRow) => row.page;
const SOURCE_KEY = (row: GaSourceRow) => row.source;

export function SourceTrafficReport({ kind }: { kind: SourceTrafficKind }) {
  const meta = KINDS[kind];
  const { selected, loading: propertyLoading } = useProperty();
  const [range, setRange] = useUrlChoice<RangeKey>("range", RANGE_KEYS, "28d");
  const [view, setView] = useUrlChoice("view", meta.views.map((v) => v.value), "report");
  useTopOnChange(view);
  const [from, setFrom] = useUrlChoice<From>("from", ["all", "sites", "ai", "social"], "all");
  const { data, loading, refreshing, refresh } = useGaReport(range, kind);
  const wide = useWide();
  const short = useShort();
  const [picked, setPicked] = useState<TrafficPick | null>(null);
  const [turnTo, setTurnTo] = useState({ source: 0, page: 0 });

  const ga: GaReportOk | null = data?.ok ? data : null;

  // Which kind of visit each referral source is, by the same lists the other two reports use.
  const groupOf = useMemo(() => {
    const ai = new Set((ga?.ai ?? []).map(SOURCE_KEY));
    const social = new Set((ga?.social ?? []).map(SOURCE_KEY));
    return (source: string): Exclude<From, "all"> => (ai.has(source) ? "ai" : social.has(source) ? "social" : "sites");
  }, [ga]);

  const allSources = useMemo(() => {
    if (!ga) return NO_SOURCES;
    return (kind === "ai" ? ga.ai : kind === "social" ? ga.social : (ga.referrals ?? [])).map((row) => ({ ...row, brand: detectBrand(row.source) }));
  }, [ga, kind]);
  const filtered = kind === "referral" && from !== "all";
  const sources = useMemo(() => (filtered ? allSources.filter((row) => groupOf(row.source) === from) : allSources), [allSources, filtered, from, groupOf]);
  const pages = useMemo(() => {
    const rows = (kind === "ai" ? ga?.aiPages : kind === "social" ? ga?.socialPages : ga?.referralPages) ?? NO_PAGES;
    return filtered ? pagesFor(rows, (source) => groupOf(source) === from) : rows;
  }, [ga, kind, filtered, from, groupOf]);

  const totalSessions = sources.reduce((sum, row) => sum + row.sessions, 0);
  const totalPageSessions = pages.reduce((sum, row) => sum + row.total, 0);
  const pageCols = useMemo(() => pageColumns(totalPageSessions), [totalPageSessions]);
  const topPage = pages[0];
  const shownRange = ga?.range ?? range;

  /* ── what's selected ── */

  const pickedSource = picked?.kind === "source" ? sources.find((row) => row.source === picked.key) : undefined;
  const pickedPage = picked?.kind === "page" ? pages.find((row) => row.page === picked.key) : undefined;
  // Beside the page there's room for the biggest source from the start. In a small window the
  // details open under the page, so they wait for a pick.
  const source = pickedSource ?? (!pickedPage && wide ? sources[0] : undefined);
  const pick: TrafficPick | null = pickedPage ? { kind: "page", key: pickedPage.page } : source ? { kind: "source", key: source.source } : null;
  const onClose = wide ? undefined : () => setPicked(null);

  /** From a chart: the table with that row turns to its page. */
  const pickFromChart = (next: TrafficPick) => {
    setPicked(next);
    setTurnTo((t) => ({ ...t, [next.kind]: t[next.kind] + 1 }));
  };

  const listRow = "flex w-full cursor-pointer flex-col gap-1 rounded-md px-1.5 py-1 text-left hover:bg-raise focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";
  let details: React.ReactNode = null;
  if (pickedPage) {
    const most = Math.max(1, ...pickedPage.sources.map((entry) => entry.sessions));
    details = (
      <>
        <InspectorHead kind="Landing page" onClose={onClose}>
          {pathOf(pickedPage.page) || pickedPage.page}
        </InspectorHead>
        <InspectorSection title={rangeLabel(shownRange)}>
          <Facts
            rows={[
              ["Sessions", formatNumber(pickedPage.total)],
              ["Share", `${(totalPageSessions ? (100 * pickedPage.total) / totalPageSessions : 0).toFixed(1)}%`],
              ["Sources", formatNumber(pickedPage.sources.length)],
            ]}
          />
        </InspectorSection>
        <InspectorSection title="From">
          <div className="-mx-1.5 flex flex-col gap-1">
            {[...pickedPage.sources]
              .sort((a, b) => b.sessions - a.sessions)
              .map((entry) => (
                <button key={entry.source} type="button" className={listRow} onClick={() => pickFromChart({ kind: "source", key: entry.source })}>
                  <span className="flex justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <SourceIcon source={entry.source} size={16} showTitle={false} />
                      <span className="truncate">{sourceName({ source: entry.source, brand: detectBrand(entry.source) })}</span>
                    </span>
                    <span className="tabular-nums text-ink2">{formatNumber(entry.sessions)}</span>
                  </span>
                  <Meter share={entry.sessions / most} />
                </button>
              ))}
          </div>
        </InspectorSection>
        {pickedPage.page.startsWith("http") && (
          <InspectorSection title="Page">
            <PageBlock url={pickedPage.page} />
          </InspectorSection>
        )}
        <InspectorActions item={() => pageItem(kind, shownRange, pickedPage, totalPageSessions)} />
      </>
    );
  } else if (source) {
    const led = pages
      .map((page) => ({ page: page.page, n: sessionsFrom(page, source.source) }))
      .filter((entry) => entry.n > 0)
      .sort((a, b) => b.n - a.n);
    const name = sourceName(source);
    details = (
      <>
        <InspectorHead kind={kind === "referral" ? "Referring source" : "Source"} onClose={onClose}>
          <span className="inline-flex items-center gap-1.5">
            <SourceIcon source={source.source} size={18} showTitle={false} />
            {name}
          </span>
        </InspectorHead>
        <InspectorSection title={rangeLabel(shownRange)}>
          {name !== source.source && (
            <Site site={source.source} className="text-ink2">
              {source.source}
            </Site>
          )}
          <Facts
            rows={[
              ["Sessions", formatNumber(source.sessions)],
              ["Users", formatNumber(num(source.totalUsers))],
              ["Engagement", `${(100 * num(source.engagementRate)).toFixed(1)}%`],
              ["Key events", formatNumber(num(source.keyEvents))],
              ["Detected by", kind === "ai" && source.detection ? DETECTION_LABEL[source.detection]?.text : null],
            ]}
          />
          {kind === "ai" && source.detection && <p className="text-[11px] leading-4 text-ink2">{DETECTION_LABEL[source.detection]?.hint}</p>}
        </InspectorSection>
        {led.length > 0 && (
          <InspectorSection title="Pages it leads to">
            <div className="-mx-1.5 flex flex-col gap-1">
              {led.slice(0, 12).map((entry) => (
                <button key={entry.page} type="button" className={listRow} onClick={() => pickFromChart({ kind: "page", key: entry.page })}>
                  <span className="flex justify-between gap-2">
                    <span className="min-w-0 truncate" title={entry.page}>{pathOf(entry.page)}</span>
                    <span className="tabular-nums text-ink2">{formatNumber(entry.n)}</span>
                  </span>
                  <Meter share={entry.n / led[0].n} />
                </button>
              ))}
            </div>
            {led.length > 12 && <p className="text-[11px] text-ink2">and {formatNumber(led.length - 12)} more</p>}
          </InspectorSection>
        )}
        <InspectorActions item={() => sourceItem(kind, shownRange, source)} />
      </>
    );
  }

  const chartProps = { sources, pages, picked: pick, onPick: pickFromChart };
  const sessionsIn = (group: From) => allSources.reduce((sum, row) => (group === "all" || groupOf(row.source) === group ? sum + row.sessions : sum), 0);
  const kindWord = kind === "ai" ? "AI" : kind;
  const noSessions = `No ${kindWord} sessions for this range.`;
  const noPages = `No ${kindWord} landing-page data for this range.`;

  return (
    <>
      <Frame
        title={meta.title}
        subtitle={meta.tagline}
        meta={
          selected && (
            <span className="flex flex-wrap items-center justify-end gap-x-1.5 text-ink2">
              <Site site={selected.siteUrl} size={14}>
                {selected.displayName}
              </Site>
              {ga && <span>· synced {timeAgo(ga.generatedAt)}</span>}
            </span>
          )
        }
        actions={
          <>
            <RangeToggle range={range} onRange={setRange} />
            {ga && (
              <button type="button" onClick={refresh} disabled={refreshing} aria-busy={refreshing || undefined} className="rn-btn rn-btn-pri">
                <RefreshCw className={refreshing ? "animate-spin motion-reduce:animate-none" : ""} /> Refresh
              </button>
            )}
          </>
        }
        inspector={ga ? details : null}
        inspectorLabel="Selection"
      >
        {!(selected || propertyLoading) ? (
          <EmptyState />
        ) : loading && !data ? (
          <Loading label="Loading the report" heights={[66, 240, 240]} />
        ) : ga ? (
          <>
            <Figures label="Totals">
              <Figure label={`${meta.label} sessions`}>
                <CountUp value={totalSessions} format={formatNumber} />
              </Figure>
              <Figure label="Top source">
                <span className="flex min-w-0 items-center gap-2 text-[16px]">
                  {sources[0] ? (
                    <>
                      <SourceIcon source={sources[0].source} size={20} showTitle={false} />
                      <span className="truncate" title={sources[0].source}>{sourceName(sources[0])}</span>
                    </>
                  ) : (
                    "—"
                  )}
                </span>
              </Figure>
              <Figure label="Top page" hint={topPage ? `${formatNumber(topPage.total)} sessions` : undefined}>
                <span className="block truncate text-[16px]" title={topPage?.page}>
                  {topPage ? pathOf(topPage.page) || topPage.page : "—"}
                </span>
              </Figure>
            </Figures>

            {kind === "referral" && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                <Segmented<From>
                  label="Sources"
                  size="sm"
                  options={(
                    [
                      ["all", "All"],
                      ["sites", "Websites"],
                      ["ai", "AI"],
                      ["social", "Social"],
                    ] as const
                  ).map(([value, label]) => ({ value, label: `${label} (${formatNumber(sessionsIn(value))})` }))}
                  value={from}
                  onChange={setFrom}
                />
                <p className="text-[11px] text-ink2">GA4&apos;s Referral total covers AI, social and website visits together.</p>
              </div>
            )}

            {view === "who" && <DetectedBy sources={sources} picked={pick} onPick={pickFromChart} />}
            {view === "engagement" && (totalSessions > 0 ? <EngagementPlot sources={sources} picked={pick} onPick={pickFromChart} /> : <Panel title="Engagement"><p className="px-5 py-8 text-center text-xs text-ink2">{noSessions}</p></Panel>)}
            {view === "share" && (totalSessions > 0 ? <ShareTreemap sources={sources} picked={pick} onPick={pickFromChart} /> : <Panel title="Source share"><p className="px-5 py-8 text-center text-xs text-ink2">{noSessions}</p></Panel>)}
            {view === "report" && <SourceBubbles sources={sources} picked={pick} onPick={pickFromChart} short={short} empty={noSessions} />}

            <Panel
              title="By source"
              count={sources.length}
              actions={<ExportButtons name={`${kind}-by-source`} columns={sourceColumns(kind)} rows={sources} />}
            >
              {kind === "ai" && <AiProvenanceNote data={ga} />}
              <PickTable
                columns={sourceColumns(kind)}
                rows={sources}
                rowKey={SOURCE_KEY}
                picked={pick?.kind === "source" ? pick.key : null}
                onPick={(row) => setPicked({ kind: "source", key: row.source })}
                turnTo={turnTo.source}
                emptyMessage={`No ${kindWord} sources for this range.`}
                actions={(row) => sourceItem(kind, shownRange, row)}
              />
            </Panel>

            {view === "report" &&
              (kind === "ai" ? (
                <SourceGrid {...chartProps} empty={noPages} />
              ) : kind === "social" ? (
                <SourcePanels {...chartProps} empty={noPages} />
              ) : (
                <SourceFlow {...chartProps} empty={noPages} />
              ))}

            <Panel
              title={`Which URL gets the most ${meta.label} traffic`}
              count={pages.length}
              subtitle={`Landing pages ranked by ${kindWord} sessions`}
              actions={<ExportButtons name={`${kind}-by-page`} columns={pageCols} rows={pages} />}
            >
              <PickTable
                columns={pageCols}
                rows={pages}
                rowKey={PAGE_KEY}
                picked={pick?.kind === "page" ? pick.key : null}
                onPick={(row) => setPicked({ kind: "page", key: row.page })}
                turnTo={turnTo.page}
                link={(row) => (row.page.startsWith("http") ? row.page : null)}
                emptyMessage={noPages}
                actions={(row) => pageItem(kind, shownRange, row, totalPageSessions)}
              />
            </Panel>
          </>
        ) : (
          <ConnectAnalyticsCard
            message={data && !data.ok ? data.message : "Loading…"}
            keys={meta.keys}
            title={meta.title}
          />
        )}
      </Frame>
      <PageTools views={ga ? meta.views : undefined} view={view} onView={setView} ask={meta.ask} />
    </>
  );
}

function ConnectAnalyticsCard({
  message,
  keys,
  title,
}: {
  message: string;
  keys: BrandKey[];
  title: string;
}) {
  return (
    <Panel label="Connect Google Analytics">
      <div className="flex items-start gap-3 px-4 py-4 text-xs text-ink">
        <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-mid" />
        <div className="flex min-w-0 flex-1 flex-col items-start gap-3">
          <div>
            <h2 className="text-[13px] font-bold">Connect Google Analytics for {title}</h2>
            <p className="mt-1 text-ink2">{message}</p>
          </div>
          <Link href="/properties" className="rn-btn">
            Open Properties
          </Link>
          {keys.length > 0 && (
            <div className="flex flex-wrap gap-x-3 gap-y-2">
              {keys.map((key) => (
                <BrandIcon key={key} name={key} size={20} showLabel />
              ))}
            </div>
          )}
        </div>
      </div>
    </Panel>
  );
}
