"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Check, Lightbulb, RefreshCw, WandSparkles } from "lucide-react";
import { ExportMenu } from "@/components/ui/ExportMenu";
import { LlmPromptButton } from "@/components/ui/LlmPromptButton";
import { Pager } from "@/components/ui/Pager";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { RowActions, RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import { StatusMark } from "@/components/v2/StatusMark";
import type { ExportRow } from "@/lib/export";
import { buildLinkOpportunitiesPrompt, buildOrphanLinksPrompt, buildWeakPagesPrompt, isWeak } from "@/lib/llm-prompt/internalLinks";
import type { IlBuiltMap, IlBuiltPage } from "@/lib/internal-links/build";
import type { IlSuggestion } from "@/lib/internal-links/types";
import {
  Between,
  Context,
  CopyButton,
  FOCUS,
  PageStatus,
  Panel,
  anchorItem,
  countAnchors,
  countBy,
  groupBy,
  instruction,
  opportunityItem,
  orphanItem,
  pageItem,
  plural,
  short,
  statusRank,
  type Picked,
  type TabKey,
} from "./parts";

/**
 * The report's lists: Overview, Pages, Orphans, Opportunities and Anchors. Picking a row shows it in
 * the details panel. Long lists are paged; exports and prompts always hold everything.
 */

interface TabProps {
  map: IlBuiltMap;
  picked: Picked | null;
  onPick: (picked: Picked) => void;
}

const pickedUrl = (picked: Picked | null) => (picked?.kind === "page" ? picked.url : null);

/** One page of a list, which goes back to the first page when the list or its order changes. */
export function usePaged<T>(rows: readonly T[], perPage: number) {
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(rows.length / perPage));
  const at = Math.min(page, pages - 1);
  useEffect(() => setPage(0), [rows]);
  const pager = pages > 1 && (
    <div className="border-t border-line pb-4">
      <Pager page={at} pageCount={pages} onChange={setPage} />
    </div>
  );
  return { rows: rows.slice(at * perPage, (at + 1) * perPage), pager };
}

/* ------------------------------------------------------- exports --- */

/** Each list's file: what its Export menu and the toolbar's Export save. */
export function exportOf(tab: TabKey, map: IlBuiltMap): { name: string; label: string; getData: () => { headers: string[]; rows: ExportRow[] } } | null {
  switch (tab) {
    case "map":
    case "pages":
      return {
        name: "internal-links-pages",
        label: "Export pages as CSV",
        getData: () => {
          const suggestionCount = countBy(map.suggestions, (s) => s.targetUrl);
          return {
            headers: ["url", "title", "indexed", "inlinks_contextual", "outlinks", "authority", "orphan", "suggestions"],
            rows: [...map.pages]
              .sort((a, b) => b.authority - a.authority)
              .map((p) => [p.url, p.title, p.indexed ? "yes" : "no", p.inlinksContextual, p.outlinks, p.authority, p.isOrphan ? "yes" : "no", suggestionCount.get(p.url) ?? 0]),
          };
        },
      };
    case "orphans":
      return {
        name: "internal-links-orphans",
        label: "Export orphans as CSV",
        getData: () => {
          const byTarget = fixesByTarget(map);
          return {
            headers: ["orphan_url", "title", "suggested_source", "anchor", "score"],
            rows: map.pages
              .filter((p) => p.isOrphan)
              .flatMap((p): ExportRow[] => {
                const fixes = byTarget.get(p.url) ?? [];
                return fixes.length ? fixes.map((s) => [p.url, p.title, s.sourceUrl, s.anchor, s.score]) : [[p.url, p.title, "", "", ""]];
              }),
          };
        },
      };
    case "overview":
    case "opportunities":
      return {
        name: "internal-links-opportunities",
        label: "Export opportunities as CSV",
        getData: () => ({
          headers: ["source_url", "target_url", "direction", "anchor", "score", "context"],
          rows: byScore(map.suggestions).map((s) => [s.sourceUrl, s.targetUrl, s.direction, s.anchor, s.score, s.context]),
        }),
      };
    case "anchors":
      return {
        name: "internal-links-anchors",
        label: "Export anchors as CSV",
        getData: () => ({
          headers: ["anchor", "count", "generic"],
          rows: countAnchors(map).map((a) => [a.anchor, a.count, a.generic ? "yes" : "no"]),
        }),
      };
    default:
      return null;
  }
}

function TabExport({ tab, map }: { tab: TabKey; map: IlBuiltMap }) {
  const file = exportOf(tab, map);
  return file && <ExportMenu name={file.name} getData={file.getData} />;
}

const byScore = (list: readonly IlSuggestion[]): IlSuggestion[] => [...list].sort((a, b) => b.score - a.score);
const fixesByTarget = (map: IlBuiltMap): Map<string, IlSuggestion[]> =>
  groupBy(
    map.suggestions.filter((s) => s.direction === "inlink"),
    (s) => s.targetUrl,
  );

/** Crawls the property again. Without `onRefresh` (the demo) there's nothing to crawl. */
function RefreshButton({ onRefresh, refreshing }: { onRefresh?: () => void; refreshing?: boolean }) {
  return (
    onRefresh && (
      <button type="button" onClick={onRefresh} disabled={refreshing} title="Re-crawl and update all reports" className="rn-btn rn-btn-sm">
        <RefreshCw aria-hidden className={refreshing ? "animate-spin motion-reduce:animate-none" : ""} /> Refresh
      </button>
    )
  );
}

const Nothing = ({ children }: { children: ReactNode }) => (
  <div className="flex flex-col items-center gap-3 rounded-lg border border-line bg-panel px-5 py-12 text-center text-xs text-ink2">{children}</div>
);

/* ------------------------------------------------------- Overview --- */

export function OverviewTab({ map, picked, onPick, onGo }: TabProps & { onGo: (t: TabKey) => void }) {
  const top = useMemo(() => byScore(map.suggestions).slice(0, 6), [map.suggestions]);
  const orphans = map.pages.filter((p) => p.isOrphan).slice(0, 8);

  return (
    <div className="grid items-start gap-3 min-[1200px]:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <Panel
        title="Top opportunities"
        extra={
          <button type="button" onClick={() => onGo("opportunities")} className="rn-btn rn-btn-quiet rn-btn-sm">
            View all opportunities
          </button>
        }
      >
        {top.length === 0 ? (
          <p className="px-4 py-6 text-ink2">No suggestions.</p>
        ) : (
          <ul>
            {top.map((s, i) => {
              const on = picked?.kind === "tip" && picked.tip === s;
              return (
                <li key={i} className={`group flex items-center gap-2 border-line py-2 pl-4 pr-2 not-first:border-t ${on ? "bg-tint" : "hover:bg-sunk"}`}>
                  <button type="button" aria-pressed={on} onClick={() => onPick({ kind: "tip", tip: s })} className={`min-w-0 flex-1 cursor-pointer text-left ${FOCUS}`}>
                    <Between tip={s} />
                    <span className="block text-[11px] text-ink2">
                      Anchor: “{s.anchor}”, {Math.round(s.score * 100)}% match
                    </span>
                  </button>
                  <RowActions className="shrink-0" item={() => opportunityItem(s)} />
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      <Panel
        title="Orphan pages"
        extra={
          map.stats.orphans > 0 && (
            <button type="button" onClick={() => onGo("orphans")} className="rn-btn rn-btn-quiet rn-btn-sm">
              View all {map.stats.orphans.toLocaleString()} {map.stats.orphans === 1 ? "orphan" : "orphans"}
            </button>
          )
        }
      >
        {orphans.length === 0 ? (
          <p className="flex items-center gap-1.5 px-4 py-6 text-ink2">
            <Check className="size-4 shrink-0" aria-hidden /> No orphans — every indexed page has an internal link.
          </p>
        ) : (
          <ul>
            {orphans.map((p) => {
              const on = pickedUrl(picked) === p.url;
              return (
                <li key={p.url} className={`border-line not-first:border-t ${on ? "bg-tint" : "hover:bg-sunk"}`}>
                  <button type="button" aria-pressed={on} onClick={() => onPick({ kind: "page", url: p.url })} className={`w-full cursor-pointer px-4 py-2 text-left ${FOCUS}`}>
                    <span className="block truncate font-medium">{p.title || short(p.url)}</span>
                    <span className="block truncate text-[11px] text-ink2">{short(p.url)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
    </div>
  );
}

/* ------------------------------------------------------- Pages --- */

const PAGE_SORT: SortColumns<IlBuiltPage> = {
  page: (p) => p.title || short(p.url),
  in: (p) => p.inlinksContextual,
  out: (p) => p.outlinks,
  auth: (p) => p.authority,
  status: { value: statusRank, first: "asc" },
};

export function PagesTab({
  map,
  picked,
  onPick,
  onAutoLink,
  onAnalyze,
  onRefresh,
  refreshing,
}: TabProps & {
  onAutoLink: (url: string) => void;
  onAnalyze: (url: string) => void;
  onRefresh?: () => void;
  refreshing?: boolean;
}) {
  const pages = useMemo(() => [...map.pages].sort((a, b) => b.authority - a.authority), [map.pages]);
  const suggestionCount = useMemo(() => countBy(map.suggestions, (s) => s.targetUrl), [map.suggestions]);
  const columns = useMemo<SortColumns<IlBuiltPage>>(() => ({ ...PAGE_SORT, tips: (p) => suggestionCount.get(p.url) ?? 0 }), [suggestionCount]);
  const sort = useTableSort(pages, columns);
  const paged = usePaged(sort.rows, 100);
  const sel = pickedUrl(picked);

  return (
    <Panel
      title={plural(pages.length, "page")}
      extra={
        <>
          <RefreshButton onRefresh={onRefresh} refreshing={refreshing} />
          <TabExport tab="pages" map={map} />
          <LlmPromptButton
            siteUrl={map.demo ? null : map.property}
            hint="Every weakly linked page and where to link it from, as a Markdown prompt — for ChatGPT, Claude, a coding agent or a writer"
            disabled={!map.pages.some(isWeak)}
            disabledReason="No weakly linked pages"
            build={() => buildWeakPagesPrompt(map)}
          />
        </>
      }
    >
      <div className="overflow-x-auto">
        <table className="rn-tbl min-w-[820px]">
          <thead>
            <tr>
              <SortableTh sort={sort} col="page">Page</SortableTh>
              <SortableTh sort={sort} col="in" align="right" className="text-right">In</SortableTh>
              <SortableTh sort={sort} col="out" align="right" className="text-right">Out</SortableTh>
              <SortableTh sort={sort} col="auth" align="right" className="text-right">Auth</SortableTh>
              <SortableTh sort={sort} col="status">Status</SortableTh>
              <SortableTh sort={sort} col="tips" align="right" className="text-right">Suggested</SortableTh>
              <th scope="col" className="text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {paged.rows.map((p) => {
              const on = sel === p.url;
              return (
                <tr key={p.url} onClick={() => onPick({ kind: "page", url: p.url })} className={`group cursor-pointer ${on ? "[&>td]:bg-tint!" : ""}`}>
                  <td className="min-w-52">
                    <button type="button" aria-pressed={on} title={p.url} className={`cursor-pointer text-left leading-4 ${FOCUS}`}>
                      <span className="block font-medium [overflow-wrap:anywhere]">{p.title || short(p.url)}</span>
                      <span className="block text-[11px] text-ink2 [overflow-wrap:anywhere]">{short(p.url)}</span>
                    </button>
                  </td>
                  <td className="text-right">{p.inlinksContextual.toLocaleString()}</td>
                  <td className="text-right">{p.outlinks.toLocaleString()}</td>
                  <td className="text-right">
                    <span className="inline-flex items-center gap-2">
                      <span aria-hidden className="h-1.5 w-10 overflow-hidden rounded-full bg-raise">
                        <span className="block h-full rounded-full bg-s1" style={{ width: `${p.authority}%` }} />
                      </span>
                      <span className="min-w-6">{p.authority}</span>
                    </span>
                  </td>
                  <td>
                    <PageStatus page={p} />
                  </td>
                  <td className="text-right">{(suggestionCount.get(p.url) ?? 0).toLocaleString()}</td>
                  {/* Its buttons have their own jobs: they don't pick the row too. */}
                  <td className="w-px whitespace-nowrap text-right" onClick={(e) => e.stopPropagation()}>
                    <span className="inline-flex items-center gap-1.5">
                      <RowActions item={() => pageItem(p, suggestionCount.get(p.url) ?? 0)} />
                      <button type="button" onClick={() => onAnalyze(p.url)} className="rn-btn h-[26px] px-2">
                        Analyze
                      </button>
                      <button type="button" onClick={() => onAutoLink(p.url)} title="Fetch this page into AI Auto-Link" className="rn-btn h-[26px] px-2">
                        Auto-Link
                      </button>
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {paged.pager}
    </Panel>
  );
}

/* ------------------------------------------------------- Orphans --- */

export function OrphansTab({
  map,
  picked,
  onPick,
  onRefresh,
  refreshing,
  onAiLink,
}: TabProps & {
  onRefresh?: () => void;
  refreshing?: boolean;
  /** Opens AI Auto-Link's "Link to a page" on this orphan: pages that can link to it, picked by AI. */
  onAiLink: (url: string) => void;
}) {
  const orphans = useMemo(() => map.pages.filter((p) => p.isOrphan), [map.pages]);
  const byTarget = useMemo(() => fixesByTarget(map), [map]);
  const paged = usePaged(orphans, 50);
  const sel = pickedUrl(picked);

  if (!orphans.length)
    return (
      <Nothing>
        <span className="inline-flex items-center gap-1.5">
          <Check className="size-4 shrink-0" aria-hidden /> No orphan pages — every indexed page is internally linked.
        </span>
        <RefreshButton onRefresh={onRefresh} refreshing={refreshing} />
      </Nothing>
    );

  return (
    <Panel
      title={plural(orphans.length, "orphan page")}
      note="Indexed, no internal links in"
      extra={
        <>
          <RefreshButton onRefresh={onRefresh} refreshing={refreshing} />
          <TabExport tab="orphans" map={map} />
          <LlmPromptButton siteUrl={map.demo ? null : map.property} build={() => buildOrphanLinksPrompt(map)} />
        </>
      }
    >
      <ul>
        {paged.rows.map((p) => {
          const fixes = (byTarget.get(p.url) ?? []).slice(0, 3);
          const on = sel === p.url;
          return (
            <li key={p.url} className={`group flex flex-col gap-2 border-line px-4 py-2.5 not-first:border-t ${on ? "bg-tint" : ""}`}>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                <button
                  type="button"
                  aria-pressed={on}
                  title={p.url}
                  onClick={() => onPick({ kind: "page", url: p.url })}
                  className={`flex min-w-0 flex-[1_1_260px] cursor-pointer flex-col text-left leading-4 ${FOCUS}`}
                >
                  <StatusMark tone="bad" wrap className="font-medium">
                    {p.title || short(p.url)}
                  </StatusMark>
                  <span className="pl-[19px] text-[11px] text-ink2 [overflow-wrap:anywhere]">{short(p.url)}</span>
                </button>
                <span className="flex items-center gap-1.5">
                  <button type="button" onClick={() => onAiLink(p.url)} aria-label={`Link to ${p.title || short(p.url)} with AI`} className="rn-btn rn-btn-sm">
                    <WandSparkles aria-hidden /> Link to this page with AI
                  </button>
                  <RowActions item={() => orphanItem(p, fixes)} />
                </span>
              </div>
              {fixes.length > 0 && (
                <ul className="flex flex-col gap-1 pl-[19px]">
                  {fixes.map((s, i) => (
                    <li key={i} className={`flex flex-wrap justify-between gap-x-3 rounded-md px-2.5 py-1.5 ${on ? "bg-panel" : "bg-sunk"}`}>
                      <span className="[overflow-wrap:anywhere]">
                        <span className="text-ink2">Add a link from</span> <span title={s.sourceUrl} className="font-medium">{short(s.sourceUrl)}</span>
                      </span>
                      <span className="text-ink2">
                        Anchor: “{s.anchor}”, {Math.round(s.score * 100)}% match
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      {paged.pager}
    </Panel>
  );
}

/* ------------------------------------------------------- Opportunities --- */

export function OpportunitiesTab({ map, picked, onPick }: TabProps) {
  const list = useMemo(() => byScore(map.suggestions), [map.suggestions]);
  const paged = usePaged(list, 50);

  if (!list.length)
    return (
      <Nothing>
        <Lightbulb aria-hidden className="size-4" /> No link opportunities found.
      </Nothing>
    );

  return (
    <Panel
      title={plural(list.length, "link opportunity", "link opportunities")}
      note="Best match first"
      extra={
        <>
          <TabExport tab="opportunities" map={map} />
          <LlmPromptButton siteUrl={map.demo ? null : map.property} build={() => buildLinkOpportunitiesPrompt(map)} />
        </>
      }
    >
      <ol>
        {paged.rows.map((s, i) => {
          const on = picked?.kind === "tip" && picked.tip === s;
          return (
            <li key={i} className={`group flex flex-wrap items-start gap-x-3.5 gap-y-2 border-line px-4 py-3 not-first:border-t ${on ? "bg-tint" : ""}`}>
              <span className="w-12 shrink-0">
                <span className="block text-[20px] font-semibold leading-6">{Math.round(s.score * 100)}%</span>
                <span className="text-[11px] text-ink2">match</span>
              </span>
              <button type="button" aria-pressed={on} onClick={() => onPick({ kind: "tip", tip: s })} className={`min-w-0 flex-[1_1_300px] cursor-pointer text-left ${FOCUS}`}>
                <Between tip={s} />
                <span className="mt-1 block text-ink2 [overflow-wrap:anywhere]">
                  Anchor: <span className="font-medium text-ink">“{s.anchor}”</span>
                </span>
                {s.context && (
                  <span className="mt-1 block leading-[18px] text-ink2 [overflow-wrap:anywhere]">
                    <Context text={s.context} anchor={s.anchor} />
                  </span>
                )}
              </button>
              <span className="flex shrink-0 items-center gap-1.5">
                <CopyButton text={instruction(s)} label="Copy instruction" />
                <RowActions item={() => opportunityItem(s)} />
              </span>
            </li>
          );
        })}
      </ol>
      {paged.pager}
    </Panel>
  );
}

/* ------------------------------------------------------- Anchors --- */

const ANCHOR_SORT: SortColumns<{ anchor: string; count: number; generic: boolean }> = {
  anchor: (a) => a.anchor,
  count: (a) => a.count,
  flag: { value: (a) => (a.generic ? 0 : 1), first: "asc" },
};

export function AnchorsTab({ map, picked, onPick }: TabProps) {
  const anchors = useMemo(() => countAnchors(map), [map]);
  const sort = useTableSort(anchors, ANCHOR_SORT);
  const paged = usePaged(sort.rows, 100);

  if (!anchors.length) return <Nothing>No in-content anchors found.</Nothing>;

  return (
    <Panel title={plural(anchors.length, "distinct in-content anchor")} extra={<TabExport tab="anchors" map={map} />}>
      <div className="overflow-x-auto">
        <table className="rn-tbl min-w-[440px]">
          <thead>
            <tr>
              <SortableTh sort={sort} col="anchor">Anchor text</SortableTh>
              <SortableTh sort={sort} col="count" align="right" className="text-right">Links</SortableTh>
              <SortableTh sort={sort} col="flag">Flag</SortableTh>
              <RowActionsHeader />
            </tr>
          </thead>
          <tbody>
            {paged.rows.map((a) => {
              const on = picked?.kind === "anchor" && picked.text === a.anchor;
              return (
                <tr key={a.anchor} className={`group ${on ? "[&>td]:bg-tint!" : ""}`}>
                  <td>
                    <button type="button" aria-pressed={on} onClick={() => onPick({ kind: "anchor", text: a.anchor })} className={`cursor-pointer text-left [overflow-wrap:anywhere] ${FOCUS}`}>
                      “{a.anchor}”
                    </button>
                  </td>
                  <td className="text-right">{a.count.toLocaleString()}</td>
                  <td>{a.generic ? <StatusMark tone="mid">Generic</StatusMark> : <span className="text-ink3">None</span>}</td>
                  <RowActionsCell item={() => anchorItem(a)} />
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {paged.pager}
    </Panel>
  );
}
