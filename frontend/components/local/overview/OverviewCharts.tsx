"use client";

/**
 * The Overview's Trends tab: four cards of one height in an even 2 × 2, each a chart with the timeline's
 * cursor on it and its table one click away under the same heading
 * (it sits in the same box, scrolling with its header in place). Top 3 share by keyword,
 * reviews and rating by month, AI answers naming you by engine, and where you win on the map. One scale per
 * chart; values on hover; every chart named for screen readers.
 */

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { BarChart3, LineChart, Star, Table2, type LucideIcon } from "lucide-react";
import { Segmented } from "@/components/v2/Segmented";
import type { QuestionHistory } from "@/lib/local/ai/history";
import type { Tracking } from "@/lib/local/grid/tracking";
import type { GridRunData } from "@/lib/local/grid/types";
import { byMonth, monthOf } from "@/lib/local/reviews/stats";
import type { ReviewSet } from "@/lib/local/reviews/types";
import { fmtPct, fmtRank } from "../grid/GridMetrics";
import { CrownIcon, RANK_FILL, RANK_INK } from "../grid/rankScale";
import { businessHref } from "../href";
import { Card, LINK } from "../ui";
import { useMedia } from "../map/useMedia";
import { MonthChart } from "../timeline/MonthChart";
import { TimeLines, type TimeSeries } from "../timeline/TimeLines";
import { asOf, stepTime } from "../timeline/timeline";
import { WIN_BANDS, engineLabel, engineShares, scanAsOf, winBands, type WinBands } from "./presence";

const shortWhen = (at: string) => stepTime(at);
const pct = (v: number) => `${Math.round(v * 100)}%`;

/** How tall every card's chart or table is, so the four cards line up. */
const BODY = "h-[264px] [@media(max-height:820px)]:h-[200px]";
const SHORT = "(max-height: 820px)";
/** The chart's own height: the body less the legend and axis labels. */
const useChartH = () => (useMedia(SHORT) ? 150 : 208);

type Mode = { value: string; label: string; icon: LucideIcon };
const CHART_TABLE: Mode[] = [
  { value: "chart", label: "Chart", icon: LineChart },
  { value: "table", label: "Table", icon: Table2 },
];

/** A card with a title, a hint, the Chart / Table switch and a body of fixed height. */
function TrendCard({ id, title, hint, modes = CHART_TABLE, mode, onMode, children }: { id: string; title: string; hint: string; modes?: Mode[]; mode: string; onMode: (m: string) => void; children: ReactNode }) {
  return (
    <Card as="section" padded={false} aria-labelledby={id} className="flex flex-col">
      <div className="flex min-w-0 items-center justify-between gap-2 border-b border-line px-4 py-1.5">
        <h2 id={id} className="min-w-0 truncate text-xs font-semibold text-ink" title={hint}>
          {title}
          <span className="sr-only">. {hint}</span>
        </h2>
        <Segmented label={`${title}: show`} size="sm" options={modes} value={mode} onChange={onMode} />
      </div>
      <div className={`min-h-0 px-4 py-2.5 ${BODY}`}>{children}</div>
    </Card>
  );
}

/** A table in its own box: it scrolls, and its header stays in place. */
const TableBox = ({ children }: { children: ReactNode }) => <div className="-mx-4 -my-2.5 h-[calc(100%+20px)] overflow-auto">{children}</div>;
const Head = ({ children }: { children: ReactNode }) => <thead className="sticky top-0 z-[1]">{children}</thead>;

const Note = ({ children }: { children: ReactNode }) => <p className="flex h-full items-center justify-center px-2 text-center text-ink2">{children}</p>;

/* ───────────────────────────── top 3 share by keyword ───────────────────────────── */

export function KeywordTrend({ tracking, cursor, domain, id, loading }: { tracking: Tracking | null; cursor: string | null; domain: [string, string] | null; id: string; loading: boolean }) {
  const [mode, setMode] = useState("chart");
  const CHART_H = useChartH();
  const keywords = (tracking?.keywords ?? []).filter((k) => k.scans.length);
  const series: TimeSeries[] = keywords.map((k) => ({
    key: k.keyword,
    label: k.keyword,
    points: k.scans.map((s) => ({ at: s.at, value: s.m.solv, note: `#1 at ${s.m.top1} of ${s.m.points}` })),
  }));
  const rows = keywords.flatMap((k) => k.scans.map((s) => ({ keyword: k.keyword, s }))).sort((a, b) => Date.parse(b.s.at) - Date.parse(a.s.at));
  const shown = new Set(cursor ? keywords.map((k) => scanAsOf(k, cursor)?.runId).filter(Boolean) : []);
  return (
    <TrendCard id="kw-trend-head" title="Top 3 share by keyword" hint="Share of map points where you're in the top 3, each scan" mode={mode} onMode={setMode}>
      {!series.length ? (
        <Note>
          {loading && !tracking ? (
            "Loading…"
          ) : (
            <span>
              No map scans yet. <Link href={businessHref(id, "grid")} className={LINK}>Scan the map</Link> for a keyword to start its line.
            </span>
          )}
        </Note>
      ) : mode === "chart" ? (
        <TimeLines series={series} max={1} format={pct} label="Top 3 share by keyword over time" cursor={cursor} domain={domain} height={CHART_H} />
      ) : (
        <TableBox>
          <table className="rn-tbl w-full">
            <Head>
              <tr>
                <th scope="col">Scan</th>
                <th scope="col">Keyword</th>
                <th scope="col" className="text-right">Top 3 share</th>
                <th scope="col" className="text-right">#1 points</th>
                <th scope="col" className="text-right">Average rank</th>
              </tr>
            </Head>
            <tbody>
              {rows.map(({ keyword, s }) => {
                const on = shown.has(s.runId);
                return (
                  <tr key={s.runId} className={on ? "bg-tint" : ""} aria-current={on ? "true" : undefined}>
                    <td className="whitespace-nowrap tabular-nums">
                      {shortWhen(s.at)}
                      {on && <span className="sr-only"> (shown at this moment)</span>}
                    </td>
                    <td>{keyword}</td>
                    <td className="text-right tabular-nums">{fmtPct(s.m.solv)}</td>
                    <td className="text-right whitespace-nowrap tabular-nums">
                      {s.m.top1} of {s.m.points}
                    </td>
                    <td className="text-right tabular-nums">{fmtRank(s.m.arp)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableBox>
      )}
    </TrendCard>
  );
}

/* ───────────────────────────── reviews by month ───────────────────────────── */

const REVIEW_MODES: Mode[] = [
  { value: "count", label: "Reviews", icon: BarChart3 },
  { value: "rating", label: "Rating", icon: Star },
  { value: "table", label: "Table", icon: Table2 },
];

export function ReviewMonths({ set, cursor, now, id }: { set: ReviewSet | null | undefined; cursor: string | null; now: number; id: string }) {
  const [mode, setMode] = useState("count");
  const CHART_H = useChartH();
  const rows = set ? byMonth(set.reviews, now, 12, set.coverage) : [];
  const month = cursor ? monthOf(Date.parse(cursor)) : null;
  const any = rows.some((r) => r.count > 0);
  return (
    <TrendCard id="rev-months-head" title="Reviews by month" hint={`New reviews a month and their average rating, from the reviews pulled${set?.reviewsCount ? ` (${set.reviews.length} of ${set.reviewsCount})` : ""}`} modes={REVIEW_MODES} mode={mode} onMode={setMode}>
      {set === undefined ? (
        <Note>Loading…</Note>
      ) : !set || !any ? (
        <Note>
          <span>
            No reviews pulled yet. <Link href={businessHref(id, "reviews")} className={LINK}>Pull your reviews</Link> to see them month by month.
          </span>
        </Note>
      ) : mode === "count" ? (
        <MonthChart rows={rows.map((r) => ({ month: r.month, value: r.count, partial: !r.covered }))} kind="bars" format={(v) => (Number.isInteger(v) ? String(v) : v.toFixed(1))} label="New reviews a month" cursor={month} unit="reviews" height={CHART_H + 30} />
      ) : mode === "rating" ? (
        <MonthChart rows={rows.map((r) => ({ month: r.month, value: r.average, partial: !r.covered }))} kind="line" min={1} max={5} format={(v) => v.toFixed(1)} label="Average rating of each month's reviews, 1 to 5 stars" cursor={month} unit="stars" height={CHART_H + 30} />
      ) : (
        <TableBox>
          <table className="rn-tbl w-full">
            <Head>
              <tr>
                <th scope="col">Month</th>
                <th scope="col" className="text-right">New reviews</th>
                <th scope="col" className="text-right">Average rating</th>
              </tr>
            </Head>
            <tbody>
              {[...rows].reverse().map((r) => (
                <tr key={r.month} className={r.month === month ? "bg-tint" : ""} aria-current={r.month === month ? "true" : undefined}>
                  <td className="whitespace-nowrap">
                    {new Date(`${r.month}-15T00:00:00Z`).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" })}
                    {!r.covered && <span className="text-ink2"> (in part)</span>}
                  </td>
                  <td className="text-right tabular-nums">{r.count}</td>
                  <td className="text-right tabular-nums">{r.average === null ? "—" : r.average.toFixed(1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableBox>
      )}
    </TrendCard>
  );
}

/* ───────────────────────────── AI by engine ───────────────────────────── */

export function AiEngines({ history, cursor, domain, id, loading }: { history: QuestionHistory | null; cursor: string | null; domain: [string, string] | null; id: string; loading: boolean }) {
  const [mode, setMode] = useState("chart");
  const CHART_H = useChartH();
  const shares = engineShares(history);
  const engines = [...new Set(shares.map((s) => s.engine))];
  const checks = history?.checks ?? [];
  const series: TimeSeries[] = engines.map((e) => ({
    key: e,
    label: engineLabel(e),
    points: shares.filter((s) => s.engine === e).map((s) => ({ at: s.at, value: s.share, note: `${s.named} of ${s.answered}` })),
  }));
  const current = cursor ? asOf(checks, cursor)?.id : null;
  return (
    <TrendCard id="ai-eng-head" title="AI answers naming you, by engine" hint="Share of each engine's answers that name you, each check" mode={mode} onMode={setMode}>
      {!checks.length ? (
        <Note>
          {loading && !history ? (
            "Loading…"
          ) : (
            <span>
              No AI check yet. <Link href={businessHref(id, "ai")} className={LINK}>Ask the AI engines</Link> what a customer would.
            </span>
          )}
        </Note>
      ) : mode === "chart" ? (
        <TimeLines series={series} max={1} format={pct} label="Share of AI answers naming you, by engine" cursor={cursor} domain={domain} height={CHART_H} />
      ) : (
        <TableBox>
          <table className="rn-tbl w-full min-w-[480px]">
            <Head>
              <tr>
                <th scope="col">Check</th>
                {engines.map((e) => (
                  <th key={e} scope="col" className="text-right">
                    {engineLabel(e)}
                  </th>
                ))}
              </tr>
            </Head>
            <tbody>
              {[...checks].reverse().map((c) => (
                <tr key={c.id} className={c.id === current ? "bg-tint" : ""} aria-current={c.id === current ? "true" : undefined}>
                  <td className="whitespace-nowrap tabular-nums">{shortWhen(c.at)}</td>
                  {engines.map((e) => {
                    const s = shares.find((x) => x.checkId === c.id && x.engine === e);
                    return (
                      <td key={e} className="text-right whitespace-nowrap tabular-nums">
                        {!s ? <span className="text-ink3">Not asked</span> : s.share === null ? <span className="text-ink2">No answers</span> : `${pct(s.share)} (${s.named} of ${s.answered})`}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </TableBox>
      )}
    </TrendCard>
  );
}

/* ───────────────────────────── where you win ───────────────────────────── */

const BAND_LEVEL = { first: 1, top3: 2, mid: 3, low: 5, none: 0 } as const;

function bandWords(b: WinBands): string {
  return WIN_BANDS.map((w) => `${w.word}: ${b[w.key]}`).join(", ");
}

const WIN_MODES: Mode[] = [
  { value: "chart", label: "Chart", icon: BarChart3 },
  { value: "table", label: "Table", icon: Table2 },
];

export function WhereYouWin({ tracking, scans, cid, cursor, id, loading }: { tracking: Tracking | null; scans: Record<string, GridRunData>; cid: string; cursor: string | null; id: string; loading: boolean }) {
  const [mode, setMode] = useState("chart");
  const [hover, setHover] = useState<{ keyword: string; band: (typeof WIN_BANDS)[number]["key"] } | null>(null);
  const rows = (tracking?.keywords ?? [])
    .filter((k) => k.scans.length)
    .map((k) => {
      const scan = cursor ? scanAsOf(k, cursor) : k.scans[0];
      const data = scan ? scans[scan.runId] : undefined;
      return { keyword: k.keyword, scan, bands: data ? winBands(data.points, cid) : null };
    });
  return (
    <TrendCard id="win-head" title="Where you win on the map" hint="Each keyword's map points by your rank, in its newest scan by the moment shown" modes={WIN_MODES} mode={mode} onMode={setMode}>
      {!rows.length ? (
        <Note>
          {loading && !tracking ? (
            "Loading…"
          ) : (
            <span>
              No map scans yet. <Link href={businessHref(id, "grid")} className={LINK}>Scan the map</Link> to see where you&apos;re first.
            </span>
          )}
        </Note>
      ) : mode === "chart" ? (
        <div className="flex h-full flex-col gap-2">
          <ul className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink2" aria-label="What the colours mean">
            {WIN_BANDS.map((w) => (
              <li key={w.key} className="inline-flex items-center gap-1.5">
                <span aria-hidden className="size-2.5 rounded-sm" style={{ background: RANK_FILL[BAND_LEVEL[w.key]] }} />
                {w.key === "first" && <CrownIcon />}
                {w.word}
              </li>
            ))}
          </ul>
          <ul className="-mr-2 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-2" aria-label="Points by your rank, per keyword">
            {rows.map((r) => (
              <li key={r.keyword} className="flex flex-col gap-0.5">
                <span className="flex items-baseline justify-between gap-2">
                  <span className="truncate font-medium">{r.keyword}</span>
                  <span className="shrink-0 text-[11px] text-ink2 tabular-nums">{r.scan ? `${shortWhen(r.scan.at)} · ${r.scan.m.points} points` : "No scan by then"}</span>
                </span>
                {r.bands ? (
                  <div className="relative">
                    <div role="img" aria-label={`${r.keyword}: ${bandWords(r.bands)}`} className="flex h-5 w-full overflow-hidden rounded-sm bg-raise" onPointerLeave={() => setHover(null)}>
                      {WIN_BANDS.map((w) => {
                        const n = r.bands![w.key];
                        if (!n) return null;
                        const level = BAND_LEVEL[w.key];
                        const share = n / Math.max(1, r.bands!.points);
                        return (
                          <span
                            key={w.key}
                            onPointerEnter={() => setHover({ keyword: r.keyword, band: w.key })}
                            className="flex h-full items-center justify-center text-[11px] font-semibold tabular-nums transition-[width] duration-500 motion-reduce:transition-none"
                            style={{ width: `${share * 100}%`, background: RANK_FILL[level], color: RANK_INK[level], outline: hover?.keyword === r.keyword && hover.band === w.key ? "2px solid var(--ink)" : undefined, outlineOffset: -2 }}
                          >
                            {share >= 0.07 ? n : ""}
                          </span>
                        );
                      })}
                    </div>
                    {hover?.keyword === r.keyword && (
                      <div className="pointer-events-none absolute top-6 left-0 z-20 rounded-lg border border-line2 bg-panel px-2.5 py-1.5 text-xs whitespace-nowrap shadow-lg">
                        <span className="font-semibold">{WIN_BANDS.find((w) => w.key === hover.band)!.word}</span>: {r.bands[hover.band]} of {r.bands.points} points ({pct(r.bands[hover.band] / Math.max(1, r.bands.points))})
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="h-5 rounded-sm bg-raise text-[11px] leading-5 text-ink3">{r.scan ? "Loading…" : ""}</div>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <TableBox>
          <table className="rn-tbl w-full min-w-[520px]">
            <Head>
              <tr>
                <th scope="col">Keyword</th>
                <th scope="col">Scan</th>
                {WIN_BANDS.map((w) => (
                  <th key={w.key} scope="col" className="text-right">
                    {w.word}
                  </th>
                ))}
              </tr>
            </Head>
            <tbody>
              {rows.map((r) => (
                <tr key={r.keyword}>
                  <td>{r.keyword}</td>
                  <td className="whitespace-nowrap tabular-nums">{r.scan ? shortWhen(r.scan.at) : "—"}</td>
                  {WIN_BANDS.map((w) => (
                    <td key={w.key} className="text-right tabular-nums">
                      {r.bands ? r.bands[w.key] : "—"}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </TableBox>
      )}
    </TrendCard>
  );
}
