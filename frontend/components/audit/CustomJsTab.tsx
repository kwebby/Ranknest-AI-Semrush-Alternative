"use client";

import { useMemo } from "react";
import { RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import type { RowActionItem } from "@/components/actions/actionItems";
import { Note } from "@/components/settings/ui";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { ExportMenu } from "@/components/ui/ExportMenu";
import { StatusMark } from "@/components/v2/StatusMark";
import { formatNumber } from "@/lib/gsc/core";
import { snippetColumns } from "@/lib/audit/snippet-columns";
import type { AuditPage, AuditReport } from "@/lib/audit/types";
import { TABLE, EmptySection, MoreRows, PickRow, TablePanel, UrlCell, pluralOf, rowPick } from "./reportParts";
import { useReport } from "./reportState";

/**
 * A run as the report carries it. `columns` (the snippet's own column titles) is newer than the
 * report type and missing from saved reports, so it is optional here.
 */
type SnippetRun = AuditReport["snippetRuns"][number];

const MAX_ROWS = 300;

/** One snippet value as the table prints it; a failed run shows its error in the first column. */
const cell = (page: AuditPage, id: string, index: number): string => {
  const res = page.snippets?.[id];
  if (!res) return "";
  if (!res.ok) return index === 0 ? `⚠ ${res.error ?? "error"}` : "";
  return String(res.values?.[index] ?? "");
};

/**
 * Results from user-authored JavaScript snippets, one column group per snippet.
 *
 * A snippet returns a value, not a verdict — turning that value into a pass/fail belongs
 * to the rule layer, which keeps the dangerous surface (arbitrary code) separate from the
 * scoring surface (data).
 */
export function CustomJsTab() {
  const { report } = useReport();
  const runs: SnippetRun[] = report.snippetRuns ?? [];
  // Snippets run only in the advanced crawler's browser. A plain-HTML audit never ran them, and
  // "re-run with snippets enabled" would send the user after the wrong switch.
  const plainHtml = report.crawl?.jsRendered === false;

  // Shared with the full-report export, so this table, its CSV and that file carry the same headers.
  const columns = useMemo(
    () => snippetColumns(report.snippetRuns ?? [], report.pages),
    [report.snippetRuns, report.pages],
  );

  const rows = useMemo(
    () => report.pages.filter((p) => p.snippets && Object.keys(p.snippets).length > 0),
    [report.pages],
  );

  // One sortable column per snippet value; an error cell sorts with the empty ones, after every
  // real value.
  const sortColumns = useMemo(() => {
    const out: SortColumns<AuditPage> = { url: (p) => p.url };
    for (const c of columns)
      out[`${c.id}-${c.index}`] = (p) => {
        const v = cell(p, c.id, c.index);
        return v.startsWith("⚠") ? null : v;
      };
    return out;
  }, [columns]);
  // Sorted before the 300-row cut, so the first 300 are the true top of the list.
  const sort = useTableSort(rows, sortColumns);

  if (!runs.length) {
    return (
      <EmptySection title="No custom JavaScript ran">
        Open <strong className="font-semibold text-ink">Audit settings → Custom JavaScript</strong>{" "}
        to add a snippet, or describe what you want and let AI write it. Each one runs in the page after it finishes rendering and returns a value per URL. Requires &quot;Render JavaScript&quot;.
      </EmptySection>
    );
  }

  const item = (page: AuditPage): RowActionItem => ({
    source: "Site audit (custom JS)",
    title: page.url,
    fields: columns.map((c) => [c.label, cell(page, c.id, c.index)] as const),
    url: page.url,
  });

  return (
    <>
      {plainHtml && rows.length === 0 && (
        <Note tone="warn">
          Custom JavaScript only runs with the advanced crawler, which opens each page in a real browser. This audit read the plain HTML instead, so none of these snippets ran. Check that{" "}
          <strong className="font-semibold">Render JavaScript</strong> is on in Audit settings and the advanced crawler is installed (Settings), then run the audit again.
        </Note>
      )}
      <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(240px,100%),1fr))] gap-3">
        {runs.map((run) => (
          <li key={run.id} className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-line bg-panel px-4 py-3 text-xs">
            <h2 className="truncate font-semibold text-ink" title={run.name}>
              {run.name}
            </h2>
            <span className="text-ink2">
              {formatNumber(run.ok)} ok · {formatNumber(run.failed)} failed
            </span>
            {run.sampleError && (
              <StatusMark tone="bad" wrap>
                {run.sampleError}
              </StatusMark>
            )}
          </li>
        ))}
      </ul>

      <TablePanel
        title="Results by URL"
        note={pluralOf(rows.length, "page", "pages")}
        actions={
          <ExportMenu
            name="audit-custom-js"
            disabled={!rows.length}
            getData={() => ({
              headers: ["URL", ...columns.map((c) => c.label)],
              rows: rows.map((page) => [page.url, ...columns.map((c) => cell(page, c.id, c.index))]),
            })}
          />
        }
        footer={<MoreRows shown={MAX_ROWS} total={rows.length} />}
      >
        <table className={TABLE}>
          <thead>
            <tr>
              <SortableTh sort={sort} col="url" className="min-w-72">URL</SortableTh>
              {columns.map((c) => (
                <SortableTh key={`${c.id}-${c.index}`} sort={sort} col={`${c.id}-${c.index}`} className="min-w-32">
                  {c.label}
                </SortableTh>
              ))}
              <RowActionsHeader />
            </tr>
          </thead>
          <tbody>
            {sort.rows.slice(0, MAX_ROWS).map((page) => (
              <PickRow key={page.url} id={`row:snippets:${page.url}`}>
                <UrlCell url={page.url} pick={() => rowPick("snippets", page.url, item(page))} />
                {columns.map((c) => {
                  const value = cell(page, c.id, c.index);
                  const failed = value.startsWith("⚠");
                  return (
                    <td key={`${c.id}-${c.index}`} className="max-w-0 truncate" title={value}>
                      {failed ? <StatusMark tone="bad">{value.replace(/^⚠ /, "")}</StatusMark> : value}
                    </td>
                  );
                })}
                <RowActionsCell item={() => item(page)} />
              </PickRow>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && (
          <p className="border-t border-line px-5 py-8 text-center text-xs text-ink2">
            {plainHtml
              ? "No results: this audit didn't open pages in a browser."
              : "No page sent back results. Run the audit again to retry."}
          </p>
        )}
      </TablePanel>
    </>
  );
}
