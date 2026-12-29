"use client";

import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { TrendItem, TrendSource } from "@/lib/trends/types";
import { SortableTh, useTableSort } from "@/components/ui/SortableTh";
import { trendActionItem, type TrendContext } from "./trendActions";
import { ItemActions, ItemTitle, Publisher, isPicked, type Picking } from "./parts";
import { WhyPopular } from "./WhyPopular";

/**
 * The table view of the Trends tab (the alternative to the card grid).
 *
 * Paginated client-side at 25 rows — the Google Trends response can run to a few
 * hundred terms and every row mounts a lazy "Why it's popular" disclosure.
 * `showSource` is only on for mixed result sets; the Trends tab is single-source.
 *
 * Add to notes / Copy / Ask AI sit at the end of the existing Actions cell rather than in a
 * second, unlabelled actions column; `context` is what produced the list (see TrendContext).
 */

const PAGE_SIZE = 25;

const SOURCE_LABELS: Record<TrendSource, string> = {
  trends: "Trends",
  news: "News",
  x: "X",
  youtube: "YouTube",
  rss: "RSS",
};

export function TrendsTable({
  items,
  country,
  showSource,
  onAnalyze,
  context,
  selected,
  onSelect,
}: Picking & {
  items: TrendItem[];
  country: string;
  showSource: boolean;
  onAnalyze: (item: TrendItem) => void;
  context?: TrendContext;
}) {
  const [page, setPage] = useState(0);
  // "#" is the trend's place in the source's own ranking, so it stays with the trend when another
  // column reorders the list, and sorting by it puts the source's order back.
  const rank = useMemo(() => new Map(items.map((item, i) => [item.id, i + 1])), [items]);
  const sortColumns = useMemo(
    () => ({
      rank: { value: (t: TrendItem) => rank.get(t.id) ?? null, first: "asc" as const },
      trend: (t: TrendItem) => t.title,
      source: (t: TrendItem) => SOURCE_LABELS[t.source] ?? t.source,
      // metricValue is the number behind "12,000+ searches"; a source without one sorts by its text.
      signal: (t: TrendItem) => t.metricValue ?? t.metric ?? null,
    }),
    [rank],
  );
  const sort = useTableSort(items, sortColumns, { onSort: () => setPage(0) });
  const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  const visible = sort.rows.slice(current * PAGE_SIZE, current * PAGE_SIZE + PAGE_SIZE);

  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-hidden rounded-lg border border-line bg-panel">
        <div className="overflow-x-auto">
          <table className="rn-tbl min-w-[640px]">
            <thead>
              <tr>
                <SortableTh sort={sort} col="rank" className="w-12">
                  <span aria-hidden>#</span>
                  <span className="sr-only">Rank</span>
                </SortableTh>
                <SortableTh sort={sort} col="trend">Trend</SortableTh>
                {showSource && (
                  <SortableTh sort={sort} col="source" className="w-20">
                    Source
                  </SortableTh>
                )}
                <SortableTh sort={sort} col="signal" className="w-36">
                  Signal
                </SortableTh>
                <th scope="col" className="w-60 text-right">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody>
              {visible.map((item) => (
                <tr key={item.id} className={`group align-top ${isPicked(item, selected) ? "[&>td]:bg-tint" : ""}`}>
                  <td className="text-ink2 tabular-nums">{rank.get(item.id)}</td>
                  <td>
                    <ItemTitle item={item} selected={selected} onSelect={onSelect} className="line-clamp-2 font-medium" />
                    <div className="flex flex-wrap items-start gap-x-2.5">
                      {item.subtitle && <Publisher name={item.subtitle} url={item.related?.[0]?.url ?? item.url} className="h-6 text-[11px] text-ink2" />}
                      <WhyPopular item={item} country={country} />
                    </div>
                  </td>
                  {showSource && (
                    <td>
                      <span className="rn-tag">{SOURCE_LABELS[item.source] ?? item.source}</span>
                    </td>
                  )}
                  <td className="whitespace-nowrap text-ink2 tabular-nums">{item.metric || "—"}</td>
                  <td>
                    <ItemActions item={item} onAnalyze={onAnalyze} actionItem={() => trendActionItem(item, context ?? { country }, rank.get(item.id))} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {pages > 1 && (
        <div className="flex items-center justify-between gap-2 text-xs text-ink2">
          <span role="status">
            {current * PAGE_SIZE + 1}–{Math.min((current + 1) * PAGE_SIZE, items.length)} of {items.length}
          </span>
          <div className="flex gap-1">
            <button type="button" aria-label="Previous page" title="Previous page" disabled={current === 0} onClick={() => setPage(current - 1)} className="rn-btn rn-btn-icon rn-btn-sm">
              <ChevronLeft aria-hidden />
            </button>
            <button type="button" aria-label="Next page" title="Next page" disabled={current >= pages - 1} onClick={() => setPage(current + 1)} className="rn-btn rn-btn-icon rn-btn-sm">
              <ChevronRight aria-hidden />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
