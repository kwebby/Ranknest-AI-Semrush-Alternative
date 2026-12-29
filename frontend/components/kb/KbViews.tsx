"use client";

import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, ExternalLink } from "lucide-react";
import { RowActionsCell, RowActionsHeader, type RowActionItem } from "@/components/actions/RowActions";
import { SortableTh, type TableSort } from "@/components/ui/SortableTh";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { timeAgo } from "@/lib/gsc/hooks";
import { heatLevel, pathOf, treemap, type KbSection } from "./sections";
import type { KbPage } from "./types";

/** The Knowledge Base's table of indexed pages, and the two views that go above it. All draw the same pages. */

const HEAT = ["var(--h0)", "var(--h1)", "var(--h2)", "var(--h3)", "var(--h4)"];
/** The map's own units. It stretches to the room there is. */
const W = 800;
const H = 420;
/** More boxes than this are too small to read or pick. */
const MOST_BOXES = 60;
const FIRST_PAGES = 5;

const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";
export const count = (n: number, word: string): string => `${n.toLocaleString("en")} ${word}${n === 1 ? "" : "s"}`;
const matches = (n: number): string => `${n} ${n === 1 ? "match" : "matches"}`;

export interface KbViewProps {
  sections: KbSection<KbPage>[];
  /** The section being looked at, or null for all of them. */
  zoom: KbSection<KbPage> | null;
  onZoom: (name: string | null) => void;
  /** The address of the page in the details panel. */
  on: string | null;
  onPick: (page: KbPage) => void;
  /** How many of the search's passages are on this page. */
  hitsOn: (url: string) => number;
}

const titleOf = (p: KbPage): string => p.title || pathOf(p.url);

export function KbTable({ sort, on, onPick, hitsOn, item }: Pick<KbViewProps, "on" | "onPick" | "hitsOn"> & { sort: TableSort<KbPage>; item: (page: KbPage) => RowActionItem }) {
  return (
    <div tabIndex={0} role="region" aria-label="Indexed pages" className={`min-h-0 flex-1 overflow-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc`}>
      <table className="rn-tbl min-w-[640px]">
        <thead>
          <tr>
            <SortableTh sort={sort} col="page">
              Page
            </SortableTh>
            <SortableTh sort={sort} col="chunks" align="right" className="text-right">
              Chunks
            </SortableTh>
            <SortableTh sort={sort} col="words" align="right" className="text-right">
              Words
            </SortableTh>
            <SortableTh sort={sort} col="fetched" align="right" className="text-right">
              Fetched
            </SortableTh>
            <RowActionsHeader />
          </tr>
        </thead>
        <tbody>
          {sort.rows.map((p) => {
            const picked = p.url === on;
            const found = hitsOn(p.url);
            return (
              <tr key={p.url} className={`group ${picked ? "[&>td]:!bg-tint" : ""}`}>
                <td className="w-full max-w-0">
                  <span className="flex items-center gap-2">
                    <button type="button" aria-pressed={picked} onClick={() => onPick(p)} className={`min-w-0 flex-1 cursor-pointer rounded-sm py-0.5 text-left hover:text-acc-ink ${FOCUS}`}>
                      <span className="block truncate font-medium">{titleOf(p)}</span>
                      <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-ink2">
                        <SiteIcon site={p.url} size={14} />
                        <span className="truncate">{p.url}</span>
                      </span>
                    </button>
                    {found > 0 && <span className="rn-tag shrink-0 border-acc text-acc-ink">{matches(found)}</span>}
                    <a
                      href={p.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Open the page: ${titleOf(p)}`}
                      title="Open the page"
                      className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm"
                    >
                      <ExternalLink aria-hidden />
                    </a>
                  </span>
                </td>
                <td className="text-right tabular-nums">{p.chunkCount}</td>
                <td className="text-right tabular-nums">{p.wordCount.toLocaleString()}</td>
                <td className="text-right whitespace-nowrap text-ink2">{p.fetchedAt ? timeAgo(p.fetchedAt) : "—"}</td>
                <RowActionsCell item={() => item(p)} />
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

interface Tile {
  key: string;
  name: string;
  sub: string;
  chunks: number;
  /** Chunks per page. */
  per: number;
  /** Null for a section. */
  page: KbPage | null;
  pages: KbPage[];
}

/** What it knows, as boxes: bigger for more chunks, darker for more chunks per page. A section opens into its pages. */
export function KbMap({ sections, zoom, onZoom, on, onPick, hitsOn }: KbViewProps) {
  const tiles = useMemo(() => {
    const all: Tile[] = zoom
      ? [...zoom.pages]
          .sort((a, b) => b.chunkCount - a.chunkCount)
          .slice(0, MOST_BOXES)
          .map((page) => ({ key: page.url, name: titleOf(page), sub: count(page.chunkCount, "chunk"), chunks: page.chunkCount, per: page.chunkCount, page, pages: [page] }))
      : sections.slice(0, MOST_BOXES).map((s) => ({
          key: s.name,
          name: s.name,
          sub: `${count(s.pages.length, "page")}, ${count(s.chunks, "chunk")}`,
          chunks: s.chunks,
          per: s.chunks / Math.max(1, s.pages.length),
          page: null,
          pages: s.pages,
        }));
    return treemap(all, (t) => t.chunks, W, H);
  }, [sections, zoom]);
  const per = tiles.map((t) => t.item.per);
  const low = Math.min(...per);
  const high = Math.max(...per);
  const hidden = (zoom ? zoom.pages.length : sections.length) - tiles.length;
  const pct = (n: number, of: number) => `${(n / of) * 100}%`;
  const round = (n: number) => n.toLocaleString("en", { maximumFractionDigits: 1 });

  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-line px-4 py-1.5 text-[11px] text-ink2">
        <span className="flex items-center gap-2">
          <button type="button" onClick={() => onZoom(null)} disabled={!zoom} className="rn-btn rn-btn-quiet rn-btn-sm -ml-2.5">
            All sections
          </button>
          {zoom && (
            <>
              <span aria-hidden className="text-ink3">
                /
              </span>
              <span className="font-semibold text-ink">{zoom.name}</span>
            </>
          )}
        </span>
        {tiles.length > 0 && (
          <span className="flex flex-wrap items-center gap-1.5">
            <span>Size: chunks. Colour: chunks per page</span>
            {high > low ? (
              <>
                <span className="tabular-nums">{round(low)}</span>
                {HEAT.map((c) => (
                  <span key={c} aria-hidden className="h-3 w-4 rounded-[2px] border border-line2" style={{ background: c }} />
                ))}
                <span className="tabular-nums">{round(high)}</span>
              </>
            ) : (
              <span className="tabular-nums">(all {round(high)})</span>
            )}
          </span>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-1.5">
        <ul aria-label={zoom ? `Pages in ${zoom.name}` : "Site sections"} className="relative h-full min-h-[240px] min-w-[560px]">
          {tiles.map(({ item: t, x, y, w, h }) => {
            const level = heatLevel(t.per, low, high);
            const picked = t.page ? t.page.url === on : t.pages.some((p) => p.url === on);
            const found = t.pages.reduce((sum, p) => sum + hitsOn(p.url), 0);
            const about = `${t.name}, ${t.sub}${t.page ? "" : `, ${round(t.per)} ${t.per === 1 ? "chunk" : "chunks"} per page`}${found ? `, ${matches(found)}` : ""}`;
            const small = w < 110 || h < 56;
            return (
              <li key={t.key} className="absolute p-[3px]" style={{ left: pct(x, W), top: pct(y, H), width: pct(w, W), height: pct(h, H) }}>
                <button
                  type="button"
                  aria-pressed={t.page ? picked : undefined}
                  aria-label={t.page ? about : `${about}. Open it.`}
                  title={about}
                  onClick={() => (t.page ? onPick(t.page) : onZoom(t.name))}
                  className={`flex h-full w-full cursor-pointer flex-col items-start justify-between gap-1 overflow-hidden rounded-[5px] border-2 text-left hover:border-ink ${picked || found ? (picked ? "border-ink" : "border-dashed border-ink") : "border-transparent"} ${small ? "px-1.5 py-1 text-[11px] leading-[14px]" : "px-3 py-2 text-xs"} ${FOCUS}`}
                  style={{ background: HEAT[level], color: level > 2 ? "var(--on-acc)" : "var(--ink)" }}
                >
                  <span className="max-w-full">
                    <span className={`block [overflow-wrap:anywhere] ${small ? "line-clamp-2" : "line-clamp-3 font-semibold"}`}>{t.name}</span>
                    {!small && <span className="block text-[11px]">{t.sub}</span>}
                  </span>
                  {found > 0 && !small && <span className="rounded-[4px] border border-current px-1.5 text-[11px] font-semibold">{matches(found)}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
      {hidden > 0 && (
        <p className="shrink-0 border-t border-line px-4 py-2 text-[11px] text-ink2">
          The {tiles.length} biggest of {zoom ? count(zoom.pages.length, "page") : count(sections.length, "section")}. The table has them all.
        </p>
      )}
    </>
  );
}

/** The site as a tree: each section, then its pages, with a bar for how many chunks they have. */
export function KbTree({ sections, zoom, on, onPick, hitsOn, site }: KbViewProps & { site: string }) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [full, setFull] = useState<Record<string, boolean>>({});
  const shown = zoom ? [zoom] : sections;
  const pages = shown.reduce((sum, s) => sum + s.pages.length, 0);
  const chunks = shown.reduce((sum, s) => sum + s.chunks, 0);
  const most = Math.max(1, ...shown.map((s) => s.chunks));
  const mostOnPage = Math.max(1, ...shown.flatMap((s) => s.pages.map((p) => p.chunkCount)));
  const bar = (n: number, of: number) => (
    <span aria-hidden className="block h-1.5 overflow-hidden rounded-sm bg-raise">
      <span className="block h-full rounded-r-sm bg-s1" style={{ width: `${(n / of) * 100}%` }} />
    </span>
  );

  return (
    <div tabIndex={0} role="region" aria-label="Site tree" className="min-h-0 flex-1 overflow-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc">
      <div className="min-w-[560px] px-4 pt-2 pb-3.5 text-xs">
        <p className="flex h-8 items-center gap-2">
          <SiteIcon site={site} />
          <span className="font-semibold text-ink">{site}</span>
          <span className="text-ink2">
            {count(pages, "page")}, {count(chunks, "chunk")}
          </span>
        </p>
        <ul className="ml-2 border-l border-line2 pl-4">
          {shown.map((s, i) => {
            // The biggest section starts open, so the tree shows what's inside.
            const expanded = open[s.name] ?? (i === 0 || !!zoom);
            const sorted = [...s.pages].sort((a, b) => b.chunkCount - a.chunkCount || a.url.localeCompare(b.url));
            const list = full[s.name] ? sorted : sorted.slice(0, FIRST_PAGES);
            const found = s.pages.reduce((sum, p) => sum + hitsOn(p.url), 0);
            return (
              <li key={s.name} className="pb-1.5">
                <div className="grid grid-cols-[minmax(0,1fr)_minmax(80px,190px)_92px] items-center gap-2">
                  <button type="button" aria-expanded={expanded} onClick={() => setOpen((o) => ({ ...o, [s.name]: !expanded }))} className={`flex min-h-8 min-w-0 cursor-pointer items-center gap-1.5 rounded-sm text-left text-ink hover:text-acc-ink ${FOCUS}`}>
                    {expanded ? <ChevronDown aria-hidden className="size-3.5 shrink-0 text-ink2" /> : <ChevronRight aria-hidden className="size-3.5 shrink-0 text-ink2" />}
                    <span className="truncate font-medium">{s.name}</span>
                    <span className="shrink-0 text-ink2">{count(s.pages.length, "page")}</span>
                    {found > 0 && <span className="rn-tag shrink-0 border-acc text-acc-ink">{matches(found)}</span>}
                  </button>
                  {bar(s.chunks, most)}
                  <span className="text-right whitespace-nowrap text-ink tabular-nums">{count(s.chunks, "chunk")}</span>
                </div>
                {expanded && (
                  <ul className="ml-[7px] border-l border-line2 pl-4">
                    {list.map((p) => {
                      const n = hitsOn(p.url);
                      const picked = p.url === on;
                      return (
                        <li key={p.url} className={`grid grid-cols-[minmax(0,1fr)_minmax(80px,190px)_92px] items-center gap-2 rounded-sm ${picked ? "bg-tint" : ""}`}>
                          <button type="button" aria-pressed={picked} title={titleOf(p)} onClick={() => onPick(p)} className={`flex min-h-7 min-w-0 cursor-pointer items-center gap-2 rounded-sm px-1.5 text-left text-ink hover:text-acc-ink ${FOCUS}`}>
                            <span className="truncate">{s.name === "Other sites" ? p.url : pathOf(p.url)}</span>
                            {n > 0 && <span className="rn-tag shrink-0 border-acc text-acc-ink">{matches(n)}</span>}
                          </button>
                          {bar(p.chunkCount, mostOnPage)}
                          <span className="text-right text-ink2 tabular-nums">{p.chunkCount}</span>
                        </li>
                      );
                    })}
                    {sorted.length > FIRST_PAGES && (
                      <li>
                        <button type="button" onClick={() => setFull((f) => ({ ...f, [s.name]: !f[s.name] }))} className="rn-btn rn-btn-quiet rn-btn-sm">
                          {full[s.name] ? "Show fewer pages" : `Show all ${sorted.length.toLocaleString("en")} pages`}
                        </button>
                      </li>
                    )}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
