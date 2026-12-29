"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import type { RowActionItem } from "@/components/actions/actionItems";
import { SortableTh, useTableSort, type SortColumns, type SortDir } from "@/components/ui/SortableTh";

/**
 * The sortable table every SEO tool renders its rows through.
 *
 * Two modes: pass `pageSize` and you get footer pagination with a rows-per-page
 * selector; omit it and the body scrolls inside `maxHeight` with a sticky header.
 *
 * Every row ends with the row actions (Add to notes · Copy · Ask AI). By default the row is
 * described from its columns — the first column is the title, the rest become labelled fields —
 * under `actionSource`; pass `actions` to describe it better (a link, somebody else's content),
 * or `actions={false}` for a table of controls. Exports never include the actions column.
 */

export interface Column<T> {
  key: string;
  label: string;
  align?: "left" | "right";
  /** Disables the sort affordance on this header. */
  noSort?: boolean;
  render?: (row: T) => ReactNode;
  /** Plain value used for CSV/Sheets export (and as the sort key fallback). */
  value?: (row: T) => string | number;
  /** What the column sorts by; null (no value) sorts last in both directions, like a "—" cell. */
  sortValue?: (row: T) => string | number | null;
  /** The first click's direction; by default biggest-first for numbers/dates, A→Z for text, #1-first for positions. */
  sortFirst?: SortDir;
}

const cell = <T,>(row: T, key: string): unknown => (row as Record<string, unknown>)[key];

/**
 * What a column sorts by: `sortValue`, else the raw cell when it is a plain value, else `value()`,
 * else the cell as rendered when that is text ("3.45%", "#4"). A column keyed on a field the row
 * does not have still sorts by what the user sees.
 */
function sortValueOf<T>(c: Column<T>, row: T): unknown {
  if (c.sortValue) return c.sortValue(row);
  const raw = cell(row, c.key);
  if (typeof raw === "number" || typeof raw === "string" || typeof raw === "boolean") return raw;
  return c.value ? c.value(row) : shownValue(c, row);
}

/** A column's plain value for a row: `value()` when given, else the raw cell if it is text or a number. */
const plainValue = <T,>(c: Column<T>, row: T): string | number | null => {
  if (c.value) return c.value(row);
  const raw = cell(row, c.key);
  return typeof raw === "number" || typeof raw === "string" ? raw : null;
};

/**
 * A column as the user reads it: the rendered cell when that is plain text ("3.45%", "#4.2",
 * "1.2K"), otherwise the plain value. Placeholders ("—") count as empty.
 */
function shownValue<T>(c: Column<T>, row: T): string | number | null {
  let out: unknown = null;
  if (c.render) {
    try {
      out = c.render(row);
    } catch {
      out = null;
    }
  }
  const value = typeof out === "string" || typeof out === "number" ? out : plainValue(c, row);
  return typeof value === "string" && /^[—–-]?$/.test(value.trim()) ? null : value;
}

/**
 * The row actions item a table gets when its caller does not describe rows itself: the first
 * column is the title, every other labelled column a field, in display order.
 */
export function columnsItem<T>(columns: Column<T>[], row: T, source: string): RowActionItem {
  const [first, ...rest] = columns;
  return {
    source,
    title: first ? String(plainValue(first, row) ?? shownValue(first, row) ?? "") : "",
    fields: rest
      .filter((c) => c.label.trim())
      .map((c) => [c.label, shownValue(c, row)] as const)
      .filter(([, v]) => v != null),
  };
}

/** Flattens columns + rows into the header/data pair the CSV & Sheets exporters want. */
export function toExportRows<T>(
  columns: Column<T>[],
  rows: T[],
): { headers: string[]; data: (string | number)[][] } {
  return {
    headers: columns.map((c) => c.label),
    data: rows.map((row) =>
      columns.map((c) => {
        if (c.value) return c.value(row);
        const raw = cell(row, c.key);
        return typeof raw === "number" || typeof raw === "string" ? raw : String(raw ?? "");
      }),
    ),
  };
}

export function DataTable<T>({
  columns,
  rows,
  emptyMessage = "No data for this view.",
  maxHeight = "70vh",
  pageSize,
  actions,
  actionSource = "Table",
}: {
  columns: Column<T>[];
  rows: T[];
  emptyMessage?: string;
  maxHeight?: string;
  pageSize?: number;
  /** Describe a row for the row actions; `false` hides the actions column. Default: from the columns. */
  actions?: false | ((row: T) => RowActionItem | null);
  /** The screen as a user names it ("Keyword research"), used by the default row description. */
  actionSource?: string;
}) {
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(pageSize ?? 25);

  const sortColumns = useMemo(() => {
    const out: SortColumns<T> = {};
    for (const c of columns) if (!c.noSort) out[c.key] = { value: (row: T) => sortValueOf(c, row), first: c.sortFirst };
    return out;
  }, [columns]);
  // Sorted before paging, so page 1 is the true top of the whole list.
  const sort = useTableSort(rows, sortColumns);
  const sorted = sort.rows;

  useEffect(() => {
    setPage(1);
  }, [rows, sort.key, sort.dir, perPage]);

  const paged = pageSize != null;
  const total = sorted.length;
  const pages = paged ? Math.max(1, Math.ceil(total / perPage)) : 1;
  const current = Math.min(page, pages);
  const visible = paged ? sorted.slice((current - 1) * perPage, current * perPage) : sorted;

  if (!rows.length) {
    return (
      <div className="flex items-center justify-center p-10 text-center text-xs text-ink2">
        {emptyMessage}
      </div>
    );
  }

  return (
    <div>
      <div className={paged ? "overflow-x-auto" : "overflow-auto"} style={paged ? undefined : { maxHeight }}>
        <table className="rn-tbl">
          <thead className="sticky top-0 z-10">
            <tr>
              {columns.map((c) => (
                <SortableTh
                  key={c.key}
                  sort={sort}
                  col={c.noSort ? undefined : c.key}
                  align={c.align}
                  className={c.align === "right" ? "text-right" : "text-left"}
                >
                  {c.noSort ? <span className="inline-flex items-center gap-1">{c.label}</span> : c.label}
                </SortableTh>
              ))}
              {actions !== false && <RowActionsHeader />}
            </tr>
          </thead>
          <tbody>
            {visible.map((row, i) => (
              <tr key={i} className="group">
                {columns.map((c) => (
                  <td
                    key={c.key}
                    className={c.align === "right" ? "text-right tabular-nums" : undefined}
                  >
                    {c.render ? c.render(row) : String(cell(row, c.key) ?? "")}
                  </td>
                ))}
                {actions !== false && (
                  <RowActionsCell item={() => (actions ? actions(row) : columnsItem(columns, row, actionSource))} />
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {paged && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-2 text-xs">
          <div className="flex items-center gap-2 text-ink2">
            <span>Rows per page</span>
            <select
              aria-label="Rows per page"
              value={perPage}
              onChange={(e) => setPerPage(Number(e.target.value))}
              className="rn-in min-h-7 w-auto py-1 pl-2 pr-1"
            >
              {[10, 25, 50, 100].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            <span className="text-ink3">· {total.toLocaleString()} rows</span>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={current <= 1}
              className="rn-btn rn-btn-sm"
            >
              <ChevronLeft /> Previous
            </button>
            <span className="tabular-nums text-ink2">
              {current} / {pages}
            </span>
            <button
              onClick={() => setPage((p) => Math.min(pages, p + 1))}
              disabled={current >= pages}
              className="rn-btn rn-btn-sm"
            >
              Next <ChevronRight />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
