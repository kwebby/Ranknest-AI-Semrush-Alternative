"use client";

import { useEffect, useState, type ReactNode } from "react";
import { RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";

/**
 * The small shared cells, badges and shells the Backlink and Competitor tables are
 * assembled from. These live outside DataTable because these screens render raw
 * <table>s (expandable rows, colspan detail panes) rather than column definitions.
 */

/**
 * Runs a table loader whenever the view (or `extraKey`) changes.
 *
 * Only `view` and `opts.extraKey` are dependencies on purpose: `loadTable` params are
 * object literals that would be new on every render, and callers signal a genuine
 * change by bumping extraKey.
 */
export function useTableData<V extends string, O extends { extraKey?: string }, R>(
  loadTable: (view: V, opts?: O) => Promise<R | null>,
  view: V,
  opts?: O,
): { result: R | null; loading: boolean } {
  const [result, setResult] = useState<R | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    loadTable(view, opts).then((r) => {
      if (alive) {
        setResult(r);
        setLoading(false);
      }
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, opts?.extraKey]);

  return { result, loading };
}

/** Spam score 0–100: green below 10, amber to 30, red above. */
export function SpamBadge({ score }: { score: number | null | undefined }) {
  if (score == null) return <span className="text-brand-text/30">—</span>;
  const tone =
    score >= 30
      ? "bg-danger/10 text-danger"
      : score >= 10
        ? "bg-accent/15 text-accent"
        : "bg-primary/10 text-primary";
  return (
    <span
      className={`inline-block rounded-full px-1.5 py-0.5 text-[11px] font-bold tabular-nums ${tone}`}
    >
      {score}
    </span>
  );
}

export function FollowBadge({ dofollow }: { dofollow: boolean }) {
  return dofollow ? (
    <span className="rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-bold text-primary">
      follow
    </span>
  ) : (
    <span className="rounded-full bg-brand-muted px-1.5 py-0.5 text-[10px] font-bold text-brand-text/55 dark:bg-brand-dark-border">
      nofollow
    </span>
  );
}

/** DataForSEO ranks are 0–1000; the UI shows the familiar 0–100 Domain Rating. */
export function RankCell({ rank }: { rank: number }) {
  const dr = Math.round(rank / 10);
  const tone = dr >= 40 ? "text-primary" : dr >= 20 ? "text-accent" : "text-brand-text/55";
  return (
    <span className={`tabular-nums font-bold ${tone}`} title="Domain Rating (0–100)">
      {dr}
    </span>
  );
}

export function TableSkeleton() {
  return (
    <div className="space-y-2">
      {Array.from({ length: 8 }).map((_, i) => (
        <div
          key={i}
          className="h-[34px] animate-pulse rounded-[5px] bg-raise motion-reduce:animate-none"
        />
      ))}
    </div>
  );
}

export function EmptyRow({ label = "No data returned." }: { label?: string }) {
  return (
    <p className="rounded-lg border border-line p-6 text-center text-xs text-ink2">
      {label}
    </p>
  );
}

/**
 * Row actions (Add to notes · Copy · Ask AI) for the raw tables built from these primitives:
 * put <ActionsHeader/> last in the header row, <ActionsCell item={() => ({…})}/> last in each data
 * row, add `group` to the data <tr> so the icons brighten on hover, and bump any detail row's
 * colSpan by one. Describe the row lazily — the function only runs when an action is clicked.
 */
export { RowActionsCell as ActionsCell, RowActionsHeader as ActionsHeader };
export type { RowActionItem } from "@/components/actions/actionItems";

export function ScrollTable({ head, children }: { head: ReactNode; children: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-panel">
      <table className="rn-tbl min-w-[680px]">
        <thead>
          {head}
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
