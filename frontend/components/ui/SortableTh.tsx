"use client";

import { useCallback, useMemo, useRef, useState, type ReactNode, type ThHTMLAttributes } from "react";
import { ChevronDown, ChevronUp, ChevronsUpDown } from "lucide-react";
import { naturalDir, sortRows, type SortDir } from "@/components/ui/tableSort";

/**
 * Click-to-sort column headers for every table in the app. DataTable renders through these, and
 * the hand-built <table>s use them directly, so a sortable header looks and behaves the same
 * everywhere:
 *
 *   const sort = useTableSort(rows, { url: (r) => r.url, clicks: (r) => r.clicks });
 *   <SortableTh sort={sort} col="clicks" align="right" className="px-2 py-2.5">Clicks</SortableTh>
 *   {sort.rows.slice(0, limit).map(…)}
 *
 * Rows stay in the order they arrived until a header is clicked. Sort BEFORE slicing or paging so
 * page 1 is the true top of the list, and pass `onSort` to go back to page 1 when the order changes.
 * Columns without an order worth having (actions, checkboxes, sparklines) are plain <th>s.
 */

export type { SortDir };

/** How to read one column's sort value from a row; `first` overrides the first-click direction. */
export type SortColumn<T> = ((row: T) => unknown) | { value: (row: T) => unknown; first?: SortDir };

export type SortColumns<T> = Record<string, SortColumn<T>>;

export interface TableSort<T> {
  /** The rows in display order: as given until a header is clicked. */
  rows: T[];
  key: string | null;
  dir: SortDir;
  /** Sort by `key`; clicking the sorted column again flips the direction. */
  toggle: (key: string) => void;
  /** Whether `key` is a column this table can sort by. */
  can: (key: string) => boolean;
}

const accessor = <T,>(c: SortColumn<T>) => (typeof c === "function" ? c : c.value);

export function useTableSort<T>(
  rows: readonly T[],
  columns: SortColumns<T>,
  options: { onSort?: () => void } = {},
): TableSort<T> {
  const [state, setState] = useState<{ key: string | null; dir: SortDir }>({ key: null, dir: "asc" });
  // The latest columns and rows for toggle(), so callers can pass inline literals without
  // giving the returned functions a new identity every render.
  const latest = useRef({ rows, columns, onSort: options.onSort });
  latest.current = { rows, columns, onSort: options.onSort };

  const spec = state.key ? columns[state.key] : undefined;
  const valueOf = spec ? accessor(spec) : null;
  const sorted = useMemo(
    () => (valueOf ? sortRows(rows, valueOf, state.dir) : (rows as T[])),
    [rows, valueOf, state.dir],
  );

  const toggle = useCallback((key: string) => {
    const { rows: now, columns: cols, onSort } = latest.current;
    const col = cols[key];
    if (!col) return;
    setState((prev) =>
      prev.key === key
        ? { key, dir: prev.dir === "asc" ? "desc" : "asc" }
        : { key, dir: (typeof col === "function" ? undefined : col.first) ?? naturalDir(now, accessor(col)) },
    );
    onSort?.();
  }, []);

  const can = useCallback((key: string) => key in latest.current.columns, []);

  return { rows: sorted, key: valueOf ? state.key : null, dir: state.dir, toggle, can };
}

/**
 * The same headers for a table the server pages: only the order is kept here (each column's
 * first-click direction given), and the caller sends `key`/`dir` with its next fetch, so page 2 is
 * page 2 of the whole sorted list rather than page 2 re-sorted. `onSort` goes back to page 1.
 */
export function useServerSort(
  columns: Record<string, SortDir>,
  options: { onSort?: () => void } = {},
): Pick<TableSort<never>, "key" | "dir" | "toggle" | "can"> {
  const [state, setState] = useState<{ key: string | null; dir: SortDir }>({ key: null, dir: "asc" });
  const latest = useRef({ columns, onSort: options.onSort });
  latest.current = { columns, onSort: options.onSort };
  const toggle = useCallback((key: string) => {
    const { columns: cols, onSort } = latest.current;
    if (!(key in cols)) return;
    setState((prev) => (prev.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: cols[key] }));
    onSort?.();
  }, []);
  const can = useCallback((key: string) => key in latest.current.columns, []);
  return { key: state.key, dir: state.dir, toggle, can };
}

/**
 * A header cell that sorts its table. The whole cell is the click target (as DataTable's always
 * was); the inner button is what keyboard users tab to, and its Enter/Space click bubbles up to
 * the same handler. Without a sortable `col` it renders a plain header in the same layout.
 *
 * `after` sits beside the button rather than in it — a link the header carries (a column header
 * in an AI answer that cites a page) stays a link of its own, and clicking it does not sort.
 */
export function SortableTh<T>({
  sort,
  col,
  align,
  className = "",
  children,
  after,
  ...th
}: {
  sort: Pick<TableSort<T>, "key" | "dir" | "toggle" | "can">;
  col?: string;
  align?: "left" | "right" | "center";
  className?: string;
  children: ReactNode;
  after?: ReactNode;
} & Omit<ThHTMLAttributes<HTMLTableCellElement>, "children" | "className" | "align" | "onClick">) {
  const reverse = align === "right" ? "flex-row-reverse" : "";
  const extra = after ? (
    <span className="ml-1 inline-flex items-center gap-1 align-middle" onClick={(e) => e.stopPropagation()}>
      {after}
    </span>
  ) : null;
  if (!col || !sort.can(col)) {
    return (
      <th scope="col" className={className} {...th}>
        {children}
        {extra}
      </th>
    );
  }
  const active = sort.key === col;
  return (
    <th
      scope="col"
      aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}
      onClick={() => sort.toggle(col)}
      className={`${className} cursor-pointer select-none hover:text-ink ${active ? "text-ink" : ""}`}
      {...th}
    >
      {/* No handler of its own: its click (mouse, Enter or Space) bubbles to the cell's.
          align-middle: reversed, the row's baseline came from the icon and right-aligned labels
          sat 2px above the others. */}
      <button
        type="button"
        className={`inline-flex items-center gap-1 rounded-sm align-middle [text-transform:inherit] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${reverse}`}
      >
        {children}
        <SortIcon active={active} dir={sort.dir} />
      </button>
      {extra}
    </th>
  );
}

function SortIcon({ active, dir }: { active: boolean; dir: SortDir }) {
  if (!active) return <ChevronsUpDown aria-hidden className="h-3 w-3 shrink-0 opacity-40" />;
  return dir === "asc" ? (
    <ChevronUp aria-hidden className="h-3 w-3 shrink-0" />
  ) : (
    <ChevronDown aria-hidden className="h-3 w-3 shrink-0" />
  );
}

/**
 * The same control for a list laid out as a grid, where there is no <th> to carry aria-sort: the
 * button says its state itself ("Made, sorted descending"). Put the buttons in a labelled group.
 */
export function SortButton<T>({
  sort,
  col,
  align,
  className = "",
  children,
}: {
  sort: Pick<TableSort<T>, "key" | "dir" | "toggle">;
  col: string;
  align?: "left" | "right";
  className?: string;
  children: ReactNode;
}) {
  const active = sort.key === col;
  return (
    <button
      type="button"
      onClick={() => sort.toggle(col)}
      className={`inline-flex cursor-pointer select-none items-center gap-1 rounded-sm [text-transform:inherit] hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${align === "right" ? "flex-row-reverse" : ""} ${className}`}
    >
      {children}
      {active && <span className="sr-only">, sorted {sort.dir === "asc" ? "ascending" : "descending"}</span>}
      <SortIcon active={active} dir={sort.dir} />
    </button>
  );
}
