"use client";

import { useMemo, useState, type ReactNode } from "react";
import { Crown, ExternalLink } from "lucide-react";
import { RowActions, RowActionsHeader } from "@/components/actions/RowActions";
import type { RowActionItem } from "@/components/actions/actionItems";
import { Segmented } from "@/components/v2/Segmented";
import { formatNumber } from "@/lib/gsc/core";
import type { CannibalGroup, CannibalPage } from "@/lib/gsc/types";
import { Key, MARK, Panel, pathOf, useTip } from "../kit";

/**
 * Keyword Cannibalization: each keyword's pages head to head, the same data as a table of competing
 * pages, and a map of which keywords share which pages.
 */

/** What's selected: a keyword, one page for a keyword, or a page across all its keywords. */
export type CannibalPick = { kind: "keyword"; keyword: string } | { kind: "entry"; keyword: string; url: string } | { kind: "page"; url: string };

/** The page with the most clicks is the one to keep. */
export const keepOf = (group: CannibalGroup): CannibalPage | undefined => [...group.pages].sort((a, b) => b.clicks - a.clicks)[0];

const COLORS = ["var(--s1)", "var(--s2)", "var(--s3)"];
const colorAt = (i: number): string => COLORS[i] ?? "var(--ref)";
const shareOf = (group: CannibalGroup, page: CannibalPage): number => (group.totalClicks ? page.clicks / group.totalClicks : 0);
const pct = (share: number): string => `${(100 * share).toFixed(1)}%`;

/* ------------------------------------------------------------------ chart */

const COLS = "grid grid-cols-[minmax(120px,178px)_minmax(140px,1fr)_124px_96px_136px] items-center gap-3";

export function CannibalDuels({ groups, current, onPick }: { groups: CannibalGroup[]; current: string | null; onPick: (keyword: string) => void }) {
  const [order, setOrder] = useState<"split" | "clicks">("split");
  const tip = useTip();

  // Up to 12 keywords. One picked in the table joins them, so both show the same one.
  const dozen = groups.slice(0, 12);
  const extra = groups.find((group) => group.keyword === current && !dozen.includes(group));
  const keepShare = (group: CannibalGroup) => {
    const keep = keepOf(group);
    return keep ? shareOf(group, keep) : 0;
  };
  const shown = [...dozen, ...(extra ? [extra] : [])].sort((a, b) => (order === "split" ? keepShare(a) - keepShare(b) : b.totalClicks - a.totalClicks));

  // From #1 to the lowest position shown, in three equal parts: #1, #6, #11, #16 or wider.
  const lowest = Math.max(1, ...shown.flatMap((group) => group.pages.map((page) => page.position)));
  const part = Math.max(5, Math.ceil((lowest - 1) / 15) * 5);
  const at = (position: number) => `${Math.max(0, Math.min(100, (100 * (position - 1)) / (3 * part)))}%`;
  const most = Math.max(0, ...shown.map((group) => group.pages.length));

  return (
    <Panel
      label="Head to head"
      title={`${formatNumber(groups.length)} keyword${groups.length === 1 ? "" : "s"} with multiple pages competing`}
      subtitle={
        <span className="flex flex-wrap gap-x-4">
          <Key color={COLORS[0]} shape="dot">Page to keep (most clicks)</Key>
          <Key color={COLORS[1]} shape="ring">Competing page</Key>
          {most > 2 && <Key color={COLORS[2]} shape="ring">Second competing page</Key>}
          {most > 3 && <Key color="var(--ref)" shape="ring">Other competing pages</Key>}
          {(groups.length > dozen.length) && <span>The {dozen.length} with the most clicks{extra ? ", and your pick" : ""}</span>}
        </span>
      }
      actions={
        <Segmented
          label="Order"
          size="sm"
          options={[
            { value: "split", label: "Most evenly split" },
            { value: "clicks", label: "Most clicks" },
          ]}
          value={order}
          onChange={setOrder}
        />
      }
    >
      <div ref={tip.box} className="relative">
        <div className="overflow-x-auto">
          <div role="group" aria-label="Where each keyword's pages rank, and who gets the clicks" className="min-w-[700px] px-2 pb-1.5 pt-1">
            <div className={`${COLS} px-2 pb-1 text-[11px] text-ink3`}>
              <span>Keyword</span>
              <span aria-hidden className="relative h-4">
                {[0, 1, 2, 3].map((n) => (
                  <span key={n} className={`absolute ${n === 0 ? "" : n === 3 ? "-translate-x-full" : "-translate-x-1/2"}`} style={{ left: `${(100 * n) / 3}%` }}>
                    #{1 + n * part}
                  </span>
                ))}
              </span>
              <span>Where they rank</span>
              <span className="col-span-2">Who gets the clicks</span>
            </div>
            {shown.map((group) => {
              const on = group.keyword === current;
              const ranked = [...group.pages].sort((a, b) => b.clicks - a.clicks);
              const places = group.pages.map((page) => page.position);
              const first = Math.min(...places);
              const last = Math.max(...places);
              return (
                <button
                  key={group.keyword}
                  type="button"
                  aria-pressed={on}
                  aria-label={`${group.keyword}: ${ranked.map((page) => `${pathOf(page.url)} at #${page.position.toFixed(1)} with ${pct(shareOf(group, page))} of clicks`).join(", ")}`}
                  onClick={() => onPick(group.keyword)}
                  {...tip.on({
                    title: group.keyword,
                    about: { query: group.keyword },
                    rows: ranked.slice(0, 6).map((page) => [`${pathOf(page.url)}`, `#${page.position.toFixed(1)}, ${formatNumber(page.clicks)}`]),
                    note: "Position, then clicks",
                  })}
                  className={`${MARK} ${COLS} w-full rounded px-2 text-left text-xs leading-[19px] text-ink ${on ? "bg-tint" : "hover:bg-raise"}`}
                >
                  <span className="truncate">{group.keyword}</span>
                  <span className="relative h-[19px] border-r border-line">
                    {[0, 1, 2].map((n) => (
                      <span key={n} className="absolute inset-y-0 w-px bg-line" style={{ left: `${(100 * n) / 3}%` }} />
                    ))}
                    <span className="absolute top-[9px] h-0.5" style={{ left: at(first), width: `calc(${at(last)} - ${at(first)})`, backgroundColor: "var(--ref)" }} />
                    {ranked.map((page, i) => (
                      <span
                        key={page.url}
                        className="absolute top-1 size-[11px] -translate-x-1/2 rounded-full border-[3px]"
                        style={{ left: at(page.position), borderColor: colorAt(i), backgroundColor: i ? "var(--panel)" : colorAt(i) }}
                      />
                    ))}
                  </span>
                  <span className="truncate text-[11px] text-ink2">{ranked.map((page) => `#${page.position.toFixed(1)}`).join(" / ")}</span>
                  <span className="flex h-2.5 gap-0.5">
                    {ranked.map((page, i) => (
                      <span key={page.url} className="rounded-sm" style={{ flex: `${page.clicks} 1 0`, backgroundColor: colorAt(i) }} />
                    ))}
                  </span>
                  <span className="truncate text-[11px] text-ink2">{ranked.map((page) => pct(shareOf(group, page))).join(" / ")}</span>
                </button>
              );
            })}
          </div>
        </div>
        {tip.card}
      </div>
    </Panel>
  );
}

/* ------------------------------------------------------------------ table */

/** How many keywords the table shows at first, and how many more each "Show more" adds. */
const STEP = 20;

export function CannibalTable({
  groups,
  isBranded,
  picked,
  current,
  onPick,
  limit,
  onMore,
  groupItem,
  pageItem,
  byEngine,
}: {
  groups: CannibalGroup[];
  isBranded: (keyword: string) => boolean;
  picked: CannibalPick | null;
  current: string | null;
  onPick: (pick: CannibalPick) => void;
  /** How many keywords to show. A pick further down the list shows more. */
  limit: number;
  onMore: () => void;
  groupItem: (group: CannibalGroup) => RowActionItem;
  pageItem: (group: CannibalGroup, page: CannibalPage) => RowActionItem;
  /** Bing or Both: one page's Google and Bing parts for the keyword, in a column of its own. */
  byEngine?: (keyword: string, url: string) => ReactNode;
}) {
  const shown = groups.slice(0, limit);
  const button = "cursor-pointer rounded text-left [overflow-wrap:anywhere] hover:text-acc-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";
  return (
    <Panel title="Competing pages" count={groups.reduce((sum, group) => sum + group.pages.length, 0)}>
      <div className="overflow-x-auto">
        <table className="rn-tbl">
          <thead className="sticky top-0 z-10">
            <tr>
              <th scope="col">Page</th>
              <th scope="col" className="text-right">Position</th>
              <th scope="col" className="text-right">Clicks</th>
              <th scope="col" className="text-right">Impressions</th>
              {byEngine && <th scope="col">Clicks by engine</th>}
              <RowActionsHeader />
            </tr>
          </thead>
          {shown.map((group) => {
            const keep = keepOf(group);
            const on = group.keyword === current;
            return (
              <tbody key={group.keyword} className="border-t border-line">
                <tr className="group">
                  <th scope="rowgroup" colSpan={byEngine ? 5 : 4} className={`h-9 px-4 text-left font-normal ${on ? "bg-tint" : "bg-sunk"}`}>
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs">
                      <span className="flex min-w-0 flex-wrap items-center gap-2">
                        <button
                          type="button"
                          aria-pressed={picked?.kind === "keyword" && picked.keyword === group.keyword}
                          onClick={() => onPick({ kind: "keyword", keyword: group.keyword })}
                          className={`${button} min-h-[26px] font-bold text-ink`}
                        >
                          {group.keyword}
                        </button>
                        {isBranded(group.keyword) && <span className="rn-tag">Branded</span>}
                      </span>
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="rn-tag">{group.pages.length} pages competing</span>
                        <span className="rn-tag">{formatNumber(group.totalClicks)} combined clicks</span>
                      </span>
                    </div>
                  </th>
                  <td className={`w-px whitespace-nowrap px-2 py-1 text-right ${on ? "bg-tint" : "bg-sunk"}`}>
                    <RowActions alwaysVisible item={() => groupItem(group)} />
                  </td>
                </tr>
                {group.pages.map((page) => {
                  const chosen = picked?.kind === "entry" && picked.keyword === group.keyword && picked.url === page.url;
                  const tint = chosen ? "bg-tint" : "";
                  return (
                    <tr key={page.url} className="group">
                      <td className={tint}>
                        <span className="flex min-w-0 items-center gap-1.5">
                          <button
                            type="button"
                            aria-pressed={chosen}
                            onClick={() => onPick({ kind: "entry", keyword: group.keyword, url: page.url })}
                            className={`${button} min-h-[26px]`}
                          >
                            {pathOf(page.url)}
                          </button>
                          <a
                            href={page.url}
                            target="_blank"
                            rel="noreferrer"
                            aria-label={`Open ${page.url}`}
                            title={page.url}
                            className="shrink-0 rounded p-1 text-ink2 hover:text-acc-ink focus-visible:outline-2 focus-visible:outline-acc"
                          >
                            <ExternalLink aria-hidden className="size-3" />
                          </a>
                          {page.url === keep?.url && (
                            <span className="rn-tag text-acc-ink" title="Most clicks — consolidate the others into this page">
                              <Crown aria-hidden className="size-3" /> Keep
                            </span>
                          )}
                        </span>
                      </td>
                      <td className={`${tint} text-right tabular-nums`}>#{page.position.toFixed(1)}</td>
                      <td className={`${tint} text-right tabular-nums`}>{formatNumber(page.clicks)}</td>
                      <td className={`${tint} text-right tabular-nums`}>{formatNumber(page.impressions)}</td>
                      {byEngine && <td className={tint}>{byEngine(group.keyword, page.url)}</td>}
                      <td className={`${tint} w-px whitespace-nowrap px-2 py-1 text-right`}>
                        <RowActions item={() => pageItem(group, page)} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            );
          })}
        </table>
      </div>
      {shown.length < groups.length && (
        <div className="flex justify-center border-t border-line p-2">
          <button type="button" onClick={onMore} className="rn-btn">
            Show more ({formatNumber(groups.length - shown.length)} left)
          </button>
        </div>
      )}
    </Panel>
  );
}
CannibalTable.STEP = STEP;

/* -------------------------------------------------------------------- map */

const LANE = 36, GAP = 18, PAGE_H = 50, PAGE_GAP = 14, KEYWORD_W = 200, PAGE_X = 580, PAGE_W = 250, WORLD_W = PAGE_X + PAGE_W;

/** Keywords on the left, the pages competing for them on the right. Thicker lines carry more clicks. */
export function CannibalMap({
  groups,
  picked,
  onPick,
  limit,
  onMore,
}: {
  groups: CannibalGroup[];
  picked: CannibalPick | null;
  onPick: (pick: CannibalPick) => void;
  limit: number;
  onMore: () => void;
}) {
  const shown = useMemo(() => groups.slice(0, limit), [groups, limit]);
  const map = useMemo(() => layout(shown), [shown]);
  const lit = (keyword: string, url: string) =>
    picked?.kind === "entry" ? picked.keyword === keyword && picked.url === url : picked?.kind === "page" ? picked.url === url : picked?.keyword === keyword;

  const node = `${MARK} absolute flex flex-col justify-center gap-0.5 overflow-hidden rounded-lg border bg-panel px-3 text-left text-xs text-ink`;
  return (
    <Panel
      label="Map of keywords and the pages competing for them"
      title="Which pages compete for which keywords"
      subtitle="Each keyword on the left leads to the pages competing for it. Thicker lines carry more clicks."
      actions={
        <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <Key color="var(--s1)">To the page to keep</Key>
          <Key color="var(--s2)">To a competing page</Key>
          {shown.length < groups.length && (
            <button type="button" onClick={onMore} className="rn-btn rn-btn-sm">
              Show more ({formatNumber(groups.length - shown.length)} left)
            </button>
          )}
        </span>
      }
    >
      <div className="overflow-auto p-4" style={{ maxHeight: "max(260px, calc(var(--page-h) - 300px))" }}>
        <div role="group" aria-label="Keywords and the pages competing for them" className="relative mx-auto" style={{ width: WORLD_W, height: map.height }}>
          <svg aria-hidden width={WORLD_W} height={map.height} className="absolute inset-0">
            {[...map.wires]
              .sort((a, b) => Number(lit(a.keyword, a.url)) - Number(lit(b.keyword, b.url)))
              .map((w) => (
                <path
                  key={`${w.keyword} ${w.url}`}
                  d={w.d}
                  fill="none"
                  stroke={w.keep ? "var(--s1)" : "var(--s2)"}
                  strokeWidth={w.size}
                  opacity={lit(w.keyword, w.url) ? 1 : 0.4}
                />
              ))}
          </svg>
          {map.keywords.map((k) => (
            <button
              key={k.group.keyword}
              type="button"
              aria-pressed={picked?.kind === "keyword" && picked.keyword === k.group.keyword}
              onClick={() => onPick({ kind: "keyword", keyword: k.group.keyword })}
              className={`${node} ${picked?.kind === "keyword" && picked.keyword === k.group.keyword ? "border-acc bg-tint" : "border-line2 hover:border-acc"}`}
              style={{ left: 0, top: k.y, width: KEYWORD_W, height: k.h }}
            >
              <span className="line-clamp-2 font-medium">{k.group.keyword}</span>
              <span className="text-[11px] text-ink2">
                {k.group.pages.length} pages, {formatNumber(k.group.totalClicks)} clicks
              </span>
            </button>
          ))}
          {map.pills.map((p) => {
            const on = picked?.kind === "entry" && picked.keyword === p.keyword && picked.url === p.page.url;
            return (
              <button
                key={`${p.keyword} ${p.page.url}`}
                type="button"
                aria-pressed={on}
                aria-label={`${p.keyword} on ${pathOf(p.page.url)}, ${formatNumber(p.page.clicks)} clicks at #${p.page.position.toFixed(1)}${p.keep ? ", keep" : ""}`}
                onClick={() => onPick({ kind: "entry", keyword: p.keyword, url: p.page.url })}
                className={`${MARK} absolute h-6 whitespace-nowrap rounded-md border px-2 text-[11px] text-ink ${on ? "border-acc bg-tint" : "border-line2 bg-panel hover:border-acc"}`}
                style={{ left: KEYWORD_W + 16, top: p.y - 12 }}
              >
                {formatNumber(p.page.clicks)} clicks at #{p.page.position.toFixed(1)}
              </button>
            );
          })}
          {map.pages.map((p) => {
            const on = picked?.kind === "page" && picked.url === p.url;
            return (
              <button
                key={p.url}
                type="button"
                aria-pressed={on}
                title={p.url}
                onClick={() => onPick({ kind: "page", url: p.url })}
                className={`${node} ${p.keeps ? "" : "border-dashed"} ${on ? "border-acc bg-tint" : "border-line2 hover:border-acc"}`}
                style={{ left: PAGE_X, top: p.y, width: PAGE_W, height: PAGE_H }}
              >
                <span className="w-full truncate">{pathOf(p.url)}</span>
                <span className="text-[11px] text-ink2">
                  {p.keeps === p.count ? "Keep" : p.keeps ? `Keep for ${p.keeps} of ${p.count}` : p.count > 1 ? `Competes for ${p.count}` : "Competing"}, {formatNumber(p.clicks)} clicks
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </Panel>
  );
}
/** How many keywords the map opens with. Each "Show more" adds STEP. */
CannibalMap.START = 4;

/** Keywords that share pages sit together, so the lines stay short. */
function layout(groups: CannibalGroup[]) {
  let clusters: { groups: CannibalGroup[]; urls: string[] }[] = [];
  for (const group of groups) {
    const urls = group.pages.map((page) => page.url);
    const hits = clusters.filter((c) => urls.some((url) => c.urls.includes(url)));
    const merged = { groups: [...hits.flatMap((c) => c.groups), group], urls: [...new Set([...hits.flatMap((c) => c.urls), ...urls])] };
    clusters = [...clusters.filter((c) => !hits.includes(c)), merged];
  }
  clusters.sort((a, b) => b.groups[0].totalClicks - a.groups[0].totalClicks);

  const busiest = Math.max(1, ...groups.flatMap((group) => group.pages.map((page) => page.clicks)));
  const thick = (page: CannibalPage) => 2 + (page.clicks / busiest) * 18;
  const tall = (group: CannibalGroup) => group.pages.length * LANE;
  const id = (keyword: string, url: string) => `${keyword}\n${url}`;

  const keywords: { group: CannibalGroup; y: number; h: number }[] = [];
  const pills: { keyword: string; page: CannibalPage; keep: boolean; y: number }[] = [];
  const pages: { url: string; y: number; count: number; keeps: number; clicks: number }[] = [];
  const from = new Map<string, number>();
  const to = new Map<string, number>();

  let top = 0;
  for (const cluster of clusters) {
    const left = cluster.groups.reduce((sum, group) => sum + tall(group) + GAP, -GAP);
    const right = cluster.urls.length * (PAGE_H + PAGE_GAP) - PAGE_GAP;
    const height = Math.max(left, right);

    let y = top + (height - left) / 2;
    for (const group of cluster.groups) {
      keywords.push({ group, y, h: tall(group) });
      const keep = keepOf(group);
      group.pages.forEach((page, i) => {
        const middle = y + i * LANE + LANE / 2;
        from.set(id(group.keyword, page.url), middle);
        pills.push({ keyword: group.keyword, page, keep: page.url === keep?.url, y: middle });
      });
      y += tall(group) + GAP;
    }

    // Each page sits level with the keywords it competes for.
    const ordered = cluster.urls
      .map((url) => {
        const mine = cluster.groups.flatMap((group, i) => (group.pages.some((page) => page.url === url) ? [i] : []));
        return { url, middle: mine.reduce((sum, i) => sum + i, 0) / mine.length };
      })
      .sort((a, b) => a.middle - b.middle);
    let pageY = top + (height - right) / 2;
    for (const { url } of ordered) {
      const mine = cluster.groups.flatMap((group) => group.pages.filter((page) => page.url === url).map((page) => ({ group, page })));
      pages.push({
        url,
        y: pageY,
        count: mine.length,
        keeps: mine.filter(({ group }) => keepOf(group)?.url === url).length,
        clicks: mine.reduce((sum, { page }) => sum + page.clicks, 0),
      });
      let at = pageY + PAGE_H / 2 - mine.reduce((sum, { page }) => sum + thick(page), 0) / 2;
      for (const { group, page } of mine) {
        to.set(id(group.keyword, url), at + thick(page) / 2);
        at += thick(page);
      }
      pageY += PAGE_H + PAGE_GAP;
    }
    top += height + 30;
  }

  const wires = pills.map(({ keyword, page, keep }) => {
    const a = from.get(id(keyword, page.url)) ?? 0;
    const b = to.get(id(keyword, page.url)) ?? 0;
    return { keyword, url: page.url, keep, size: thick(page), d: `M${KEYWORD_W} ${a}C${KEYWORD_W + 280} ${a} ${PAGE_X - 130} ${b} ${PAGE_X} ${b}` };
  });
  return { height: Math.max(120, top - 30), keywords, pills, pages, wires };
}
