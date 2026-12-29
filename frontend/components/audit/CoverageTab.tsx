"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import type { RowActionItem } from "@/components/actions/actionItems";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { ExportMenu } from "@/components/ui/ExportMenu";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import { formatNumber } from "@/lib/gsc/core";
import type { AuditReport, GscCoverageBucket } from "@/lib/audit/types";
import { TABLE, URL_TH, EmptySection, FilterFigures, MoreRows, PickRow, TablePanel, UrlCell, pluralOf, rowPick } from "./reportParts";
import { useReport } from "./reportState";

/**
 * The GSC Coverage section: the crawl × Search Console join. Everything here needs a connected
 * property, so without one the section is a single explainer card.
 */

/** Older saved reports can also hold "orphan-crawl" rows. */
const BUCKET_META: Record<GscCoverageBucket | "orphan-crawl", { label: string; tone: StatusTone; hint: string }> = {
  both: {
    label: "Crawled & ranking",
    tone: "ok",
    hint: "Healthy: in your crawl and getting impressions",
  },
  "orphan-gsc": {
    label: "Orphans (in GSC, not crawled)",
    tone: "bad",
    hint: "Google has them but they aren't linked in your site",
  },
  "zero-impression": {
    label: "Indexable, zero impressions",
    tone: "mid",
    hint: "Crawled & indexable but invisible in Search",
  },
  "high-imp-zero-click": {
    label: "High impressions, zero clicks",
    tone: "mid",
    hint: "Seen a lot, clicked never — title/snippet or intent gap",
  },
  "orphan-crawl": {
    label: "Crawled, not in GSC",
    tone: "off",
    hint: "",
  },
};

const MAX_ROWS = 300;

type CoverageRow = AuditReport["gscCoverage"]["rows"][number];

const SORT: SortColumns<CoverageRow> = {
  url: (r) => r.url,
  clicks: (r) => r.clicks,
  impressions: (r) => r.impressions,
  // 0 prints as "—" (no position), so it sorts with the empties; best position first.
  position: { value: (r) => r.position || null, first: "asc" },
  status: (r) => BUCKET_META[r.bucket].label,
};

const coverageItem = (row: CoverageRow): RowActionItem => ({
  source: "Site audit (GSC coverage)",
  title: row.url,
  fields: [
    ["Clicks", row.clicks],
    ["Impressions", row.impressions],
    ["Position", row.position ? row.position.toFixed(1) : null],
    ["Status", BUCKET_META[row.bucket].label],
  ],
  url: row.url,
});

export function CoverageTab() {
  const { report } = useReport();
  const coverage = report.gscCoverage;
  const [filter, setFilter] = useState<"all" | GscCoverageBucket>("all");
  const rows = useMemo(() => coverage.rows.filter((row) => filter === "all" || row.bucket === filter), [coverage.rows, filter]);
  // Sorted before the 300-row cut, so the first 300 are the true top of the list.
  const sort = useTableSort(rows, SORT);

  if (!coverage.connected)
    return (
      <EmptySection
        title="Search Console is not connected"
        action={
          <Link href="/properties" className="rn-btn rn-btn-pri">
            Connect a GSC property
          </Link>
        }
      >
        The crawl × Search Console join surfaces orphan pages, zero-impression pages, and high-impression/zero-click pages. Connect a GSC property and re-run the audit to unlock it.
      </EmptySection>
    );

  const { buckets } = coverage;
  const tiles = (
    [
      ["both", buckets.both],
      ["orphan-gsc", buckets.orphanGsc],
      ["zero-impression", buckets.zeroImpression],
      ["high-imp-zero-click", buckets.highImpZeroClick],
    ] as const
  ).map(([key, value]) => ({ key, label: BUCKET_META[key].label, value }));

  return (
    <>
      <FilterFigures label="Show only" tiles={tiles} value={filter} onChange={setFilter} />
      {filter !== "all" && <p className="text-[11px] leading-4 text-ink2">{BUCKET_META[filter].hint}</p>}

      <TablePanel
        title={filter === "all" ? "All URLs" : BUCKET_META[filter].label}
        note={pluralOf(rows.length, "URL", "URLs")}
        actions={
          <ExportMenu
            name="audit-gsc-coverage"
            getData={() => ({
              headers: ["URL", "In crawl", "In GSC", "Clicks", "Impressions", "Position", "Bucket"],
              rows: rows.map((row) => [row.url, row.inCrawl ? "yes" : "no", row.inGsc ? "yes" : "no", row.clicks, row.impressions, row.position ?? "", BUCKET_META[row.bucket].label]),
            })}
          />
        }
        footer={<MoreRows shown={MAX_ROWS} total={rows.length} />}
      >
        <table className={TABLE}>
          <thead>
            <tr>
              <SortableTh sort={sort} col="url" className={URL_TH}>URL</SortableTh>
              <SortableTh sort={sort} col="clicks" align="right" className="text-right">Clicks</SortableTh>
              <SortableTh sort={sort} col="impressions" align="right" className="text-right">Impr.</SortableTh>
              <SortableTh sort={sort} col="position" align="right" className="text-right">Pos.</SortableTh>
              <SortableTh sort={sort} col="status">Status</SortableTh>
              <RowActionsHeader />
            </tr>
          </thead>
          <tbody>
            {sort.rows.slice(0, MAX_ROWS).map((row) => (
              <PickRow key={row.url} id={`row:coverage:${row.url}`}>
                <UrlCell url={row.url} pick={() => rowPick("coverage", row.url, coverageItem(row))} />
                <td className="text-right">{formatNumber(row.clicks)}</td>
                <td className="text-right">{formatNumber(row.impressions)}</td>
                <td className="text-right text-ink2">{row.position ? row.position.toFixed(1) : "—"}</td>
                <td>
                  <StatusMark tone={BUCKET_META[row.bucket].tone}>{BUCKET_META[row.bucket].label}</StatusMark>
                </td>
                <RowActionsCell item={() => coverageItem(row)} />
              </PickRow>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <p className="border-t border-line px-5 py-8 text-center text-xs text-ink2">Nothing in this bucket.</p>}
      </TablePanel>
    </>
  );
}
