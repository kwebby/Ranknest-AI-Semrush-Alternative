"use client";

import { useMemo, type ReactNode } from "react";
import { SourceIcon } from "@/components/data/SourceIcon";
import { MARK, Panel, moveBetweenMarks, niceStep, num, pathOf, useTip, useWidth, type TipInfo } from "@/components/reports/kit";
import { splitSmall, treemap } from "@/components/reports/treemap";
import { formatNumber } from "@/lib/gsc/core";
import type { GaPageRow, GaSourceRow } from "@/lib/reports/types";
import { DETECTION_LABEL, packCircles, sessionsFrom, sourceName, type TrafficPick } from "./traffic";

/** The charts on the three traffic reports. Each one sits above the table with its numbers. */

interface ChartProps {
  sources: GaSourceRow[];
  pages: GaPageRow[];
  picked: TrafficPick | null;
  onPick: (pick: TrafficPick) => void;
}

const pct = (n: number, of: number): string => `${(of ? (100 * n) / of : 0).toFixed(1)}%`;
const rate = (row: GaSourceRow): string => `${(100 * num(row.engagementRate)).toFixed(1)}%`;
const total = (rows: readonly { sessions: number }[]): number => rows.reduce((sum, row) => sum + row.sessions, 0);

const sourceTip = (row: GaSourceRow, all: number): TipInfo => ({
  title: sourceName(row),
  rows: [
    ["Sessions", formatNumber(row.sessions)],
    ["Share", pct(row.sessions, all)],
    ["Users", formatNumber(num(row.totalUsers))],
    ["Engagement", rate(row)],
    ["Key events", formatNumber(num(row.keyEvents))],
  ],
});

const None = ({ children }: { children: ReactNode }) => <p className="px-5 py-8 text-center text-xs text-ink2">{children}</p>;

/* ---------------------------------------------------------------- bubbles */

/** How many sources get a bubble. The rest are in the table. */
const BUBBLES = 12;

export function SourceBubbles({ sources, picked, onPick, short, empty }: Omit<ChartProps, "pages"> & { short: boolean; empty: string }) {
  const tip = useTip();
  const [ref, width] = useWidth();
  const height = short ? 120 : 190;
  const all = total(sources);
  const shown = useMemo(() => [...sources].filter((row) => row.sessions > 0).sort((a, b) => b.sessions - a.sessions).slice(0, BUBBLES), [sources]);
  const circles = useMemo(() => packCircles(shown.map((row) => row.sessions), width, height), [shown, width, height]);
  const isOn = (row: GaSourceRow) => picked?.kind === "source" && picked.key === row.source;
  const first = shown.find(isOn)?.source ?? shown[0]?.source;

  return (
    <Panel
      title="Source share"
      subtitle={`Bubble size = sessions · hover for details${sources.length > shown.length && shown.length ? `. The ${shown.length} biggest of ${formatNumber(sources.length)}, and the rest are in the table.` : ""}`}
    >
      {shown.length === 0 ? (
        <None>{empty}</None>
      ) : (
        <div ref={tip.box} className="relative px-4 py-3">
          <div
            ref={ref}
            role="group"
            aria-label={`${shown.length} sources by sessions, biggest first. Use the arrow keys to move between them.`}
            onKeyDown={moveBetweenMarks}
            className="relative"
            style={{ height }}
          >
            {circles.map((c, i) => {
              const row = shown[i];
              const on = isOn(row);
              const roomy = c.r > 38;
              return (
                <button
                  key={row.source}
                  type="button"
                  data-mark
                  tabIndex={row.source === first ? 0 : -1}
                  aria-pressed={on}
                  aria-label={`${sourceName(row)}, ${formatNumber(row.sessions)} sessions, ${pct(row.sessions, all)}`}
                  onClick={() => onPick({ kind: "source", key: row.source })}
                  {...tip.on(sourceTip(row, all))}
                  className={`${MARK} absolute flex flex-col items-center justify-center gap-0.5 overflow-hidden rounded-full border text-center text-[11px] leading-[14px] text-ink`}
                  style={{
                    left: c.x - c.r,
                    top: c.y - c.r,
                    width: 2 * c.r,
                    height: 2 * c.r,
                    // Light enough for the words on it to stay easy to read, with the series colour around it.
                    backgroundColor: on ? "var(--tint)" : "color-mix(in srgb, var(--s1) 20%, var(--panel))",
                    borderColor: on ? "var(--acc)" : "var(--s1)",
                    borderWidth: on ? 3 : 1.5,
                  }}
                >
                  <span aria-hidden className="inline-flex">
                    <SourceIcon source={row.source} size={Math.round(Math.max(10, Math.min(roomy ? 20 : 18, c.r * 0.95)))} showTitle={false} />
                  </span>
                  {roomy && (
                    <>
                      <span className="max-w-full truncate px-2 font-medium">{sourceName(row)}</span>
                      <span className="tabular-nums">{formatNumber(row.sessions)}</span>
                    </>
                  )}
                </button>
              );
            })}
          </div>
          {tip.card}
        </div>
      )}
    </Panel>
  );
}

/* --------------------------------------------------- AI: grid of bars */

const GRID_SOURCES = 6;
const GRID_PAGES = 7;

/** Rows are landing pages, columns are sources, and every bar has the same scale. */
export function SourceGrid({ sources, pages, picked, onPick, empty }: ChartProps & { empty: string }) {
  const tip = useTip();
  const all = total(sources);
  const columns = [...sources].sort((a, b) => b.sessions - a.sessions).slice(0, GRID_SOURCES);
  const top = pages.slice(0, GRID_PAGES);
  const extra = picked?.kind === "page" ? pages.find((page) => page.page === picked.key && !top.includes(page)) : undefined;
  const rows = extra ? [...top, extra] : top;
  const others = sources.length > columns.length;
  const rest = (page: GaPageRow) => page.total - columns.reduce((sum, row) => sum + sessionsFrom(page, row.source), 0);
  const most = Math.max(1, ...rows.flatMap((page) => [...columns.map((row) => sessionsFrom(page, row.source)), others ? rest(page) : 0]));
  const layout = { gridTemplateColumns: `minmax(210px,2.4fr) repeat(${columns.length + (others ? 1 : 0)}, minmax(84px,1fr))` };

  const bar = (n: number, color: string) => (
    <>
      <span aria-hidden className="h-3 shrink-0 rounded-r-[3px]" style={{ width: `${(60 * n) / most}%`, backgroundColor: color }} />
      <span className={n ? "tabular-nums text-ink" : "text-ink3"}>{formatNumber(n)}</span>
    </>
  );

  return (
    <Panel title="Source share by landing page" subtitle="Sessions from each assistant. Every column uses the same scale.">
      {!columns.length || !rows.length ? (
        <None>{empty}</None>
      ) : (
        <div ref={tip.box} className="relative">
          <div className="overflow-x-auto">
            <div role="group" aria-label="Sessions by landing page and assistant" className="min-w-[700px] px-4 pb-2 text-xs text-ink">
              <div className="grid items-end" style={layout}>
                <span className="py-1 text-[11px] text-ink2">Landing page</span>
                {columns.map((row) => {
                  const on = picked?.kind === "source" && picked.key === row.source;
                  return (
                    <button
                      key={row.source}
                      type="button"
                      aria-pressed={on}
                      aria-label={`${sourceName(row)}, ${formatNumber(row.sessions)} sessions`}
                      onClick={() => onPick({ kind: "source", key: row.source })}
                      {...tip.on(sourceTip(row, all))}
                      className={`${MARK} flex min-w-0 flex-col items-start gap-0.5 rounded-t px-1.5 py-1 text-left text-[11px] focus-visible:-outline-offset-2 ${on ? "bg-tint" : "hover:bg-raise"}`}
                    >
                      <SourceIcon source={row.source} size={16} showTitle={false} />
                      <span className="w-full truncate font-medium">{sourceName(row)}</span>
                      <span className="w-full truncate tabular-nums text-ink2">
                        {formatNumber(row.sessions)}, {pct(row.sessions, all)}
                      </span>
                    </button>
                  );
                })}
                {others && <span className="px-1.5 py-1 text-[11px] text-ink2">{sources.length - columns.length} others, in the table</span>}
              </div>
              {rows.map((page) => {
                const on = picked?.kind === "page" && picked.key === page.page;
                return (
                  <div key={page.page} className="grid border-t border-line" style={layout}>
                    <button
                      type="button"
                      aria-pressed={on}
                      aria-label={`${pathOf(page.page)}, ${formatNumber(page.total)} sessions: ${page.sources.map((s) => `${s.source} ${s.sessions}`).join(", ")}`}
                      onClick={() => onPick({ kind: "page", key: page.page })}
                      {...tip.on({ title: pathOf(page.page), rows: page.sources.slice(0, 6).map((s) => [s.source, formatNumber(s.sessions)]) })}
                      className={`${MARK} flex h-6 min-w-0 items-center justify-between gap-2 pl-1 pr-2 text-left focus-visible:-outline-offset-2 ${on ? "bg-tint" : "hover:bg-raise"}`}
                    >
                      <span className="truncate">{pathOf(page.page)}</span>
                      <span className="tabular-nums text-[11px] text-ink2">{formatNumber(page.total)}</span>
                    </button>
                    {columns.map((row) => {
                      const lit = on || (picked?.kind === "source" && picked.key === row.source);
                      const n = sessionsFrom(page, row.source);
                      return (
                        <span key={row.source} aria-hidden className={`flex h-6 items-center gap-1.5 border-l border-ink3 ${lit ? "bg-tint" : ""}`} title={`${sourceName(row)}: ${formatNumber(n)}`}>
                          {bar(n, lit ? "var(--acc)" : "var(--s1)")}
                        </span>
                      );
                    })}
                    {others && (
                      <span aria-hidden className={`flex h-6 items-center gap-1.5 border-l border-ink3 ${on ? "bg-tint" : ""}`}>
                        {bar(rest(page), "var(--ref)")}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
          {tip.card}
        </div>
      )}
    </Panel>
  );
}

/* ------------------------------------------------ social: small charts */

const PANELS = 6;

/** One small chart per platform, with its top pages. They all share one scale. */
export function SourcePanels({ sources, pages, picked, onPick, empty }: ChartProps & { empty: string }) {
  const all = total(sources);
  const shown = [...sources].sort((a, b) => b.sessions - a.sessions).slice(0, PANELS);
  const most = Math.max(1, ...pages.flatMap((page) => shown.map((row) => sessionsFrom(page, row.source))));
  const pickedPage = picked?.kind === "page" ? picked.key : null;

  return (
    <Panel
      title="Source share by landing page"
      subtitle={`Each platform's share of sessions and its top pages. All the charts use one scale.${sources.length > shown.length ? ` The ${shown.length} biggest of ${formatNumber(sources.length)}.` : ""}`}
    >
      {shown.length === 0 ? (
        <None>{empty}</None>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(230px,100%),1fr))] gap-2 px-3 py-2">
          {shown.map((row) => {
            const on = picked?.kind === "source" && picked.key === row.source;
            const led = pages
              .map((page) => ({ page: page.page, n: sessionsFrom(page, row.source) }))
              .filter((entry) => entry.n > 0)
              .sort((a, b) => b.n - a.n);
            const four = led.slice(0, 4);
            // The picked page takes the last place when it isn't one of the four.
            const mine = led.find((entry) => entry.page === pickedPage);
            if (mine && !four.includes(mine)) four[four.length - 1] = mine;
            return (
              <button
                key={row.source}
                type="button"
                aria-pressed={on}
                aria-label={`${sourceName(row)}, ${formatNumber(row.sessions)} sessions, ${pct(row.sessions, all)}. Top pages: ${four.map((e) => `${pathOf(e.page)} ${e.n}`).join(", ") || "none"}`}
                onClick={() => onPick({ kind: "source", key: row.source })}
                className={`${MARK} flex min-w-0 flex-col gap-1 rounded-md border px-2.5 py-1.5 text-left text-xs text-ink ${on ? "border-acc bg-tint" : "border-line hover:border-acc"}`}
              >
                <span className="flex w-full items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1.5 font-medium">
                    <SourceIcon source={row.source} size={16} showTitle={false} />
                    <span className="truncate">{sourceName(row)}</span>
                  </span>
                  <span className="shrink-0 tabular-nums">
                    <b className="font-medium">{formatNumber(row.sessions)}</b> <span className="text-[11px] text-ink2">{pct(row.sessions, all)}</span>
                  </span>
                </span>
                {four.map((entry) => {
                  const lit = entry.page === pickedPage;
                  return (
                    <span key={entry.page} title={`${pathOf(entry.page)}: ${formatNumber(entry.n)} sessions`} className="grid h-[18px] w-full grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_34px] items-center gap-2 text-[11px]">
                      <span className={`truncate ${lit ? "font-medium" : "text-ink2"}`}>{pathOf(entry.page).split("/").filter(Boolean).pop() ?? "/"}</span>
                      <span className="h-2.5 rounded-r-[3px]" style={{ width: `${(100 * entry.n) / most}%`, backgroundColor: on || lit ? "var(--acc)" : "var(--s1)" }} />
                      <span className="text-right tabular-nums">{formatNumber(entry.n)}</span>
                    </span>
                  );
                })}
              </button>
            );
          })}
        </div>
      )}
    </Panel>
  );
}

/* ----------------------------------------------------- referrals: flow */

const BOX = 22, BETWEEN = 10, FLOW_SOURCES = 9, FLOW_PAGES = 7;

/** Which sites send people to which pages. Thicker lines are more sessions. */
export function SourceFlow({ pages, sources, picked, onPick, empty }: ChartProps & { empty: string }) {
  const tip = useTip();
  const map = useMemo(() => flow(pages, sources), [pages, sources]);
  const isOn = (kind: TrafficPick["kind"], key: string) => picked?.kind === kind && picked.key === key;

  const node = (kind: TrafficPick["kind"], n: FlowNode) => {
    const on = isOn(kind, n.key);
    const label = kind === "page" ? pathOf(n.key) : n.key;
    const body = (
      <>
        <span className="flex min-w-0 items-center gap-1.5">
          {kind === "source" && !n.rest && <SourceIcon source={n.key} size={14} showTitle={false} />}
          <span className="truncate">{n.rest ? n.key : label}</span>
        </span>
        <span className="shrink-0 tabular-nums text-[11px] text-ink2">{formatNumber(n.sessions)}</span>
      </>
    );
    const cls = "absolute inset-x-0 flex items-center justify-between gap-2 rounded border px-2 text-left text-xs text-ink";
    const place = { top: n.y, height: BOX };
    return n.rest ? (
      <span key={n.key} className={`${cls} border-dashed border-line2 bg-panel`} style={place}>
        {body}
      </span>
    ) : (
      <button
        key={n.key}
        type="button"
        aria-pressed={on}
        aria-label={`${label}, ${formatNumber(n.sessions)} sessions, ${pct(n.sessions, map.total)}`}
        onClick={() => onPick({ kind, key: n.key })}
        {...tip.on({ title: label, rows: [["Sessions", formatNumber(n.sessions)], ["Share", pct(n.sessions, map.total)]] })}
        className={`${MARK} ${cls} ${on ? "border-acc bg-tint" : "border-line2 bg-panel hover:border-acc"}`}
        style={place}
      >
        {body}
      </button>
    );
  };

  return (
    <Panel title="Which sites send people to which pages" subtitle="Thicker lines mean more sessions">
      {!map.wires.length ? (
        <None>{empty}</None>
      ) : (
        <div ref={tip.box} className="relative">
          <div className="overflow-x-auto">
            <div className="mx-4 my-2.5 grid min-w-[640px] grid-cols-[220px_minmax(100px,1fr)_290px]" style={{ height: map.height }}>
              <div role="group" aria-label="Referring sites" className="relative">
                {map.left.map((n) => node("source", n))}
              </div>
              <svg aria-hidden viewBox={`0 0 100 ${map.height}`} preserveAspectRatio="none" className="block h-full w-full">
                {[...map.wires]
                  .map((w) => ({ ...w, on: isOn("source", w.source) || isOn("page", w.page) }))
                  .sort((a, b) => Number(a.on) - Number(b.on))
                  .map((w) => (
                    <path
                      key={`${w.source}\n${w.page}`}
                      d={`M0 ${w.a}C50 ${w.a} 50 ${w.b} 100 ${w.b}`}
                      fill="none"
                      stroke={w.on ? "var(--acc)" : "var(--s1)"}
                      strokeWidth={w.size}
                      opacity={w.on ? 0.85 : 0.3}
                      vectorEffect="non-scaling-stroke"
                    />
                  ))}
              </svg>
              <div role="group" aria-label="Landing pages" className="relative">
                {map.right.map((n) => node("page", n))}
              </div>
            </div>
          </div>
          {tip.card}
        </div>
      )}
    </Panel>
  );
}

interface FlowNode {
  key: string;
  sessions: number;
  y: number;
  /** Everything past the limit, added together. It can't be picked. */
  rest?: boolean;
}

/** Lays out the flow. Whatever doesn't fit is added together, so each side still shows every session. */
function flow(pages: readonly GaPageRow[], sources: readonly GaSourceRow[]) {
  const rank = new Map([...sources].sort((a, b) => b.sessions - a.sessions).map((row, i) => [row.source, i]));
  const links = pages.flatMap((page) => page.sources.map((s) => ({ source: s.source, page: page.page, n: s.sessions }))).filter((link) => link.n > 0);
  const add = (list: typeof links, read: (link: (typeof links)[number]) => string) => {
    const out = new Map<string, number>();
    for (const link of list) out.set(read(link), (out.get(read(link)) ?? 0) + link.n);
    return [...out].sort((a, b) => b[1] - a[1] || (rank.get(a[0]) ?? 999) - (rank.get(b[0]) ?? 999)).map(([key]) => key);
  };
  const keep = (keys: string[], limit: number) => new Set(keys.length > limit ? keys.slice(0, limit - 1) : keys);
  const allSources = add(links, (link) => link.source);
  const allPages = add(links, (link) => link.page);
  const namedSources = keep(allSources, FLOW_SOURCES);
  const namedPages = keep(allPages, FLOW_PAGES);
  const otherSources = `${allSources.length - namedSources.size} other sources`;
  const otherPages = `${allPages.length - namedPages.size} other pages`;

  const joined = new Map<string, { source: string; page: string; n: number }>();
  for (const link of links) {
    const source = namedSources.has(link.source) ? link.source : otherSources;
    const page = namedPages.has(link.page) ? link.page : otherPages;
    const key = `${source}\n${page}`;
    const found = joined.get(key);
    if (found) found.n += link.n;
    else joined.set(key, { source, page, n: link.n });
  }
  const all = [...joined.values()];
  const sum = (kind: "source" | "page", key: string) => all.reduce((s, link) => (link[kind] === key ? s + link.n : s), 0);

  const leftKeys = [...namedSources, ...(allSources.length > namedSources.size ? [otherSources] : [])];
  const height = Math.max(120, Math.max(leftKeys.length, namedPages.size + 1) * (BOX + BETWEEN) - BETWEEN);
  const spot = (n: number, k: number) => (n > 1 ? (k * (height - BOX)) / (n - 1) : (height - BOX) / 2);
  // Each page sits near the sites that send it the most.
  const middle = (page: string) => all.reduce((s, link) => (link.page === page ? s + link.n * leftKeys.indexOf(link.source) : s), 0) / Math.max(1, sum("page", page));
  const rightKeys = [...[...namedPages].sort((a, b) => middle(a) - middle(b)), ...(allPages.length > namedPages.size ? [otherPages] : [])];

  const left: FlowNode[] = leftKeys.map((key, k) => ({ key, sessions: sum("source", key), y: spot(leftKeys.length, k), rest: key === otherSources }));
  const right: FlowNode[] = rightKeys.map((key, k) => ({ key, sessions: sum("page", key), y: spot(rightKeys.length, k), rest: key === otherPages }));

  // The lines into a box are never taller than it.
  const per = (BOX - 2) / Math.max(1, ...left.map((n) => n.sessions), ...right.map((n) => n.sessions));
  const from = new Map(left.map((n) => [n.key, n.y + (BOX - n.sessions * per) / 2]));
  const to = new Map(right.map((n) => [n.key, n.y + (BOX - n.sessions * per) / 2]));
  const wires: { source: string; page: string; a: number; b: number; size: number }[] = [];
  for (const source of leftKeys) {
    for (const page of rightKeys) {
      const n = joined.get(`${source}\n${page}`)?.n;
      if (!n) continue;
      const thick = n * per;
      const a = from.get(source) ?? 0;
      const b = to.get(page) ?? 0;
      from.set(source, a + thick);
      to.set(page, b + thick);
      wires.push({ source, page, a: a + thick / 2, b: b + thick / 2, size: Math.max(1.2, thick) });
    }
  }
  return { height, left, right, wires, total: all.reduce((s, link) => s + link.n, 0) };
}

/* ------------------------------------------------- AI view: detected by */

/** Who says each source is AI: GA4's label, RanknestAI's list, or both (where the two areas meet). */
export function DetectedBy({ sources, picked, onPick }: Omit<ChartProps, "pages">) {
  const tip = useTip();
  const all = total(sources);
  const top = Math.max(1, ...sources.map((row) => row.sessions));
  const unconfirmed = sources.filter((row) => !row.detection || row.detection === "unknown");
  const zones = [
    { key: "google", ...DETECTION_LABEL.google, rows: sources.filter((row) => row.detection === "google") },
    { key: "both", ...DETECTION_LABEL.both, rows: sources.filter((row) => row.detection === "both") },
    { key: "ranknest", ...DETECTION_LABEL.ranknest, rows: sources.filter((row) => row.detection === "ranknest") },
  ];
  const bubble = (row: GaSourceRow) => {
    const on = picked?.kind === "source" && picked.key === row.source;
    const size = Math.round(Math.max(18, 104 * Math.sqrt(row.sessions / top)));
    return (
      <button
        key={row.source}
        type="button"
        aria-pressed={on}
        aria-label={`${sourceName(row)}, ${formatNumber(row.sessions)} sessions, detected by ${row.detection ? DETECTION_LABEL[row.detection].text : "not recorded"}`}
        onClick={() => onPick({ kind: "source", key: row.source })}
        {...tip.on({ ...sourceTip(row, all), note: row.detection ? `Detected by: ${DETECTION_LABEL[row.detection].text}` : "Detected by: not recorded" })}
        className={`${MARK} flex max-w-full flex-col items-center gap-1 rounded-lg p-1.5 text-xs text-ink ${on ? "bg-tint" : "hover:bg-raise/60"}`}
      >
        <span aria-hidden className="rounded-full" style={{ width: size, height: size, backgroundColor: on ? "var(--acc)" : "var(--s1)" }} />
        <span className="flex max-w-full items-center gap-1.5 font-medium">
          <SourceIcon source={row.source} size={16} showTitle={false} />
          <span className="min-w-0 [overflow-wrap:anywhere]">{sourceName(row)}</span>
        </span>
        <span className="tabular-nums text-[11px] text-ink2">{formatNumber(row.sessions)}</span>
      </button>
    );
  };

  return (
    <Panel title="Who says this is AI traffic?" subtitle="Google's label and RanknestAI's own list don't always agree. Bubble size shows sessions.">
      <div ref={tip.box} className="relative">
        <div className="overflow-x-auto px-4 pb-3.5 pt-2.5 text-xs text-ink">
          <div className="min-w-[620px]">
            <div className="flex justify-between gap-4 px-1.5 pb-2 font-medium">
              <span>GA4&apos;s ai-assistant label</span>
              <span>RanknestAI&apos;s referrer list</span>
            </div>
            <div className="relative grid min-h-[300px] grid-cols-[190px_minmax(0,1fr)_190px]">
              <span aria-hidden className="absolute inset-y-0 left-0 right-[190px] rounded-xl border-[1.5px]" style={{ borderColor: "var(--s1)", backgroundColor: "color-mix(in srgb, var(--s1) 10%, transparent)" }} />
              <span aria-hidden className="absolute inset-y-0 left-[190px] right-0 rounded-xl border-[1.5px]" style={{ borderColor: "var(--s3)", backgroundColor: "color-mix(in srgb, var(--s3) 10%, transparent)" }} />
              {zones.map((zone) => (
                <section key={zone.key} aria-label={zone.text} className="relative flex flex-col gap-3 px-4 py-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="rn-tag bg-panel">{zone.text}</h3>
                    <span className="text-[11px] text-ink2">{formatNumber(total(zone.rows))} sessions</span>
                  </div>
                  <div className="flex flex-1 flex-wrap content-center items-center justify-center gap-x-4 gap-y-2">
                    {zone.rows.length ? zone.rows.map(bubble) : <span className="text-ink2">No sources</span>}
                  </div>
                  <p className="text-[11px] leading-4 text-ink2">{zone.hint}</p>
                </section>
              ))}
            </div>
            {unconfirmed.length > 0 && (
              <section aria-label={DETECTION_LABEL.unknown.text} className="mt-3 rounded-lg border border-dashed border-line2 px-4 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="rn-tag">{DETECTION_LABEL.unknown.text}</h3>
                  <span className="text-[11px] text-ink2">{formatNumber(total(unconfirmed))} sessions</span>
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2">{unconfirmed.map(bubble)}</div>
                <p className="text-[11px] leading-4 text-ink2">
                  {unconfirmed.some((row) => row.detection) ? DETECTION_LABEL.unknown.hint : "This saved report is older than the Detected by column. Refresh to fill it in."}
                </p>
              </section>
            )}
          </div>
        </div>
        {tip.card}
      </div>
    </Panel>
  );
}

/* --------------------------------------------- social view: engagement */

const PLOT = 320;
/** Names past this many would cover each other. The other dots still show theirs on hover and focus. */
const NAMED = 10;

export function EngagementPlot({ sources, picked, onPick }: Omit<ChartProps, "pages">) {
  const tip = useTip();
  const all = total(sources);
  const rows = [...sources].filter((row) => row.sessions > 0).sort((a, b) => b.sessions - a.sessions);
  // Room on the right for the busiest platform's name.
  const step = niceStep(1.3 * Math.max(1, rows[0]?.sessions ?? 1), 4);
  const rates = rows.map((row) => num(row.engagementRate));
  const low = Math.max(0, Math.floor(10 * Math.min(...rates, 1) - 0.3) / 10);
  const high = Math.min(1, Math.max(low + 0.1, Math.ceil(10 * Math.max(...rates, 0) + 0.3) / 10));
  const x = (n: number) => `${(100 * n) / (4 * step)}%`;
  const y = (r: number) => `${100 * (1 - (r - low) / (high - low))}%`;
  const ticks = Array.from({ length: Math.round((high - low) * 10) + 1 }, (_, i) => low + i / 10);
  const average = all ? rows.reduce((s, row) => s + num(row.engagementRate) * row.sessions, 0) / all : 0;
  const mean = rows.length ? all / rows.length : 0;
  const events = Math.max(1, ...rows.map((row) => num(row.keyEvents)));

  return (
    <Panel
      title="Which platforms send people who stay"
      subtitle={`The dashed lines are your averages: ${formatNumber(mean)} sessions for a platform, and ${(100 * average).toFixed(1)}% engagement.`}
      actions={<span className="text-[11px] text-ink2">Bubble size shows key events</span>}
    >
      <div ref={tip.box} className="relative">
        <div className="overflow-x-auto py-3.5 pl-4 pr-5 text-[11px] text-ink3">
          <div className="grid min-w-[560px] grid-cols-[36px_minmax(0,1fr)] gap-x-2 gap-y-1.5">
            <div aria-hidden className="relative" style={{ height: PLOT }}>
              {ticks.map((t) => (
                <span key={t} className="absolute right-0 -translate-y-1/2" style={{ top: y(t) }}>
                  {Math.round(100 * t)}%
                </span>
              ))}
            </div>
            <div role="group" aria-label="Sessions against engagement, for each platform" className="relative border-b border-l border-line2" style={{ height: PLOT }}>
              <div aria-hidden>
                {ticks.map((t) => (
                  <span key={t} className="absolute inset-x-0 h-px bg-line" style={{ top: y(t) }} />
                ))}
                <span className="absolute inset-y-0 border-l border-dashed" style={{ left: x(mean), borderColor: "var(--ref)" }} />
                <span className="absolute inset-x-0 border-t border-dashed" style={{ top: y(average), borderColor: "var(--ref)" }} />
                <span className="absolute left-2.5 top-2 text-ink2">Fewer visits, but people stay</span>
                <span className="absolute right-2 top-2 font-medium text-acc-ink">Many visits, and people stay</span>
                <span className="absolute bottom-2 left-2.5 text-ink2">Fewer visits, and people leave</span>
                <span className="absolute bottom-2 right-2 text-ink2">Many visits, but people leave</span>
              </div>
              {rows.map((row, i) => {
                const on = picked?.kind === "source" && picked.key === row.source;
                const size = Math.round(10 + 26 * Math.sqrt(num(row.keyEvents) / events));
                return (
                  <button
                    key={row.source}
                    type="button"
                    aria-pressed={on}
                    aria-label={`${sourceName(row)}, ${formatNumber(row.sessions)} sessions, ${rate(row)} engagement, ${formatNumber(num(row.keyEvents))} key events`}
                    onClick={() => onPick({ kind: "source", key: row.source })}
                    {...tip.on(sourceTip(row, all))}
                    className={`${MARK} absolute flex -translate-y-1/2 items-center gap-1.5 whitespace-nowrap rounded-full text-xs text-ink`}
                    style={{ left: x(row.sessions), top: y(num(row.engagementRate)), marginLeft: -size / 2 }}
                  >
                    <span aria-hidden className="shrink-0 rounded-full border-2" style={{ width: size, height: size, backgroundColor: on ? "var(--acc)" : "var(--s1)", borderColor: on ? "var(--ink)" : "var(--panel)" }} />
                    {(i < NAMED || on) && (
                      <span className="flex items-center gap-1.5">
                        <SourceIcon source={row.source} size={16} showTitle={false} />
                        <span className="font-medium">{sourceName(row)}</span>
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <span />
            <div aria-hidden className="relative h-4">
              {[0, 1, 2, 3, 4].map((n) => (
                <span key={n} className={`absolute ${n === 0 ? "" : n === 4 ? "-translate-x-full" : "-translate-x-1/2"}`} style={{ left: x(n * step) }}>
                  {formatNumber(n * step)}
                </span>
              ))}
            </div>
            <span />
            <span>
              Sessions across, engagement up the side{low > 0 ? ` (starts at ${Math.round(100 * low)}%)` : ""}
            </span>
          </div>
        </div>
        {tip.card}
      </div>
    </Panel>
  );
}

/* ------------------------------------------- referrals view: treemap */

const RAMP = ["var(--h0)", "var(--h1)", "var(--h2)", "var(--h3)", "var(--h4)"];
const strength = (engagement: number): number => (engagement < 0.45 ? 0 : engagement < 0.55 ? 1 : engagement < 0.62 ? 2 : engagement < 0.7 ? 3 : 4);

/** Whether a share tile has room for its name and sessions. */
const isRoomy = (t: { w: number; h: number }): boolean => t.w > 84 && t.h > 48;

export function ShareTreemap({ sources, picked, onPick }: Omit<ChartProps, "pages">) {
  const tip = useTip();
  const [ref, width] = useWidth();
  const height = 400;
  const all = total(sources);
  // The long tail shares one tile: drawn one by one, its sites would be specks.
  const { tiles, rest, tail } = useMemo(() => {
    const { shown, rest } = splitSmall(sources, (row) => row.sessions, 30);
    const restTotal = total(rest);
    const items: (GaSourceRow | null)[] = [...shown];
    if (restTotal) items.splice(shown.filter((row) => row.sessions >= restTotal).length, 0, null);
    const all = treemap(items, (row) => (row ? row.sessions : restTotal), width, height);
    return {
      tiles: all.flatMap((t) => (t.item ? [{ ...t, item: t.item }] : [])),
      rest,
      tail: all.find((t) => !t.item),
    };
  }, [sources, width]);
  const isOn = (row: GaSourceRow) => picked?.kind === "source" && picked.key === row.source;
  const first = tiles.find((t) => isOn(t.item))?.item.source ?? tiles[0]?.item.source;
  // Tiles too small for a name are named under the chart, so every source can be read and picked.
  const small = tiles.filter((t) => !isRoomy(t)).map((t) => t.item);

  return (
    <Panel
      title="Source share: big sites send more, strongly coloured ones send people who stay"
      subtitle="Size shows sessions. Colour shows engagement."
      actions={
        <span className="flex items-center gap-1.5 text-[11px] text-ink2">
          Under 45%
          {RAMP.map((color) => (
            <span key={color} aria-hidden className="h-3 w-[18px] rounded-sm" style={{ backgroundColor: color }} />
          ))}
          70% and up
        </span>
      }
    >
      <div ref={tip.box} className="relative mx-4 my-3">
        <div ref={ref} role="group" aria-label="Sources by sessions, biggest first. Use the arrow keys to move between them." onKeyDown={moveBetweenMarks} className="relative" style={{ height }}>
          {tail && (
            <span
              className="absolute flex flex-col justify-center overflow-hidden rounded-[7px] border-2 border-panel bg-raise px-2 text-[11px] leading-[14px] text-ink2"
              style={{ left: tail.x, top: tail.y, width: tail.w, height: tail.h, outline: "1px dashed var(--ink3)", outlineOffset: -4 }}
              title={`${formatNumber(rest.length)} smaller sources, ${formatNumber(total(rest))} sessions in all. They're in the table.`}
            >
              <span className="truncate">{formatNumber(rest.length)} smaller</span>
              <span className="truncate tabular-nums">{formatNumber(total(rest))}</span>
            </span>
          )}
          {tiles.map((t) => {
            const row = t.item;
            const on = isOn(row);
            const level = strength(num(row.engagementRate));
            const roomy = isRoomy(t);
            return (
              <button
                key={row.source}
                type="button"
                data-mark
                tabIndex={row.source === first ? 0 : -1}
                aria-pressed={on}
                aria-label={`${sourceName(row)}, ${formatNumber(row.sessions)} sessions, ${rate(row)} engagement, ${formatNumber(num(row.keyEvents))} key events`}
                onClick={() => onPick({ kind: "source", key: row.source })}
                {...tip.on(sourceTip(row, all))}
                className={`${MARK} absolute flex flex-col gap-0.5 overflow-hidden rounded-[7px] border-2 border-panel text-left text-xs ${roomy ? "items-start px-2 py-1.5" : "items-center justify-center"}`}
                style={{
                  left: t.x,
                  top: t.y,
                  width: t.w,
                  height: t.h,
                  backgroundColor: RAMP[level],
                  color: level > 2 ? "var(--on-acc)" : "var(--ink)",
                  boxShadow: on ? "inset 0 0 0 2px var(--ink)" : undefined,
                }}
              >
                {t.w > 22 && t.h > 22 && (
                  <span className="flex max-w-full items-center gap-1.5 font-medium">
                    <SourceIcon source={row.source} size={16} showTitle={false} />
                    {roomy && <span className="truncate">{sourceName(row)}</span>}
                  </span>
                )}
                {roomy && <span className="tabular-nums">{formatNumber(row.sessions)}</span>}
                {roomy && t.h > 78 && <span className="max-w-full text-[11px]">{t.w > 150 ? `${pct(row.sessions, all)} of sessions, ${rate(row)} engagement` : `${rate(row)} engaged`}</span>}
              </button>
            );
          })}
        </div>
        {tip.card}
      </div>
      {small.length > 0 && (
        <div role="group" aria-label="Smaller sources" className="flex max-h-24 flex-wrap items-center gap-1.5 overflow-y-auto px-4 pb-3 pt-1 text-[11px] text-ink2">
          <span>Smaller tiles</span>
          {small.map((row) => (
            <button key={row.source} type="button" aria-pressed={isOn(row)} onClick={() => onPick({ kind: "source", key: row.source })} className="rn-chip">
              <SourceIcon source={row.source} size={14} showTitle={false} />
              {sourceName(row)}
              <span className="tabular-nums">{formatNumber(row.sessions)}</span>
            </button>
          ))}
        </div>
      )}
    </Panel>
  );
}
