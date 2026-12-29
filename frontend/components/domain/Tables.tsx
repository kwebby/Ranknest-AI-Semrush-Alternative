"use client";

import { useEffect, useMemo, useState } from "react";
import { ChevronDown, LoaderCircle } from "lucide-react";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { CHANGE_MEANS } from "@/lib/domain/change";
import { ORGANIC_FILTERS } from "@/lib/domain/filters";
import { compactNumber, formatNumber } from "@/lib/gsc/core";
import { EmptyRow, ScrollTable, TableSkeleton, useTableData } from "@/components/seo/TablePrimitives";
import { RowActions, RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import { Meter, Panel, pathOf } from "@/components/reports/kit";
import { ChipGroup, FindInput, LoadMore, OpenLink, Pick, PressGroup, TIGHTER, TableExport, pickedRow, type Picked } from "@/components/serp/parts";
import type { DomainKeywordRow, DomainPageRow, DomainSubdomainRow } from "@/lib/domain/types";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { SerpFeatures } from "./features";
import { bare, organicItem, pageKeywordItem, subdomainItem, topPageItem, DIST_BANDS } from "./items";
import { DistBar, Intent, Moved } from "./marks";
import type { PickProps } from "./Overview";
import type { LoadTable, PageKeywordRow } from "./useDomain";

/**
 * Competitor Analysis' keyword, page and subdomain tables.
 *
 * SPENDING: each tab, filter chip, the Subdomains choice and "Load more" loads its own rows the first
 * time it's opened, as it always has, and then reads them from memory. Opening a top page's row loads
 * that page's keywords. Nothing else here asks for data. In particular, picking a page by its name
 * only fills the details panel, and never opens its row.
 */

/* --------------------------------------------------- organic keywords --- */

// The chips' presets (ORGANIC_FILTERS) live in lib/domain/filters.ts: AI chat's domain_keywords
// asks for the very same rows.

const ORGANIC_PAGE = 1000;

// Positions sort #1-first on the first click: lower is better, unlike every other number here.
const ORGANIC_SORT: SortColumns<DomainKeywordRow> = {
  keyword: (r) => r.keyword,
  intent: (r) => r.intent,
  pos: { value: (r) => r.position, first: "asc" },
  volume: (r) => r.volume,
  traffic: (r) => r.etv,
  kd: (r) => r.kd,
  cpc: (r) => r.cpc,
  url: (r) => r.url,
};

const pickKeyword = (r: DomainKeywordRow, id: string): Picked => ({
  id,
  kind: "Organic keyword",
  item: organicItem(r),
  note: r.isLost ? "The position is the last one known before it was lost." : null,
});

export function OrganicTab({ loadTable, picked, onPick }: { loadTable: LoadTable } & PickProps) {
  const [filter, setFilter] = useState("all");
  const [rows, setRows] = useState<DomainKeywordRow[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [query, setQuery] = useState("");

  const def = ORGANIC_FILTERS.find((f) => f.key === filter)!;

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setRows([]);
    setOffset(0);
    loadTable("organic", {
      ...def.params,
      limit: ORGANIC_PAGE,
      offset: 0,
      extraKey: `${filter}-0`,
    }).then((res) => {
      if (!alive) return;
      setRows(res?.view === "organic" ? res.rows : []);
      setTotal(res?.view === "organic" ? res.total : 0);
      setLoading(false);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, loadTable]);

  const loadMore = async () => {
    setLoadingMore(true);
    const next = offset + ORGANIC_PAGE;
    const res = await loadTable("organic", {
      ...def.params,
      limit: ORGANIC_PAGE,
      offset: next,
      extraKey: `${filter}-${next}`,
    });
    if (res?.view === "organic") {
      setRows((prev) => [...prev, ...res.rows]);
      setOffset(next);
      setTotal(res.total);
    }
    setLoadingMore(false);
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? rows.filter((r) => r.keyword.toLowerCase().includes(q)) : rows;
  }, [rows, query]);
  // Sorts the keywords already loaded. DataForSEO could order them server-side, but each
  // re-order would be a fresh paid request, so a header click never spends credits (the note
  // beside "Load more" says so).
  const sort = useTableSort(filtered, ORGANIC_SORT);

  const hasMore = rows.length < total;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ChipGroup label="Which keywords" options={ORGANIC_FILTERS} value={def.key} onChange={setFilter} />
        <div className="flex flex-wrap items-center gap-2">
          <FindInput value={query} onChange={setQuery} placeholder="Filter loaded keywords" />
          <TableExport
            name={`organic-keywords-${filter}`}
            label="Export keywords as CSV"
            getData={() => ({
              headers: [
                "keyword",
                "intent",
                "position",
                "volume",
                "traffic_etv",
                "kd",
                "cpc",
                "serp_features",
                "url",
              ],
              rows: filtered.map((r) => [
                r.keyword,
                r.intent,
                r.isLost ? `${r.position} (lost)` : r.position,
                r.volume,
                Math.round(r.etv),
                r.kd ?? "",
                r.cpc ?? "",
                r.serpFeatures.join(" "),
                r.url,
              ]),
            })}
            disabled={!rows.length}
          />
        </div>
      </div>

      {loading ? (
        <TableSkeleton />
      ) : rows.length === 0 ? (
        <EmptyRow label={def.empty} />
      ) : (
        <>
          <p className="text-xs text-ink2">
            Showing {formatNumber(filtered.length)}
            {query ? " (filtered)" : ""} of {formatNumber(total)} keywords
            {/* Also the arrows' tooltip, which a keyboard or a touch screen can't show. */}
            {filtered.some((r) => r.moved && !r.isLost) && <span className="block">{CHANGE_MEANS}</span>}
          </p>

          <div className={TIGHTER}>
            <ScrollTable
              head={
                <tr>
                  <SortableTh sort={sort} col="keyword">Keyword</SortableTh>
                  <SortableTh sort={sort} col="intent">Intent</SortableTh>
                  <SortableTh sort={sort} col="pos">Position</SortableTh>
                  <SortableTh sort={sort} col="volume" align="right" className="text-right">Volume</SortableTh>
                  <SortableTh sort={sort} col="traffic" align="right" className="text-right">Traffic</SortableTh>
                  <SortableTh sort={sort} col="kd" align="right" className="text-right">KD</SortableTh>
                  <SortableTh sort={sort} col="cpc" align="right" className="text-right">CPC</SortableTh>
                  {/* A row of SERP-feature icons has no order worth sorting by. */}
                  <th scope="col">Features</th>
                  <SortableTh sort={sort} col="url">URL</SortableTh>
                  <RowActionsHeader />
                </tr>
              }
            >
              {sort.rows.map((r, i) => {
                const id = `o:${r.keyword}:${r.url}`;
                const on = picked === id;
                return (
                  <tr key={`${r.keyword}-${i}`} className={`group ${pickedRow(on)}`}>
                    <td className="max-w-[220px] min-w-[150px]">
                      <Pick on={on} onPick={() => onPick(pickKeyword(r, id))} className="font-medium [overflow-wrap:anywhere]">
                        {r.keyword}
                      </Pick>
                    </td>
                    <td>
                      <Intent intent={r.intent} />
                    </td>
                    <td className="whitespace-nowrap">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="font-medium">{r.position}</span>
                        {r.isLost ? (
                          <span className="rn-tag" title="Last-known position before it was lost">
                            Lost
                          </span>
                        ) : (
                          <Moved row={r} />
                        )}
                      </span>
                    </td>
                    <td className="text-right">{formatNumber(r.volume)}</td>
                    <td className="text-right font-medium">{compactNumber(r.etv)}</td>
                    <td className="text-right">{r.kd ?? "—"}</td>
                    <td className="text-right text-ink2">{r.cpc != null ? `$${r.cpc.toFixed(2)}` : "—"}</td>
                    <td>
                      <SerpFeatures types={r.serpFeatures} />
                    </td>
                    <td className="max-w-[130px] min-w-[100px]">
                      {r.url ? (
                        <span className="flex items-center gap-1">
                          <SiteIcon site={r.url} size={14} />
                          {/* The icon stands for the site, so the path has the room. The whole address shows on hover. */}
                          <span className="truncate text-ink2" title={r.url}>
                            {pathOf(r.url)}
                          </span>
                          <OpenLink url={r.url} />
                        </span>
                      ) : (
                        "—"
                      )}
                    </td>
                    <RowActionsCell item={() => organicItem(r)} />
                  </tr>
                );
              })}
            </ScrollTable>
          </div>

          {hasMore && !query && (
            <LoadMore
              left={formatNumber(total - rows.length)}
              busy={loadingMore}
              sortedOf={sort.key ? formatNumber(rows.length) : null}
              onClick={loadMore}
            />
          )}
        </>
      )}
    </>
  );
}

/* --------------------------------------------------- pages/subdomains --- */

const PARTS = [
  { value: "pages", label: "Top pages" },
  { value: "subdomains", label: "Subdomains" },
] as const;

export function PagesTab({
  loadTable,
  locationName,
  languageCode,
  ...pick
}: {
  loadTable: LoadTable;
  locationName: string;
  languageCode: string;
} & PickProps) {
  const [sub, setSub] = useState<"pages" | "subdomains">("pages");
  return (
    <>
      {/* Not Segmented: opening Subdomains loads its rows, so it must take a press and not an arrow key. */}
      <PressGroup label="Pages or subdomains" options={PARTS} value={sub} onChange={setSub} />
      {sub === "pages" ? (
        <TopPagesTable loadTable={loadTable} locationName={locationName} languageCode={languageCode} {...pick} />
      ) : (
        <SubdomainsList loadTable={loadTable} {...pick} />
      )}
    </>
  );
}

const TOP_PAGE_SORT: SortColumns<DomainPageRow> = {
  page: (r) => r.url,
  traffic: (r) => r.etv,
  keywords: (r) => r.keywords,
  value: (r) => r.trafficCost,
};

/** The details panel lists each band's count: the row only has room for the bar. */
const pickPage = (r: DomainPageRow, id: string): Picked => {
  const item = topPageItem(r);
  return {
    id,
    kind: "Top page",
    site: r.url,
    item: {
      ...item,
      fields: [
        ...(item.fields ?? []).filter(([label]) => label !== "Positions"),
        ...DIST_BANDS.map((b) => [`Position ${b.label.replace("#", "")}`, r.dist[b.key]] as const),
      ],
    },
  };
};

function TopPagesTable({
  loadTable,
  locationName,
  languageCode,
  picked,
  onPick,
}: {
  loadTable: LoadTable;
  locationName: string;
  languageCode: string;
} & PickProps) {
  const { result, loading } = useTableData(loadTable, "pages", { limit: 100, extraKey: "pages" });
  const rows: DomainPageRow[] = result?.view === "pages" ? result.rows : [];
  // The open row is tracked by URL, so it stays open under its page whatever the order.
  const sort = useTableSort(rows, TOP_PAGE_SORT);

  const [openUrl, setOpenUrl] = useState<string | null>(null);
  // url → "loading" while in flight, then the keyword rows. Cached per page so
  // re-expanding a row costs nothing.
  const [keywords, setKeywords] = useState<Record<string, "loading" | PageKeywordRow[]>>({});

  const toggle = async (url: string) => {
    if (openUrl === url) {
      setOpenUrl(null);
      return;
    }
    setOpenUrl(url);
    if (keywords[url]) return;
    setKeywords((prev) => ({ ...prev, [url]: "loading" }));
    try {
      const res = await fetch("/api/domain/page-keywords", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url, locationName, languageCode, limit: 25 }),
      });
      const json = await res.json();
      setKeywords((prev) => ({ ...prev, [url]: json.rows ?? [] }));
    } catch {
      setKeywords((prev) => ({ ...prev, [url]: [] }));
    }
  };

  if (loading) return <TableSkeleton />;
  if (!rows.length) return <EmptyRow label="No pages with organic traffic found." />;

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <p className="min-w-0 flex-[1_1_360px] text-xs leading-[18px] text-ink2">
          Pages ranked by estimated organic traffic. Open a page’s row to see the keywords driving its
          traffic.
        </p>
        <TableExport
          name="top-pages"
          label="Export pages as CSV"
          getData={() => ({
            headers: ["url", "traffic_etv", "keywords", "traffic_value"],
            rows: rows.map((r) => [
              r.url,
              Math.round(r.etv),
              r.keywords,
              r.trafficCost != null ? Math.round(r.trafficCost) : "",
            ]),
          })}
        />
      </div>

      <ScrollTable
        head={
          <tr>
            <SortableTh sort={sort} col="page">Page</SortableTh>
            <SortableTh sort={sort} col="traffic" align="right" className="text-right">Traffic</SortableTh>
            <SortableTh sort={sort} col="keywords" align="right" className="text-right">Keywords</SortableTh>
            {/* A distribution bar: no single value to order by. */}
            <th scope="col" className="w-40">Positions</th>
            <SortableTh sort={sort} col="value" align="right" className="text-right">Traffic value</SortableTh>
            <RowActionsHeader />
          </tr>
        }
      >
        {sort.rows.map((r, i) => (
          <PageRow
            key={`${r.url}-${i}`}
            r={r}
            rowId={`page-keywords-${i}`}
            open={openUrl === r.url}
            onToggle={() => toggle(r.url)}
            kw={keywords[r.url]}
            picked={picked}
            onPick={onPick}
          />
        ))}
      </ScrollTable>
    </>
  );
}

function PageRow({
  r,
  rowId,
  open,
  onToggle,
  kw,
  picked,
  onPick,
}: {
  r: DomainPageRow;
  rowId: string;
  open: boolean;
  onToggle: () => void;
  kw: "loading" | PageKeywordRow[] | undefined;
} & PickProps) {
  const id = `p:${r.url}`;
  const on = picked === id;
  return (
    <>
      {/* Opening the row loads the page's keywords. Its name and link don't open it (they stop the click). */}
      <tr className={`group cursor-pointer ${pickedRow(on)}`} onClick={onToggle}>
        <td className="max-w-[360px]">
          <span className="flex items-center gap-2">
            {/* No handler of its own: its click bubbles to the row's. */}
            <button
              type="button"
              aria-expanded={open}
              aria-controls={open ? rowId : undefined}
              aria-label={`${open ? "Hide" : "Show"} the keywords for ${bare(r.url)}`}
              title={open ? "Hide its keywords" : "Show its keywords"}
              className="-ml-1 inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-ink2 hover:bg-raise hover:text-ink focus-visible:outline-2 focus-visible:outline-acc"
            >
              <ChevronDown aria-hidden className={`size-3.5 transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`} />
            </button>
            <SiteIcon site={r.url} />
            <Pick on={on} onPick={() => onPick(pickPage(r, id))} className="truncate">
              {bare(r.url)}
            </Pick>
            <OpenLink url={r.url} />
          </span>
        </td>
        <td className="text-right font-medium">{compactNumber(r.etv)}</td>
        <td className="text-right">{formatNumber(r.keywords)}</td>
        <td>
          <DistBar dist={r.dist} />
        </td>
        <td className="text-right text-ink2">{r.trafficCost != null ? `$${compactNumber(r.trafficCost)}` : "—"}</td>
        <RowActionsCell item={() => topPageItem(r)} />
      </tr>

      {open && (
        <tr id={rowId} className="[&>td]:bg-sunk!">
          <td colSpan={6} className="py-3!">
            {kw === "loading" || kw === undefined ? (
              <div role="status" className="flex items-center gap-2 text-xs text-ink2">
                <LoaderCircle aria-hidden className="size-4 animate-spin motion-reduce:animate-none" /> Loading keywords…
              </div>
            ) : kw.length === 0 ? (
              <p className="text-xs text-ink2">No keywords found for this page.</p>
            ) : (
              <PageKeywordsTable kw={kw} url={r.url} picked={picked} onPick={onPick} />
            )}
          </td>
        </tr>
      )}
    </>
  );
}

const PAGE_KEYWORD_SORT: SortColumns<PageKeywordRow> = {
  keyword: (k) => k.keyword,
  intent: (k) => k.intent,
  pos: { value: (k) => k.position, first: "asc" },
  volume: (k) => k.volume,
  traffic: (k) => k.etv,
};

/** The keywords behind one top page: sorted across every one fetched, then the first 15 shown. */
function PageKeywordsTable({ kw, url, picked, onPick }: { kw: PageKeywordRow[]; url: string } & PickProps) {
  const sort = useTableSort(kw, PAGE_KEYWORD_SORT);
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-panel">
      <table className="rn-tbl">
        <thead data-sticky="off">
          <tr>
            <SortableTh sort={sort} col="keyword">Keyword</SortableTh>
            <SortableTh sort={sort} col="intent">Intent</SortableTh>
            <SortableTh sort={sort} col="pos" align="right" className="text-right">Position</SortableTh>
            <SortableTh sort={sort} col="volume" align="right" className="text-right">Volume</SortableTh>
            <SortableTh sort={sort} col="traffic" align="right" className="text-right">Traffic</SortableTh>
            <RowActionsHeader />
          </tr>
        </thead>
        <tbody>
          {sort.rows.slice(0, 15).map((k, i) => {
            const id = `w:${url}:${k.keyword}`;
            const on = picked === id;
            return (
              <tr key={i} className={`group ${pickedRow(on)}`}>
                <td>
                  <Pick on={on} onPick={() => onPick({ id, kind: "Page keyword", item: pageKeywordItem(k, url) })}>
                    {k.keyword}
                  </Pick>
                </td>
                <td>
                  <Intent intent={k.intent} />
                </td>
                <td className="text-right">{k.position}</td>
                <td className="text-right">{formatNumber(k.volume)}</td>
                <td className="text-right font-medium">{compactNumber(k.etv)}</td>
                <RowActionsCell item={() => pageKeywordItem(k, url)} />
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function SubdomainsList({ loadTable, picked, onPick }: { loadTable: LoadTable } & PickProps) {
  const { result, loading } = useTableData(loadTable, "subdomains", { extraKey: "sub" });
  const rows: DomainSubdomainRow[] = result?.view === "subdomains" ? result.rows : [];

  if (loading) return <TableSkeleton />;
  if (!rows.length) return <EmptyRow label="No subdomains found." />;

  const max = Math.max(1, ...rows.map((r) => r.etv));

  return (
    <Panel title="Subdomains" count={rows.length}>
      <ul className="text-xs">
        {rows.map((r, i) => {
          const id = `h:${r.subdomain}`;
          const on = picked === id;
          return (
            <li
              key={`${r.subdomain}-${i}`}
              className={`group grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_170px_auto] items-center gap-3 border-t border-line py-1 pl-4 pr-2 first:border-t-0 ${on ? "bg-tint" : "hover:bg-sunk"}`}
            >
              <span className="flex min-w-0 items-center gap-2">
                <SiteIcon site={r.subdomain} />
                <Pick on={on} onPick={() => onPick({ id, kind: "Subdomain", site: r.subdomain, item: subdomainItem(r) })} className="truncate font-medium">
                  {r.subdomain}
                </Pick>
              </span>
              <Meter share={Math.max(0.02, r.etv / max)} className="h-2" />
              <span className="text-right text-ink2">
                {compactNumber(r.etv)} traffic · {formatNumber(r.keywords)} kw
              </span>
              <RowActions item={() => subdomainItem(r)} />
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}
