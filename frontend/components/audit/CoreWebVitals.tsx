"use client";

import { RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import type { RowActionItem } from "@/components/actions/actionItems";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { ExportMenu } from "@/components/ui/ExportMenu";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import type { AuditReport } from "@/lib/audit/types";
import { pathOf } from "./pageMap";
import { GRADE_WORD, TABLE, URL_TH, Graded, PickRow, TablePanel, UrlCell, pluralOf, rowPick, vitalText } from "./reportParts";
import { pickKey, useReport, type AuditPick } from "./reportState";

/**
 * The Lighthouse table on the Overview section. Renders nothing when the audit ran without a
 * Lighthouse pass (demo crawls and the built-in crawler both skip it).
 */

type CwvRow = NonNullable<AuditReport["cwv"]>[number];

const NO_ROWS: CwvRow[] = [];

// Scores sort highest-first and LCP/CLS/TBT slowest-first on the first click: either way the
// pages worth a look come to the top.
const SORT: SortColumns<CwvRow> = {
  url: (r) => pathOf(r.url),
  performance: (r) => r.performance,
  accessibility: (r) => r.accessibility,
  bestPractices: (r) => r.bestPractices,
  seo: (r) => r.seo,
  lcp: (r) => r.lcp,
  cls: (r) => r.cls,
  tbt: (r) => r.tbt,
};

/** Lighthouse's own steps for its 0 to 100 scores. */
const lighthouse = (score: number): StatusTone => (score >= 90 ? "ok" : score >= 50 ? "mid" : "bad");
/** Good / needs improvement / poor, per the Core Web Vitals thresholds. */
const vital = (good: number, ni: number) => (value: number): StatusTone => (value <= good ? "ok" : value <= ni ? "mid" : "bad");
const LCP = vital(2.5, 4);
const CLS = vital(0.1, 0.25);
const TBT = vital(200, 600);

const cwvItem = (row: CwvRow): RowActionItem => ({
  source: "Site audit (Core Web Vitals)",
  title: row.url,
  fields: [
    ["Performance", row.performance],
    ["Accessibility", row.accessibility],
    ["Best Practices", row.bestPractices],
    ["SEO", row.seo],
    ["LCP", vitalText.lcp(row.lcp)],
    ["CLS", vitalText.cls(row.cls)],
    ["TBT", vitalText.tbt(row.tbt)],
  ],
  url: row.url,
});

export function CoreWebVitals() {
  const { report, pageByUrl } = useReport();
  const rows = report.cwv ?? NO_ROWS;
  const sort = useTableSort(rows, SORT);
  if (!rows.length) return null;
  // A crawled page's own panel has these numbers too, with the rest of what's known about it.
  const pickOf = (row: CwvRow): AuditPick => (pageByUrl.has(row.url) ? { kind: "page", url: row.url } : rowPick("vitals", row.url, cwvItem(row)));

  return (
    <TablePanel
      title="Core Web Vitals"
      note={`Lighthouse, ${pluralOf(rows.length, "sampled page", "sampled pages")}`}
      actions={
        <>
          <span className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-ink2">
            {(["ok", "mid", "bad"] as const).map((tone) => (
              <StatusMark key={tone} tone={tone}>
                {GRADE_WORD[tone]}
              </StatusMark>
            ))}
          </span>
          <ExportMenu
            name="audit-core-web-vitals"
            getData={() => ({
              headers: ["URL", "Performance", "Accessibility", "Best Practices", "SEO", "LCP (s)", "CLS", "TBT (ms)"],
              rows: rows.map((row) => [row.url, row.performance ?? "", row.accessibility ?? "", row.bestPractices ?? "", row.seo ?? "", row.lcp ?? "", row.cls ?? "", row.tbt ?? ""]),
            })}
          />
        </>
      }
    >
      <table className={TABLE}>
        <thead>
          <tr>
            <SortableTh sort={sort} col="url" className={URL_TH}>URL</SortableTh>
            <SortableTh sort={sort} col="performance" title="Performance">Perf</SortableTh>
            <SortableTh sort={sort} col="accessibility" title="Accessibility">A11y</SortableTh>
            <SortableTh sort={sort} col="bestPractices" title="Best Practices">Best Pr.</SortableTh>
            <SortableTh sort={sort} col="seo">SEO</SortableTh>
            <SortableTh sort={sort} col="lcp" title="Largest Contentful Paint">LCP</SortableTh>
            <SortableTh sort={sort} col="cls" title="Cumulative Layout Shift">CLS</SortableTh>
            <SortableTh sort={sort} col="tbt" title="Total Blocking Time">TBT</SortableTh>
            <RowActionsHeader />
          </tr>
        </thead>
        <tbody>
          {sort.rows.map((row) => (
            <PickRow key={row.url} id={pickKey(pickOf(row))}>
              <UrlCell url={row.url} pick={() => pickOf(row)} />
              <td><Graded value={row.performance} tone={lighthouse} /></td>
              <td><Graded value={row.accessibility} tone={lighthouse} /></td>
              <td><Graded value={row.bestPractices} tone={lighthouse} /></td>
              <td><Graded value={row.seo} tone={lighthouse} /></td>
              <td><Graded value={row.lcp} text={vitalText.lcp(row.lcp)} tone={LCP} /></td>
              <td><Graded value={row.cls} tone={CLS} /></td>
              <td><Graded value={row.tbt} text={vitalText.tbt(row.tbt)} tone={TBT} /></td>
              <RowActionsCell item={() => cwvItem(row)} />
            </PickRow>
          ))}
        </tbody>
      </table>
    </TablePanel>
  );
}
