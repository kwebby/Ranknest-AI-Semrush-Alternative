"use client";

import { useMemo } from "react";
import { EmptyRow, ScrollTable, TableSkeleton, useTableData } from "@/components/seo/TablePrimitives";
import { RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import { Key, MARK, Panel, moveBetweenMarks, useTip, useWidth } from "@/components/reports/kit";
import { Blank, OpenLink, Pick, SITE_NAME, TIGHT, TableExport, pickedRow, type Picked } from "@/components/serp/parts";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { OTHER } from "@/components/charts/Viz";
import { compactNumber, formatNumber } from "@/lib/gsc/core";
import type { DomainCompetitorRow, DomainTableResult } from "@/lib/domain/types";
import { competitorItem } from "./items";
import type { PickProps } from "./Overview";
import { logScale, placeNames, siteColors, type Side } from "./positions";
import type { LoadTable } from "./useDomain";

/**
 * Competitor Analysis' competitors: a map of everyone's keywords and traffic, with the table under it.
 *
 * SPENDING: only the Competitors tab loads them, the first time it's opened. The Positioning view
 * shows the same map and table from memory (peekTable). Before they're loaded, it says so and loads
 * nothing.
 */

export interface You {
  domain: string;
  keywords: number;
  traffic: number;
}

/** The map shows you and the 12 competitors that share the most keywords. The table has them all. */
const ON_MAP = 12;
const HEIGHT = 300;
const INSET = 22;

const LABEL: Record<Side, string> = {
  right: "left-full top-1/2 ml-[5px] -translate-y-1/2",
  left: "right-full top-1/2 mr-[5px] -translate-y-1/2",
  above: "bottom-full left-1/2 mb-[5px] -translate-x-1/2",
  below: "top-full left-1/2 mt-[5px] -translate-x-1/2",
};

const youLead = (r: DomainCompetitorRow) => r.yourCommonTraffic >= r.commonTraffic;

const pickCompetitor = (r: DomainCompetitorRow): Picked => {
  const item = competitorItem(r);
  return {
    id: `r:${r.domain}`,
    kind: "Competitor",
    site: r.domain,
    item: { ...item, fields: [...(item.fields ?? []), ["Average position", Number(r.avgPosition.toFixed(1))]] },
    note: `On the keywords you share, you get about ${formatNumber(Math.round(r.yourCommonTraffic))} visits a month. They get about ${formatNumber(Math.round(r.commonTraffic))}.`,
  };
};

const pickYou = (you: You): Picked => ({
  id: "you",
  kind: "Analyzed domain",
  site: you.domain,
  item: {
    source: "Organic competitors",
    title: you.domain,
    fields: [
      ["Total traffic", Math.round(you.traffic)],
      ["Total keywords", you.keywords],
    ],
    url: `https://${you.domain}`,
  },
});

/** The colour of each site on the map: you, then your closest competitors. */
const colorsFor = (you: You, rows: readonly DomainCompetitorRow[]) => siteColors([you.domain, ...rows.slice(0, ON_MAP).map((r) => r.domain)]);

function CompetitorMap({ you, rows, picked, onPick }: { you: You; rows: DomainCompetitorRow[] } & PickProps) {
  const [box, width] = useWidth();
  const tip = useTip();
  const colors = useMemo(() => colorsFor(you, rows), [you, rows]);

  const sites = [
    { pick: pickYou(you), name: you.domain, label: "You", x: you.keywords, y: you.traffic, shared: null as number | null },
    ...rows.slice(0, ON_MAP).map((r) => ({ pick: pickCompetitor(r), name: r.domain, label: r.domain, x: r.totalKeywords, y: r.totalTraffic, shared: r.intersections as number | null })),
  ];
  const across = logScale(sites.map((s) => s.x));
  const up = logScale(sites.map((s) => s.y));
  const most = Math.max(1, ...sites.map((s) => s.shared ?? 0));
  // The area shows the shared keywords. You share all of yours, so yours is the biggest.
  const placed = sites.map((s) => ({
    ...s,
    left: INSET + (across.at(s.x) / 100) * (width - INSET * 2),
    top: INSET + (1 - up.at(s.y) / 100) * (HEIGHT - INSET * 2),
    size: 14 + Math.sqrt((s.shared ?? most) / most) * 22,
  }));
  const sides = width ? placeNames(placed.map((p) => ({ x: p.left, y: p.top, r: p.size / 2, label: p.label.length * 6.2 + (p.shared === null ? 6 : 24) })), width, HEIGHT) : [];
  const entry = placed.find((p) => p.pick.id === picked) ?? placed[0];
  const own = [...colors].filter(([, color]) => color !== OTHER);

  return (
    <Panel
      title="Competitive positioning"
      subtitle={`Organic keywords (across) against organic traffic (up). A bigger circle shares more keywords with you. Both scales are logarithmic.${rows.length > ON_MAP ? ` It shows the ${ON_MAP} competitors that share the most.` : ""}`}
    >
      <div className="flex flex-col gap-2 px-4 py-3">
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          {own.map(([site, color]) => (
            <Key key={site} shape="dot" color={color}>
              <SiteIcon site={site} size={14} />
              {site === you.domain ? `${site} (you)` : site}
            </Key>
          ))}
          {colors.size > own.length && (
            <Key shape="dot" color={OTHER}>
              Other ({colors.size - own.length})
            </Key>
          )}
        </div>
        <div className="grid grid-cols-[44px_minmax(0,1fr)] gap-x-2 gap-y-1 text-[11px] leading-4 text-ink3">
          <div aria-hidden className="relative" style={{ height: HEIGHT }}>
            {up.ticks.map((t) => (
              <span key={t} className="absolute right-0 -translate-y-1/2 tabular-nums" style={{ top: INSET + (1 - up.at(t) / 100) * (HEIGHT - INSET * 2) }}>
                {compactNumber(t)}
              </span>
            ))}
          </div>
          <div ref={tip.box} className="relative min-w-0">
            <div ref={box} className="relative overflow-hidden rounded-md border border-line bg-sunk" style={{ height: HEIGHT }}>
              {width > 0 && (
                <>
                  <svg aria-hidden width={width} height={HEIGHT} className="absolute inset-0">
                    {up.ticks.map((t) => {
                      const y = INSET + (1 - up.at(t) / 100) * (HEIGHT - INSET * 2);
                      return <line key={t} x1={0} x2={width} y1={y} y2={y} className="stroke-line" />;
                    })}
                    {across.ticks.map((t) => {
                      const x = INSET + (across.at(t) / 100) * (width - INSET * 2);
                      return <line key={t} x1={x} x2={x} y1={0} y2={HEIGHT} className="stroke-line" />;
                    })}
                  </svg>
                  <div role="group" aria-label="Sites by organic keywords and traffic" onKeyDown={moveBetweenMarks}>
                    {placed.map((p, i) => {
                      const on = p.pick.id === picked;
                      const side = sides[i];
                      const color = colors.get(p.name) ?? OTHER;
                      const words = `${formatNumber(p.x)} keywords, ${formatNumber(Math.round(p.y))} visits a month`;
                      return (
                        <button
                          key={p.pick.id}
                          type="button"
                          data-mark
                          tabIndex={entry === p ? 0 : -1}
                          aria-pressed={on}
                          aria-label={`${p.shared === null ? `You, ${p.name}` : p.name}: ${words}${p.shared === null ? "" : `, ${formatNumber(p.shared)} shared keywords`}`}
                          onClick={() => onPick(p.pick)}
                          {...tip.on({
                            title: p.shared === null ? `${p.name} (you)` : p.name,
                            rows: [
                              ["Keywords", formatNumber(p.x)],
                              ["Traffic", formatNumber(Math.round(p.y))],
                              ...(p.shared === null ? [] : [["Shared keywords", formatNumber(p.shared)] as [string, string]]),
                            ],
                          })}
                          className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-full ${on ? "z-[2]" : ""} ${MARK}`}
                          style={{ left: p.left, top: p.top, width: p.size, height: p.size }}
                        >
                          <span
                            aria-hidden
                            className={`block h-full w-full rounded-full border-2 ${on ? "border-ink" : "border-panel"}`}
                            style={{ backgroundColor: color }}
                          />
                          {side && (
                            <span aria-hidden className={`pointer-events-none absolute flex items-center gap-1 text-[11px] leading-4 whitespace-nowrap text-ink ${on || p.shared === null ? "font-semibold" : ""} ${LABEL[side]}`}>
                              {p.shared !== null && <SiteIcon site={p.name} size={14} />}
                              {p.label}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
            {tip.card}
          </div>
          <span />
          <div aria-hidden className="relative h-4">
            {width > 0 &&
              across.ticks.map((t) => (
                <span key={t} className="absolute -translate-x-1/2 tabular-nums" style={{ left: INSET + (across.at(t) / 100) * (width - INSET * 2) }}>
                  {compactNumber(t)}
                </span>
              ))}
          </div>
        </div>
      </div>
    </Panel>
  );
}

// Head-to-head sorts by your traffic lead on the shared keywords, not just lead/trail.
const COMPETITOR_SORT: SortColumns<DomainCompetitorRow> = {
  domain: (r) => r.domain,
  authority: (r) => r.authority,
  shared: (r) => r.intersections,
  traffic: (r) => r.totalTraffic,
  keywords: (r) => r.totalKeywords,
  headToHead: (r) => r.yourCommonTraffic - r.commonTraffic,
};

/** The map and its table. Both the Competitors tab and the Positioning view draw this. */
function CompetitorReport({ rows, you, picked, onPick }: { rows: DomainCompetitorRow[]; you: You } & PickProps) {
  // Only the table re-orders; the map keeps the top 12 by shared keywords.
  const sort = useTableSort(rows, COMPETITOR_SORT);
  const colors = useMemo(() => colorsFor(you, rows), [you, rows]);

  return (
    <>
      <CompetitorMap you={you} rows={rows} picked={picked} onPick={onPick} />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-ink">
          Competitors <span className="font-normal text-ink2">by shared keywords</span>
        </h3>
        <TableExport
          name="competitors"
          label="Export competitors as CSV"
          getData={() => ({
            headers: [
              "domain",
              "authority",
              "shared_keywords",
              "common_traffic",
              "your_common_traffic",
              "total_traffic",
              "total_keywords",
              "avg_position",
            ],
            rows: rows.map((r) => [
              r.domain,
              r.authority ?? "",
              r.intersections,
              Math.round(r.commonTraffic),
              Math.round(r.yourCommonTraffic),
              Math.round(r.totalTraffic),
              r.totalKeywords,
              r.avgPosition.toFixed(1),
            ]),
          })}
        />
      </div>

      <div className={TIGHT}>
        <ScrollTable
          head={
            <tr>
              <SortableTh sort={sort} col="domain">Competitor</SortableTh>
              <SortableTh sort={sort} col="authority" align="right" className="text-right">Authority</SortableTh>
              <SortableTh sort={sort} col="shared" align="right" className="text-right">Shared kw</SortableTh>
              <SortableTh sort={sort} col="traffic" align="right" className="text-right">Total traffic</SortableTh>
              <SortableTh sort={sort} col="keywords" align="right" className="text-right">Total keywords</SortableTh>
              <SortableTh sort={sort} col="headToHead">Head-to-head</SortableTh>
              <RowActionsHeader />
            </tr>
          }
        >
          {sort.rows.map((r, i) => {
            const pick = pickCompetitor(r);
            const on = picked === pick.id;
            const color = colors.get(r.domain);
            return (
              <tr key={`${r.domain}-${i}`} className={`group ${pickedRow(on)}`}>
                <td>
                  <span className="flex items-center gap-2">
                    {/* The same colour as on the map. A site that isn't on the map has no mark. */}
                    <span aria-hidden className="size-2 shrink-0 rounded-full" style={color ? { backgroundColor: color } : undefined} />
                    <SiteIcon site={r.domain} />
                    <Pick on={on} title={r.domain} onPick={() => onPick(pick)} className={SITE_NAME}>
                      {r.domain}
                    </Pick>
                    <OpenLink url={`https://${r.domain}`} />
                  </span>
                </td>
                <td className="text-right font-medium">{r.authority ?? "—"}</td>
                <td className="text-right">{compactNumber(r.intersections)}</td>
                <td className="text-right">{compactNumber(r.totalTraffic)}</td>
                <td className="text-right">{compactNumber(r.totalKeywords)}</td>
                <td title="Your traffic vs theirs on shared keywords">
                  <StatusMark tone={youLead(r) ? "ok" : "bad"}>{youLead(r) ? "You lead" : "They lead"}</StatusMark>
                </td>
                <RowActionsCell item={() => competitorItem(r)} />
              </tr>
            );
          })}
        </ScrollTable>
      </div>
    </>
  );
}

export function CompetitorsTab({ loadTable, you, ...pick }: { loadTable: LoadTable; you: You } & PickProps) {
  const { result, loading } = useTableData(loadTable, "competitors", { extraKey: "comp" });
  const rows: DomainCompetitorRow[] = result?.view === "competitors" ? result.rows : [];

  if (loading) return <TableSkeleton />;
  if (!rows.length) return <EmptyRow label="No organic competitors found for this domain." />;
  return <CompetitorReport rows={rows} you={you} {...pick} />;
}

/** The Positioning view. `result` is what the Competitors tab has already loaded, if anything. */
export function Positioning({ result, you, ...pick }: { result: DomainTableResult | null; you: You } & PickProps) {
  if (result?.view !== "competitors") {
    return (
      <Blank title="Competitors aren’t loaded yet">
        Open the <b className="font-semibold text-ink">Competitors</b> tab to load them. This view then shows everyone’s
        keywords and traffic side by side. Looking here never uses your DataForSEO balance.
      </Blank>
    );
  }
  if (!result.rows.length) return <EmptyRow label="No organic competitors found for this domain." />;
  return <CompetitorReport rows={result.rows} you={you} {...pick} />;
}
