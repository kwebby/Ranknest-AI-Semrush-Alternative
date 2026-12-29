"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ExternalLink } from "lucide-react";
import { RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import type { RowActionItem } from "@/components/actions/actionItems";
import type { Column } from "@/components/ui/DataTable";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";

/**
 * A report's table beside its chart: the row picked in either one is highlighted in both, and shown in
 * the inspector. It takes DataTable's columns and is made of the same shared parts (SortableTh, the
 * sort, the row actions, rn-tbl). DataTable keeps its page to itself, so a chart can't send it to a
 * row on another page, and it has no selected row.
 *
 * The first column's cell is the button that picks the row, so it must not hold a link. Use `link`
 * to add one after it. Clicking elsewhere in a row picks it too.
 */

const PAGE_SIZES = [10, 25, 30, 50, 100];

export function PickTable<T>({
  columns,
  rows,
  rowKey,
  picked,
  onPick,
  turnTo = 0,
  link,
  pageSize = 30,
  emptyMessage = "No data for this view.",
  actions,
}: {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  picked: string | null;
  onPick: (row: T) => void;
  /** A chart adds 1 to this after a pick, to turn the table to the page that holds `picked`. */
  turnTo?: number;
  /** A link to open from the first column. */
  link?: (row: T) => string | null;
  pageSize?: number;
  emptyMessage?: string;
  actions: (row: T) => RowActionItem | null;
}) {
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(pageSize);

  const sortColumns = useMemo(() => {
    const out: SortColumns<T> = {};
    for (const c of columns) {
      const read = c.sortValue ?? c.value;
      if (!c.noSort && read) out[c.key] = { value: read, first: c.sortFirst };
    }
    return out;
  }, [columns]);
  const sort = useTableSort(rows, sortColumns);
  const sorted = sort.rows;

  useEffect(() => {
    setPage(1);
  }, [rows, sort.key, sort.dir, perPage]);

  // Declared after the reset above, so a pick that also changes the rows still ends on the right page.
  const latest = useRef({ sorted, picked, perPage, rowKey });
  latest.current = { sorted, picked, perPage, rowKey };
  useEffect(() => {
    if (!turnTo) return;
    const now = latest.current;
    const at = now.sorted.findIndex((row) => now.rowKey(row) === now.picked);
    if (at >= 0) setPage(Math.floor(at / now.perPage) + 1);
  }, [turnTo]);

  if (!rows.length) {
    return <p className="px-5 py-8 text-center text-xs text-ink2">{emptyMessage}</p>;
  }

  const pages = Math.max(1, Math.ceil(sorted.length / perPage));
  const current = Math.min(page, pages);
  const visible = sorted.slice((current - 1) * perPage, current * perPage);

  return (
    <div>
      <div className="overflow-x-auto">
        <table className="rn-tbl">
          <thead className="sticky top-0 z-10">
            <tr>
              {columns.map((c, n) => (
                <SortableTh key={c.key} sort={sort} col={c.noSort ? undefined : c.key} align={c.align} className={`${n === 0 ? "pl-4 pr-2" : "px-2"} ${c.align === "right" ? "text-right" : "text-left"}`}>
                  {c.label}
                </SortableTh>
              ))}
              <RowActionsHeader />
            </tr>
          </thead>
          <tbody>
            {visible.map((row, i) => {
              const key = rowKey(row);
              const on = key === picked;
              const href = link?.(row);
              const tint = on ? "bg-tint" : "";
              return (
                <tr
                  key={`${key} ${i}`}
                  className="group cursor-pointer"
                  onClick={(e) => {
                    // Links and buttons in the row keep their own jobs.
                    if (!(e.target as Element).closest("a,button,input,select,label")) onPick(row);
                  }}
                >
                  {columns.map((c, n) => (
                    <td key={c.key} className={`${tint} ${n === 0 ? "min-w-48 pl-4 pr-2" : "px-2"} ${c.align === "right" ? "text-right tabular-nums" : ""}`}>
                      {n === 0 ? (
                        <span className="flex min-w-0 items-center gap-1.5">
                          <button
                            type="button"
                            aria-pressed={on}
                            onClick={() => onPick(row)}
                            className="min-h-[26px] min-w-0 cursor-pointer rounded py-1 text-left wrap-break-word hover:text-acc-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc"
                          >
                            {c.render ? c.render(row) : String((row as Record<string, unknown>)[c.key] ?? "")}
                          </button>
                          {href && (
                            <a
                              href={href}
                              target="_blank"
                              rel="noreferrer"
                              aria-label={`Open ${href}`}
                              title={href}
                              className="shrink-0 rounded p-1 text-ink2 hover:text-acc-ink focus-visible:outline-2 focus-visible:outline-acc"
                            >
                              <ExternalLink aria-hidden className="size-3" />
                            </a>
                          )}
                        </span>
                      ) : c.render ? (
                        c.render(row)
                      ) : (
                        String((row as Record<string, unknown>)[c.key] ?? "")
                      )}
                    </td>
                  ))}
                  <RowActionsCell className={tint} item={() => actions(row)} />
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-2 text-xs">
        <div className="flex items-center gap-2 text-ink2">
          <span>Rows per page</span>
          <select aria-label="Rows per page" value={perPage} onChange={(e) => setPerPage(Number(e.target.value))} className="rn-in min-h-7 w-auto py-1 pl-2 pr-1">
            {[...new Set([...PAGE_SIZES, pageSize])].sort((a, b) => a - b).map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
          <span>· {sorted.length.toLocaleString("en-US")} rows</span>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => setPage(Math.max(1, current - 1))} disabled={current <= 1} className="rn-btn rn-btn-sm">
            <ChevronLeft /> Previous
          </button>
          <span className="tabular-nums text-ink2">
            {current} / {pages}
          </span>
          <button type="button" onClick={() => setPage(Math.min(pages, current + 1))} disabled={current >= pages} className="rn-btn rn-btn-sm">
            Next <ChevronRight />
          </button>
        </div>
      </div>
    </div>
  );
}
