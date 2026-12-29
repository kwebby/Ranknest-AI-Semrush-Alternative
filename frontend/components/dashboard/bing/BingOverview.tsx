"use client";

import { useMemo } from "react";
import { AreaChart } from "@/components/charts/Viz";
import { Dumbbell, Lanes, Waffle } from "@/components/charts/engines";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { SiteText } from "@/components/v2/SiteIcon";
import type { BingMetricsResponse, BingQueryRow } from "@/lib/bing/types";
import { queryKey } from "@/lib/search/keys";
import type { SearchMetricsResponse } from "@/lib/search/types";
import { BING_SERIES, ChartCard, ENGINE_SERIES, FOCUS, GOOGLE_SERIES, Panel, Tile, Tiles } from "./parts";
import { bingShare, chartDays, daysIn, engineClicks, percent, position, positionRows, shareDays, whole, windowWords, type BingPicked } from "./bing";

/**
 * The Bing page's Overview: the headline numbers (clicks, impressions, CTR, average position from the
 * top queries, Bing's share of all search clicks), Bing's daily clicks and impressions in two panels,
 * each engine's share of clicks day by day, the period's clicks as a waffle, and the top queries beside
 * a dumbbell of each one's position on Google and on Bing.
 */

const QUERY_SORT: SortColumns<BingQueryRow> = {
  query: (r) => r.query,
  clicks: (r) => r.clicks,
  impressions: (r) => r.impressions,
  position: { value: (r) => r.position ?? Infinity, first: "asc" },
};

/** Where the comparison with Google comes from, and why it may be missing. */
export interface Comparison {
  both: SearchMetricsResponse | null;
  /** Words for when Google's side couldn't be had ("Google isn't connected"). null while it loads or when it's there. */
  missing: string | null;
  loading: boolean;
}

export function ComparisonMissing({ comparison }: { comparison: Comparison }) {
  return (
    <p className="py-6 text-center text-xs text-ink2">
      {comparison.loading ? "Loading Google's numbers to compare…" : (comparison.missing ?? "Google's numbers aren't available to compare.")}
    </p>
  );
}

export function BingOverview({ bing, comparison, picked, onPick }: { bing: BingMetricsResponse; comparison: Comparison; picked: BingPicked | null; onPick: (p: BingPicked) => void }) {
  const { both } = comparison;
  const days = useMemo(() => daysIn(bing.daily, bing.window.cur), [bing.daily, bing.window.cur]);
  const clicks = engineClicks(both);
  const share = bingShare(clicks);
  const prevShare = both?.parts.google && both.parts.bing ? bingShare({ google: both.parts.google.previous.clicks, bing: both.parts.bing.previous.clicks }) : null;
  const shareDelta = share !== null && prevShare ? ((share - prevShare) / prevShare) * 100 : null;
  const queries = useTableSort(bing.topQueries.slice(0, 25), QUERY_SORT);
  const rows = useMemo(() => positionRows(both?.queries ?? [], 25), [both]);
  const period = windowWords(bing.window.cur);

  return (
    <>
      <Tiles label="Bing totals">
        <Tile label="Clicks" mark={<BrandIcon name="bing" size={14} showTitle={false} />} value={whole(bing.totals.clicks)} delta={bing.delta.clicks} under="Daily totals, Copilot chat included" />
        <Tile label="Impressions" value={whole(bing.totals.impressions)} delta={bing.delta.impressions} under={`${period}`} />
        <Tile label="CTR" value={percent(bing.totals.ctr)} delta={bing.delta.ctr} under="Clicks ÷ impressions" />
        <Tile
          label="Avg position"
          value={position(bing.totals.position)}
          delta={bing.delta.position}
          lowerIsBetter
          under="From top queries · whole numbers from Bing"
        />
        <Tile
          label="Share of clicks"
          value={share === null ? "—" : percent(share, 1)}
          delta={share === null ? undefined : shareDelta}
          under={share === null ? (comparison.loading ? "Loading Google's clicks…" : "Needs Google's clicks") : `Bing's part of ${whole(clicks.google! + clicks.bing!)} search clicks`}
        />
      </Tiles>

      <div className="flex flex-wrap gap-3">
        <ChartCard id="bing-daily-clicks" className="flex-[1_1_320px]" title={<><BrandIcon name="bing" size={14} showTitle={false} /> Clicks per day</>} note={`Bing, ${period}`}>
          <AreaChart points={chartDays(days)} series={[{ key: "clicks", label: "Bing clicks", color: BING_SERIES.color }]} height={150} />
        </ChartCard>
        <ChartCard id="bing-daily-impressions" className="flex-[1_1_320px]" title={<><BrandIcon name="bing" size={14} showTitle={false} /> Impressions per day</>} note={`Bing, ${period}`}>
          <AreaChart points={chartDays(days)} series={[{ key: "impressions", label: "Bing impressions", color: BING_SERIES.color }]} height={170} />
        </ChartCard>
      </div>

      <div className="flex flex-wrap gap-3">
        <ChartCard id="bing-share" className="flex-[2_1_420px]" title="Share of search clicks, day by day" note="Bing's share of each day's clicks, Google has the rest">
          {both && both.parts.bing ? (
            <Lanes mode="share" points={shareDays(both.daily)} series={ENGINE_SERIES} label="Share of clicks by search engine" unit="clicks" height={170} />
          ) : (
            <ComparisonMissing comparison={comparison} />
          )}
        </ChartCard>
        <ChartCard id="bing-waffle" className="flex-[1_1_260px]" title="Clicks by engine" note={`${period}, one square is 1%`}>
          {clicks.google !== null && clicks.bing !== null ? (
            <Waffle
              items={[
                { key: "google", label: GOOGLE_SERIES.label, value: clicks.google, color: GOOGLE_SERIES.color, icon: GOOGLE_SERIES.icon },
                { key: "bing", label: BING_SERIES.label, value: clicks.bing, color: BING_SERIES.color, icon: BING_SERIES.icon },
              ]}
              label="Search clicks by engine"
              unit="clicks"
              size={150}
            />
          ) : (
            <ComparisonMissing comparison={comparison} />
          )}
        </ChartCard>
      </div>

      <div className="flex flex-wrap items-stretch gap-3">
        <Panel title="Top queries on Bing" note={bing.window.label} className="flex-[1_1_420px]" bodyClassName="max-h-[372px] overflow-y-auto">
          <div className="overflow-x-auto">
            <table className="rn-tbl min-w-[400px]">
              <thead>
                <tr>
                  <SortableTh sort={queries} col="query">Query</SortableTh>
                  <SortableTh sort={queries} col="clicks" align="right" className="text-right">Clicks</SortableTh>
                  <SortableTh sort={queries} col="impressions" align="right" className="text-right">Impr.</SortableTh>
                  <SortableTh sort={queries} col="position" align="right" className="text-right">Pos.</SortableTh>
                </tr>
              </thead>
              <tbody>
                {queries.rows.map((q) => {
                  const on = picked?.kind === "query" && queryKey(picked.key) === queryKey(q.query);
                  return (
                    <tr key={q.query} className={on ? "[&>td]:bg-tint" : undefined}>
                      <td className="min-w-[160px]">
                        <button type="button" aria-pressed={on} onClick={() => onPick({ kind: "query", key: q.query })} className={`cursor-pointer text-left hover:text-acc-ink ${FOCUS}`}>
                          <SiteText untrusted>{q.query}</SiteText>
                        </button>
                      </td>
                      <td className="text-right tabular-nums">{whole(q.clicks)}</td>
                      <td className="text-right tabular-nums">{whole(q.impressions)}</td>
                      <td className="text-right">
                        <span className="rn-tag tabular-nums">{position(q.position)}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {queries.rows.length === 0 && <p className="px-4 py-8 text-center text-xs text-ink2">Bing has no query rows for this period.</p>}
        </Panel>
        <ChartCard
          id="bing-dumbbell"
          className="flex-[1_1_380px]"
          title="Position on Google and on Bing"
          note="Your top queries on either engine, biggest gap first. Lower is better."
        >
          {both && both.parts.bing ? (
            <Dumbbell
              rows={rows}
              series={ENGINE_SERIES}
              label="Each top query's position on Google and on Bing"
              lowerIsBetter
              missing={(name) => `not in ${name}'s top queries`}
              labelHeader="Query"
              maxHeight={300}
              picked={picked?.kind === "query" ? queryKey(picked.key) : null}
              onPick={(row) => onPick({ kind: "query", key: row.label })}
              format={(v) => v.toFixed(1)}
            />
          ) : (
            <ComparisonMissing comparison={comparison} />
          )}
        </ChartCard>
      </div>
    </>
  );
}
