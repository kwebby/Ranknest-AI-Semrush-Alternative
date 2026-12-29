"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { CalendarDays, ChartLine, ChartScatter, ExternalLink, Info, RefreshCw, X } from "lucide-react";
import { useProperty } from "@/components/providers/PropertyProvider";
import { RowActions, RowActionsCell, RowActionsHeader, type RowActionItem } from "@/components/actions/RowActions";
import { AreaChart } from "@/components/charts/Viz";
import { DonutChart } from "@/components/charts/Charts";
import { Lanes } from "@/components/charts/engines";
import { EngineSplit } from "@/components/data/EngineMark";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { EmptyState } from "@/components/ui/EmptyState";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { Frame } from "@/components/v2/Frame";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { Site, SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { timeAgo } from "@/lib/gsc/hooks";
import { downloadCsv } from "@/lib/export";
import type { Problem } from "@/lib/gsc/ask";
import type { BingStateAnswer } from "@/lib/bing/types";
import type { EngineDay, MergedQueryRow, SearchMetricsResponse } from "@/lib/search/types";
import { BingStatePanel } from "./bing/BingStates";
import { CompareTable, type Side } from "./bing/BingDetails";
import { BING_SERIES, ChartCard, ENGINE_SERIES, EngineNumber, Notes, Tile, Tiles } from "./bing/parts";
import { useBingRoute } from "./bing/useBing";
import { pagePath } from "./home";
import { ClicksCalendar, OpportunityMap } from "./PerformanceViews";
import { PERFORMANCE_LAYOUTS, bandOf, dayCtr, dayName, type PerformanceLayout, type Picked } from "./performance";
import { asDaily, asTopQueries, bingMissing, engineDayPoints, engineTiles, metricsUrl } from "./engineMetrics";
import { useNarrow } from "./useNarrow";
import { useViewParam } from "./useViewParam";

/**
 * Performance on Bing, or on Google and Bing together: the same page, views and tables as Google's
 * (components/dashboard/PerformanceView), from GET /api/search/metrics?engine=. In Both, each headline
 * shows the merged number with each engine's part under it ("Google 18,420 · Bing 1,940"), the daily
 * charts give each engine its own lane and scale (Bing is often a few % of Google: stacked, it was a
 * sliver whose line lay on Google's), with the smaller engine's share of each day beside them, and each
 * query shows its Google and Bing parts. Where Bing isn't there (not connected, no Bing site for the property), the
 * page says why and what to do, inline. What only Google has (Traffic Overview's Analytics sessions,
 * hourly search) stays on the Google view, and the page says so.
 */

const VIEWS: PageView<PerformanceLayout>[] = [
  { value: "overview", label: "Overview", icon: ChartLine },
  { value: "opportunities", label: "Opportunities", icon: ChartScatter },
  { value: "calendar", label: "Calendar", icon: CalendarDays },
];

const QUERY_SORT: SortColumns<MergedQueryRow> = {
  query: (r) => r.query,
  clicks: (r) => r.clicks,
  impressions: (r) => r.impressions,
  position: { value: (r) => r.position ?? Infinity, first: "asc" },
};
const DAY_SORT: SortColumns<EngineDay> = {
  day: (d) => d.date,
  clicks: (d) => d.clicks,
  impressions: (d) => d.impressions,
  ctr: dayCtr,
};

const FOCUS = "rounded-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";
const whole = (n: number) => Math.round(n).toLocaleString("en-US");
const percent = (ratio: number | null, digits = 2) => (ratio === null ? "—" : `${(ratio * 100).toFixed(digits)}%`);
const pos = (n: number | null | undefined) => (n === null || n === undefined ? "—" : n.toFixed(1));
const NO_ROWS: MergedQueryRow[] = [];
const NO_DAYS: EngineDay[] = [];

/** A merged number's two parts on one line, each with its logo: "[G] 1,284 · [B] 75". */
function Parts({ google, bing, format = whole }: { google: number | null | undefined; bing: number | null | undefined; format?: (n: number) => string }) {
  return (
    <span className="mt-0.5 flex items-center justify-end gap-1.5 text-[11px] text-ink2">
      <EngineNumber engine="google">{google === null || google === undefined ? "—" : format(google)}</EngineNumber>
      <span aria-hidden className="text-ink3">·</span>
      <EngineNumber engine="bing">{bing === null || bing === undefined ? "—" : format(bing)}</EngineNumber>
    </span>
  );
}

const queryItem = (row: MergedQueryRow, engine: "bing" | "both"): RowActionItem => ({
  source: engine === "both" ? "Top queries, Google and Bing" : "Top queries on Bing",
  title: row.query,
  fields: [
    ["Clicks", whole(row.clicks)],
    ["Impressions", whole(row.impressions)],
    ["Position", pos(row.position)],
    ...(engine === "both"
      ? ([
          ["Google clicks", row.parts.google ? whole(row.parts.google.clicks) : "—"],
          ["Bing clicks", row.parts.bing ? whole(row.parts.bing.clicks) : "—"],
          ["Google position", pos(row.parts.google?.position)],
          ["Bing position", pos(row.parts.bing?.position)],
        ] as const)
      : []),
    ["Range", "Last 28 days"],
  ],
  url: row.page || undefined,
});

export interface EngineBodyProps {
  engine: "bing" | "both";
  data: SearchMetricsResponse | null;
  state: BingStateAnswer | null;
  problem: Problem | null;
  host: string;
  layout: PerformanceLayout;
  picked: Picked | null;
  onPick: (p: Picked) => void;
  band: number | null;
  onBand: (band: number | null) => void;
  onRetry: () => void;
  busy: boolean;
}

/** The page's content for Bing or Both, from props alone (the container loads; tests render this). */
export function EnginePerformanceBody({ engine, data, state, problem, host, layout, picked, onPick, band, onBand, onRetry, busy }: EngineBodyProps) {
  const rows = data?.queries ?? NO_ROWS;
  const days = data?.daily ?? NO_DAYS;
  const inBand = useMemo(() => (band === null ? rows : rows.filter((q) => q.position !== null && bandOf(q.position) === band)), [rows, band]);
  const queries = useTableSort(inBand, QUERY_SORT);
  const dayRows = useTableSort(days, DAY_SORT);

  if (!data) {
    if (state) return <BingStatePanel inline state={state.state} host={host} reason={state.match?.reason ?? null} message={state.message} sites={state.sites} onRetry={onRetry} busy={busy} />;
    if (problem?.code === "no_permission") {
      return <EmptyState title="No access to this property" message={`Your Google account doesn't have Search Console permission for ${host}. Choose a different property from the picker at the top of the sidebar.`} />;
    }
    return <EmptyState title="Couldn't load data" message={problem?.text} />;
  }

  const both = engine === "both";
  const missing = bingMissing(data);
  const tiles = engineTiles(data);
  const metrics = data.metrics;
  const active = picked;
  const showSplit = both && !missing;

  const queryTable = (
    <section aria-label="Top Queries" className="overflow-hidden rounded-lg border border-line bg-panel">
      <div className="flex min-h-10 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-line px-4 py-1.5 text-xs">
        <h2 className="font-semibold text-ink">Top Queries</h2>
        <div className="flex flex-wrap items-center gap-2">
          {band !== null && (
            <button type="button" aria-pressed onClick={() => onBand(null)} aria-label={`Stop showing only positions ${metrics.positionBuckets[band]?.label}`} className="rn-chip">
              Positions {metrics.positionBuckets[band]?.label} <X aria-hidden />
            </button>
          )}
          <span className="text-[11px] text-ink2">
            {queries.rows.length.toLocaleString()} {queries.rows.length === 1 ? "query" : "queries"}, last 28 days{showSplit ? ", Google and Bing added together" : engine === "bing" ? ", Bing's weekly rows" : ""}
          </span>
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="rn-tbl min-w-[640px]">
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
                <tr key={row.key} className={`group ${on ? "[&>td]:bg-tint" : ""}`}>
                  <td className="min-w-[180px]">
                    <button type="button" aria-pressed={on} onClick={() => onPick({ kind: "query", key: row.query })} className={`cursor-pointer text-left hover:text-acc-ink ${FOCUS}`}>
                      <SiteText untrusted>{row.query}</SiteText>
                    </button>
                  </td>
                  <td className="text-right tabular-nums">
                    {whole(row.clicks)}
                    {showSplit && <Parts google={row.parts.google?.clicks} bing={row.parts.bing?.clicks} />}
                  </td>
                  <td className="text-right tabular-nums">
                    {whole(row.impressions)}
                    {showSplit && <Parts google={row.parts.google?.impressions} bing={row.parts.bing?.impressions} />}
                  </td>
                  <td className="text-right">
                    <span className="rn-tag tabular-nums">{pos(row.position)}</span>
                    {showSplit && <Parts google={row.parts.google?.position} bing={row.parts.bing?.position} format={(n) => n.toFixed(1)} />}
                  </td>
                  <td className="max-w-[240px]">
                    {row.page ? (
                      <a href={row.page} target="_blank" rel="noreferrer" title={row.page} className={`inline-flex max-w-full items-center gap-1.5 text-ink2 hover:text-ink ${FOCUS}`}>
                        <span className="truncate">{pagePath(row.page)}</span>
                        <ExternalLink className="h-3 w-3 shrink-0" aria-hidden />
                        <span className="sr-only">(open)</span>
                      </a>
                    ) : (
                      <span className="text-ink3">—</span>
                    )}
                  </td>
                  <RowActionsCell item={() => queryItem(row, engine)} />
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {queries.rows.length === 0 && <p className="px-4 py-8 text-center text-xs text-ink2">{band === null ? "No queries in the last 28 days." : "None of your top queries are in this band."}</p>}
    </section>
  );

  const dayTable = (
    <section aria-label="By day" className="overflow-hidden rounded-lg border border-line bg-panel">
      <div className="flex min-h-10 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-line px-4 py-1.5 text-xs">
        <h2 className="font-semibold text-ink">By day</h2>
        <span className="text-[11px] text-ink2">{showSplit ? "Google and Bing, last 28 days" : "Clicks and impressions, last 28 days"}</span>
      </div>
      <div className="overflow-x-auto">
        <table className="rn-tbl min-w-[340px]">
          <thead>
            <tr>
              <SortableTh sort={dayRows} col="day">Day</SortableTh>
              <SortableTh sort={dayRows} col="clicks" align="right" className="text-right">Clicks</SortableTh>
              <SortableTh sort={dayRows} col="impressions" align="right" className="text-right">Impr.</SortableTh>
              <SortableTh sort={dayRows} col="ctr" align="right" className="text-right">CTR</SortableTh>
            </tr>
          </thead>
          <tbody>
            {dayRows.rows.map((d) => {
              const on = active?.kind === "day" && active.key === d.date;
              return (
                <tr key={d.date} className={on ? "[&>td]:bg-tint" : undefined}>
                  <td className="whitespace-nowrap">
                    <button type="button" aria-pressed={on} onClick={() => onPick({ kind: "day", key: d.date })} className={`cursor-pointer text-left hover:text-acc-ink ${FOCUS}`}>
                      {dayName(d.date, true)}
                    </button>
                  </td>
                  <td className="text-right tabular-nums">
                    {whole(d.clicks)}
                    {showSplit && <Parts google={d.google?.clicks ?? null} bing={d.bing?.clicks ?? null} />}
                  </td>
                  <td className="text-right tabular-nums">
                    {whole(d.impressions)}
                    {showSplit && <Parts google={d.google?.impressions ?? null} bing={d.bing?.impressions ?? null} />}
                  </td>
                  <td className="text-right tabular-nums">{percent(dayCtr(d))}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );

  const positions = (
    <section aria-labelledby="engine-positions" className="min-w-0 flex-[1_1_240px] rounded-lg border border-line bg-panel px-4 py-3 text-xs">
      <h2 id="engine-positions" className="font-semibold text-ink">
        Position Distribution
      </h2>
      <p className="text-[11px] text-ink2">{showSplit ? "Queries by ranking band, both engines' positions weighted together." : "Queries by ranking band."} Pick one to filter Top Queries.</p>
      <div className="mx-auto mt-2 h-32 max-w-[13rem]">
        <DonutChart labels={metrics.positionBuckets.map((b) => b.label)} data={metrics.positionBuckets.map((b) => b.count)} />
      </div>
      <div role="group" aria-label="Show only one ranking band" className="mt-3 flex flex-wrap justify-center gap-1.5">
        {metrics.positionBuckets.map((b, i) => (
          <button key={b.label} type="button" aria-pressed={band === i} onClick={() => onBand(band === i ? null : i)} className="rn-chip">
            {b.label} <span className="text-ink3 tabular-nums">{b.count.toLocaleString()}</span>
          </button>
        ))}
      </div>
    </section>
  );

  return (
    <div aria-busy={busy || undefined} className={`flex flex-col gap-3 ${busy ? "opacity-70 transition-opacity motion-reduce:transition-none" : ""}`}>
      {missing && data.bing && data.bing.state !== "ok" && (
        <BingStatePanel inline state={data.bing.state} host={host} message={data.bing.message} onRetry={onRetry} busy={busy} />
      )}
      {missing && <p className="-mt-1 text-xs text-ink2">Only Google is shown below until Bing is there.</p>}

      <Tiles label="Totals">
        {tiles.map((t) => (
          <Tile
            key={t.key}
            label={t.label}
            mark={engine === "bing" ? <BrandIcon name="bing" size={14} showTitle={false} /> : undefined}
            value={t.text}
            delta={t.delta}
            lowerIsBetter={t.lowerIsBetter}
            deltaTitle={showSplit ? (t.deltaWords ?? undefined) : undefined}
            under={
              showSplit && t.split ? (
                <EngineSplit google={t.split.google} bing={t.split.bing} format={t.format} bar={t.adds} label={t.label} />
              ) : t.key === "position" ? (
                "lower is better"
              ) : engine === "bing" ? (
                t.key === "clicks" ? "Bing's daily totals, Copilot chat included" : undefined
              ) : undefined
            }
          />
        ))}
      </Tiles>

      {layout === "opportunities" ? (
        <>
          <OpportunityMap queries={asTopQueries(inBand)} picked={active} onPick={onPick} />
          {queryTable}
        </>
      ) : layout === "calendar" ? (
        <>
          <ClicksCalendar daily={asDaily(days)} picked={active} onPick={onPick} />
          {dayTable}
        </>
      ) : (
        <>
          {showSplit ? (
            <>
              <div className="flex flex-wrap gap-3">
                <ChartCard id="engine-clicks" className="flex-[1_1_320px]" title="Clicks by engine" note="Daily, each engine on its own scale">
                  <Lanes points={engineDayPoints(days, "clicks")} series={ENGINE_SERIES} label="Clicks per day, Google and Bing" unit="clicks" height={192} />
                </ChartCard>
                <ChartCard id="engine-impressions" className="flex-[1_1_320px]" title="Impressions by engine" note="Daily, each engine on its own scale">
                  <Lanes points={engineDayPoints(days, "impressions")} series={ENGINE_SERIES} label="Impressions per day, Google and Bing" unit="impressions" height={192} />
                </ChartCard>
              </div>
              <div className="flex flex-wrap gap-3">
                <ChartCard id="engine-share" className="flex-[2_1_420px]" title="Share of clicks" note="The smaller engine's share of each day's clicks">
                  <Lanes mode="share" points={engineDayPoints(days, "clicks")} series={ENGINE_SERIES} label="Share of clicks by search engine" unit="clicks" height={170} />
                </ChartCard>
                {positions}
              </div>
            </>
          ) : (
            <div className="flex flex-wrap gap-3">
              <ChartCard id="engine-clicks" className="flex-[1_1_280px]" title={engine === "bing" ? <><BrandIcon name="bing" size={14} showTitle={false} /> Clicks per day</> : "Clicks per day"} note="Last 28 days">
                <AreaChart points={asDaily(days)} series={[{ key: "clicks", label: engine === "bing" ? "Bing clicks" : "Clicks", color: engine === "bing" ? BING_SERIES.color : "var(--s1)" }]} height={170} />
              </ChartCard>
              <ChartCard id="engine-impressions" className="flex-[1_1_280px]" title={engine === "bing" ? <><BrandIcon name="bing" size={14} showTitle={false} /> Impressions per day</> : "Impressions per day"} note="Last 28 days">
                <AreaChart points={asDaily(days)} series={[{ key: "impressions", label: engine === "bing" ? "Bing impressions" : "Impressions", color: engine === "bing" ? BING_SERIES.color : "var(--s1)" }]} height={170} />
              </ChartCard>
              {positions}
            </div>
          )}

          <div className="flex flex-wrap items-start gap-3">
            <div className="min-w-0 flex-[2_1_640px]">{queryTable}</div>
            <div className="min-w-0 flex-[1_1_340px]">{dayTable}</div>
          </div>

          <p className="flex items-start gap-2 text-xs text-ink2">
            <Info aria-hidden className="mt-0.5 size-3.5 shrink-0 text-ink3" />
            <span>Traffic Overview (Google Analytics sessions) and hourly search come from Google only: switch to Google to see them.</span>
          </p>
        </>
      )}
      <Notes notes={data.notes.filter((n) => n.id !== "bing_missing")} />
    </div>
  );
}

/** The details panel in Bing or Both: one query or one day on each engine. */
export function EngineDetails({ picked, data, onClose }: { picked: Picked; data: SearchMetricsResponse; onClose?: () => void }) {
  const both = data.engine === "both";
  const wrap = "text-xs [&>section]:border-b [&>section]:border-line [&>section]:px-4 [&>section]:py-3 [&>section:last-child]:border-b-0";
  const head = (kind: string, title: ReactNode) => (
    <section className="flex items-start justify-between gap-2">
      <div className="min-w-0">
        <p className="text-[11px] text-ink2">{kind}</p>
        <p className="text-[13px] leading-5 font-semibold text-ink [overflow-wrap:anywhere]">{title}</p>
      </div>
      {onClose && (
        <button type="button" onClick={onClose} aria-label="Close this panel" title="Close" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm -mr-2">
          <X aria-hidden />
        </button>
      )}
    </section>
  );

  if (picked.kind === "day") {
    const d = data.daily.find((x) => x.date === picked.key);
    if (!d) return null;
    const side = (p: { clicks: number; impressions: number } | null): Side | null => (p ? { clicks: p.clicks, impressions: p.impressions, ctr: p.impressions ? p.clicks / p.impressions : null, position: null } : null);
    return (
      <div className={wrap}>
        {head("Day", dayName(d.date, true))}
        <section>
          <h2 className="mb-2 font-semibold text-ink">{both ? "Google and Bing" : "Bing"}</h2>
          <CompareTable label="This day on each engine" google={both ? side(d.google) : undefined} bing={side(d.bing)} both={both ? side(d) : undefined} note="One day. Bing's daily totals include Copilot chat." />
        </section>
        <section>
          <h2 className="mb-1.5 font-semibold text-ink">Actions</h2>
          <RowActions
            alwaysVisible
            size="md"
            className="-ml-2"
            item={() => ({ source: "Search performance", title: dayName(d.date, true), fields: [["Clicks", whole(d.clicks)], ["Impressions", whole(d.impressions)], ["CTR", percent(dayCtr(d))]] })}
          />
        </section>
      </div>
    );
  }

  const row = data.queries.find((q) => q.query === picked.key);
  if (!row) return null;
  const side = (p: MergedQueryRow["parts"]["google"]): Side | null => (p ? { clicks: p.clicks, impressions: p.impressions, ctr: p.ctr, position: p.position } : null);
  return (
    <div className={wrap}>
      {head("Query", <SiteText untrusted>{row.query}</SiteText>)}
      <section>
        <h2 className="mb-2 font-semibold text-ink">{both ? "Google and Bing" : "Bing"}</h2>
        <CompareTable
          label="This query on each engine"
          google={both ? side(row.parts.google) : undefined}
          bing={side(row.parts.bing)}
          both={both ? { clicks: row.clicks, impressions: row.impressions, ctr: row.ctr, position: row.position } : undefined}
          note={both ? "Both: clicks and impressions added, CTR from the sums, position weighted by impressions." : "Bing's weekly rows for the last 28 days."}
        />
      </section>
      {row.page && (
        <section>
          <h2 className="mb-2.5 font-semibold text-ink">Page</h2>
          <a href={row.page} target="_blank" rel="noreferrer" className={`flex items-start gap-2 rounded-md bg-raise px-2.5 py-2 text-ink hover:text-acc-ink ${FOCUS}`}>
            <SiteIcon site={row.page} className="mt-px" />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{row.page}</span>
            <ExternalLink className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
          </a>
        </section>
      )}
      <section>
        <h2 className="mb-1.5 font-semibold text-ink">Actions</h2>
        <RowActions alwaysVisible size="md" className="-ml-2" item={() => queryItem(row, both ? "both" : "bing")} />
        <Link href={`/geo/query-fan-out/keyword?q=${encodeURIComponent(row.query)}`} className="rn-btn mt-2 w-full">
          Open in Query Fan-Out
        </Link>
      </section>
    </div>
  );
}

/** Performance for Bing or Both: loads GET /api/search/metrics?engine= and lays out the page. */
export function EnginePerformance({ engine, engineToggle }: { engine: "bing" | "both"; engineToggle: ReactNode }) {
  const { selected, loading: propertiesLoading } = useProperty();
  const route = useBingRoute<SearchMetricsResponse>(
    (site) => metricsUrl(engine, site),
    "We couldn't fetch the search numbers for this property. Try Refresh, or pick another property at the top of the sidebar.",
  );
  const data = route.data;
  const [layout, setLayout] = useViewParam(PERFORMANCE_LAYOUTS, "overview");
  const narrow = useNarrow();
  const [picked, setPicked] = useState<Picked | null>(null);
  const [band, setBand] = useState<number | null>(null);
  const siteUrl = selected?.siteUrl ?? null;
  const host = selected?.displayName ?? siteUrl ?? "this property";

  useEffect(() => {
    void Promise.resolve().then(() => {
      setPicked(null);
      setBand(null);
    });
  }, [siteUrl, engine]);

  const rows = data?.queries ?? NO_ROWS;
  const query = picked?.kind === "query" ? rows.find((q) => q.query === picked.key) : undefined;
  const day = picked?.kind === "day" ? data?.daily.find((d) => d.date === picked.key) : undefined;
  const shown: Picked | null = day ? { kind: "day", key: day.date } : query ? { kind: "query", key: query.query } : !narrow && rows[0] ? { kind: "query", key: rows[0].query } : null;

  const name = `${(host ?? "site").replace(/[^\w.-]+/g, "-")}-${engine}`;
  const exportCsv = () => {
    if (!data) return;
    if (layout === "calendar") {
      downloadCsv(`${name}-clicks-by-day`, ["Day", "Clicks", "Impressions", "CTR", "Google clicks", "Bing clicks"], data.daily.map((d) => [d.date, d.clicks, d.impressions, percent(dayCtr(d)), d.google?.clicks ?? "", d.bing?.clicks ?? ""]));
    } else {
      downloadCsv(
        `${name}-top-queries`,
        ["Query", "Clicks", "Impressions", "Position", "Google clicks", "Bing clicks", "Google position", "Bing position", "Page"],
        data.queries.map((q) => [q.query, q.clicks, q.impressions, q.position === null ? "" : Number(q.position.toFixed(1)), q.parts.google?.clicks ?? "", q.parts.bing?.clicks ?? "", q.parts.google?.position == null ? "" : Number(q.parts.google.position.toFixed(1)), q.parts.bing?.position == null ? "" : Number(q.parts.bing.position.toFixed(1)), q.page]),
      );
    }
  };
  const label = engine === "both" ? "Google and Bing" : "Bing";

  return (
    <>
      {data && (
        <PageTools
          views={VIEWS}
          view={layout}
          onView={setLayout}
          onExport={exportCsv}
          exportLabel={layout === "calendar" ? "Export days as CSV" : "Export queries as CSV"}
          ask={
            // The engine is written out, not filled in: only the site's name comes from data.
            engine === "both"
              ? `What stands out in the last 28 days of search performance on Google and Bing for ${host}, and what should I work on first?`
              : `What stands out in the last 28 days of search performance on Bing for ${host}, and what should I work on first?`
          }
        />
      )}
      <Frame
        title="Search performance"
        subtitle={
          <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <span>Clicks, impressions, CTR and position on {label} for</span>
            {selected ? (
              <Site site={selected.siteUrl} className="font-semibold text-ink">
                {host}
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
            <button type="button" onClick={route.refresh} disabled={route.refreshing || !selected} className="rn-btn rn-btn-pri">
              <RefreshCw className={route.refreshing ? "animate-spin motion-reduce:animate-none" : undefined} aria-hidden /> Refresh
            </button>
          </>
        }
        inspector={shown && data ? <EngineDetails picked={shown} data={data} onClose={narrow ? () => setPicked(null) : undefined} /> : null}
        inspectorLabel="Details"
      >
        {selected || propertiesLoading ? (
          route.loading && !data && !route.state ? (
            <div role="status" aria-label={`Loading search performance on ${label}`} className="flex flex-col gap-3">
              {engine === "bing" && <p className="text-xs text-ink2">Fetching from Bing, about 10 seconds the first time.</p>}
              <div className="h-16 animate-pulse rounded-lg bg-raise motion-reduce:animate-none" />
              <div className="flex flex-wrap gap-3">
                <div className="h-60 flex-[1_1_320px] animate-pulse rounded-lg bg-raise motion-reduce:animate-none" />
                <div className="h-60 flex-[1_1_320px] animate-pulse rounded-lg bg-raise motion-reduce:animate-none" />
              </div>
            </div>
          ) : (
            <EnginePerformanceBody
              engine={engine}
              data={data}
              state={route.state}
              problem={route.problem}
              host={host}
              layout={layout}
              picked={shown}
              onPick={setPicked}
              band={band}
              onBand={setBand}
              onRetry={route.state?.state === "failed" ? route.retry : route.refresh}
              busy={route.refreshing}
            />
          )
        ) : (
          <EmptyState />
        )}
      </Frame>
    </>
  );
}
