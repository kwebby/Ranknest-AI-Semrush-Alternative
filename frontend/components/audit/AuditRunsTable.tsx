"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { NO_PAGE_READ, NO_SCORE } from "@/lib/audit/outcome";
import { formatNumber } from "@/lib/gsc/core";
import { DeltaTag, runDelta } from "./AuditCard";
import { formatDuration } from "./AuditParts";
import { FOCUS, TABLE, TablePanel, pluralOf } from "./reportParts";
import { crawlKindOf, runHref, savedLabel, type AuditRunSummary } from "./runCards";

/** Every listed run as a table. Picking one shows it in the details panel; a double-click on a row opens its report. */

const SORT: SortColumns<AuditRunSummary> = {
  domain: (r) => r.domain,
  saved: { value: (r) => Date.parse(r.savedAt), first: "desc" },
  took: (r) => r.meta.durationMs,
  health: (r) => r.meta.siteHealth,
  geo: (r) => r.meta.geoScore,
  pages: (r) => r.meta.pagesCrawled,
  errors: (r) => r.meta.errors,
  warnings: (r) => r.meta.warnings,
  crawl: (r) => crawlKindOf(r.meta),
};

const count = (n: number | null) => (n === null ? <span className="text-ink3">—</span> : formatNumber(n));

export function AuditRunsTable({ runs, picked, onPick }: { runs: AuditRunSummary[]; picked: string | null; onPick: (run: AuditRunSummary) => void }) {
  const router = useRouter();
  const sort = useTableSort(runs, SORT);
  return (
    <TablePanel title="Every crawl" note={pluralOf(runs.length, "run", "runs")}>
      <table className={TABLE}>
        <thead>
          <tr>
            <SortableTh sort={sort} col="domain">Domain</SortableTh>
            <SortableTh sort={sort} col="saved">Saved</SortableTh>
            <SortableTh sort={sort} col="took">Took</SortableTh>
            <SortableTh sort={sort} col="health" align="right" className="text-right">Site Health</SortableTh>
            <SortableTh sort={sort} col="geo" align="right" className="text-right">GEO</SortableTh>
            <SortableTh sort={sort} col="pages" align="right" className="text-right">Pages</SortableTh>
            <SortableTh sort={sort} col="errors" align="right" className="text-right">Errors</SortableTh>
            <SortableTh sort={sort} col="warnings" align="right" className="text-right">Warnings</SortableTh>
            <SortableTh sort={sort} col="crawl">Crawl</SortableTh>
          </tr>
        </thead>
        <tbody>
          {sort.rows.map((run) => {
            const { meta } = run;
            const on = run.id === picked;
            return (
              <tr key={run.id} onDoubleClick={() => router.push(runHref(run.id))} className={on ? "[&>td]:bg-tint" : undefined}>
                <td className="whitespace-nowrap">
                  <span className="inline-flex items-center gap-1.5">
                    <SiteIcon site={run.domain} />
                    <button type="button" aria-pressed={on} onClick={() => onPick(run)} className={`cursor-pointer text-left hover:text-acc-ink ${FOCUS}`}>
                      {run.domain}
                    </button>
                    <Link
                      href={runHref(run.id)}
                      title="Open report"
                      aria-label={`Open the audit of ${run.domain} saved ${savedLabel(run.savedAt)}`}
                      className={`inline-flex size-6 items-center justify-center text-ink3 hover:text-ink ${FOCUS}`}
                    >
                      <ArrowRight className="size-3.5" aria-hidden />
                    </Link>
                  </span>
                </td>
                <td className="whitespace-nowrap">
                  <time dateTime={run.savedAt}>{savedLabel(run.savedAt)}</time>
                </td>
                <td className="whitespace-nowrap text-ink2">{meta.durationMs ? formatDuration(meta.durationMs) : "—"}</td>
                <td className="text-right">
                  <span className="block">{meta.nothingRead ? <span title={meta.why ?? NO_PAGE_READ}>{NO_SCORE}</span> : meta.siteHealth === null ? "—" : Math.round(meta.siteHealth)}</span>
                  <DeltaTag delta={runDelta(run, "siteHealth")} hasPrevious={!!run.previous} scored={!meta.nothingRead} />
                </td>
                <td className="text-right">
                  <span className="block">{meta.nothingRead ? NO_SCORE : meta.geoScore === null ? "—" : Math.round(meta.geoScore)}</span>
                  <DeltaTag delta={runDelta(run, "geoScore")} hasPrevious={!!run.previous} scored={!meta.nothingRead} />
                </td>
                <td className="text-right">
                  {count(meta.pagesCrawled)}
                  {!!meta.unread && <span className="block text-[11px] text-ink2">{formatNumber(meta.unread)} not read</span>}
                </td>
                <td className="text-right">{count(meta.errors)}</td>
                <td className="text-right">{count(meta.warnings)}</td>
                <td className="whitespace-nowrap text-ink2">
                  <span className="block">{crawlKindOf(meta) ?? "—"}</span>
                  {meta.hasAnalysis && <span className="block text-[11px]">AI analysis</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </TablePanel>
  );
}
