"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Search } from "lucide-react";
import { RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { ExportMenu } from "@/components/ui/ExportMenu";
import { StatusMark } from "@/components/v2/StatusMark";
import { formatNumber } from "@/lib/gsc/core";
import type { AuditPage } from "@/lib/audit/types";
import { BUCKET_LABELS, pageRowItem } from "./AuditParts";
import { FOCUS, TABLE, URL_TH, PickRow, SeverityMark, TablePanel, UrlCell, pluralOf, scoreTone, statusTone } from "./reportParts";
import { useReport, type BucketFilter } from "./reportState";

/**
 * The Crawled Pages section: every URL the crawler saw, filterable by status and by substring, each
 * row expandable into the rules that fired on it. The site map shows the same table and filters.
 *
 * Once an issue is picked, the pages it affects come first (until a header is clicked) and the table
 * says which they are.
 */

const PAGE = 100;
const FILTERS: readonly BucketFilter[] = ["all", ...(["healthy", "issues", "broken", "redirects", "blocked"] as const)];

export function PageFilters() {
  const { report, bucket, setBucket, query, setQuery } = useReport();
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div role="group" aria-label="Page status" className="flex flex-wrap gap-1">
        {FILTERS.map((key) => (
          <button key={key} type="button" aria-pressed={bucket === key} onClick={() => setBucket(key)} className="rn-chip">
            {key === "all" ? "All" : BUCKET_LABELS[key]}
            <span className="text-ink3">{formatNumber(key === "all" ? report.pages.length : report.buckets[key])}</span>
          </button>
        ))}
      </div>
      <span className="relative w-48 max-w-full">
        <Search className="pointer-events-none absolute top-[9px] left-2.5 size-3.5 text-ink3" aria-hidden />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter URLs…"
          aria-label="Filter pages by URL or title"
          className="rn-in pl-8"
        />
      </span>
    </div>
  );
}

/** Says which issue's pages are highlighted, and turns that off. */
export function LitNote() {
  const { lit, clearLit } = useReport();
  if (!lit) return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
      <span className="text-ink2">Pages hit by the selected issue come first:</span>
      <span className="font-medium text-ink">{lit.label}</span>
      <button type="button" onClick={clearLit} className="rn-btn rn-btn-quiet rn-btn-sm">
        Clear highlight
      </button>
    </div>
  );
}

const none: SortColumns<AuditPage> = {};

export function PagesTable() {
  const { report, matchesPage, bucket, query, hintsOf, lit, isLit, pickedKey } = useReport();
  const [limit, setLimit] = useState(PAGE);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const filtered = useMemo(() => {
    const rows = report.pages.filter(matchesPage);
    // The order stays the crawl's within each half: sort() is stable.
    return lit ? rows.sort((a, b) => Number(isLit(b)) - Number(isLit(a))) : rows;
  }, [report.pages, matchesPage, lit, isLit]);

  // Issues sorts by the count the row shows: the page's own rules, not the site-level ones.
  const sortColumns = useMemo<SortColumns<AuditPage>>(
    () => ({
      url: (p) => p.url,
      status: (p) => p.statusCode || null,
      depth: (p) => p.depth,
      linkScore: (p) => p.linkScore,
      inbound: (p) => p.inbound,
      issues: (p) => hintsOf(p).length,
      words: (p) => p.wordCount,
      geo: (p) => p.geoScore,
      ...(lit ? { affected: (p: AuditPage) => isLit(p) } : none),
    }),
    [hintsOf, lit, isLit],
  );
  const sort = useTableSort(filtered, sortColumns, { onSort: () => setLimit(PAGE) });

  // Another filter starts at the top of its own list.
  useEffect(() => {
    setLimit(PAGE);
  }, [bucket, query]);

  // A page picked on the map is brought into the table, however far down it is.
  const at = sort.rows.findIndex((p) => pickedKey === `page:${p.url}`);
  const shown = Math.min(sort.rows.length, at >= limit ? Math.ceil((at + 1) / PAGE) * PAGE : limit);

  const toggle = (url: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(url)) next.delete(url);
      else next.add(url);
      return next;
    });

  return (
    <TablePanel
      title="Crawled Pages"
      note={pluralOf(filtered.length, "page", "pages")}
      actions={
        <ExportMenu
          name="audit-pages"
          getData={() => ({
            headers: ["URL", "Status", "Depth", "Link Score", "Inbound", "Outbound", "Issues", "Words", "Title length", "Indexable", "GEO", "LCP"],
            rows: filtered.map((page) => [
              page.url,
              page.statusCode,
              page.depth,
              page.linkScore,
              page.inbound,
              page.outbound,
              page.issues,
              page.wordCount,
              page.titleLen,
              page.indexable ? "yes" : "no",
              page.geoScore,
              page.lcp ?? "",
            ]),
          })}
        />
      }
      footer={
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2 text-xs text-ink2">
          <span>
            Showing {formatNumber(shown)} of {pluralOf(filtered.length, "page", "pages")}
          </span>
          {shown < sort.rows.length && (
            <button type="button" onClick={() => setLimit(shown + PAGE)} className="rn-btn rn-btn-sm">
              Load more
            </button>
          )}
        </div>
      }
    >
      <table className={TABLE}>
        <thead>
          <tr>
            <SortableTh sort={sort} col="url" className={URL_TH}>URL</SortableTh>
            <SortableTh sort={sort} col="status">Status</SortableTh>
            <SortableTh sort={sort} col="depth" align="right" className="text-right">Depth</SortableTh>
            <SortableTh sort={sort} col="linkScore" align="right" className="text-right" title="Internal PageRank">Link Score</SortableTh>
            <SortableTh sort={sort} col="inbound" align="right" className="text-right" title="Links in from other crawled pages">In</SortableTh>
            <SortableTh sort={sort} col="issues" align="right" className="text-right">Issues</SortableTh>
            <SortableTh sort={sort} col="words" align="right" className="text-right">Words</SortableTh>
            <SortableTh sort={sort} col="geo" align="right" className="text-right">GEO</SortableTh>
            {lit && <SortableTh sort={sort} col="affected">Affected</SortableTh>}
            <RowActionsHeader />
          </tr>
        </thead>
        <tbody>
          {sort.rows.slice(0, shown).map((page) => {
            const open = expanded.has(page.url);
            const hints = hintsOf(page);
            const Arrow = open ? ChevronDown : ChevronRight;
            return (
              <Fragment key={page.url}>
                <PickRow id={`page:${page.url}`}>
                  <UrlCell url={page.url} pick={() => ({ kind: "page", url: page.url })} sub={page.title || undefined} />
                  <td>
                    <StatusMark tone={statusTone(page.statusCode)}>{page.statusCode || "—"}</StatusMark>
                  </td>
                  <td className="text-right text-ink2">{page.depth}</td>
                  <td className="text-right">{page.linkScore}</td>
                  <td className="text-right text-ink2">{page.inbound}</td>
                  <td className="text-right">
                    {hints.length > 0 ? (
                      <button
                        type="button"
                        onClick={() => toggle(page.url)}
                        aria-expanded={open}
                        aria-label={`${pluralOf(hints.length, "issue", "issues")}: ${open ? "hide" : "show"}`}
                        title={open ? "Hide issues" : "Show issues"}
                        className={`inline-flex h-6 cursor-pointer items-center gap-1 px-1 font-medium text-ink hover:text-acc-ink ${FOCUS}`}
                      >
                        <Arrow className="size-3" aria-hidden />
                        {hints.length}
                      </button>
                    ) : (
                      <span className="text-ink3">0</span>
                    )}
                  </td>
                  <td className="text-right text-ink2">{formatNumber(page.wordCount)}</td>
                  <td className="text-right">
                    <StatusMark tone={scoreTone(page.geoScore)}>{page.geoScore}</StatusMark>
                  </td>
                  {lit && <td>{isLit(page) ? <StatusMark tone="mid">Yes</StatusMark> : <span className="text-ink3">No</span>}</td>}
                  <RowActionsCell item={() => pageRowItem(page, hints)} />
                </PickRow>

                {open && hints.length > 0 && (
                  <tr className="[&>td]:bg-sunk">
                    <td colSpan={lit ? 10 : 9}>
                      <ul className="flex flex-col gap-2 py-2">
                        {hints.map((hint) => (
                          <li key={hint.id} className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                            <SeverityMark sev={hint.severity} />
                            <span className="font-medium text-ink">{hint.label}</span>
                            <span className="rn-tag">{hint.group.toUpperCase()}</span>
                            <span className="min-w-0 basis-full text-ink2">{hint.how}</span>
                          </li>
                        ))}
                      </ul>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      {filtered.length === 0 && <p className="border-t border-line px-5 py-10 text-center text-xs text-ink2">No pages match.</p>}
    </TablePanel>
  );
}

export function PagesTab() {
  return (
    <>
      <PageFilters />
      <LitNote />
      <PagesTable />
    </>
  );
}
