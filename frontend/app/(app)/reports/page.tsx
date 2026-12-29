"use client";

import { Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowDown, ArrowRight, ArrowUp, ChartColumn, Images, RefreshCw, Table2 } from "lucide-react";
import type { Column } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { CountUp } from "@/components/charts/Charts";
import { ExportButtons } from "@/components/data/ExportButtons";
import { NotUpdated } from "@/components/data/NotUpdated";
import { EngineToggle, useEngine } from "@/components/data/EngineToggle";
import { EngineMark } from "@/components/data/EngineMark";
import { BingStateNotice, EngineFacts, bingStateOf } from "@/components/reports/engines/parts";
import { ENGINE_SECTIONS, EngineSearchSection, type EngineFound, type EngineSection } from "@/components/reports/engines/EngineSearchData";
import { RANGE_KEYS, RangeToggle, rangeLabel } from "@/components/data/RangeToggle";
import { TrafficSourcesView, trafficItem, useOverview, type TrafficSection } from "@/components/data/TrafficSources";
import { useProperty } from "@/components/providers/PropertyProvider";
import { DailyCompare } from "@/components/reports/charts/DailyCompare";
import { WorldTiles } from "@/components/reports/charts/WorldTiles";
import { countryCode, countryName } from "@/components/reports/countries";
import {
  Facts,
  Figure,
  Figures,
  InspectorActions,
  InspectorHead,
  InspectorSection,
  Loading,
  MARK,
  Meter,
  PageBlock,
  PageLink,
  Panel,
  num,
  useTip,
  useTopOnChange,
  useUrlChoice,
  useWide,
} from "@/components/reports/kit";
import { PickTable } from "@/components/reports/PickTable";
import { ReportSketch, type SketchKind } from "@/components/reports/ReportSketch";
import { Frame } from "@/components/v2/Frame";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { Site, SiteText } from "@/components/v2/SiteIcon";
import { REPORT_TYPES, formatNumber } from "@/lib/gsc/core";
import type {
  AnalyticsKeyword,
  AnalyticsReport,
  DailyPoint,
  DimensionRow,
  RangeKey,
  ReportType,
} from "@/lib/gsc/types";
import { askRoute, postJson, type Problem } from "@/lib/gsc/ask";
import { timeAgo, useReportsIndex } from "@/lib/hooks/useReports";
import { useSiteData } from "@/lib/hooks/useSiteData";
import { useSiteQuery } from "@/lib/hooks/useSiteQuery";
import { noteSiteError } from "@/lib/siteData";
import { REPORT_META } from "@/lib/reports/meta";
import { useReducedMotion } from "@/lib/ui/useReducedMotion";
import { RowActions } from "@/components/actions/RowActions";
import type { RowActionItem } from "@/components/actions/actionItems";
import type { Engine } from "@/lib/search/engine";
import type { EngineReportsOverview } from "@/lib/search/types";

/**
 * /reports — the insight reports plus the full Search Analytics explorer (traffic, countries,
 * keyword buckets, devices, search appearance) and, at the bottom, the GSC + GA4 traffic sources.
 *
 * Every chart sits above its own table. Picking something in either selects it in both, and opens it
 * in the inspector. The Gallery view shows the same nine reports as pictures.
 */

/* ----------------------------------------------------------- the totals --- */

const signedPct = (d: number): string => `${d >= 0 ? "+" : "-"}${Math.abs(d).toFixed(1)}%`;

/**
 * The range's four headline numbers as one row-actions item, like the dashboard's: what a user
 * keeps or asks about is the period, not one tile. `delta.position` is already sign-flipped
 * (up = better), so it is worded as improved/worsened rather than a bare sign.
 */
const totalsItem = (data: AnalyticsReport): RowActionItem => {
  const { totals, delta } = data;
  const pos = `${delta.position >= 0 ? "improved" : "worsened"} ${Math.abs(delta.position).toFixed(1)}%`;
  return {
    source: "Search analytics",
    title: `Search performance: ${data.property?.displayName ?? "my site"}`,
    fields: [
      ["Clicks", `${formatNumber(totals.clicks)} (${signedPct(delta.clicks)})`],
      ["Impressions", `${formatNumber(totals.impressions)} (${signedPct(delta.impressions)})`],
      ["Avg CTR", `${(100 * totals.ctr).toFixed(2)}% (${signedPct(delta.ctr)})`],
      ["Avg Position", `${totals.position.toFixed(1)} (${pos})`],
      ["Range", rangeLabel(data.range)],
      ["Dates", data.window ? `${data.window.startDate} to ${data.window.endDate}` : null],
      ["Changes vs", "the previous period of the same length"],
    ],
  };
};

/* -------------------------------------------------------------- columns --- */

interface MetricLike {
  clicks?: number;
  impressions?: number;
  ctr?: number;
  position?: number;
}

/** Some rows (daily) omit ctr — derive it so the column still sorts sensibly. */
const ctrOf = (row: MetricLike): number =>
  typeof row.ctr === "number" ? row.ctr : num(row.clicks) / Math.max(1, num(row.impressions));

const CLICKS: Column<MetricLike> = {
  key: "clicks",
  label: "Clicks",
  align: "right",
  render: (row) => formatNumber(num(row.clicks)),
  value: (row) => num(row.clicks),
  sortValue: (row) => num(row.clicks),
};

const IMPRESSIONS: Column<MetricLike> = {
  key: "impressions",
  label: "Impressions",
  align: "right",
  render: (row) => formatNumber(num(row.impressions)),
  value: (row) => num(row.impressions),
  sortValue: (row) => num(row.impressions),
};

const CTR: Column<MetricLike> = {
  key: "ctr",
  label: "CTR",
  align: "right",
  render: (row) => (100 * ctrOf(row)).toFixed(2) + "%",
  value: (row) => +(100 * ctrOf(row)).toFixed(2),
  sortValue: (row) => ctrOf(row),
};

const POSITION: Column<MetricLike> = {
  key: "position",
  label: "Position",
  align: "right",
  render: (row) => num(row.position).toFixed(1),
  value: (row) => +num(row.position).toFixed(1),
  sortValue: (row) => num(row.position),
  // Lower is better, so the first click lists the best positions first.
  sortFirst: "asc",
};

const KEYWORD_COLUMNS: Column<AnalyticsKeyword>[] = [
  {
    key: "query",
    label: "Keyword",
    render: (row) => String(row.query),
    value: (row) => String(row.query),
    sortValue: (row) => String(row.query),
  },
  CLICKS,
  IMPRESSIONS,
  CTR,
  POSITION,
  {
    key: "page",
    label: "Page",
    noSort: true,
    render: (row) => <PageLink url={String(row.page ?? "")} />,
    value: (row) => String(row.page ?? ""),
  },
];

const DAILY_COLUMNS: Column<DailyPoint>[] = [
  {
    key: "date",
    label: "Date",
    render: (row) => String(row.date),
    value: (row) => String(row.date),
    sortValue: (row) => String(row.date),
  },
  CLICKS,
  IMPRESSIONS,
  CTR,
];

const COUNTRY_COLUMNS: Column<DimensionRow>[] = [
  {
    key: "key",
    label: "Country",
    render: (row) => (
      <span className="flex items-center gap-2">
        <span aria-hidden className="inline-flex w-6 justify-center text-[11px] text-ink2">{countryCode(String(row.key)) ?? "–"}</span>
        {countryName(String(row.key))}
      </span>
    ),
    value: (row) => countryName(String(row.key)),
    sortValue: (row) => countryName(String(row.key)),
  },
  CLICKS,
  IMPRESSIONS,
  CTR,
  POSITION,
];

const titleCase = (value: string): string =>
  value.charAt(0).toUpperCase() + value.slice(1).toLowerCase();

const DEVICE_COLUMNS: Column<DimensionRow>[] = [
  {
    key: "key",
    label: "Device",
    render: (row) => titleCase(String(row.key)),
    value: (row) => titleCase(String(row.key)),
    sortValue: (row) => String(row.key),
  },
  CLICKS,
  IMPRESSIONS,
  CTR,
  POSITION,
];

const APPEARANCE_COLUMNS: Column<DimensionRow>[] = [
  {
    key: "key",
    label: "Search Appearance",
    render: (row) => String(row.key),
    value: (row) => String(row.key),
    sortValue: (row) => String(row.key),
  },
  CLICKS,
  IMPRESSIONS,
  CTR,
  POSITION,
];

/* --------------------------------------------------------- row actions --- */

/** Clicks · Impressions · CTR (· Position) worded exactly as the tables print them. */
function metricFields(row: MetricLike, withPosition = true): [string, string][] {
  const fields: [string, string][] = [
    ["Clicks", formatNumber(num(row.clicks))],
    ["Impressions", formatNumber(num(row.impressions))],
    ["CTR", (100 * ctrOf(row)).toFixed(2) + "%"],
  ];
  if (withPosition) fields.push(["Position", num(row.position).toFixed(1)]);
  return fields;
}

/**
 * How a Search analytics row reads in a note, the clipboard or an AI question: the section
 * it came from is the source, and the range goes last so the numbers mean something later.
 */
const analyticsItem =
  <T extends MetricLike>(
    source: string,
    range: RangeKey,
    titleOf: (row: T) => string,
    opts: { withPosition?: boolean; url?: (row: T) => string | null } = {},
  ) =>
  (row: T): RowActionItem => ({
    source,
    title: titleOf(row),
    fields: [...metricFields(row, opts.withPosition ?? true), ["Range", rangeLabel(range)]],
    url: opts.url?.(row) ?? null,
  });

const keywordItem = (source: string, range: RangeKey) =>
  analyticsItem<AnalyticsKeyword>(source, range, (row) => String(row.query), {
    url: (row) => (row.page ? String(row.page) : null),
  });

/* ---------------------------------------------------------------- page --- */

const REPORT_HREFS: Record<ReportType, string> = {
  strikers: "/reports/strikers",
  "get-more-clicks": "/reports/get-more-clicks",
  "search-trends": "/reports/search-trends",
  cannibalization: "/reports/cannibalization",
  "rank-higher": "/reports/rank-higher",
};

const REPORT_SKETCH: Record<ReportType, SketchKind> = {
  strikers: "ladder",
  "get-more-clicks": "gaps",
  "search-trends": "slopes",
  cannibalization: "links",
  "rank-higher": "scatter",
};

/** Loads /api/gsc/analytics for the selected property + range. While another range loads, or if it fails, this property's last one stays. */
const useAnalytics = (range: RangeKey) =>
  useSiteQuery<AnalyticsReport>(
    (site) => `/api/gsc/analytics?property=${encodeURIComponent(site)}&range=${range}`,
    "We couldn't fetch Search Console data for this property. Try Refresh, or pick another property at the top left.",
    { sameSite: true },
  );

const EXTRA_REPORTS: { href: string; sketch: SketchKind; title: string; tagline: string }[] = [
  {
    href: "/reports/search-engines",
    sketch: "engines",
    title: REPORT_META["search-engines"].title,
    tagline: REPORT_META["search-engines"].tagline,
  },
  {
    href: "/reports/indexation",
    sketch: "tiles",
    title: "Indexation",
    tagline: "What Google has indexed — and AI fixes for the pages it hasn't",
  },
  {
    href: "/reports/ai-traffic",
    sketch: "grid",
    title: "AI Traffic",
    tagline: "Visits from ChatGPT, Perplexity, Gemini & more — by source & page",
  },
  {
    href: "/reports/social-traffic",
    sketch: "bubbles",
    title: "Social Traffic",
    tagline: "Visits from social platforms — by source & page",
  },
  {
    href: "/reports/referrals",
    sketch: "flow",
    title: "Referrals",
    tagline: "Which other websites & domains send you traffic — by source & page",
  },
];

/** One of the nine reports, as its card and its picture in the gallery show it. */
interface ReportCard {
  key: string;
  href: string;
  sketch: SketchKind;
  title: string;
  tagline: string;
  /** Written from the report's data. The four traffic and indexing reports don't have one. */
  summary: string | null;
  generating: boolean;
}

const VIEWS: PageView[] = [
  { value: "report", label: "Report", icon: Table2 },
  { value: "gallery", label: "Gallery", icon: Images },
];

type SectionId = "traffic" | "countries" | "topTraffic" | "topRanking" | "emerging" | "zeroClick" | "devices" | "appearance";
interface Picked {
  section: string;
  key: string;
}

/** The page's sections, for the row of jump buttons under the title. */
const JUMPS: { id: string; label: string }[] = [
  { id: "insights", label: "Insight Reports" },
  { id: "traffic", label: "Traffic Change" },
  { id: "countries", label: "Countries" },
  { id: "topTraffic", label: "Top Traffic" },
  { id: "topRanking", label: "Top Ranking" },
  { id: "emerging", label: "Emerging" },
  { id: "zeroClick", label: "Zero-Click" },
  { id: "devices", label: "Devices" },
  { id: "appearance", label: "Appearance" },
  { id: "sources", label: "Traffic & Sources" },
];

/** The jump buttons in Bing or Both, where the search sections are the engine ones. */
const ENGINE_JUMPS: { id: string; label: string }[] = [
  { id: "insights", label: "Insight Reports" },
  ...ENGINE_SECTIONS,
  { id: "sources", label: "Traffic & Sources" },
];

/** A report's address, with the engine when it isn't Google (the report opens on the same one). */
const withEngine = (href: string, engine: Engine): string => (engine === "google" ? href : `${href}?engine=${engine}`);

const byClicks = (row: MetricLike): number => num(row.clicks);
const byImpressions = (row: MetricLike): number => num(row.impressions);
const dateKey = (row: DailyPoint): string => row.date;
const dimensionKey = (row: DimensionRow): string => row.key;
const queryKey = (row: AnalyticsKeyword): string => row.query;

/** The engine choice is read from the address (useEngine), which needs a Suspense boundary. */
export default function ReportsPage() {
  return (
    <Suspense>
      <ReportsHub />
    </Suspense>
  );
}

function ReportsHub() {
  const { selected, loading: propertyLoading } = useProperty();
  // Google (Search Console), Bing, or both merged. Traffic & Sources stays Google Analytics either way.
  const [engine, setEngine] = useEngine();
  const searchEngine = engine !== "google";
  const { data: index, loading: indexLoading, problem: indexProblem, retry: retryIndex } = useReportsIndex(engine);
  const indexBing = index && "bing" in index ? (index as EngineReportsOverview).bing : null;
  /** What's picked in the engine sections, for the inspector: they keep their data to themselves. */
  const [engineFound, setEngineFound] = useState<(EngineFound & { site: string; engine: Engine; section: string; key: string }) | null>(null);
  const wide = useWide();
  const reducedMotion = useReducedMotion();
  const [view, setView] = useUrlChoice("view", VIEWS.map((v) => v.value), "report");
  useTopOnChange(view);
  const [range, setRange] = useUrlChoice<RangeKey>("range", RANGE_KEYS, "28d");
  const {
    data: analytics,
    loading,
    refreshing,
    problem,
    refresh,
  } = useAnalytics(range);
  const overview = useOverview(range);
  // After "no access", this property's last data is still in memory. It isn't on screen, so nothing
  // else on the page may show or describe it.
  const onScreen = problem?.code === "no_permission" ? null : analytics;
  // Rows describe the data on screen: while a new range loads (or after it failed) the tables still
  // show the previous period, so a copied or noted row must say that period, not the picker's.
  const shownRange: RangeKey = analytics?.range ?? range;
  const [running, setRunning] = useState(false);
  /** Why "Run all reports" didn't, for the property it was for. */
  const { data: runProblem, keep: keepRunProblem, isCurrent } = useSiteData<Problem>(selected?.siteUrl);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [turn, setTurn] = useState<{ section: string; n: number }>({ section: "", n: 0 });
  const [pickedReport, setPickedReport] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);

  const runAll = async () => {
    if (!selected) return;
    const site = selected.siteUrl;
    setRunning(true);
    keepRunProblem(site, null);
    const { problem: failed } = await askRoute("/api/gsc/sync", "The reports couldn't be run. Nothing was changed. Try again.", postJson({ property: site }));
    noteSiteError(failed?.code, site);
    setRunning(false);
    if (failed) keepRunProblem(site, failed);
    else if (isCurrent(site)) window.location.reload();
  };

  const cards: ReportCard[] = [
    ...REPORT_TYPES.map((type) => {
      const summary = index?.reports?.find((r) => r.type === type)?.summary ?? null;
      return {
        key: type,
        href: withEngine(REPORT_HREFS[type], engine),
        sketch: REPORT_SKETCH[type],
        title: REPORT_META[type].title,
        tagline: REPORT_META[type].tagline,
        summary,
        generating: indexLoading && !summary,
      };
    }),
    ...EXTRA_REPORTS.map((report) => ({ ...report, key: report.href, summary: null, generating: false })),
  ];

  /* ── what's selected ── */

  const pick = (section: string, key: string) => setPicked({ section, key });
  /** From a chart: its table turns to the page that row is on. */
  const pickFromChart = (section: string, key: string) => {
    pick(section, key);
    setTurn((t) => ({ section, n: t.n + 1 }));
  };

  /** Describes a row of a section for its actions, and for the inspector. */
  const items = {
    traffic: analyticsItem<DailyPoint>("Traffic change", shownRange, (row) => String(row.date), { withPosition: false }),
    countries: analyticsItem<DimensionRow>("Top countries", shownRange, (row) => countryName(String(row.key))),
    topTraffic: keywordItem("Top traffic keywords", shownRange),
    topRanking: keywordItem("Top ranking keywords", shownRange),
    emerging: keywordItem("Emerging keywords", shownRange),
    zeroClick: keywordItem("Zero-click keywords", shownRange),
    devices: analyticsItem<DimensionRow>("Top devices", shownRange, (row) => titleCase(String(row.key))),
    appearance: analyticsItem<DimensionRow>("Search appearance", shownRange, (row) => String(row.key)),
  };
  const find = ({ section, key }: Picked): RowActionItem | null => {
    if (section.startsWith("engine")) {
      const f = engineFound;
      return f && f.site === selected?.siteUrl && f.engine === engine && f.section === section && f.key === key ? f.item : null;
    }
    if (!onScreen) return null;
    const from = <T,>(rows: T[], keyOf: (row: T) => string, item: (row: T) => RowActionItem) => {
      const row = rows.find((r) => keyOf(r) === key);
      return row ? item(row) : null;
    };
    switch (section as SectionId | TrafficSection) {
      case "traffic":
        return from(onScreen.daily, dateKey, items.traffic);
      case "countries":
        return from(onScreen.countries, dimensionKey, items.countries);
      case "topTraffic":
      case "topRanking":
      case "emerging":
      case "zeroClick": {
        const bucket = section as "topTraffic" | "topRanking" | "emerging" | "zeroClick";
        return from(onScreen.keywords[bucket], queryKey, items[bucket]);
      }
      case "devices":
        return from(onScreen.devices, dimensionKey, items.devices);
      case "appearance":
        return from(onScreen.appearance, dimensionKey, items.appearance);
      default:
        return trafficItem(overview.data, section as TrafficSection, key);
    }
  };

  // Beside the page there's room to open on the busiest day. In a small window the details open
  // under the page, so they wait for a pick.
  const busiest = useMemo(
    () => (onScreen?.daily ?? []).reduce<DailyPoint | null>((best, day) => (!best || day.clicks > best.clicks ? day : best), null),
    [onScreen],
  );
  const chosenItem = picked ? find(picked) : null;
  // Bing and Both have no Google traffic section to open on, so they wait for a pick.
  const current: Picked | null = chosenItem ? picked : wide && busiest && !searchEngine ? { section: "traffic", key: busiest.date } : null;
  const item = chosenItem ?? (current ? find(current) : null);
  const keyIn = (section: string) => (current?.section === section ? current.key : null);
  const turnTo = (section: string) => (turn.section === section ? turn.n : 0);
  const onClose = wide ? undefined : () => setPicked(null);

  const jump = (id: string) =>
    body.current?.querySelector(`[data-section="${id}"]`)?.scrollIntoView({ block: "start", behavior: reducedMotion ? "auto" : "smooth" });

  const connected = !!(selected || propertyLoading);
  const gallery = view === "gallery";
  const openCard = cards.find((card) => card.key === pickedReport) ?? (wide ? cards[0] : undefined);

  let details: ReactNode = null;
  if (connected && gallery && openCard) {
    details = (
      <>
        <InspectorHead kind="Report" onClose={wide ? undefined : () => setPickedReport(null)}>
          {openCard.title}
        </InspectorHead>
        <InspectorSection>
          <p className="text-ink2">{openCard.tagline}</p>
        </InspectorSection>
        {(openCard.summary || openCard.generating) && (
          <InspectorSection title="AI Summary">
            <p className="leading-5">{openCard.summary ? <SiteText untrusted>{openCard.summary}</SiteText> : "Generating…"}</p>
          </InspectorSection>
        )}
        <InspectorSection title="Report">
          <Link href={openCard.href} className="rn-btn w-full">
            Open report <ArrowRight />
          </Link>
        </InspectorSection>
        <InspectorActions
          item={() => ({
            source: "Reports",
            title: openCard.title,
            fields: [["Property", selected?.displayName]],
            text: openCard.summary ?? openCard.tagline,
          })}
        />
      </>
    );
  } else if (connected && !gallery && item) {
    const fromEngines = !!current?.section.startsWith("engine");
    details = (
      <>
        <InspectorHead kind={item.source} onClose={onClose}>
          {item.title}
        </InspectorHead>
        <InspectorSection title={fromEngines ? "Last 28 days" : rangeLabel(shownRange)}>
          <Facts
            rows={(item.fields ?? [])
              .filter(([label]) => label !== "Range" && !(fromEngines && (label === "Google" || label === "Bing")))
              .map(([label, value]) => [label, value as ReactNode])}
          />
        </InspectorSection>
        {fromEngines && engine === "both" && engineFound?.split && <EngineFacts split={engineFound.split} />}
        {item.url && (
          <InspectorSection title="Page">
            <PageBlock url={item.url} />
          </InspectorSection>
        )}
        <InspectorActions item={item} />
      </>
    );
  }

  return (
    <>
      <Frame
        title="Reports"
        subtitle={
          <span className="inline-flex flex-wrap items-center gap-x-1">
            {engine === "bing" ? "Bing Webmaster Tools" : engine === "both" ? "Google and Bing search" : "Search Console"} insights &amp; data for{" "}
            {selected ? (
              <Site site={selected.siteUrl} size={14} className="font-medium text-ink">
                {selected.displayName}
              </Site>
            ) : (
              "—"
            )}
          </span>
        }
        meta={
          onScreen &&
          !searchEngine && (
            <span className="text-ink2">
              {onScreen.window ? `${onScreen.window.startDate} to ${onScreen.window.endDate} · ` : ""}synced {timeAgo(onScreen.generatedAt)}
            </span>
          )
        }
        actions={
          connected && (
            <>
              <EngineToggle value={engine} onChange={setEngine} />
              <button type="button" onClick={runAll} disabled={running} aria-busy={running || undefined} className="rn-btn rn-btn-pri">
                <RefreshCw className={running ? "animate-spin motion-reduce:animate-none" : ""} />
                {running ? "Running…" : "Run all reports"}
              </button>
            </>
          )
        }
        tabs={
          connected && !gallery && (onScreen || searchEngine) ? (
            <nav aria-label="On this page" className="-mx-4 flex gap-0.5 overflow-x-auto px-4 pb-0.5">
              {(searchEngine ? ENGINE_JUMPS : JUMPS).map(({ id, label }) => (
                <button key={id} type="button" onClick={() => jump(id)} className="rn-btn rn-btn-quiet rn-btn-sm px-2">
                  {label}
                </button>
              ))}
            </nav>
          ) : undefined
        }
        inspector={details}
        inspectorLabel="Selection"
      >
        {!connected ? (
          <EmptyState />
        ) : gallery ? (
          <>
            <NotUpdated problem={runProblem} onRetry={runAll} busy={running} />
            <Gallery cards={cards} picked={openCard?.key ?? null} onPick={setPickedReport} />
          </>
        ) : (
          <div ref={body} className="flex flex-col gap-3">
            <NotUpdated problem={runProblem} onRetry={runAll} busy={running} />
            {engine === "bing" && bingStateOf(indexProblem) ? (
              <BingStateNotice state={bingStateOf(indexProblem)!} onGoogle={() => setEngine("google")} />
            ) : (
              <NotUpdated problem={indexProblem} onRetry={retryIndex} busy={indexLoading} />
            )}
            {engine === "both" && indexBing && indexBing.state !== "ok" && <BingStateNotice compact state={indexBing.state} />}
            <section aria-label="Insight Reports" data-section="insights" className="scroll-mt-3">
              <h2 className="mb-2 flex items-center gap-2 text-xs font-bold text-ink">
                Insight Reports
                {searchEngine && <EngineMark engine={engine} size={14} className="font-normal text-ink2" />}
              </h2>
              <div className="grid grid-cols-[repeat(auto-fill,minmax(min(250px,100%),1fr))] gap-2">
                {cards.map((card) => (
                  <Link
                    key={card.key}
                    href={card.href}
                    title={card.summary ?? card.tagline}
                    className="flex min-w-0 items-center gap-2.5 rounded-lg border border-line bg-panel px-2.5 py-2 text-xs text-ink hover:border-acc focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc"
                  >
                    <ReportSketch kind={card.sketch} className="h-[47px] w-[86px] shrink-0" />
                    <span className="min-w-0">
                      <span className="block font-medium">{card.title}</span>
                      <span className="mt-0.5 line-clamp-2 text-[11px] leading-4 text-ink2">
                        {card.generating ? "Generating…" : (card.summary ?? card.tagline)}
                      </span>
                    </span>
                  </Link>
                ))}
              </div>
            </section>

            {searchEngine ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="flex items-center gap-2 text-xs font-bold text-ink">
                    Search Analytics Data
                    <EngineMark engine={engine} size={14} className="font-normal text-ink2" />
                  </h2>
                  <span className="rn-tag">Last 28 days</span>
                </div>
                <EngineSearchSection
                  engine={engine}
                  picked={(section: EngineSection) => keyIn(section)}
                  onPick={(section, key, found) => {
                    if (selected) setEngineFound({ ...found, site: selected.siteUrl, engine, section, key });
                    pick(section, key);
                  }}
                  onGoogle={() => setEngine("google")}
                  stateShown={engine === "bing" && !!bingStateOf(indexProblem)}
                />
                <div data-section="sources" className="flex scroll-mt-3 flex-col gap-2">
                  <p className="flex items-center gap-1.5 text-xs text-ink2">
                    <ChartColumn aria-hidden className="size-3.5 shrink-0" />
                    Traffic &amp; Sources comes from Google Analytics, so it&apos;s the same whichever search engine is picked above.
                  </p>
                  <TrafficSourcesView state={overview} range={range} picked={current} onPick={pick} />
                </div>
              </>
            ) : (
            <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xs font-bold text-ink">Search Analytics Data</h2>
              <div className="flex flex-wrap items-center gap-2">
                <RangeToggle range={range} onRange={setRange} />
                {onScreen && <RowActions alwaysVisible item={() => totalsItem(onScreen)} />}
                <button type="button" onClick={refresh} disabled={refreshing} aria-busy={refreshing || undefined} className="rn-btn">
                  <RefreshCw className={refreshing ? "animate-spin motion-reduce:animate-none" : ""} /> Refresh
                </button>
              </div>
            </div>

            {loading && !analytics ? (
              <Loading label="Loading Search Console data" heights={[256, 256, 256]} />
            ) : problem?.code === "no_permission" ? (
              <EmptyState
                title="No access to this property"
                message={`Your Google account doesn't have Search Console permission for ${
                  selected?.displayName ?? "this property"
                }. Choose another property from the picker at the top left.`}
              />
            ) : analytics ? (
              <>
                <NotUpdated problem={problem} onRetry={refresh} busy={refreshing} />
                <div className={`flex flex-col gap-3 transition-opacity motion-reduce:transition-none ${refreshing ? "opacity-70" : ""}`}>
                  <DataSection
                    id="traffic"
                    title="Traffic Change"
                    subtitle="Daily clicks & impressions"
                    exportName={`traffic-${range}`}
                    columns={DAILY_COLUMNS}
                    rows={analytics.daily}
                    rowKey={dateKey}
                    picked={keyIn("traffic")}
                    onPick={pick}
                    turnTo={turnTo("traffic")}
                    actions={items.traffic}
                  >
                    <Totals data={analytics} />
                    <div className="border-b border-line px-4 py-2.5">
                      <DailyCompare
                        daily={analytics.daily}
                        previous={analytics.previousDaily ?? []}
                        picked={keyIn("traffic")}
                        onPick={(date) => pickFromChart("traffic", date)}
                      />
                    </div>
                  </DataSection>

                  <DataSection
                    id="countries"
                    title="Top Countries"
                    subtitle="Traffic from top countries — clicks & impressions"
                    exportName={`countries-${range}`}
                    columns={COUNTRY_COLUMNS}
                    rows={analytics.countries}
                    rowKey={dimensionKey}
                    picked={keyIn("countries")}
                    onPick={pick}
                    turnTo={turnTo("countries")}
                    actions={items.countries}
                    emptyMessage="No country data for this range."
                  >
                    <div className="border-b border-line">
                      <WorldTiles data={analytics.countries} picked={keyIn("countries")} onPick={(key) => pickFromChart("countries", key)} />
                    </div>
                  </DataSection>

                  <DataSection
                    id="topTraffic"
                    title="Top Traffic Keywords"
                    subtitle="High impressions & high clicks"
                    exportName={`top-traffic-keywords-${range}`}
                    columns={KEYWORD_COLUMNS}
                    bar={byClicks}
                    rows={analytics.keywords.topTraffic}
                    rowKey={queryKey}
                    picked={keyIn("topTraffic")}
                    onPick={pick}
                    actions={items.topTraffic}
                    emptyMessage="No keywords with clicks in this range."
                  />

                  <DataSection
                    id="topRanking"
                    title="Top Ranking Keywords"
                    subtitle="Best positions (top 10)"
                    exportName={`top-ranking-keywords-${range}`}
                    columns={KEYWORD_COLUMNS}
                    rows={analytics.keywords.topRanking}
                    rowKey={queryKey}
                    picked={keyIn("topRanking")}
                    onPick={pick}
                    actions={items.topRanking}
                    emptyMessage="No keywords ranking in the top 10."
                  />

                  <DataSection
                    id="emerging"
                    title="Emerging Keywords"
                    subtitle="High impressions, low clicks (under 10) — ripe to optimize"
                    exportName={`emerging-keywords-${range}`}
                    columns={KEYWORD_COLUMNS}
                    bar={byImpressions}
                    rows={analytics.keywords.emerging}
                    rowKey={queryKey}
                    picked={keyIn("emerging")}
                    onPick={pick}
                    actions={items.emerging}
                    emptyMessage="No emerging keywords for this range."
                  />

                  <DataSection
                    id="zeroClick"
                    title="Zero-Click Keywords"
                    subtitle="Impressions but 0 clicks"
                    exportName={`zero-click-keywords-${range}`}
                    columns={KEYWORD_COLUMNS}
                    bar={byImpressions}
                    rows={analytics.keywords.zeroClick}
                    rowKey={queryKey}
                    picked={keyIn("zeroClick")}
                    onPick={pick}
                    actions={items.zeroClick}
                    emptyMessage="No zero-click keywords for this range."
                  />

                  <DataSection
                    id="devices"
                    title="Top Devices"
                    subtitle="How clicks split across device types"
                    exportName={`devices-${range}`}
                    columns={DEVICE_COLUMNS}
                    rows={analytics.devices}
                    rowKey={dimensionKey}
                    picked={keyIn("devices")}
                    onPick={pick}
                    turnTo={turnTo("devices")}
                    actions={items.devices}
                    emptyMessage="No device data for this range."
                  >
                    <DeviceBar rows={analytics.devices} picked={keyIn("devices")} onPick={(key) => pickFromChart("devices", key)} />
                  </DataSection>

                  <DataSection
                    id="appearance"
                    title="Search Appearance"
                    subtitle="Rich results & SERP features (snippets, FAQ, videos…)"
                    exportName={`search-appearance-${range}`}
                    columns={APPEARANCE_COLUMNS}
                    bar={byClicks}
                    rows={analytics.appearance}
                    rowKey={dimensionKey}
                    picked={keyIn("appearance")}
                    onPick={pick}
                    actions={items.appearance}
                    emptyMessage="No search-appearance data recorded for this property/range."
                  />
                </div>

                <div data-section="sources" className="scroll-mt-3">
                  <TrafficSourcesView state={overview} range={range} picked={current} onPick={pick} />
                </div>
              </>
            ) : (
              <EmptyState
                title="Couldn't load data"
                message={problem?.text}
              />
            )}
            </>
            )}
          </div>
        )}
      </Frame>
      <PageTools
        views={connected ? VIEWS : undefined}
        view={view}
        onView={setView}
        ask={() => (chosenItem ? `What does “${chosenItem.title}” in my ${chosenItem.source.toLowerCase()} data tell me, and what should I do about it?` : "What changed in my search traffic recently, and what should I do first?")}
      />
    </>
  );
}

/** The nine reports as pictures. Picking one opens its findings beside it. */
function Gallery({ cards, picked, onPick }: { cards: ReportCard[]; picked: string | null; onPick: (key: string) => void }) {
  return (
    <>
      <p className="text-xs text-ink2">Pick a report to read its findings, or open it in full. Each picture shows the kind of chart that report has, not your numbers.</p>
      <section
        aria-label="Reports"
        className="grid grid-cols-[repeat(auto-fill,minmax(min(230px,100%),1fr))] gap-x-5 gap-y-6 rounded-lg border border-line p-5"
        style={{ backgroundImage: "radial-gradient(var(--dots) 1px, transparent 1px)", backgroundSize: "20px 20px" }}
      >
        {cards.map((card) => {
          const on = card.key === picked;
          return (
            <article key={card.key} className="flex min-w-0 flex-col items-start gap-2 text-xs text-ink">
              <h2 className={`rounded bg-bg px-1 font-medium ${on ? "text-acc-ink" : ""}`}>{card.title}</h2>
              <button
                type="button"
                aria-pressed={on}
                aria-label={`${card.title}: ${card.summary ?? card.tagline}`}
                onClick={() => onPick(card.key)}
                className={`${MARK} block w-full rounded border bg-panel p-3 ${on ? "border-acc ring-1 ring-acc" : "border-line2 hover:border-acc"}`}
              >
                <ReportSketch kind={card.sketch} className="h-auto w-full" />
              </button>
              <p className="line-clamp-3 rounded bg-bg px-1 text-ink2">{card.generating ? "Generating…" : (card.summary ?? card.tagline)}</p>
              <Link
                href={card.href}
                aria-label={`Open ${card.title}`}
                className="inline-flex items-center gap-1 rounded bg-bg px-1 text-acc-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc"
              >
                Open report <ArrowRight aria-hidden className="size-3.5" />
              </Link>
            </article>
          );
        })}
      </section>
    </>
  );
}

/** The four headline numbers, each with its change since the previous period of the same length. */
function Totals({ data }: { data: AnalyticsReport }) {
  const { totals, delta } = data;
  // delta.position is already flipped, so up always means better.
  const tiles: { label: string; value: number; d: number; decimals: number; suffix: string }[] = [
    { label: "Clicks", value: totals.clicks, d: delta.clicks, decimals: 0, suffix: "" },
    { label: "Impressions", value: totals.impressions, d: delta.impressions, decimals: 0, suffix: "" },
    { label: "Avg CTR", value: 100 * totals.ctr, d: delta.ctr, decimals: 2, suffix: "%" },
    { label: "Avg Position", value: totals.position, d: delta.position, decimals: 1, suffix: "" },
  ];
  return (
    <div className="p-2.5">
      <Figures label="Totals for this range">
        {tiles.map((tile) => {
          const up = tile.d >= 0;
          const Arrow = up ? ArrowUp : ArrowDown;
          return (
            <Figure
              key={tile.label}
              label={tile.label}
              hint={
                <span className="inline-flex items-center gap-1">
                  <Arrow aria-hidden className={`size-3 ${up ? "text-ok" : "text-bad"}`} />
                  {Math.abs(tile.d).toFixed(1)}% {up ? "up" : "down"}
                </span>
              }
            >
              <CountUp value={tile.value} format={(n) => n.toFixed(tile.decimals).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} />
              {tile.suffix}
            </Figure>
          );
        })}
      </Figures>
    </div>
  );
}

/** Devices as one bar, with each one's clicks and share written under its part. */
function DeviceBar({ rows, picked, onPick }: { rows: DimensionRow[]; picked: string | null; onPick: (key: string) => void }) {
  const tip = useTip();
  const total = rows.reduce((sum, row) => sum + row.clicks, 0);
  if (!total) return null;
  return (
    <div ref={tip.box} className="relative border-b border-line px-4 py-3">
      <div role="group" aria-label="Share of clicks by device" className="flex gap-0.5">
        {rows
          .filter((row) => row.clicks > 0)
          .map((row) => {
            const on = row.key === picked;
            const share = `${((100 * row.clicks) / total).toFixed(1)}%`;
            return (
              <button
                key={row.key}
                type="button"
                aria-pressed={on}
                aria-label={`${titleCase(row.key)}, ${formatNumber(row.clicks)} clicks, ${share}`}
                onClick={() => onPick(row.key)}
                {...tip.on({
                  title: titleCase(row.key),
                  rows: [
                    ["Clicks", formatNumber(row.clicks)],
                    ["Share of clicks", share],
                    ["Impressions", formatNumber(row.impressions)],
                  ],
                })}
                className={`${MARK} min-w-20 rounded text-left text-xs text-ink`}
                style={{ flex: `${row.clicks} 1 0` }}
              >
                <span className="mb-1.5 block h-7 rounded" style={{ backgroundColor: on ? "var(--acc)" : "var(--s1)" }} />
                <span className="block font-medium">{titleCase(row.key)}</span>
                <span className="block text-[11px] tabular-nums text-ink2">
                  {share}, {formatNumber(row.clicks)}
                </span>
              </button>
            );
          })}
      </div>
      {tip.card}
    </div>
  );
}

/** One section: its heading and exports, its chart if it has one, then its table. */
function DataSection<T extends MetricLike>({
  id,
  title,
  subtitle,
  exportName,
  columns,
  rows,
  rowKey,
  bar,
  picked,
  onPick,
  turnTo = 0,
  emptyMessage,
  actions,
  children,
}: {
  id: SectionId;
  title: string;
  subtitle: string;
  exportName: string;
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  /** Draws a small bar of this number under each name. The number itself is in its own column. */
  bar?: (row: MetricLike) => number;
  picked: string | null;
  onPick: (section: SectionId, key: string) => void;
  turnTo?: number;
  emptyMessage?: string;
  /** Describes a row for its Add to notes · Copy · Ask AI actions. */
  actions: (row: T) => RowActionItem | null;
  /** The chart, above the table. */
  children?: ReactNode;
}) {
  const shown = useMemo(() => {
    if (!bar) return columns;
    const most = Math.max(1, ...rows.map(bar));
    const [first, ...rest] = columns;
    return [
      {
        ...first,
        render: (row: T) => (
          <span className="flex min-w-40 flex-col gap-1">
            <span>{first.render?.(row)}</span>
            <Meter share={bar(row) / most} className="h-1 max-w-[220px]" />
          </span>
        ),
      },
      ...rest,
    ];
  }, [columns, rows, bar]);

  return (
    <div data-section={id} className="scroll-mt-3">
      <Panel title={title} count={rows.length} subtitle={subtitle} actions={<ExportButtons name={exportName} columns={columns} rows={rows} />}>
        {rows.length > 0 && children}
        <PickTable
          columns={shown}
          rows={rows}
          rowKey={rowKey}
          picked={picked}
          onPick={(row) => onPick(id, rowKey(row))}
          turnTo={turnTo}
          emptyMessage={emptyMessage}
          actions={actions}
        />
      </Panel>
    </div>
  );
}
