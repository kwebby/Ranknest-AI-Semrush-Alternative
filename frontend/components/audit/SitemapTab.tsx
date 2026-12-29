"use client";

import { useMemo, useState } from "react";
import { RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import type { RowActionItem } from "@/components/actions/actionItems";
import { Figure, Figures } from "@/components/reports/kit";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { ExportMenu } from "@/components/ui/ExportMenu";
import { formatNumber } from "@/lib/gsc/core";
import type { AuditReport } from "@/lib/audit/types";
import { TABLE, URL_TH, FilterFigures, MoreRows, PickRow, TablePanel, UrlCell, pluralOf, rowPick } from "./reportParts";
import { useReport } from "./reportState";

/**
 * Two reconciliations that both come free from data already crawled:
 *   • sitemap × crawl — the four states a URL can be in
 *   • security headers — HTTPS, HSTS and mixed content per page
 *
 * "In sitemap, not crawled" is the interesting bucket: those URLs are declared but unreachable from
 * your internal links, so they don't appear in `pages` at all.
 */

type Bucket = "all" | "orphan-sitemap" | "not-in-sitemap" | "non-indexable";

const BUCKET_META: Record<Exclude<Bucket, "all">, { label: string; hint: string }> = {
  "orphan-sitemap": {
    label: "In sitemap, not crawled",
    hint: "Declared in the sitemap but unreachable by following internal links.",
  },
  "not-in-sitemap": {
    label: "Crawled, not in sitemap",
    hint: "Reachable pages your sitemap never declares.",
  },
  "non-indexable": {
    label: "Non-indexable in sitemap",
    hint: "A sitemap should only list pages you want indexed.",
  },
};

const MAX_ROWS = 300;

type SitemapRow = AuditReport["sitemap"]["rows"][number];

// The Yes/No columns are answers, not missing values: "yes" sorts first on the first click.
const SORT: SortColumns<SitemapRow> = {
  url: (r) => r.url,
  inSitemap: (r) => r.inSitemap,
  inCrawl: (r) => r.inCrawl,
  indexable: (r) => r.indexable,
};

const sitemapItem = (row: SitemapRow): RowActionItem => ({
  source: "Site audit (sitemap)",
  title: row.url,
  fields: [
    ["In sitemap", row.inSitemap],
    ["Crawled", row.inCrawl],
    ["Indexable", row.indexable],
  ],
  url: row.url,
});

/** Neither answer is a problem by itself, so there's no mark. */
const Answer = ({ on }: { on: boolean }) => <span className={on ? "text-ink" : "text-ink3"}>{on ? "Yes" : "No"}</span>;

export function SitemapTab() {
  const { report } = useReport();
  const [bucket, setBucket] = useState<Bucket>("all");
  const { sitemap, security } = report;

  const rows = useMemo(() => {
    switch (bucket) {
      case "orphan-sitemap":
        return sitemap.rows.filter((r) => r.inSitemap && !r.inCrawl);
      case "not-in-sitemap":
        return sitemap.rows.filter((r) => r.inCrawl && !r.inSitemap);
      case "non-indexable":
        return sitemap.rows.filter((r) => r.inSitemap && !r.indexable);
      default:
        return sitemap.rows;
    }
  }, [sitemap.rows, bucket]);
  // Sorted before the 300-row cut, so the first 300 are the true top of the list.
  const sort = useTableSort(rows, SORT);

  const tiles: { key: Bucket; label: string; value: number }[] = [
    { key: "all", label: "In sitemap & crawled", value: sitemap.inBoth },
    { key: "orphan-sitemap", label: BUCKET_META["orphan-sitemap"].label, value: sitemap.inSitemapNotCrawled },
    { key: "not-in-sitemap", label: BUCKET_META["not-in-sitemap"].label, value: sitemap.crawledNotInSitemap },
    { key: "non-indexable", label: BUCKET_META["non-indexable"].label, value: sitemap.nonIndexableInSitemap },
  ];

  return (
    <>
      <FilterFigures label="Show only" tiles={tiles} value={bucket} onChange={setBucket} />
      {bucket !== "all" && <p className="text-[11px] leading-4 text-ink2">{BUCKET_META[bucket].hint}</p>}

      <TablePanel
        title={bucket === "all" ? "All URLs" : BUCKET_META[bucket].label}
        note={pluralOf(rows.length, "URL", "URLs")}
        actions={
          <ExportMenu
            name="audit-sitemap"
            disabled={!rows.length}
            getData={() => ({
              headers: ["URL", "In sitemap", "In crawl", "Indexable"],
              rows: rows.map((row) => [row.url, row.inSitemap ? "yes" : "no", row.inCrawl ? "yes" : "no", row.indexable ? "yes" : "no"]),
            })}
          />
        }
        footer={<MoreRows shown={MAX_ROWS} total={rows.length} />}
      >
        <table className={TABLE}>
          <thead>
            <tr>
              <SortableTh sort={sort} col="url" className={URL_TH}>URL</SortableTh>
              <SortableTh sort={sort} col="inSitemap">Sitemap</SortableTh>
              <SortableTh sort={sort} col="inCrawl">Crawled</SortableTh>
              <SortableTh sort={sort} col="indexable">Indexable</SortableTh>
              <RowActionsHeader />
            </tr>
          </thead>
          <tbody>
            {sort.rows.slice(0, MAX_ROWS).map((row) => (
              <PickRow key={row.url} id={`row:sitemap:${row.url}`}>
                <UrlCell url={row.url} pick={() => rowPick("sitemap", row.url, sitemapItem(row))} />
                <td><Answer on={row.inSitemap} /></td>
                <td><Answer on={row.inCrawl} /></td>
                <td><Answer on={row.indexable} /></td>
                <RowActionsCell item={() => sitemapItem(row)} />
              </PickRow>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <p className="border-t border-line px-5 py-8 text-center text-xs text-ink2">Nothing in this bucket.</p>}
      </TablePanel>

      {/* ── security headers ── */}
      <section aria-labelledby="audit-security" className="flex flex-col gap-2">
        <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
          <h2 id="audit-security" className="text-xs font-semibold text-ink">
            Security headers <span className="ml-1 text-[11px] font-normal text-ink2">{pluralOf(security.rows.length, "page", "pages")}</span>
          </h2>
          <ExportMenu
            name="audit-security"
            disabled={!security.rows.length}
            getData={() => ({
              headers: ["URL", "HTTPS", "HSTS", "Mixed content"],
              rows: security.rows.map((row) => [row.url, row.https ? "yes" : "no", row.hsts ? "yes" : "no", row.mixedContent ? "yes" : "no"]),
            })}
          />
        </div>
        <Figures label="Security headers">
          <Figure label="HTTPS pages">{formatNumber(security.httpsPages)}</Figure>
          <Figure label="Missing HSTS">{formatNumber(security.noHsts)}</Figure>
          <Figure label="Mixed content">{formatNumber(security.mixedContent)}</Figure>
        </Figures>
      </section>
    </>
  );
}
