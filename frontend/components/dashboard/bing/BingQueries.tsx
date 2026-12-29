"use client";

import { useMemo, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Download, Loader2, Minus, Plus } from "lucide-react";
import { QuadrantScatter } from "@/components/charts/engines";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { downloadCsv } from "@/lib/export";
import { queryKey, pageKey } from "@/lib/search/keys";
import type { BingMetricsResponse, BingPageRow, BingQueryRow } from "@/lib/bing/types";
import { pagePath } from "../home";
import { ComparisonMissing, type Comparison } from "./BingOverview";
import { ChartCard, FOCUS, Panel } from "./parts";
import { QUADRANT_NAMES, QUADRANT_SPLIT, change, pagesCsv, percent, plural, position, quadrantQueries, quadrantScope, whole, type BingPicked } from "./bing";

/**
 * Queries & pages: Bing's top queries and top pages for the period, each with clicks, impressions, CTR,
 * position, click position and the change against the 28 days before; the pages behind the top 25
 * queries (they arrive in the background the first time); and a quadrant of each query's position on
 * Google against Bing.
 */

const QUERY_SORT: SortColumns<BingQueryRow> = {
  query: (r) => r.query,
  clicks: (r) => r.clicks,
  impressions: (r) => r.impressions,
  ctr: (r) => r.ctr,
  position: { value: (r) => r.position ?? Infinity, first: "asc" },
  clickPosition: { value: (r) => r.clickPosition ?? Infinity, first: "asc" },
  change: (r) => r.clicks - r.previous.clicks,
};
const PAGE_SORT: SortColumns<BingPageRow> = {
  page: (r) => r.page,
  clicks: (r) => r.clicks,
  impressions: (r) => r.impressions,
  ctr: (r) => r.ctr,
  position: { value: (r) => r.position ?? Infinity, first: "asc" },
  clickPosition: { value: (r) => r.clickPosition ?? Infinity, first: "asc" },
  change: (r) => r.clicks - r.previous.clicks,
};

/** A change in clicks, with an arrow and the word, never colour alone. */
export function Change({ current, previous }: { current: number; previous: number }) {
  const c = change(current, previous);
  const icon = c.dir === "up" ? <ArrowUp aria-hidden className="h-3 w-3" /> : c.dir === "down" ? <ArrowDown aria-hidden className="h-3 w-3" /> : c.dir === "new" ? <Plus aria-hidden className="h-3 w-3" /> : <Minus aria-hidden className="h-3 w-3" />;
  const tone = c.dir === "up" || c.dir === "new" ? "text-acc-ink" : c.dir === "down" ? "text-danger" : "text-ink2";
  return (
    <span title={`${whole(previous)} clicks in the 28 days before`} className={`inline-flex items-center justify-end gap-0.5 whitespace-nowrap tabular-nums ${tone}`}>
      {icon}
      <span className="sr-only">{c.dir === "up" ? "up" : c.dir === "down" ? "down" : ""} </span>
      {c.text}
    </span>
  );
}

function Th({ children, sort, col }: { children: ReactNode; sort: Parameters<typeof SortableTh>[0]["sort"]; col: string }) {
  return (
    <SortableTh sort={sort} col={col} align="right" className="text-right">
      {children}
    </SortableTh>
  );
}

export function BingQueries({
  bing,
  comparison,
  picked,
  onPick,
}: {
  bing: BingMetricsResponse;
  comparison: Comparison;
  picked: BingPicked | null;
  onPick: (p: BingPicked) => void;
}) {
  const queries = useTableSort(bing.topQueries, QUERY_SORT);
  const pages = useTableSort(bing.topPages, PAGE_SORT);
  const quadrant = useMemo(() => quadrantQueries(comparison.both?.queries ?? []), [comparison.both]);
  const loadingPages = bing.queryPages === "loading";
  const name = bing.property.displayName.replace(/[^\w.-]+/g, "-");

  const pagesNote =
    bing.queryPages === "loading" ? (
      <span className="inline-flex items-center gap-1.5">
        <Loader2 aria-hidden className="size-3 animate-spin motion-reduce:animate-none" /> Loading pages from Bing…
      </span>
    ) : bing.queryPages === "failed" ? (
      "Bing's pages for the top queries couldn't be read this time. They're asked for again after an hour."
    ) : bing.queryPages === "partial" ? (
      `Pages shown for ${plural(bing.topQueries.filter((q) => q.pages).length, "query", "queries")}; Bing stopped before the other ${whole(bing.queryPagesMissing?.length ?? 0)}, asked for again after an hour`
    ) : (
      "Pages shown for Bing's top 25 queries"
    );

  return (
    <>
      <div className="flex flex-wrap items-stretch gap-3">
        <Panel
          title="Top queries on Bing"
          note={
            <span className="inline-flex flex-wrap items-center gap-x-2">
              <span>{plural(bing.topQueries.length, "query", "queries")}, {bing.window.label.replace(/^Bing: /, "")}</span>
              <span aria-live="polite">· {pagesNote}</span>
            </span>
          }
          className="flex-[1_1_560px]"
          bodyClassName="max-h-[420px] overflow-y-auto"
        >
          <div className="overflow-x-auto">
            <table className="rn-tbl min-w-[640px]">
              <thead>
                <tr>
                  <SortableTh sort={queries} col="query">Query</SortableTh>
                  <Th sort={queries} col="clicks">Clicks</Th>
                  <Th sort={queries} col="impressions">Impr.</Th>
                  <Th sort={queries} col="ctr">CTR</Th>
                  <Th sort={queries} col="position">Pos.</Th>
                  <Th sort={queries} col="clickPosition">Click pos.</Th>
                  <Th sort={queries} col="change">Change</Th>
                  <th scope="col" className="text-right">Pages</th>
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
                      <td className="text-right tabular-nums">{percent(q.ctr, 1)}</td>
                      <td className="text-right">
                        <span className="rn-tag tabular-nums">{position(q.position)}</span>
                      </td>
                      <td className="text-right tabular-nums text-ink2">{position(q.clickPosition)}</td>
                      <td className="text-right">
                        <Change current={q.clicks} previous={q.previous.clicks} />
                      </td>
                      <td className="whitespace-nowrap text-right text-ink2 tabular-nums">
                        {q.pages ? (
                          plural(q.pages.length, "page")
                        ) : loadingPages ? (
                          <span className="text-ink3">loading…</span>
                        ) : (
                          <span className="text-ink3" title="Bing names pages only for its top 25 queries">—</span>
                        )}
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
          id="bing-quadrant"
          className="flex-[1_1_360px]"
          title="Google position against Bing position"
          note={
            comparison.both
              ? quadrantScope(quadrant, comparison.both.queries.length)
              : "Each query both engines rank, split at position 10"
          }
        >
          {comparison.both && comparison.both.parts.bing ? (
            <QuadrantScatter
              points={quadrant.points}
              label="Each query's position on Google against its position on Bing"
              xLabel="Google position"
              yLabel="Bing position"
              sizeLabel="Impressions"
              xSplit={QUADRANT_SPLIT}
              ySplit={QUADRANT_SPLIT}
              quadrants={QUADRANT_NAMES}
              xReversed
              yReversed
              named={6}
              height={300}
              formatX={(v) => (Number.isInteger(v) ? String(v) : v.toFixed(1))}
              formatY={(v) => (Number.isInteger(v) ? String(v) : v.toFixed(1))}
              picked={picked?.kind === "query" ? queryKey(picked.key) : null}
              onPick={(p) => onPick({ kind: "query", key: p.label })}
            />
          ) : (
            <ComparisonMissing comparison={comparison} />
          )}
        </ChartCard>
      </div>

      <Panel
        title="Top pages on Bing"
        note={`${plural(bing.topPages.length, "page")}, ${bing.window.label.replace(/^Bing: /, "")}`}
        extra={
          bing.topPages.length > 0 && (
            <button type="button" onClick={() => { const c = pagesCsv(bing); downloadCsv(`${name}-bing-top-pages`, c.headers, c.rows); }} className="rn-btn rn-btn-sm rn-btn-quiet">
              <Download aria-hidden /> CSV
            </button>
          )
        }
        bodyClassName="max-h-[420px] overflow-y-auto"
      >
        <div className="overflow-x-auto">
          <table className="rn-tbl min-w-[680px]">
            <thead>
              <tr>
                <SortableTh sort={pages} col="page">Page</SortableTh>
                <Th sort={pages} col="clicks">Clicks</Th>
                <Th sort={pages} col="impressions">Impr.</Th>
                <Th sort={pages} col="ctr">CTR</Th>
                <Th sort={pages} col="position">Pos.</Th>
                <Th sort={pages} col="clickPosition">Click pos.</Th>
                <Th sort={pages} col="change">Change</Th>
              </tr>
            </thead>
            <tbody>
              {pages.rows.map((p) => {
                const on = picked?.kind === "page" && pageKey(picked.key) === pageKey(p.page);
                return (
                  <tr key={p.page} className={on ? "[&>td]:bg-tint" : undefined}>
                    <td className="max-w-[320px]">
                      <button type="button" aria-pressed={on} title={p.page} onClick={() => onPick({ kind: "page", key: p.page })} className={`flex max-w-full cursor-pointer items-center gap-1.5 text-left hover:text-acc-ink ${FOCUS}`}>
                        <SiteIcon site={p.page} size={14} />
                        <span className="truncate">{pagePath(p.page)}</span>
                      </button>
                    </td>
                    <td className="text-right tabular-nums">{whole(p.clicks)}</td>
                    <td className="text-right tabular-nums">{whole(p.impressions)}</td>
                    <td className="text-right tabular-nums">{percent(p.ctr, 1)}</td>
                    <td className="text-right">
                      <span className="rn-tag tabular-nums">{position(p.position)}</span>
                    </td>
                    <td className="text-right tabular-nums text-ink2">{position(p.clickPosition)}</td>
                    <td className="text-right">
                      <Change current={p.clicks} previous={p.previous.clicks} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {pages.rows.length === 0 && <p className="px-4 py-8 text-center text-xs text-ink2">Bing has no page rows for this period.</p>}
      </Panel>
    </>
  );
}
