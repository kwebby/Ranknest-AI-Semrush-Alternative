"use client";

import { useState } from "react";
import { Key, MARK, Panel, moveBetweenMarks, useTip } from "@/components/reports/kit";
import { RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { Segmented } from "@/components/v2/Segmented";
import { Pick, TableExport, pickedRow, type Picked } from "@/components/serp/parts";
import { monthItem } from "./items";
import type { Month } from "./months";

/**
 * How a link profile grew, month by month: the Growth view, and the table behind the Overview's
 * charts. Both draw the report that's already on the page, so opening them costs nothing.
 */

export const pickMonth = (m: Month, target: string): Picked => ({
  id: `m:${m.key}`,
  kind: "Month",
  site: target,
  item: monthItem(m, target),
  note:
    m.newDomains === null || m.lostDomains === null
      ? null
      : m.newDomains > m.lostDomains
        ? "More new domains than lost."
        : m.newDomains < m.lostDomains
          ? "More domains lost than new."
          : "As many new domains as lost.",
});

const num = (n: number | null) => (n === null ? "—" : n.toLocaleString("en-US"));
const signed = (n: number | null, sign: string) => (n === null ? "—" : n === 0 ? "0" : `${sign}${n.toLocaleString("en-US")}`);

const METRICS = [
  { value: "domains", label: "Referring domains" },
  { value: "links", label: "Backlinks" },
] as const;
type Metric = (typeof METRICS)[number]["value"];

const UP = 86;
const DOWN = 64;

export function GrowthChart({ months, target, picked, onPick }: { months: Month[]; target: string; picked: string | null; onPick: (picked: Picked) => void }) {
  const [metric, setMetric] = useState<Metric>("domains");
  const tip = useTip();
  const of = (m: Month) =>
    metric === "domains" ? { add: m.newDomains, drop: m.lostDomains, total: m.domains } : { add: m.newBacklinks, drop: m.lostBacklinks, total: m.backlinks };
  const word = metric === "domains" ? "referring domains" : "backlinks";
  const rows = months.map((m) => ({ m, ...of(m) }));
  // New and lost share one scale, so the taller side really is the bigger number.
  const peak = Math.max(1, ...rows.flatMap((r) => [r.add ?? 0, r.drop ?? 0]));
  const gained = rows.filter((r) => (r.add ?? 0) > (r.drop ?? 0)).length;
  const entry = rows.find((r) => `m:${r.m.key}` === picked) ?? rows[rows.length - 1];
  const bar = (n: number | null) => (n ? Math.max(2, Math.round((n / peak) * 60)) : 0);

  return (
    <Panel
      title={rows.length ? `More new than lost ${word} in ${gained} of the last ${rows.length} months` : "New and lost over time"}
      actions={
        <>
          <Key shape="square" color="var(--s1)">New</Key>
          <Key shape="square" color="var(--bad)">Lost</Key>
          <Segmented size="sm" label="What to count" options={METRICS} value={metric} onChange={setMetric} />
        </>
      }
    >
      {rows.length ? (
        // The tooltip sits outside the box that scrolls sideways, which would cut it off.
        <div ref={tip.box} className="relative px-4 py-3">
          <div className="overflow-x-auto p-0.5">
            <div
              role="group"
              aria-label={`New and lost ${word} each month`}
              onKeyDown={moveBetweenMarks}
              className="grid min-w-[560px] gap-1"
              style={{ gridTemplateColumns: `repeat(${rows.length}, minmax(0, 1fr))` }}
            >
              {rows.map(({ m, add, drop, total }) => {
                const pick = pickMonth(m, target);
                const on = picked === pick.id;
                return (
                  <button
                    key={m.key}
                    type="button"
                    data-mark
                    tabIndex={entry?.m === m ? 0 : -1}
                    aria-pressed={on}
                    aria-label={`${m.label}: ${num(add)} new, ${num(drop)} lost, ${num(total)} in total`}
                    onClick={() => onPick(pick)}
                    {...tip.on({
                      title: m.label,
                      rows: [
                        ["New", num(add)],
                        ["Lost", num(drop)],
                        ["Total", num(total)],
                      ],
                    })}
                    className={`flex flex-col items-stretch rounded-md border px-1 py-1.5 text-center text-[11px] leading-4 tabular-nums ${on ? "border-acc bg-tint" : "border-transparent hover:bg-sunk"} ${MARK}`}
                  >
                    <span className="flex flex-col justify-end gap-0.5 text-ink" style={{ height: UP }}>
                      <span>{signed(add, "+")}</span>
                      <span className="rounded-t-[3px] bg-s1" style={{ height: bar(add) }} />
                    </span>
                    <span className="h-px bg-ink3" />
                    <span className="flex flex-col gap-0.5 text-ink2" style={{ height: DOWN + 16 }}>
                      <span className="rounded-b-[3px] bg-bad" style={{ height: bar(drop) }} />
                      <span>{signed(drop, "−")}</span>
                    </span>
                    <span className="text-ink2">{m.short}</span>
                  </button>
                );
              })}
            </div>
          </div>
          {tip.card}
        </div>
      ) : (
        <p className="px-4 py-8 text-center text-xs text-ink2">Not enough history.</p>
      )}
    </Panel>
  );
}

const MONTH_SORT: SortColumns<Month> = {
  month: (m) => m.key,
  newDomains: (m) => m.newDomains,
  lostDomains: (m) => m.lostDomains,
  domains: (m) => m.domains,
  newBacklinks: (m) => m.newBacklinks,
  lostBacklinks: (m) => m.lostBacklinks,
  backlinks: (m) => m.backlinks,
  authority: (m) => m.authority,
};

const MONTH_COLUMNS: { key: Exclude<keyof Month, "key" | "label" | "short">; label: string }[] = [
  { key: "newDomains", label: "New domains" },
  { key: "lostDomains", label: "Lost domains" },
  { key: "domains", label: "Ref. domains" },
  { key: "newBacklinks", label: "New backlinks" },
  { key: "lostBacklinks", label: "Lost backlinks" },
  { key: "backlinks", label: "Backlinks" },
  { key: "authority", label: "Authority" },
];

export function MonthTable({ months, target, picked, onPick }: { months: Month[]; target: string; picked: string | null; onPick: (picked: Picked) => void }) {
  const sort = useTableSort(months, MONTH_SORT);
  if (!months.length) return null;
  return (
    <Panel
      title="Month by month"
      subtitle="The numbers behind these charts"
      actions={
        <TableExport
          name={`backlink-growth-${target}`}
          label="Export months as CSV"
          getData={() => ({
            headers: ["month", ...MONTH_COLUMNS.map((c) => c.label.toLowerCase().replace(/[^a-z]+/g, "_"))],
            rows: months.map((m) => [m.key, ...MONTH_COLUMNS.map((c) => m[c.key] ?? "")]),
          })}
        />
      }
    >
      <div className="overflow-x-auto">
        <table className="rn-tbl min-w-[800px] [&_:is(th,td):not(:first-child,:last-child)]:px-1.5">
          <thead>
            <tr>
              <SortableTh sort={sort} col="month">Month</SortableTh>
              {MONTH_COLUMNS.map((c) => (
                <SortableTh key={c.key} sort={sort} col={c.key} align="right" className="text-right">
                  {c.label}
                </SortableTh>
              ))}
              <RowActionsHeader />
            </tr>
          </thead>
          <tbody>
            {sort.rows.map((m) => {
              const pick = pickMonth(m, target);
              const on = picked === pick.id;
              return (
                <tr key={m.key} className={`group ${pickedRow(on)}`}>
                  <td className="whitespace-nowrap">
                    <Pick on={on} onPick={() => onPick(pick)}>
                      {m.label}
                    </Pick>
                  </td>
                  {MONTH_COLUMNS.map((c) => (
                    <td key={c.key} className="text-right">
                      {num(m[c.key])}
                    </td>
                  ))}
                  <RowActionsCell item={() => pick.item} />
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}
