"use client";

import { useMemo, useState } from "react";
import { RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import type { RowActionItem } from "@/components/actions/actionItems";
import { Figure, Figures, Meter } from "@/components/reports/kit";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { ExportMenu } from "@/components/ui/ExportMenu";
import { StatusMark } from "@/components/v2/StatusMark";
import { formatNumber } from "@/lib/gsc/core";
import type { AuditReport, LinkPosition } from "@/lib/audit/types";
import { TABLE, EmptySection, MoreRows, OpenLink, PageIcon, PickButton, PickRow, TablePanel, pluralOf, rowPick } from "./reportParts";
import { useReport } from "./reportState";

/**
 * Anchor text and link position across the whole crawl.
 *
 * Position is only meaningful on the JS-rendered path — the fallback crawler labels every link
 * "content" — so the distribution doubles as a hint about which crawler ran.
 */

type AnchorRow = AuditReport["anchors"]["rows"][number];

const MAX_ROWS = 300;

const SORT: SortColumns<AnchorRow> = {
  anchor: (r) => r.anchor,
  target: (r) => r.target,
  count: (r) => r.count,
};

const POSITION_LABEL: Record<LinkPosition, string> = {
  content: "Content",
  navigation: "Navigation",
  header: "Header",
  footer: "Footer",
  sidebar: "Sidebar",
};

const FILTERS = [
  { key: "all", label: "All" },
  { key: "empty", label: "Empty" },
  { key: "generic", label: "Generic" },
] as const;

const GENERIC = new Set(["click here", "here", "read more", "more", "learn more", "this", "link", "download", "continue", "see more"]);

const anchorKey = (row: AnchorRow): string => `${row.anchor}|${row.target}`;

const anchorItem = (row: AnchorRow): RowActionItem => ({
  source: "Site audit (anchors)",
  title: row.anchor || "(empty anchor text)",
  fields: [
    ["Target", row.target],
    ["Links", row.count],
    ["Nofollow", row.nofollow || null],
    ["Positions", (Object.entries(row.positions) as [LinkPosition, number][]).map(([pos, n]) => `${POSITION_LABEL[pos] ?? pos} ${n}`).join(", ")],
  ],
  url: row.target,
});

export function AnchorsTab() {
  const { report } = useReport();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["key"]>("all");
  const { anchors } = report;

  const rows = useMemo(() => {
    if (filter === "empty") return anchors.rows.filter((r) => !r.anchor);
    if (filter === "generic") return anchors.rows.filter((r) => GENERIC.has(r.anchor.toLowerCase()));
    return anchors.rows;
  }, [anchors.rows, filter]);
  // Sorted before the 300-row cut, so the first 300 are the true top of the list.
  const sort = useTableSort(rows, SORT);

  if (!anchors.totalLinks) {
    return <EmptySection title="No internal links found">Nothing to summarise — the crawl found no internal links.</EmptySection>;
  }

  const positions = (Object.entries(anchors.byPosition) as [LinkPosition, number][]).sort((a, b) => b[1] - a[1]);
  const most = Math.max(1, ...positions.map(([, count]) => count));

  return (
    <>
      <Figures label="Anchor text">
        <Figure label="Internal links">{formatNumber(anchors.totalLinks)}</Figure>
        <Figure label="Empty anchors" hint="Image-only or bare links.">{formatNumber(anchors.emptyAnchors)}</Figure>
        <Figure label="Generic anchors" hint={'"click here", "read more"…'}>{formatNumber(anchors.genericAnchors)}</Figure>
      </Figures>

      {positions.length > 0 && (
        <section aria-label="Links by position" className="flex flex-col gap-2.5 rounded-lg border border-line bg-panel px-4 py-3.5 text-xs">
          <h2 className="font-semibold text-ink">Links by position</h2>
          <ul className="flex flex-col gap-2">
            {positions.map(([pos, count]) => (
              <li key={pos} title={`${POSITION_LABEL[pos] ?? pos}: ${pluralOf(count, "link", "links")}`} className="grid grid-cols-[80px_minmax(0,1fr)_auto] items-center gap-2.5">
                <span className="text-ink">{POSITION_LABEL[pos] ?? pos}</span>
                <Meter share={count / most} className="h-2" />
                <span className="min-w-12 text-right text-ink2">{formatNumber(count)}</span>
              </li>
            ))}
          </ul>
          {positions.length === 1 && positions[0][0] === "content" && (
            <p className="text-[11px] leading-4 text-ink2">
              Every link is labelled &quot;content&quot; — position classification needs JavaScript rendering, which was off for this crawl.
            </p>
          )}
        </section>
      )}

      <TablePanel
        title="Anchor text"
        note={pluralOf(rows.length, "row", "rows")}
        actions={
          <>
            <div role="group" aria-label="Show only" className="flex flex-wrap gap-1">
              {FILTERS.map(({ key, label }) => (
                <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)} className="rn-chip">
                  {label}
                </button>
              ))}
            </div>
            <ExportMenu
              name="audit-anchors"
              disabled={!rows.length}
              getData={() => ({
                headers: ["Anchor", "Target", "Count", "Nofollow", "Positions"],
                rows: rows.map((row) => [
                  row.anchor,
                  row.target,
                  row.count,
                  row.nofollow,
                  Object.entries(row.positions)
                    .map(([p, n]) => `${p}:${n}`)
                    .join(" "),
                ]),
              })}
            />
          </>
        }
        footer={<MoreRows shown={MAX_ROWS} total={rows.length} />}
      >
        <table className={TABLE}>
          <thead>
            <tr>
              <SortableTh sort={sort} col="anchor" className="min-w-52">Anchor text</SortableTh>
              <SortableTh sort={sort} col="target" className="w-1/2 min-w-60">Target</SortableTh>
              <SortableTh sort={sort} col="count" align="right" className="text-right">Links</SortableTh>
              <RowActionsHeader />
            </tr>
          </thead>
          <tbody>
            {sort.rows.slice(0, MAX_ROWS).map((row) => {
              const key = anchorKey(row);
              return (
                <PickRow key={key} id={`row:anchors:${key}`}>
                  <td className="max-w-0">
                    <PickButton id={`row:anchors:${key}`} make={() => rowPick("anchors", key, anchorItem(row))} title={row.anchor || undefined} className="block max-w-full truncate">
                      {row.anchor || <StatusMark tone="bad">Empty</StatusMark>}
                    </PickButton>
                  </td>
                  <td className="max-w-0">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <PageIcon url={row.target} />
                      <span className="truncate text-ink2" title={row.target}>
                        {row.target}
                      </span>
                      <OpenLink url={row.target} />
                    </span>
                  </td>
                  <td className="text-right text-ink2">{formatNumber(row.count)}</td>
                  <RowActionsCell item={() => anchorItem(row)} />
                </PickRow>
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 && <p className="border-t border-line px-5 py-8 text-center text-xs text-ink2">Nothing in this filter.</p>}
      </TablePanel>
    </>
  );
}
