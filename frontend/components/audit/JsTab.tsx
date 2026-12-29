"use client";

import { RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import type { RowActionItem } from "@/components/actions/actionItems";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { ExportMenu } from "@/components/ui/ExportMenu";
import type { AuditReport } from "@/lib/audit/types";
import { TABLE, URL_TH, EmptySection, Flag, PickRow, TablePanel, UrlCell, pluralOf, rowPick } from "./reportParts";
import { pickKey, useReport, type AuditPick } from "./reportState";

/**
 * The JavaScript section: raw HTML vs rendered DOM. Only the crawl4ai sidecar fetches both, so without
 * it the section explains itself instead of showing an empty table.
 */

type DiffRow = AuditReport["jsDiff"]["pages"][number];

// The flag columns sort "differs" first on the first click: the pages to fix come to the top.
const SORT: SortColumns<DiffRow> = {
  url: (p) => p.url,
  contentOnlyInJs: (p) => p.contentOnlyInJs,
  titleDiff: (p) => p.titleDiff,
  h1Diff: (p) => p.h1Diff,
  canonicalDiff: (p) => p.canonicalDiff,
};

const diffItem = (page: DiffRow): RowActionItem => ({
  source: "Site audit (JavaScript)",
  title: page.url,
  fields: [
    ["Content only in JS", page.contentOnlyInJs],
    ["Title differs", page.titleDiff],
    ["H1 differs", page.h1Diff],
    ["Canonical differs", page.canonicalDiff],
  ],
  url: page.url,
});

export function JsTab() {
  const { report, pageByUrl } = useReport();
  const diff = report.jsDiff;
  const sort = useTableSort(diff.pages, SORT);
  const pickOf = (page: DiffRow): AuditPick => (pageByUrl.has(page.url) ? { kind: "page", url: page.url } : rowPick("js", page.url, diffItem(page)));

  if (!report.crawl.jsRendered)
    return (
      <EmptySection title="This crawl read plain HTML only">
        The raw-vs-rendered JavaScript diff needs the crawl4ai sidecar (it renders each page with and without JS). Start the Python crawler and re-run to compare what only appears after
        JavaScript runs — the content most AI crawlers miss.
      </EmptySection>
    );

  if (!diff.affected)
    return (
      <EmptySection title="No JavaScript-dependent content found">
        Your pages render their key content in raw HTML. Great for AI crawlers.
      </EmptySection>
    );

  return (
    <TablePanel
      title="Raw vs Rendered"
      note={`${pluralOf(diff.affected, "page differs", "pages differ")}. Content that only exists after JS is invisible to most AI crawlers.`}
      actions={
        <ExportMenu
          name="audit-js-diff"
          getData={() => ({
            headers: ["URL", "Content only in JS", "Title differs", "H1 differs", "Canonical differs"],
            rows: diff.pages.map((page) => [
              page.url,
              page.contentOnlyInJs ? "yes" : "no",
              page.titleDiff ? "yes" : "no",
              page.h1Diff ? "yes" : "no",
              page.canonicalDiff ? "yes" : "no",
            ]),
          })}
        />
      }
    >
      <table className={TABLE}>
        <thead>
          <tr>
            <SortableTh sort={sort} col="url" className={URL_TH}>URL</SortableTh>
            <SortableTh sort={sort} col="contentOnlyInJs">Content JS-only</SortableTh>
            <SortableTh sort={sort} col="titleDiff">Title diff</SortableTh>
            <SortableTh sort={sort} col="h1Diff">H1 diff</SortableTh>
            <SortableTh sort={sort} col="canonicalDiff">Canonical diff</SortableTh>
            <RowActionsHeader />
          </tr>
        </thead>
        <tbody>
          {sort.rows.map((page) => (
            <PickRow key={page.url} id={pickKey(pickOf(page))}>
              <UrlCell url={page.url} pick={() => pickOf(page)} />
              <td><Flag on={page.contentOnlyInJs} /></td>
              <td><Flag on={page.titleDiff} /></td>
              <td><Flag on={page.h1Diff} /></td>
              <td><Flag on={page.canonicalDiff} /></td>
              <RowActionsCell item={() => diffItem(page)} />
            </PickRow>
          ))}
        </tbody>
      </table>
    </TablePanel>
  );
}
