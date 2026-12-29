/**
 * The Custom JavaScript results as table columns: how many each snippet needs and what each one
 * is called.
 *
 * The Custom JS tab (and its CSV) and the full-report export both build their headers here. They
 * used to carry a copy each, and the copies drifted: the export used a single declared title that
 * the tab ignores, so the same data got two different sets of headers.
 */
import type { AuditReport } from "./types";

type SnippetRun = Pick<AuditReport["snippetRuns"][number], "id" | "name" | "columns">;
type SnippetPage = Pick<AuditReport["pages"][number], "snippets">;

export interface SnippetColumn {
  /** The snippet's id, the key into a page's `snippets`. */
  id: string;
  /** Which of the snippet's returned values this column shows. */
  index: number;
  label: string;
}

/** The widest result per snippet across the crawl. A failure takes one column, for its error. */
export function snippetWidths(pages: readonly SnippetPage[]): Map<string, number> {
  const widths = new Map<string, number>();
  for (const page of pages) {
    for (const [id, res] of Object.entries(page.snippets ?? {})) {
      const n = res.ok ? (res.values?.length ?? 0) : 1;
      widths.set(id, Math.max(widths.get(id) ?? 1, n));
    }
  }
  return widths;
}

/**
 * Every snippet's columns, in run order.
 *
 * One value: the snippet's name is its column, so renaming it in settings renames the column. A
 * single declared title is ignored on purpose. The AI writer stores `[name]` for a one-value
 * snippet, and renaming the snippet later leaves that title stale.
 *
 * Several values: the snippet's own titles when it declared more than one, then numbers for any
 * it didn't name. Declared titles show even on a crawl where every page failed, so the table keeps
 * its shape.
 */
export function snippetColumns(
  runs: readonly SnippetRun[],
  pages: readonly SnippetPage[],
): SnippetColumn[] {
  const widths = snippetWidths(pages);
  return runs.flatMap((run) => {
    const named = run.columns && run.columns.length > 1 ? run.columns.length : 1;
    const width = Math.max(widths.get(run.id) ?? 1, named);
    return Array.from({ length: width }, (_, i) => ({
      id: run.id,
      index: i,
      label: width > 1 ? (named > 1 && run.columns?.[i]) || `${run.name} ${i + 1}` : run.name,
    }));
  });
}
