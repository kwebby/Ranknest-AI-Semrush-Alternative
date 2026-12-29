"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Info, RefreshCw, TriangleAlert } from "lucide-react";
import { useProperty } from "@/components/providers/PropertyProvider";
import { RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import { Segmented } from "@/components/v2/Segmented";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { formatNumber } from "@/lib/gsc/core";
import type { HourlyPoint, HourlyTraffic } from "@/lib/gsc/types";

/**
 * Search Console by the hour — the dashboard view of /api/gsc/hourly.
 *
 * Decisions that are easy to undo by accident:
 *
 *  - TWO charts, one per measure, on one shared time axis. Clicks run in the tens and
 *    impressions in the thousands; a second y-scale on one plot would invent a correlation
 *    the data doesn't have. Hovering either chart highlights the same hour in both.
 *  - COLOURS are the design's first two series (clicks --s1, impressions --s2), the same as the
 *    daily chart's, so they follow the theme.
 *  - "STILL BEING COUNTED" is a state, not a series: the same hue at low opacity, named in a
 *    key and in the tooltip, so it never relies on colour alone. Google publishes hourly data
 *    with a few hours' lag and marks where it stops being final; drawing those hours at full
 *    strength made the most recent hours look like a traffic collapse.
 *  - TIME is shown in the viewer's own zone. Google reports hourly data in Pacific time, and
 *    Search Console's own 24-hour view converts to local time — so do we, and we say so.
 *  - Refetching keeps the previous render at reduced opacity; no skeleton flash.
 *  - Every value is reachable without hovering: the table under the chart lists them all, and the
 *    two always show together.
 */

const CLICKS = "var(--s1)";
const IMPRESSIONS = "var(--s2)";

type Range = 24 | 48 | 168 | 240;
const RANGES: { hours: Range; label: string }[] = [
  { hours: 24, label: "24 hours" },
  { hours: 48, label: "2 days" },
  { hours: 168, label: "7 days" },
  { hours: 240, label: "10 days" },
];

type Payload = HourlyTraffic & { property?: string };

const PLOT_H = 132;
const AXIS_H = 22;
const PAD_L = 44;
const PAD_R = 8;
const PAD_T = 18;

/* ------------------------------------------------------------------ formatting */

const localZone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "your time zone";
  } catch {
    return "your time zone";
  }
};

const fmt = (ms: number, opts: Intl.DateTimeFormatOptions, timeZone?: string): string => {
  try {
    return new Intl.DateTimeFormat(undefined, { ...opts, ...(timeZone ? { timeZone } : {}) }).format(ms);
  } catch {
    return new Date(ms).toISOString();
  }
};

/**
 * A clock time, with minutes whenever the viewer's zone is not a whole-hour offset from
 * Pacific. Google's hours start on the Pacific hour, so in India (UTC+5:30) every "hour"
 * runs 11:30–12:30; printing only the hour labelled each bar thirty minutes early.
 */
const clock = (ms: number, extra: Intl.DateTimeFormatOptions = {}): string =>
  fmt(ms, { hour: "numeric", ...(new Date(ms).getMinutes() ? { minute: "2-digit" } : {}), ...extra });

const hourRange = (ms: number): string => `${clock(ms)} – ${clock(ms + 3_600_000)}`;

/** Clean axis maximum: 1, 2, 2.5 or 5 times a power of ten, at or above the data max. */
const niceMax = (v: number): number => {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
};

const hourStatus = (p: HourlyPoint): string =>
  p.partial ? "Still being counted" : p.filled ? "No searches" : "Final";

// CTR and position print "—" for an hour with no impressions, so those hours sort as empty.
// Position sorts #1-first (lower is better).
const HOUR_SORT: SortColumns<HourlyPoint> = {
  hour: (p) => p.epochMs,
  clicks: (p) => p.clicks,
  impressions: (p) => p.impressions,
  ctr: (p) => (p.impressions ? p.ctr : null),
  position: { value: (p) => (p.position !== null && p.impressions ? p.position : null), first: "asc" },
  status: hourStatus,
};

const compact = (v: number): string =>
  v >= 10_000 ? `${Math.round(v / 1000)}K` : v >= 1000 ? `${(v / 1000).toFixed(1).replace(/\.0$/, "")}K` : String(Math.round(v));

/* ------------------------------------------------------------------ data */

function useHourly(hours: Range) {
  const { selected } = useProperty();
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!selected?.siteUrl) return;
    const ctl = new AbortController();
    setLoading(true);
    setFailed(null);
    fetch(`/api/gsc/hourly?property=${encodeURIComponent(selected.siteUrl)}&hours=${hours}`, {
      cache: "no-store",
      signal: ctl.signal,
    })
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as (Payload & { error?: string }) | null;
        if (!json || json.error || !Array.isArray(json.points)) {
          throw new Error(json?.error === "no_property" ? "No Search Console property is selected." : "Couldn't load hourly data.");
        }
        setData(json);
      })
      .catch((e: Error) => {
        if (e.name === "AbortError") return;
        setFailed(e.message || "Couldn't load hourly data.");
      })
      .finally(() => {
        if (!ctl.signal.aborted) setLoading(false);
      });
    return () => ctl.abort();
  }, [selected?.siteUrl, hours, nonce]);

  // A different property's hours must never be drawn under this property's name.
  const current = data && (!data.property || data.property === selected?.siteUrl) ? data : null;
  return { data: current, loading, failed, reload: () => setNonce((n) => n + 1) };
}

/* ------------------------------------------------------------------ chart */

interface BarChartProps {
  points: HourlyPoint[];
  value: (p: HourlyPoint) => number;
  color: string;
  label: string;
  width: number;
  active: number | null;
  onActive: (i: number | null) => void;
  completeThrough: number | null;
  hours: Range;
  showAxis: boolean;
}

function HourBars({ points, value, color, label, width, active, onActive, completeThrough, hours, showAxis }: BarChartProps) {
  const plotW = Math.max(40, width - PAD_L - PAD_R);
  const n = points.length;
  const band = n ? plotW / n : plotW;
  // <= 24px, never the whole slot, and a 2px surface gap between neighbours when there is room.
  const barW = Math.max(1, Math.min(24, band - (band > 6 ? 2 : band > 2 ? 1 : 0)));
  const max = niceMax(Math.max(0, ...points.map(value)));
  const y = (v: number) => PAD_T + PLOT_H - (v / max) * PLOT_H;
  const ticks = [0, max / 2, max];

  // Hour ticks that never collide: step chosen from the space one label needs (~44px).
  const withMinutes = points.length > 0 && new Date(points[0].epochMs).getMinutes() !== 0;
  const every = Math.max(1, Math.ceil((withMinutes ? 62 : 46) / Math.max(band, 0.001)));
  const niceSteps = [1, 2, 3, 4, 6, 12, 24, 48, 72, 96];
  const step = niceSteps.find((s) => s >= every) ?? every;
  const byDay = hours > 48;

  // Where the numbers stop being final: the gap between the last final and first partial hour.
  const splitIndex =
    completeThrough === null ? -1 : points.findIndex((p) => p.epochMs > completeThrough);

  const pathFor = (x: number, top: number, w: number, base: number): string => {
    const h = base - top;
    if (h <= 0) return "";
    const r = Math.min(4, w / 2, h);
    if (r < 1) return `M${x},${base}V${top}H${x + w}V${base}Z`;
    return `M${x},${base}V${top + r}Q${x},${top} ${x + r},${top}H${x + w - r}Q${x + w},${top} ${x + w},${top + r}V${base}Z`;
  };

  return (
    <svg
      width={width}
      height={PAD_T + PLOT_H + (showAxis ? AXIS_H : 6)}
      role="img"
      aria-label={`${label} per hour`}
      className="block overflow-visible"
      onPointerLeave={() => onActive(null)}
      onPointerMove={(e) => {
        const box = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
        const x = e.clientX - box.left - PAD_L;
        if (x < 0 || x > plotW || !n) return onActive(null);
        onActive(Math.min(n - 1, Math.max(0, Math.floor(x / band))));
      }}
    >
      {/* recessive hairline grid + tick labels in text tokens */}
      {ticks.map((t) => (
        <g key={t}>
          <line
            x1={PAD_L}
            x2={PAD_L + plotW}
            y1={y(t)}
            y2={y(t)}
            strokeWidth={1}
            className="stroke-line"
          />
          <text
            x={PAD_L - 6}
            y={y(t)}
            dy="0.32em"
            textAnchor="end"
            className="fill-ink3 text-[11px] tabular-nums"
          >
            {compact(t)}
          </text>
        </g>
      ))}

      {splitIndex > 0 && (
        <g>
          <line
            x1={PAD_L + splitIndex * band}
            x2={PAD_L + splitIndex * band}
            y1={PAD_T - 10}
            y2={PAD_T + PLOT_H}
            strokeWidth={1}
            className="stroke-ink3"
          />
          {/* Beside the divider on the side with room: near the right edge the label would run
              off the card, so it sits to the left of the line instead. */}
          {(() => {
            const lineX = PAD_L + splitIndex * band;
            const roomRight = PAD_L + plotW - lineX > 96;
            return (
              <text
                x={roomRight ? lineX + 4 : lineX - 4}
                y={PAD_T - 6}
                textAnchor={roomRight ? "start" : "end"}
                className="fill-ink3 text-[11px]"
              >
                still counting →
              </text>
            );
          })()}
        </g>
      )}

      {points.map((p, i) => {
        const v = value(p);
        const x = PAD_L + i * band + (band - barW) / 2;
        const d = pathFor(x, y(v), barW, PAD_T + PLOT_H);
        const dim = active !== null && active !== i;
        return d ? (
          <path
            key={p.epochMs}
            d={d}
            fill={color}
            fillOpacity={(p.partial ? 0.38 : 1) * (dim ? 0.55 : 1)}
          />
        ) : null;
      })}

      {active !== null && points[active] && (
        <rect
          x={PAD_L + active * band}
          y={PAD_T}
          width={Math.max(band, 1)}
          height={PLOT_H}
          className="fill-ink opacity-[0.08]"
          pointerEvents="none"
        />
      )}

      {showAxis &&
        points.map((p, i) => {
          const date = new Date(p.epochMs);
          const localHour = date.getHours();
          const isMidnight = localHour === 0;
          const show = byDay ? isMidnight : i % step === 0;
          if (!show) return null;
          const x = PAD_L + i * band + band / 2;
          return (
            <g key={`t${p.epochMs}`}>
              {isMidnight && i > 0 && (
                <line
                  x1={PAD_L + i * band}
                  x2={PAD_L + i * band}
                  y1={PAD_T}
                  y2={PAD_T + PLOT_H}
                  strokeWidth={1}
                  className="stroke-line"
                />
              )}
              <text
                x={byDay ? PAD_L + i * band + 3 : x}
                y={PAD_T + PLOT_H + 15}
                textAnchor={byDay ? "start" : "middle"}
                className="fill-ink3 text-[11px] tabular-nums"
              >
                {byDay
                  ? fmt(p.epochMs, { weekday: "short", day: "numeric" })
                  : isMidnight
                    ? fmt(p.epochMs, { weekday: "short" })
                    : clock(p.epochMs)}
              </text>
            </g>
          );
        })}
    </svg>
  );
}

/* ------------------------------------------------------------------ view */

export function HourlySearch() {
  const [hours, setHours] = useState<Range>(24);
  const { data, loading, failed, reload } = useHourly(hours);
  const [active, setActive] = useState<number | null>(null);
  const [width, setWidth] = useState(0);
  const tipId = useId();
  const zone = useMemo(localZone, []);

  // A callback ref, not an effect: the chart container only mounts once data arrives, so an
  // effect that ran at mount would find nothing to measure and the chart would never draw.
  const observer = useRef<ResizeObserver | null>(null);
  const box = useCallback((el: HTMLDivElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!el) return;
    setWidth(Math.floor(el.getBoundingClientRect().width));
    const ro = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    ro.observe(el);
    observer.current = ro;
  }, []);
  useEffect(() => () => observer.current?.disconnect(), []);

  useEffect(() => setActive(null), [hours, data]);

  const points = data?.status === "ok" ? data.points : [];
  // The table reads newest hour first until a header is clicked.
  const newestFirst = useMemo(() => [...points].reverse(), [points]);
  const hourSort = useTableSort(newestFirst, HOUR_SORT);
  const totals = useMemo(() => {
    let clicks = 0;
    let impressions = 0;
    let partialClicks = 0;
    let best: HourlyPoint | null = null;
    for (const p of points) {
      clicks += p.clicks;
      impressions += p.impressions;
      if (p.partial) partialClicks += p.clicks;
      else if (!best || p.clicks > best.clicks) best = p;
    }
    return { clicks, impressions, partialClicks, best };
  }, [points]);

  const onKey = useCallback(
    (e: React.KeyboardEvent) => {
      if (!points.length) return;
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        setActive((i) => {
          const cur = i ?? (e.key === "ArrowRight" ? -1 : points.length);
          return Math.min(points.length - 1, Math.max(0, cur + (e.key === "ArrowRight" ? 1 : -1)));
        });
      } else if (e.key === "Home") setActive(0);
      else if (e.key === "End") setActive(points.length - 1);
      else if (e.key === "Escape") setActive(null);
    },
    [points.length],
  );

  const hovered = active !== null ? points[active] : null;
  const tipLeft = hovered && width ? Math.min(Math.max(PAD_L + (active! + 0.5) * ((width - PAD_L - PAD_R) / points.length), 90), width - 90) : 0;

  return (
    <section aria-label="Search by the hour" className="rounded-lg border border-line bg-panel px-4 py-3.5">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-[1_1_320px]">
          <h2 className="text-xs font-bold text-ink">Search by the hour</h2>
          <p className="mt-0.5 text-[11px] leading-4 text-ink2">
            Times in your time zone ({zone}). Google reports hourly data in Pacific time and publishes it a few hours
            late.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Segmented
            label="Time window"
            size="sm"
            options={RANGES.map((r) => ({ value: String(r.hours), label: r.label }))}
            value={String(hours)}
            onChange={(next) => setHours(Number(next) as Range)}
          />
          <button
            type="button"
            onClick={reload}
            disabled={loading}
            title="Refresh"
            aria-label="Refresh"
            className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm"
          >
            <RefreshCw className={loading ? "animate-spin motion-reduce:animate-none" : ""} />
          </button>
        </div>
      </div>

      {/* States that are not a chart. Each says what happened and what to do. */}
      {failed && !data ? (
        <Notice tone="warn">
          {failed}{" "}
          <button type="button" onClick={reload} className="rounded font-medium text-acc-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc">
            Try again
          </button>
        </Notice>
      ) : data?.status === "not_connected" ? (
        <Notice>
          Connect Google to see hourly data.{" "}
          <Link href="/properties" className="rounded font-medium text-acc-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc">
            Go to Properties
          </Link>
        </Notice>
      ) : data?.status === "unsupported" ? (
        <Notice>Google doesn&rsquo;t offer hourly data for this property.</Notice>
      ) : data?.status === "failed" ? (
        <Notice tone="warn">
          {data.message || "Couldn't load hourly data."}{" "}
          <button type="button" onClick={reload} className="rounded font-medium text-acc-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc">
            Try again
          </button>
        </Notice>
      ) : !data ? (
        <div className="h-[340px] animate-pulse rounded-lg bg-raise motion-reduce:animate-none" />
      ) : !points.length ? (
        <Notice>No searches in this window yet. Google may still be processing the latest hours.</Notice>
      ) : (
        <div className={loading ? "opacity-60 transition-opacity" : "transition-opacity"}>
          <dl className="mb-3 grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-4">
            <Figure label="Clicks" value={formatNumber(totals.clicks)} swatch={CLICKS} />
            <Figure label="Impressions" value={formatNumber(totals.impressions)} swatch={IMPRESSIONS} />
            <Figure
              label="Busiest final hour"
              value={totals.best && totals.best.clicks > 0 ? hourRange(totals.best.epochMs) : "—"}
              hint={totals.best && totals.best.clicks > 0 ? `${formatNumber(totals.best.clicks)} clicks` : undefined}
            />
            <Figure
              label="Final up to"
              value={data.completeThrough ? clock(data.completeThrough + 3_600_000, { weekday: "short" }) : "—"}
              hint={totals.partialClicks ? `${formatNumber(totals.partialClicks)} clicks still being counted` : undefined}
            />
          </dl>

          <div
            ref={box}
            className="relative rounded focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc"
            tabIndex={0}
            onKeyDown={onKey}
            onBlur={() => setActive(null)}
            aria-describedby={hovered ? tipId : undefined}
          >
            {width > 0 && (
              <>
                <ChartTitle color={CLICKS}>Clicks per hour</ChartTitle>
                <HourBars
                  points={points}
                  value={(p) => p.clicks}
                  color={CLICKS}
                  label="Clicks"
                  width={width}
                  active={active}
                  onActive={setActive}
                  completeThrough={data.completeThrough}
                  hours={hours}
                  showAxis={false}
                />
                <ChartTitle color={IMPRESSIONS}>Impressions per hour</ChartTitle>
                <HourBars
                  points={points}
                  value={(p) => p.impressions}
                  color={IMPRESSIONS}
                  label="Impressions"
                  width={width}
                  active={active}
                  onActive={setActive}
                  completeThrough={data.completeThrough}
                  hours={hours}
                  showAxis
                />
              </>
            )}

            {hovered && (
              <div
                id={tipId}
                role="status"
                className="pointer-events-none absolute top-6 z-20 w-48 -translate-x-1/2 rounded-lg border border-line2 bg-panel p-2.5 text-xs text-ink shadow-lg"
                style={{ left: tipLeft }}
              >
                <div className="font-medium text-ink">
                  {fmt(hovered.epochMs, { weekday: "short", day: "numeric", month: "short" })}, {hourRange(hovered.epochMs)}
                </div>
                <div className="mb-1.5 text-[11px] text-ink2">
                  {fmt(hovered.epochMs, { hour: "numeric", minute: "2-digit" }, "America/Los_Angeles")} Pacific
                </div>
                <TipRow color={CLICKS} label="Clicks" value={formatNumber(hovered.clicks)} />
                <TipRow color={IMPRESSIONS} label="Impressions" value={formatNumber(hovered.impressions)} />
                {hovered.impressions > 0 && (
                  <div className="mt-1 flex justify-between text-ink2">
                    <span>CTR {(hovered.ctr * 100).toFixed(1)}%</span>
                    {hovered.position !== null && <span>pos {hovered.position.toFixed(1)}</span>}
                  </div>
                )}
                {hovered.partial && (
                  <div className="mt-1.5 flex items-start gap-1 text-ink2">
                    <Info aria-hidden className="mt-0.5 h-3 w-3 shrink-0 text-mid" /> Still being counted — this may rise.
                  </div>
                )}
                {hovered.filled && !hovered.partial && (
                  <div className="mt-1.5 text-ink2">No searches this hour.</div>
                )}
              </div>
            )}
          </div>

          <div className="mt-3 text-[11px] text-ink2">
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: CLICKS, opacity: 0.38 }} />
              Lighter bars are still being counted by Google
            </span>
          </div>

            <div className="mt-3 max-h-72 overflow-auto rounded-lg border border-line">
              <table className="rn-tbl">
                <thead className="sticky top-0 z-10">
                  <tr>
                    <SortableTh sort={hourSort} col="hour">
                      Hour ({zone})
                    </SortableTh>
                    <SortableTh sort={hourSort} col="clicks" align="right" className="text-right">
                      Clicks
                    </SortableTh>
                    <SortableTh sort={hourSort} col="impressions" align="right" className="text-right">
                      Impressions
                    </SortableTh>
                    <SortableTh sort={hourSort} col="ctr" align="right" className="text-right">
                      CTR
                    </SortableTh>
                    <SortableTh sort={hourSort} col="position" align="right" className="text-right">
                      Position
                    </SortableTh>
                    <SortableTh sort={hourSort} col="status">
                      Status
                    </SortableTh>
                    <RowActionsHeader />
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {hourSort.rows.map((p) => (
                    <tr key={p.epochMs} className="group">
                      <td>
                        {fmt(p.epochMs, { weekday: "short", day: "numeric", month: "short" })}, {hourRange(p.epochMs)}
                      </td>
                      <td className="text-right">{formatNumber(p.clicks)}</td>
                      <td className="text-right">{formatNumber(p.impressions)}</td>
                      <td className="text-right">{p.impressions ? `${(p.ctr * 100).toFixed(1)}%` : "—"}</td>
                      <td className="text-right">{p.position !== null && p.impressions ? p.position.toFixed(1) : "—"}</td>
                      <td className="text-ink2">{hourStatus(p)}</td>
                      <RowActionsCell
                        className="!py-0"
                        item={() => ({
                          source: "Hourly search",
                          title: [
                            fmt(p.epochMs, { weekday: "short", day: "numeric", month: "short" }),
                            hourRange(p.epochMs),
                          ].join(", "),
                          fields: [
                            ["Clicks", formatNumber(p.clicks)],
                            ["Impressions", formatNumber(p.impressions)],
                            ["CTR", p.impressions ? `${(p.ctr * 100).toFixed(1)}%` : null],
                            ["Position", p.position !== null && p.impressions ? p.position.toFixed(1) : null],
                            ["Status", hourStatus(p)],
                            ["Time zone", zone],
                          ],
                        })}
                      />
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
        </div>
      )}
    </section>
  );
}

function ChartTitle({ color, children }: { color: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-1.5 text-[11px] text-ink2">
      <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: color }} />
      {children}
    </div>
  );
}

function TipRow({ color, label, value }: { color: string; label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="flex items-center gap-1.5 text-ink2">
        <span className="inline-block h-0.5 w-3 rounded-full" style={{ background: color }} />
        {label}
      </span>
      <b className="font-medium tabular-nums text-ink">{value}</b>
    </div>
  );
}

function Figure({ label, value, hint, swatch }: { label: string; value: string; hint?: string; swatch?: string }) {
  return (
    <div className="bg-panel px-3 py-2">
      <dt className="flex items-center gap-1.5 text-[11px] leading-4 text-ink2">
        {swatch && <span aria-hidden className="inline-block h-2 w-2 rounded-sm" style={{ background: swatch }} />}
        {label}
      </dt>
      {/* A time range ("11:30 PM – 12:30 AM") is twice the length of a count; keep it on one line. */}
      <dd className={`font-bold text-ink ${value.length > 12 ? "whitespace-nowrap text-[13px] leading-6" : "text-[16px] leading-6"}`}>
        {value}
      </dd>
      {hint && <dd className="text-[11px] leading-4 text-ink2">{hint}</dd>}
    </div>
  );
}

function Notice({ children, tone }: { children: React.ReactNode; tone?: "warn" }) {
  return (
    <div role="status" className="flex items-start gap-2 rounded-lg border border-line2 bg-raise px-3 py-4 text-xs leading-[18px] text-ink">
      {tone === "warn" ? (
        <TriangleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-mid" />
      ) : (
        <Info aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink2" />
      )}
      <span>{children}</span>
    </div>
  );
}
