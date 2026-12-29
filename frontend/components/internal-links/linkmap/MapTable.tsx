"use client";

import { useMemo } from "react";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import { StatusMark } from "@/components/v2/StatusMark";
import { LINK_KIND_META } from "@/components/internal-links/linkmap/palette";
import { FOCUS, Panel, countBy, pageItem, plural } from "@/components/internal-links/parts";
import { usePaged } from "@/components/internal-links/tabs";
import { LINK_MAP_KINDS, inlinksIn, pathOf, type LinkMapModel, type LinkMapPage, type LinkScope } from "@/lib/internal-links/linkmap";
import type { IlSuggestion } from "@/lib/internal-links/types";

/** The table under the link map: the pages it draws, in words. While pages are lit, only those. */
export function MapTable({
  model,
  urls,
  lit,
  scope,
  suggestions,
  selected,
  onPick,
  onOpenPages,
}: {
  model: LinkMapModel;
  /** Every page drawn. */
  urls: readonly string[];
  lit: ReadonlySet<string> | null;
  scope: LinkScope;
  suggestions: readonly IlSuggestion[];
  selected: string | null;
  onPick: (url: string) => void;
  onOpenPages: () => void;
}) {
  const tips = useMemo(() => countBy(suggestions, (s) => s.targetUrl), [suggestions]);
  const rows = useMemo(() => {
    const drawn = new Set(urls);
    return model.order.filter((url) => drawn.has(url) && (!lit || lit.has(url))).map((url) => model.pages.get(url)!);
  }, [model, urls, lit]);
  const columns = useMemo<SortColumns<LinkMapPage>>(
    () => ({
      page: (m) => pathOf(m.page.url),
      label: { value: (m) => LINK_MAP_KINDS.indexOf(m.kind), first: "desc" },
      in: (m) => inlinksIn(m.page, scope),
      out: (m) => m.page.outlinks,
      clicks: (m) => m.depth,
      authority: (m) => m.page.authority,
      tips: (m) => tips.get(m.page.url) ?? 0,
    }),
    [scope, tips],
  );
  const sort = useTableSort(rows, columns);
  const paged = usePaged(sort.rows, 50);

  return (
    <Panel
      title="Pages on this map"
      note={lit ? `${rows.length.toLocaleString()} of ${plural(urls.length, "page")}, the ones lit above` : `${plural(urls.length, "page")}, strongest first`}
      extra={
        <button type="button" onClick={onOpenPages} className="rn-btn rn-btn-quiet rn-btn-sm">
          Open the Pages tab
        </button>
      }
    >
      {rows.length === 0 ? (
        <p className="px-4 py-8 text-center text-ink2">No page on the map matches.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="rn-tbl min-w-[760px]">
            <thead>
              <tr>
                <SortableTh sort={sort} col="page">Page</SortableTh>
                <SortableTh sort={sort} col="label">Label</SortableTh>
                <SortableTh sort={sort} col="in" align="right" className="text-right">In</SortableTh>
                <SortableTh sort={sort} col="out" align="right" className="text-right">Out</SortableTh>
                <SortableTh sort={sort} col="clicks" align="right" className="text-right">Clicks</SortableTh>
                <SortableTh sort={sort} col="authority" align="right" className="text-right">Authority</SortableTh>
                <SortableTh sort={sort} col="tips" align="right" className="text-right">Suggested</SortableTh>
                <RowActionsHeader />
              </tr>
            </thead>
            <tbody>
              {paged.rows.map(({ page, kind, depth }) => {
                const on = page.url === selected;
                const meta = LINK_KIND_META[kind];
                return (
                  <tr key={page.url} className={`group ${on ? "[&>td]:bg-tint!" : ""}`}>
                    <td className="min-w-48">
                      <button type="button" aria-pressed={on} title={page.url} onClick={() => onPick(page.url)} className={`cursor-pointer text-left [overflow-wrap:anywhere] hover:text-acc-ink ${FOCUS}`}>
                        {pathOf(page.url)}
                      </button>
                    </td>
                    <td>{meta.problem ? <StatusMark tone={meta.tone}>{meta.label}</StatusMark> : <span className="text-ink2">{meta.label}</span>}</td>
                    <td className="text-right">{inlinksIn(page, scope).toLocaleString()}</td>
                    <td className="text-right">{page.outlinks.toLocaleString()}</td>
                    <td className="text-right">{depth ?? "None"}</td>
                    <td className="text-right">{page.authority}</td>
                    <td className="text-right">{(tips.get(page.url) ?? 0).toLocaleString()}</td>
                    <RowActionsCell item={() => pageItem(page, tips.get(page.url) ?? 0)} />
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {paged.pager}
    </Panel>
  );
}
