"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { RowActions, RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import type { RowActionItem } from "@/components/actions/actionItems";
import { Figure, Figures, Meter, Panel } from "@/components/reports/kit";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { ExportMenu } from "@/components/ui/ExportMenu";
import { Segmented } from "@/components/v2/Segmented";
import { compactNumber, formatNumber } from "@/lib/gsc/core";
import type { AuditPage, AuditReport } from "@/lib/audit/types";
import { BucketKeys, ClickMap, NetworkMap, NoGraph } from "./CrawlMap";
import { pathOf } from "./pageMap";
import { TABLE, URL_TH, OpenLink, PageIcon, PickButton, PickRow, TablePanel, UrlCell, pluralOf, rowPick } from "./reportParts";
import { pickKey, useReport, type AuditPick } from "./reportState";

/**
 * The Internal Links section: link-equity summary, the problem and opportunity lists that fall out of
 * the crawl graph, the crawl map itself and the Link Score ranking.
 */

const SOURCE = "Site audit (internal links)";

type TopPage = AuditReport["internalLinks"]["topPages"][number];

const TOP_SORT: SortColumns<TopPage> = {
  url: (p) => p.url,
  inbound: (p) => p.inbound,
  linkScore: (p) => p.linkScore,
};

/** One URL in a finding list; `fields` are the facts its `meta` line abbreviates, for the row actions. */
interface UrlRow {
  url: string;
  meta: string;
  fields?: RowActionItem["fields"];
}

/** A crawled page has a panel of its own. Anything else shows its row's facts. */
function usePickOf() {
  const { pageByUrl } = useReport();
  return (url: string, key: string, item: RowActionItem): AuditPick => (pageByUrl.has(url) ? { kind: "page", url } : rowPick("links", key, item));
}

function Finding({ title, hint, count, rows }: { title: string; hint: string; count: number; rows: UrlRow[] }) {
  const { pickedKey } = useReport();
  const pickOf = usePickOf();
  return (
    <div className="border-t border-line first:border-t-0">
      <div className="flex items-baseline justify-between gap-2 px-4 pt-2.5 text-xs">
        <h3 className="font-semibold text-ink">{title}</h3>
        <span className="text-ink2">{compactNumber(count)}</span>
      </div>
      <p className="px-4 pb-1 text-[11px] leading-4 text-ink2">{hint}</p>
      {rows.length === 0 ? (
        <p className="px-4 pt-1 pb-2.5 text-xs text-ink2">None found.</p>
      ) : (
        <ul className="pb-1">
          {rows.map((row) => {
            const item: RowActionItem = { source: SOURCE, title: row.url, fields: [["Finding", title], ...(row.fields ?? [])], url: row.url, text: hint };
            const pick = pickOf(row.url, `${title}:${row.url}`, item);
            const on = pickedKey === pickKey(pick);
            return (
              <li key={row.url} className={`group flex min-h-8 items-center gap-1.5 pr-2 pl-4 text-xs ${on ? "bg-tint" : "hover:bg-raise"}`}>
                <PageIcon url={row.url} size={14} />
                <PickButton id={pickKey(pick)} make={() => pick} title={row.url} className="truncate">
                  {pathOf(row.url)}
                </PickButton>
                <OpenLink url={row.url} />
                <span className="ml-auto shrink-0 text-[11px] text-ink2">{row.meta}</span>
                <RowActions item={item} className="shrink-0" />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

type MapLayout = "network" | "clicks";

export function LinksTab() {
  const { report } = useReport();
  const [layout, setLayout] = useState<MapLayout>("network");
  const links = report.internalLinks;
  const pages = report.pages;
  const pickOf = usePickOf();

  const live = useMemo(() => pages.filter((p) => p.statusCode >= 200 && p.statusCode < 300), [pages]);

  const orphans = useMemo(
    () =>
      live
        .filter((p) => p.inbound === 0 && p.depth > 0 && p.indexable)
        .sort((a, b) => b.wordCount - a.wordCount)
        .slice(0, 8),
    [live],
  );

  const deadEnds = useMemo(
    () =>
      live
        .filter((p) => p.outbound === 0)
        .sort((a, b) => b.linkScore - a.linkScore)
        .slice(0, 8),
    [live],
  );

  const tooDeep = useMemo(
    () =>
      live
        .filter((p) => p.depth > 3)
        .sort((a, b) => b.depth - a.depth || b.wordCount - a.wordCount)
        .slice(0, 8),
    [live],
  );

  const brokenLinkers = useMemo(() => (report.hints.find((h) => h.id === "broken-internal-link")?.sample ?? []).slice(0, 8), [report.hints]);

  const underLinked = useMemo(
    () =>
      live
        .filter((p) => p.indexable && p.inbound <= 1 && p.wordCount >= 400 && p.depth > 0)
        .sort((a, b) => b.wordCount + 10 * b.geoScore - (a.wordCount + 10 * a.geoScore))
        .slice(0, 8),
    [live],
  );

  const deepValuable = useMemo(
    () =>
      live
        .filter((p) => p.depth >= 3 && p.wordCount >= 400 && p.indexable)
        .sort((a, b) => b.depth - a.depth)
        .slice(0, 6),
    [live],
  );

  const meta = (page: AuditPage, prefix: string) => `${prefix} · LS ${page.linkScore}`;

  const topSort = useTableSort(links.topPages, TOP_SORT);
  const topItem = (page: TopPage): RowActionItem => ({
    source: SOURCE,
    title: page.url,
    fields: [
      ["Inbound internal links", page.inbound],
      ["Link Score", page.linkScore],
    ],
    url: page.url,
  });

  return (
    <>
      <Figures label="Internal links">
        <Figure label="Avg Link Score">{links.avgLinkScore}</Figure>
        <Figure label="Orphan pages">{formatNumber(links.orphans)}</Figure>
        <Figure label="Dead-end pages">{formatNumber(links.deadEnds)}</Figure>
        <Figure label="Max crawl depth">{links.maxDepth}</Figure>
      </Figures>

      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(320px,100%),1fr))] items-start gap-3">
        <Panel title="Internal Link Issues">
          <div>
            <Finding
              title="Orphan pages"
              hint="No internal links point here — add links from relevant hubs."
              count={links.orphans}
              rows={orphans.map((p) => ({
                url: p.url,
                meta: meta(p, `${compactNumber(p.wordCount)} words`),
                fields: [
                  ["Words", p.wordCount],
                  ["Link Score", p.linkScore],
                ],
              }))}
            />
            <Finding
              title="Dead-end pages"
              hint="No outgoing internal links — they trap link equity."
              count={deadEnds.length}
              rows={deadEnds.map((p) => ({
                url: p.url,
                meta: `LS ${p.linkScore}`,
                fields: [["Link Score", p.linkScore]],
              }))}
            />
            <Finding
              title="Too deep (>3 clicks)"
              hint="Buried pages get crawled less and rank weaker."
              count={tooDeep.length}
              rows={tooDeep.map((p) => ({ url: p.url, meta: `depth ${p.depth}`, fields: [["Depth", p.depth]] }))}
            />
            {brokenLinkers.length > 0 && (
              <Finding
                title="Pages linking to broken URLs"
                hint="Fix or remove links pointing at 4xx/5xx."
                count={brokenLinkers.length}
                rows={brokenLinkers.map((url) => ({ url, meta: "broken link" }))}
              />
            )}
          </div>
        </Panel>

        <Panel title="Opportunities">
          <div>
            <Finding
              title="Under-linked strong pages"
              hint="Substantial content with ≤1 internal link in — add links from your hubs to pass equity."
              count={underLinked.length}
              rows={underLinked.map((p) => ({
                url: p.url,
                meta: meta(p, `${p.inbound} in · GEO ${p.geoScore}`),
                fields: [
                  ["Inbound internal links", p.inbound],
                  ["GEO score", p.geoScore],
                  ["Link Score", p.linkScore],
                ],
              }))}
            />
            <Finding
              title="Promote deep valuable pages"
              hint="Good content sitting 3+ clicks deep — link closer to the homepage."
              count={deepValuable.length}
              rows={deepValuable.map((p) => ({
                url: p.url,
                meta: `depth ${p.depth} · ${compactNumber(p.wordCount)}w`,
                fields: [
                  ["Depth", p.depth],
                  ["Words", p.wordCount],
                ],
              }))}
            />
            <p className="border-t border-line px-4 py-3 text-xs leading-[18px] text-ink2">
              Your strongest hubs (
              {links.topPages
                .slice(0, 3)
                .map((p) => pathOf(p.url))
                .join(", ")}
              ) are the best places to add these links.
            </p>
          </div>
        </Panel>
      </div>

      <Panel
        title={
          <>
            <span>Crawl Map</span>
            <span className="text-[11px] font-normal text-ink2">
              {pluralOf(links.graph.nodes.length, "page", "pages")} · {pluralOf(links.graph.edges.length, "internal link", "internal links")}
            </span>
          </>
        }
        label="Crawl Map"
        actions={
          <>
            <Segmented
              label="Map layout"
              size="sm"
              options={[
                { value: "network", label: "Network", title: "Linked pages pull together" },
                { value: "clicks", label: "By clicks", title: "A row for each click from the homepage" },
              ]}
              value={layout}
              onChange={setLayout}
            />
            <Link href="/seo/internal-links" className="rn-btn rn-btn-sm">
              Open Internal Links
            </Link>
          </>
        }
      >
        <div className="flex flex-col gap-3 px-4 py-3">
          {links.graph.nodes.length === 0 ? (
            <NoGraph />
          ) : (
            <>
              {layout === "network" ? <NetworkMap graph={links.graph} /> : <ClickMap graph={links.graph} />}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-ink2">
                <BucketKeys />
                <span>Bigger dot, higher Link Score. The strongest pages are named. Point at a page to trace its links, and pick it for its details.</span>
              </div>
            </>
          )}
        </div>
      </Panel>

      <TablePanel
        title="Pages by Link Score"
        note={pluralOf(links.topPages.length, "page", "pages")}
        actions={
          <ExportMenu
            name="audit-link-score"
            getData={() => ({
              headers: ["URL", "Link Score", "Inbound internal links", "Outbound", "Depth", "Indexable"],
              rows: pages
                .slice()
                .sort((a, b) => b.linkScore - a.linkScore)
                .map((p) => [p.url, p.linkScore, p.inbound, p.outbound, p.depth, p.indexable ? "yes" : "no"]),
            })}
          />
        }
      >
        <table className={TABLE}>
          <thead>
            <tr>
              <SortableTh sort={topSort} col="url" className={URL_TH}>URL</SortableTh>
              <SortableTh sort={topSort} col="inbound" align="right" className="text-right">Inbound</SortableTh>
              <SortableTh sort={topSort} col="linkScore" align="right" className="text-right">Link Score</SortableTh>
              <RowActionsHeader />
            </tr>
          </thead>
          <tbody>
            {topSort.rows.map((page) => {
              const pick = pickOf(page.url, `top:${page.url}`, topItem(page));
              return (
                <PickRow key={page.url} id={pickKey(pick)}>
                  <UrlCell url={page.url} pick={() => pick} />
                  <td className="text-right text-ink2">{formatNumber(page.inbound)}</td>
                  <td>
                    <span className="flex items-center justify-end gap-2">
                      <span className="w-24">
                        <Meter share={page.linkScore / 100} />
                      </span>
                      <span className="w-7 text-right font-medium">{page.linkScore}</span>
                    </span>
                  </td>
                  <RowActionsCell item={() => topItem(page)} />
                </PickRow>
              );
            })}
          </tbody>
        </table>
      </TablePanel>
    </>
  );
}
