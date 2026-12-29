"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, CalendarDays, ChartLine, ChartScatter, ExternalLink, RefreshCw, X } from "lucide-react";
import { useProperty } from "@/components/providers/PropertyProvider";
import { useGscMetrics, timeAgo } from "@/lib/gsc/hooks";
import { downloadCsv } from "@/lib/export";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { EmptyState } from "@/components/ui/EmptyState";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { EngineToggle, useEngine } from "@/components/data/EngineToggle";
import { HourlySearch } from "@/components/data/HourlySearch";
import { NotUpdated } from "@/components/data/NotUpdated";
import { RowActions, RowActionsCell, RowActionsHeader, type RowActionItem } from "@/components/actions/RowActions";
import { ClicksImpressionsChart, DonutChart, MiniBars, Sparkline } from "@/components/charts/Charts";
import { Frame } from "@/components/v2/Frame";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { Site, SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import type { DailyPoint, MetricsResponse, TopQuery } from "@/lib/gsc/types";
import { pagePath } from "./home";
import { EnginePerformance } from "./EnginePerformance";
import { ClicksCalendar, OpportunityMap } from "./PerformanceViews";
import { TrafficOverview } from "./TrafficOverview";
import { PERFORMANCE_LAYOUTS, bandOf, dayCtr, dayName, type PerformanceLayout, type Picked } from "./performance";
import { useNarrow } from "./useNarrow";
import { useViewParam } from "./useViewParam";

/**
 * /dashboard/performance: 28-day Search Console headline metrics for the selected property.
 * The home screen (AiHome) greets, so this page doesn't. The numbers show at once rather than
 * counting up from zero, and there is no "Clicks by Device" card: Google is never asked for devices
 * here, so a split would be made up.
 *
 * While a forced refresh is in flight the existing data stays on screen at 70%
 * opacity instead of collapsing back to the skeleton; swapping to a skeleton on
 * every refresh made the page feel like it was reloading.
 *
 * The charts and both tables always show together. The toolbar adds two more views of the same
 * numbers (PerformanceViews), each with its table under it. The details panel shows the query or
 * day that was picked. It has no link to the SERP Analyzer: that page starts a paid search from a
 * keyword in its address, without asking first.
 */

// Position sorts #1-first (lower is better). Page is not sortable: it only says where the query lands.
const QUERY_SORT: SortColumns<TopQuery> = {
  query: (r) => r.query,
  clicks: (r) => r.clicks,
  impressions: (r) => r.impressions,
  position: { value: (r) => r.position, first: "asc" },
};
const DAY_SORT: SortColumns<DailyPoint> = {
  day: (d) => d.date,
  clicks: (d) => d.clicks,
  impressions: (d) => d.impressions,
  ctr: dayCtr,
};
const NO_QUERIES: TopQuery[] = [];
const NO_DAYS: DailyPoint[] = [];

const VIEWS: PageView<PerformanceLayout>[] = [
  { value: "overview", label: "Overview", icon: ChartLine },
  { value: "opportunities", label: "Opportunities", icon: ChartScatter },
  { value: "calendar", label: "Calendar", icon: CalendarDays },
];

const FOCUS = "rounded-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";
const percent = (ratio: number | null, digits = 2) => (ratio === null ? "—" : `${(ratio * 100).toFixed(digits)}%`);

/** A row of Top Queries as something to keep, copy or ask about. */
const queryItem = (row: TopQuery): RowActionItem => ({
  source: "Top queries",
  title: row.query,
  fields: [
    ["Clicks", row.clicks.toLocaleString()],
    ["Impressions", row.impressions.toLocaleString()],
    ["Position", row.position.toFixed(1)],
    ["Range", "Last 28 days"],
  ],
  url: row.page,
});
const dayItem = (day: DailyPoint): RowActionItem => ({
  source: "Search performance",
  title: dayName(day.date, true),
  fields: [
    ["Clicks", day.clicks.toLocaleString()],
    ["Impressions", day.impressions.toLocaleString()],
    ["CTR", percent(dayCtr(day))],
  ],
});

/**
 * The Google / Bing / Both switch. Google is the page as it always was, on the same
 * route (/api/gsc/metrics through useGscMetrics); Bing and Both are EnginePerformance, on
 * /api/search/metrics?engine=. The engine is kept in the address (?engine=both) and remembered.
 */
export function PerformanceView() {
  const [engine, setEngine] = useEngine();
  const toggle = <EngineToggle value={engine} onChange={setEngine} />;
  return engine === "google" ? <GooglePerformance engineToggle={toggle} /> : <EnginePerformance engine={engine} engineToggle={toggle} />;
}

export function GooglePerformance({ engineToggle }: { engineToggle?: ReactNode }) {
  const { selected, loading: propertiesLoading } = useProperty();
  const { data, loading, refreshing, problem, refresh } = useGscMetrics<MetricsResponse>();

  const metrics = data?.metrics;
  const daily = metrics?.daily ?? NO_DAYS;
  const topQueries = metrics?.topQueries ?? NO_QUERIES;
  const [layout, setLayout] = useViewParam(PERFORMANCE_LAYOUTS, "overview");
  const narrow = useNarrow();
  const [picked, setPicked] = useState<Picked | null>(null);
  // A ranking band to show only: an index into metrics.positionBuckets.
  const [band, setBand] = useState<number | null>(null);

  // Another property's query, day or band means nothing here.
  const siteUrl = selected?.siteUrl ?? null;
  useEffect(() => {
    void Promise.resolve().then(() => {
      setPicked(null);
      setBand(null);
    });
  }, [siteUrl]);

  const inBand = useMemo(() => (band === null ? topQueries : topQueries.filter((q) => bandOf(q.position) === band)), [topQueries, band]);
  const queries = useTableSort(inBand, QUERY_SORT);
  const days = useTableSort(daily, DAY_SORT);
  const labels = useMemo(() => daily.map((d) => dayName(d.date)), [daily]);
  const clicks = useMemo(() => daily.map((d) => d.clicks), [daily]);
  const impressions = useMemo(() => daily.map((d) => d.impressions), [daily]);

  const query = picked?.kind === "query" ? topQueries.find((q) => q.query === picked.key) : undefined;
  const day = picked?.kind === "day" ? daily.find((d) => d.date === picked.key) : undefined;
  // A wide window starts with the top query. A narrow one shows nothing until something is picked.
  const shown = day ? { day } : query ? { query } : !narrow && topQueries[0] ? { query: topQueries[0] } : null;
  const active: Picked | null = !shown ? null : "day" in shown && shown.day ? { kind: "day", key: shown.day.date } : shown.query ? { kind: "query", key: shown.query.query } : null;

  const site = selected?.displayName ?? null;
  const exportCsv = () => {
    const name = `${(site ?? "site").replace(/[^\w.-]+/g, "-")}-${layout === "calendar" ? "clicks-by-day" : "top-queries"}`;
    if (layout === "calendar") downloadCsv(name, ["Day", "Clicks", "Impressions", "CTR"], days.rows.map((d) => [d.date, d.clicks, d.impressions, percent(dayCtr(d))]));
    else downloadCsv(name, ["Query", "Clicks", "Impressions", "Position", "Page"], queries.rows.map((q) => [q.query, q.clicks, q.impressions, Number(q.position.toFixed(1)), q.page]));
  };

  const queryTable = metrics && (
    <Panel
      title="Top Queries"
      note={`${queries.rows.length.toLocaleString()} ${queries.rows.length === 1 ? "query" : "queries"}, last 28 days`}
      extra={
        band !== null && (
          <button type="button" aria-pressed onClick={() => setBand(null)} aria-label={`Stop showing only positions ${metrics.positionBuckets[band]?.label}`} className="rn-chip">
            Positions {metrics.positionBuckets[band]?.label} <X aria-hidden />
          </button>
        )
      }
    >
      <div className="overflow-x-auto">
        <table className="rn-tbl min-w-[620px]">
          <thead>
            <tr>
              <SortableTh sort={queries} col="query">Query</SortableTh>
              <SortableTh sort={queries} col="clicks" align="right" className="text-right">Clicks</SortableTh>
              <SortableTh sort={queries} col="impressions" align="right" className="text-right">Impr.</SortableTh>
              <SortableTh sort={queries} col="position" align="right" className="text-right">Pos.</SortableTh>
              <th scope="col">Page</th>
              <RowActionsHeader />
            </tr>
          </thead>
          <tbody>
            {queries.rows.map((row) => {
              const on = active?.kind === "query" && active.key === row.query;
              return (
                <tr key={row.query} className={`group ${on ? "[&>td]:bg-tint" : ""}`}>
                  <td className="min-w-[180px]">
                    <button type="button" aria-pressed={on} onClick={() => setPicked({ kind: "query", key: row.query })} className={`cursor-pointer text-left hover:text-acc-ink ${FOCUS}`}>
                      <SiteText untrusted>{row.query}</SiteText>
                    </button>
                  </td>
                  <td className="text-right">{row.clicks.toLocaleString()}</td>
                  <td className="text-right">{row.impressions.toLocaleString()}</td>
                  <td className="text-right">
                    <span className="rn-tag">{row.position.toFixed(1)}</span>
                  </td>
                  <td className="max-w-[240px]">
                    <a href={row.page} target="_blank" rel="noreferrer" title={row.page} className={`inline-flex max-w-full items-center gap-1.5 text-ink2 hover:text-ink ${FOCUS}`}>
                      <span className="truncate">{pagePath(row.page)}</span>
                      <ExternalLink className="h-3 w-3 shrink-0" aria-hidden />
                      <span className="sr-only">(open)</span>
                    </a>
                  </td>
                  <RowActionsCell item={() => queryItem(row)} />
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {queries.rows.length === 0 && (
        <p className="px-4 py-8 text-center text-xs text-ink2">{band === null ? "No queries in the last 28 days." : "None of your top queries are in this band."}</p>
      )}
    </Panel>
  );

  const dayTable = metrics && (
    <Panel title="By day" note="Clicks and impressions, last 28 days">
      <div className="overflow-x-auto">
        <table className="rn-tbl min-w-[340px]">
          <thead>
            <tr>
              <SortableTh sort={days} col="day">Day</SortableTh>
              <SortableTh sort={days} col="clicks" align="right" className="text-right">Clicks</SortableTh>
              <SortableTh sort={days} col="impressions" align="right" className="text-right">Impr.</SortableTh>
              <SortableTh sort={days} col="ctr" align="right" className="text-right">CTR</SortableTh>
            </tr>
          </thead>
          <tbody>
            {days.rows.map((d) => {
              const on = active?.kind === "day" && active.key === d.date;
              return (
                <tr key={d.date} className={on ? "[&>td]:bg-tint" : undefined}>
                  <td className="whitespace-nowrap">
                    <button type="button" aria-pressed={on} onClick={() => setPicked({ kind: "day", key: d.date })} className={`cursor-pointer text-left hover:text-acc-ink ${FOCUS}`}>
                      {dayName(d.date, true)}
                    </button>
                  </td>
                  <td className="text-right">{d.clicks.toLocaleString()}</td>
                  <td className="text-right">{d.impressions.toLocaleString()}</td>
                  <td className="text-right">{percent(dayCtr(d))}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  );

  return (
    <>
      {metrics && (
        <PageTools
          views={VIEWS}
          view={layout}
          onView={setLayout}
          onExport={exportCsv}
          exportLabel={layout === "calendar" ? "Export days as CSV" : "Export queries as CSV"}
          ask={`What stands out in the last 28 days of search performance on ${site ?? "my site"}, and what should I work on first?`}
        />
      )}
      <Frame
        title="Search performance"
        subtitle={
          <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <span>Clicks, impressions, CTR and position for</span>
            {selected ? (
              <Site site={selected.siteUrl} className="font-semibold text-ink">
                {selected.displayName}
              </Site>
            ) : (
              <b className="font-semibold text-ink">your property</b>
            )}
            {data && <span>· last 28 days · synced {timeAgo(data.generatedAt)}</span>}
          </span>
        }
        actions={
          <>
          {engineToggle}
          {metrics && (
            // The four headline numbers as one item: what a user keeps or asks about is the week, not one tile.
            <RowActions
              alwaysVisible
              size="md"
              item={() => ({
                source: "Search performance",
                title: `Search performance: ${selected?.displayName ?? "my site"}`,
                fields: [
                  ["Total clicks", `${metrics.clicks.toLocaleString()} (${signed(metrics.delta.clicks)})`],
                  ["Impressions", `${metrics.impressions.toLocaleString()} (${signed(metrics.delta.impressions)})`],
                  ["Average CTR", `${(metrics.ctr * 100).toFixed(2)}% (${signed(metrics.delta.ctr)})`],
                  ["Avg position", `${metrics.position.toFixed(1)} (${moved(metrics.delta.position)})`],
                  ...metrics.positionBuckets.map((b) => [`Queries at position ${b.label}`, b.count] as const),
                  ["Range", "Last 28 days"],
                ],
              })}
            />
          )}
          <button type="button" onClick={refresh} disabled={refreshing} className="rn-btn rn-btn-pri">
            <RefreshCw className={refreshing ? "animate-spin motion-reduce:animate-none" : undefined} aria-hidden /> Refresh
          </button>
          </>
        }
        inspector={shown && active && metrics ? <Details shown={shown} onClose={narrow ? () => setPicked(null) : undefined} /> : null}
        inspectorLabel="Details"
      >
        {selected || propertiesLoading ? (
          loading && !metrics ? (
            <PerformanceSkeleton />
          ) : metrics ? (
            <div aria-busy={refreshing || undefined} className={`flex flex-col gap-3 ${refreshing ? "opacity-70 transition-opacity motion-reduce:transition-none" : ""}`}>
              <NotUpdated problem={problem} onRetry={refresh} busy={refreshing} />
              <section aria-label="Totals" className="grid grid-cols-4 gap-px min-[1061px]:max-[1239px]:grid-cols-2 overflow-hidden rounded-lg border border-line bg-line">
                <StatCard label="Total Clicks" value={metrics.clicks} delta={metrics.delta.clicks} spark={clicks} />
                <StatCard label="Impressions" value={metrics.impressions} delta={metrics.delta.impressions} spark={impressions} />
                <StatCard label="Average CTR" value={metrics.ctr * 100} suffix="%" decimals={2} delta={metrics.delta.ctr} spark={daily.map((d) => (dayCtr(d) ?? 0) * 100)} />
                <StatCard label="Avg Position" value={metrics.position} decimals={1} delta={metrics.delta.position} lowerIsBetter buckets={metrics.positionBuckets} />
              </section>

              {layout === "opportunities" ? (
                <>
                  <OpportunityMap queries={inBand} picked={active} onPick={setPicked} />
                  {queryTable}
                </>
              ) : layout === "calendar" ? (
                <>
                  <ClicksCalendar daily={daily} picked={active} onPick={setPicked} />
                  {dayTable}
                </>
              ) : (
                <>
                  <section aria-labelledby="traffic-overview">
                    <div className="mb-1.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                      <h2 id="traffic-overview" className="text-xs leading-4 font-semibold text-ink">
                        Traffic Overview
                      </h2>
                      <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-ink2">
                        <span className="inline-flex items-center gap-1.5">
                          <BrandIcon name="google" size={18} showTitle={false} />
                          GA: Google Analytics sessions
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <BrandIcon name="google" size={18} showTitle={false} />
                          GSC: Search Console results
                        </span>
                      </p>
                    </div>
                    <TrafficOverview
                      search={{
                        impressions: metrics.impressions,
                        clicks: metrics.clicks,
                        deltaImpressions: metrics.delta.impressions,
                        deltaClicks: metrics.delta.clicks,
                      }}
                    />
                  </section>

                  <div className="flex flex-wrap gap-3">
                    <section aria-labelledby="clicks-impressions" className="min-w-0 flex-[2_1_460px] rounded-lg border border-line bg-panel px-4 py-3 text-xs">
                      <h2 id="clicks-impressions" className="font-semibold text-ink">
                        Clicks &amp; Impressions
                      </h2>
                      <p className="text-[11px] text-ink2">Daily, last 28 days</p>
                      <div className="mt-2 h-60">
                        <ClicksImpressionsChart labels={labels} clicks={clicks} impressions={impressions} />
                      </div>
                    </section>

                    <section aria-labelledby="position-distribution" className="min-w-0 flex-[1_1_260px] rounded-lg border border-line bg-panel px-4 py-3 text-xs">
                      <h2 id="position-distribution" className="font-semibold text-ink">
                        Position Distribution
                      </h2>
                      <p className="text-[11px] text-ink2">Queries by ranking band. Pick one to filter Top Queries.</p>
                      <div className="mx-auto mt-2 h-44 max-w-[16rem]">
                        <DonutChart labels={metrics.positionBuckets.map((b) => b.label)} data={metrics.positionBuckets.map((b) => b.count)} />
                      </div>
                      <div role="group" aria-label="Show only one ranking band" className="mt-3 flex flex-wrap justify-center gap-1.5">
                        {metrics.positionBuckets.map((b, i) => (
                          <button key={b.label} type="button" aria-pressed={band === i} onClick={() => setBand(band === i ? null : i)} className="rn-chip">
                            {b.label} <span className="text-ink3 tabular-nums">{b.count.toLocaleString()}</span>
                          </button>
                        ))}
                      </div>
                    </section>
                  </div>

                  <div className="flex flex-wrap items-start gap-3">
                    {/* Side by side only when Top Queries has room for its row actions. */}
                    <div className="min-w-0 flex-[2_1_640px]">{queryTable}</div>
                    <div className="min-w-0 flex-[1_1_340px]">{dayTable}</div>
                  </div>

                  {!data?.demo && <HourlySearch />}
                </>
              )}
            </div>
          ) : problem?.code === "no_permission" ? (
            <EmptyState
              title="No access to this property"
              message={`Your Google account doesn't have Search Console permission for ${selected?.displayName ?? "this property"}. Choose a different property from the picker at the top of the sidebar.`}
            />
          ) : (
            <EmptyState
              title="Couldn't load data"
              message={problem?.text}
            />
          )
        ) : (
          <EmptyState />
        )}
      </Frame>
    </>
  );
}

/** A delta as the stat cards print it: "+4.2%" / "-1.3%". */
const signed = (delta: number): string => `${delta >= 0 ? "+" : "-"}${Math.abs(delta).toFixed(1)}%`;
/** For position, whose delta is already sign-flipped (up = better): a bare "+" reads as "ranked lower". */
const moved = (delta: number): string => `${delta >= 0 ? "improved" : "worsened"} ${Math.abs(delta).toFixed(1)}%`;

function Panel({ title, note, extra, children }: { title: string; note: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="overflow-hidden rounded-lg border border-line bg-panel">
      <div className="flex min-h-10 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-line px-4 py-1.5 text-xs">
        <h2 className="font-semibold text-ink">{title}</h2>
        <div className="flex flex-wrap items-center gap-2">
          {extra}
          <span className="text-[11px] text-ink2">{note}</span>
        </div>
      </div>
      {children}
    </section>
  );
}

/** The details panel: one query or one day. */
function Details({ shown, onClose }: { shown: { query?: TopQuery; day?: DailyPoint }; onClose?: () => void }) {
  const { query, day } = shown;
  const rows: [string, string][] = day
    ? [
        ["Clicks", day.clicks.toLocaleString()],
        ["Impr.", day.impressions.toLocaleString()],
        ["CTR", percent(dayCtr(day))],
      ]
    : query
      ? [
          ["Clicks", query.clicks.toLocaleString()],
          ["Impr.", query.impressions.toLocaleString()],
          ["CTR", percent(dayCtr(query))],
          ["Position", query.position.toFixed(1)],
        ]
      : [];
  return (
    <div className="text-xs [&>section]:border-b [&>section]:border-line [&>section]:px-4 [&>section]:py-3 [&>section:last-child]:border-b-0">
      <section className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[11px] text-ink2">{day ? "Day" : "Query"}</p>
          <p className="text-[13px] leading-5 font-semibold text-ink [overflow-wrap:anywhere]">{day ? dayName(day.date, true) : <SiteText untrusted>{query?.query ?? ""}</SiteText>}</p>
        </div>
        {onClose && (
          <button type="button" onClick={onClose} aria-label="Close this panel" title="Close" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm -mr-2">
            <X aria-hidden />
          </button>
        )}
      </section>
      <section>
        <h2 className="mb-2.5 font-semibold text-ink">Metrics</h2>
        <dl className="grid grid-cols-2 gap-2">
          {rows.map(([label, value]) => (
            <div key={label} className="flex min-w-0 justify-between gap-2 rounded-[5px] bg-raise px-2 py-1.5">
              <dt className="text-ink2">{label}</dt>
              <dd className="text-ink tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-2.5 text-[11px] text-ink2">{day ? "One day, from Search Console." : "Last 28 days, from Search Console."}</p>
      </section>
      {query && !day && (
        <section>
          <h2 className="mb-2.5 font-semibold text-ink">Page</h2>
          <a href={query.page} target="_blank" rel="noreferrer" className={`flex items-start gap-2 rounded-md bg-raise px-2.5 py-2 text-ink hover:text-acc-ink ${FOCUS}`}>
            <SiteIcon site={query.page} className="mt-px" />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{query.page}</span>
            <ExternalLink className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
          </a>
        </section>
      )}
      <section>
        <h2 className="mb-1.5 font-semibold text-ink">Actions</h2>
        <RowActions alwaysVisible size="md" className="-ml-2" item={() => (day ? dayItem(day) : query ? queryItem(query) : null)} />
        {query && !day && (
          <Link href={`/geo/query-fan-out/keyword?q=${encodeURIComponent(query.query)}`} className="rn-btn mt-2 w-full">
            Open in Query Fan-Out
          </Link>
        )}
      </section>
    </div>
  );
}

function StatCard({
  label,
  value,
  delta,
  spark,
  buckets,
  suffix = "",
  decimals = 0,
  lowerIsBetter = false,
}: {
  label: string;
  value: number;
  delta: number;
  spark?: number[];
  /** Avg Position shows the ranking-band histogram instead of a trend line. */
  buckets?: { label: string; count: number }[];
  suffix?: string;
  decimals?: number;
  lowerIsBetter?: boolean;
}) {
  const up = delta >= 0;
  return (
    <div className="flex min-w-0 flex-col gap-0.5 bg-panel px-3.5 py-2">
      <div className="flex min-w-0 items-center justify-between gap-2 text-[11px] leading-4">
        <span className="truncate text-ink2">{label}</span>
        <span className={`inline-flex shrink-0 items-center gap-0.5 font-medium tabular-nums ${up ? "text-acc-ink" : "text-danger"}`}>
          {up ? <ArrowUp className="h-3 w-3" aria-hidden /> : <ArrowDown className="h-3 w-3" aria-hidden />}
          <span className="sr-only">{lowerIsBetter ? (up ? "improved" : "worsened") : up ? "up" : "down"} </span>
          {Math.abs(delta).toFixed(1)}%
        </span>
      </div>
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="text-[20px] leading-[26px] font-semibold text-ink tabular-nums">
          {value.toFixed(decimals).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}
          {suffix}
        </span>
        {buckets ? (
          <span className="flex min-w-0 items-center gap-2">
            {lowerIsBetter && <span className="w-min text-[11px] leading-[13px] text-ink2 min-[1400px]:w-auto">lower is better</span>}
            <span role="img" aria-label={`Queries by ranking band: ${buckets.map((b) => `${b.label}, ${b.count.toLocaleString()}`).join("; ")}`} className="w-10 shrink-0 min-[1400px]:w-14">
              <MiniBars data={buckets.map((b) => b.count)} />
            </span>
          </span>
        ) : (
          spark && (
            <span aria-hidden className="relative h-6 min-w-0 flex-[0_1_84px] overflow-hidden">
              <Sparkline data={spark} />
            </span>
          )
        )}
      </div>
    </div>
  );
}

function PerformanceSkeleton() {
  const block = "animate-pulse rounded-lg bg-raise motion-reduce:animate-none";
  return (
    <div role="status" aria-label="Loading search performance" className="flex flex-col gap-3">
      <div className={`h-16 ${block}`} />
      <div className={`h-20 ${block}`} />
      <div className="flex flex-wrap gap-3">
        <div className={`h-72 flex-[2_1_460px] ${block}`} />
        <div className={`h-72 flex-[1_1_260px] ${block}`} />
      </div>
    </div>
  );
}
