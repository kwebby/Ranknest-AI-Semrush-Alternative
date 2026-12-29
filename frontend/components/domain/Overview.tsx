"use client";

import { useMemo, type ReactNode } from "react";
import { AreaChart, PALETTE } from "@/components/charts/Viz";
import { RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import { Figure, Figures, Panel } from "@/components/reports/kit";
import { Change, Pick, SIX, TableExport, pickedRow, type Picked } from "@/components/serp/parts";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { compactNumber, formatNumber } from "@/lib/gsc/core";
import type { DomainHistoryPoint, DomainOverview } from "@/lib/domain/types";
import { monthItem } from "./items";
import { DistBar } from "./marks";

/** Competitor Analysis' Overview tab. All of it comes with the report, so nothing here loads anything. */

export interface PickProps {
  picked: string | null;
  onPick: (picked: Picked) => void;
}

function Card({ title, info, children }: { title: string; info?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-3 rounded-lg border border-line bg-panel px-4 py-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h3 className="font-semibold text-ink">{title}</h3>
        {info && <span className="flex items-center gap-2 text-[11px] text-ink2">{info}</span>}
      </div>
      {children}
    </section>
  );
}

const NotEnough = () => <p className="py-8 text-center text-xs text-ink2">Not enough history yet.</p>;

const MONTH_SORT: SortColumns<DomainHistoryPoint> = {
  month: (p) => p.date,
  traffic: (p) => p.etv,
  keywords: (p) => p.count,
  paid: (p) => p.paidEtv,
};

/** The numbers behind both charts, newest month first. */
function MonthTable({ history, target, picked, onPick }: { history: DomainHistoryPoint[]; target: string } & PickProps) {
  const newest = useMemo(() => [...history].reverse(), [history]);
  const sort = useTableSort(newest, MONTH_SORT);
  return (
    <Panel
      title="Month by month"
      subtitle="The numbers behind these charts"
      actions={
        <TableExport
          name={`organic-history-${target}`}
          label="Export months as CSV"
          getData={() => ({
            headers: ["month", "traffic_etv", "keywords", "paid_traffic_etv"],
            rows: history.map((p) => [p.date, Math.round(p.etv), p.count, Math.round(p.paidEtv)]),
          })}
        />
      }
    >
      {/* Its own scroll box: two years of months would push the positions below far down the page. */}
      <div className="max-h-[310px] overflow-y-auto">
        <table className="rn-tbl">
          <thead>
            <tr>
              <SortableTh sort={sort} col="month">Month</SortableTh>
              <SortableTh sort={sort} col="traffic" align="right" className="text-right">Organic traffic</SortableTh>
              <SortableTh sort={sort} col="keywords" align="right" className="text-right">Organic keywords</SortableTh>
              <SortableTh sort={sort} col="paid" align="right" className="text-right">Paid traffic</SortableTh>
              <RowActionsHeader />
            </tr>
          </thead>
          <tbody>
            {sort.rows.map((p) => {
              const id = `m:${p.date}`;
              const on = picked === id;
              return (
                <tr key={p.date} className={`group ${pickedRow(on)}`}>
                  <td>
                    <Pick on={on} onPick={() => onPick({ id, kind: "Month", site: target, item: monthItem(p, target) })}>
                      {p.date}
                    </Pick>
                  </td>
                  <td className="text-right font-medium">{formatNumber(Math.round(p.etv))}</td>
                  <td className="text-right">{formatNumber(p.count)}</td>
                  <td className="text-right">{formatNumber(Math.round(p.paidEtv))}</td>
                  <RowActionsCell item={() => monthItem(p, target)} />
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

export function OverviewTab({ overview, ...pick }: { overview: DomainOverview } & PickProps) {
  const { etvDelta, kwDelta, hist } = useMemo(() => {
    const h = overview.history;
    const deltaOf = (key: "etv" | "count") => {
      if (h.length < 2) return null;
      const now = h[h.length - 1][key];
      const then = h[0][key];
      return then ? Math.round(((now - then) / then) * 100) : null;
    };
    return { etvDelta: deltaOf("etv"), kwDelta: deltaOf("count"), hist: h };
  }, [overview.history]);
  const since = hist.length ? `Since ${hist[0].date}` : "";

  return (
    <>
      <div className={SIX}>
        <Figures label="Totals">
          <Figure label="Authority" hint="est. 0–100">
            {overview.authority != null ? String(overview.authority) : "—"}
          </Figure>
          <Figure
            label="Organic Traffic"
            hint={
              <span className="flex flex-wrap gap-x-2">
                visits / mo <Change delta={etvDelta} since={since} />
              </span>
            }
          >
            {compactNumber(overview.organicTraffic)}
          </Figure>
          <Figure label="Organic Keywords" hint={<Change delta={kwDelta} since={since} />}>
            {compactNumber(overview.organicKeywords)}
          </Figure>
          <Figure label="Traffic Cost" hint="value in PPC">{`$${compactNumber(overview.trafficCost)}`}</Figure>
          <Figure label="Paid Traffic" hint={`${formatNumber(overview.paidKeywords)} paid kw`}>
            {compactNumber(overview.paidTraffic)}
          </Figure>
          <Figure label="Backlinks" hint={`${compactNumber(overview.referringDomains)} ref domains`}>
            {compactNumber(overview.backlinks)}
          </Figure>
        </Figures>
      </div>

      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,340px),1fr))] gap-3">
        <Card
          title="Organic Traffic"
          info={
            <>
              over time <Change delta={etvDelta} since={since} />
            </>
          }
        >
          {hist.length > 1 ? (
            <AreaChart points={hist} series={[{ key: "etv", color: PALETTE[0], label: "Traffic" }]} height={170} />
          ) : (
            <NotEnough />
          )}
        </Card>
        <Card
          title="Organic Keywords"
          info={
            <>
              over time <Change delta={kwDelta} since={since} />
            </>
          }
        >
          {hist.length > 1 ? (
            <AreaChart points={hist} series={[{ key: "count", color: PALETTE[0], label: "Keywords" }]} height={170} />
          ) : (
            <NotEnough />
          )}
        </Card>
      </div>

      {hist.length > 0 && <MonthTable history={hist} target={overview.target} {...pick} />}

      <Card title="Position Distribution" info={`${formatNumber(overview.organicKeywords)} keywords`}>
        <DistBar dist={overview.dist} legend />
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {(
            [
              ["New", overview.movers.neu],
              ["Improved", overview.movers.up],
              ["Declined", overview.movers.down],
              ["Lost", overview.movers.lost],
            ] as const
          ).map(([label, value]) => (
            <div key={label} className="rounded-md bg-raise px-3 py-2">
              <dt className="text-[11px] leading-4 text-ink2">{label}</dt>
              <dd className="text-[13px] font-semibold text-ink">{formatNumber(value)}</dd>
            </div>
          ))}
        </dl>
      </Card>
    </>
  );
}
