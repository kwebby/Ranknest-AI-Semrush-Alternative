"use client";

import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  ArcElement,
  BarElement,
  CategoryScale,
  Chart,
  Filler,
  Legend,
  LinearScale,
  LineElement,
  PointElement,
  Tooltip,
  type ChartData,
  type ChartOptions,
  type Plugin,
} from "chart.js";
import { Doughnut, Line } from "react-chartjs-2";
import { chartColor, faded, useChartColors, type ChartColors } from "@/lib/ui/useChartColors";
import { useReducedMotion } from "@/lib/ui/useReducedMotion";

/**
 * Every chart primitive in the app. One module so chart.js is registered exactly
 * once — registering per-component would re-register controllers on every import.
 *
 * `animation: false` everywhere is deliberate: chart.js animations stutter on modest hardware
 * when a page draws several charts.
 *
 * Colours come from the design (useChartColors), so charts follow the theme.
 */

Chart.register(CategoryScale, LinearScale, PointElement, LineElement, BarElement, ArcElement, Filler, Tooltip, Legend);

const COLORS = {
  primary: "var(--acc)",
  secondary: "var(--s3)",
  accent: "var(--s4)",
  danger: "var(--bad)",
  teal: "var(--s3)",
  sky: "var(--s1)",
} as const;

export type ChartColor = keyof typeof COLORS;

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

const tooltip = (c: ChartColors) => ({
  enabled: true,
  backgroundColor: c.panel,
  borderColor: c.line2,
  borderWidth: 1,
  titleColor: c.ink2,
  bodyColor: c.ink,
  titleFont: { size: 11, weight: "normal" as const },
  bodyFont: { size: 12 },
  padding: 10,
  cornerRadius: 8,
  boxWidth: 8,
  boxHeight: 8,
  boxPadding: 6,
  usePointStyle: true,
});

/** The vertical line through every panel at the date being pointed at. */
const crosshair: Plugin<"line"> = {
  id: "rnCrosshair",
  afterDatasetsDraw(chart) {
    const at = chart.tooltip?.getActiveElements()[0]?.element;
    if (!at) return;
    const { ctx, chartArea } = chart;
    ctx.save();
    ctx.strokeStyle = typeof chart.options.borderColor === "string" ? chart.options.borderColor : "#888";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(at.x, chartArea.top);
    ctx.lineTo(at.x, chartArea.bottom);
    ctx.stroke();
    ctx.restore();
  },
};

export const Sparkline = memo(function Sparkline({ data, color = "primary" }: { data: number[]; color?: ChartColor }) {
  const colors = useChartColors();
  const options = useMemo<ChartOptions<"line">>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      plugins: { legend: { display: false }, tooltip: { enabled: false } },
      scales: { x: { display: false }, y: { display: false } },
      elements: { point: { radius: 0 } },
    }),
    [],
  );

  const chartData = useMemo<ChartData<"line">>(
    () => ({
      labels: data.map((_, i) => String(i)),
      datasets: [{ data, borderColor: chartColor(COLORS[color], colors), borderWidth: 2, tension: 0, fill: false }],
    }),
    [data, color, colors],
  );

  return <Line options={options} data={chartData} />;
});

/**
 * Clicks above, impressions below, over the same dates. Each has its own panel and scale: drawn on
 * one plot with two scales, where the lines cross would mean nothing. Pointing anywhere shows both.
 */
export const ClicksImpressionsChart = memo(function ClicksImpressionsChart({
  labels,
  clicks,
  impressions,
}: {
  labels: string[];
  clicks: number[];
  impressions: number[];
}) {
  const colors = useChartColors();
  const options = useMemo<ChartOptions<"line">>(() => {
    const panel = (text: string) => ({
      axis: "y" as const,
      position: "left" as const,
      stack: "measures",
      stackWeight: 1,
      beginAtZero: true,
      grace: "8%",
      border: { display: false },
      grid: { color: colors.line },
      title: { display: true, text, color: colors.ink2, font: { size: 11 } },
      ticks: { color: colors.ink3, maxTicksLimit: 4, font: { size: 11 }, callback: (v: string | number) => compact.format(Number(v)) },
    });
    return {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      borderColor: colors.line2,
      interaction: { mode: "index", intersect: false },
      plugins: { legend: { display: false }, tooltip: tooltip(colors) },
      scales: {
        x: { grid: { display: false }, border: { color: colors.line2 }, ticks: { color: colors.ink3, maxTicksLimit: 8, maxRotation: 0, font: { size: 11 } } },
        // chart.js stacks from the bottom up, so the first is the lower panel.
        impressions: panel("Impressions"),
        // An empty scale between them, so "0" above and the top number below don't touch.
        gap: { axis: "y", position: "left", stack: "measures", stackWeight: 0.14, border: { display: false }, grid: { display: false }, ticks: { display: false } },
        clicks: panel("Clicks"),
      },
      elements: { point: { radius: 0, hitRadius: 12, hoverRadius: 4, hoverBorderWidth: 2, hoverBorderColor: colors.panel } },
    };
  }, [colors]);

  const chartData = useMemo<ChartData<"line">>(() => {
    const line = (label: string, data: number[], yAxisID: string, color: string) => ({
      label, data, yAxisID,
      borderColor: color,
      pointBackgroundColor: color,
      backgroundColor: faded(color, 0.1),
      borderWidth: 2,
      tension: 0,
      fill: "start" as const,
    });
    return { labels, datasets: [line("Clicks", clicks, "clicks", colors.s1), line("Impressions", impressions, "impressions", colors.s2)] };
  }, [labels, clicks, impressions, colors]);

  return (
    <Line
      options={options}
      data={chartData}
      plugins={[crosshair]}
      role="img"
      aria-label={`Clicks and impressions per day, ${labels[0] ?? ""} to ${labels[labels.length - 1] ?? ""}`}
    />
  );
});

export const DonutChart = memo(function DonutChart({
  labels,
  data,
  colors,
}: {
  labels: string[];
  data: number[];
  colors?: string[];
}) {
  const theme = useChartColors();
  const options = useMemo<ChartOptions<"doughnut">>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      cutout: "72%",
      animation: false,
      plugins: {
        legend: {
          position: "bottom",
          labels: { color: theme.ink2, usePointStyle: true, boxWidth: 8, boxHeight: 8, padding: 14, font: { size: 11 } },
        },
        tooltip: tooltip(theme),
      },
    }),
    [theme],
  );

  const chartData = useMemo<ChartData<"doughnut">>(
    () => ({
      labels,
      datasets: [
        {
          data,
          backgroundColor: (colors ?? ["var(--s1)", "var(--s2)", "var(--s3)", "var(--s4)", "var(--s5)"]).map((c) => chartColor(c, theme)),
          // A gap in the card's own colour between slices.
          borderColor: theme.panel,
          borderWidth: 2,
          hoverOffset: 4,
        },
      ],
    }),
    [labels, data, colors, theme],
  );

  return <Doughnut options={options} data={chartData} role="img" aria-label={labels.map((l, i) => `${l} ${(data[i] ?? 0).toLocaleString("en-US")}`).join(", ")} />;
});

/** Pure-CSS bars — used where a chart.js canvas would be overkill (stat cards). */
export const MiniBars = memo(function MiniBars({ data, color = "primary" }: { data: number[]; color?: ChartColor }) {
  const max = Math.max(1, ...data);
  return (
    <div className="flex h-8 items-end gap-0.5">
      {data.map((value, i) => (
        <span
          key={i}
          className="flex-1 rounded-sm"
          style={{
            height: `${Math.max(8, (value / max) * 100)}%`,
            backgroundColor: COLORS[color],
            opacity: 0.35 + (value / max) * 0.65,
          }}
        />
      ))}
    </div>
  );
});

/**
 * A number that counts up to `value`. With reduced motion asked for (the OS setting, followed
 * live) it prints the final value at once: the count is JavaScript, so motion-reduce: in a
 * stylesheet cannot stop it.
 */
export function CountUp({
  value,
  duration = 900,
  format = (n: number) => Math.round(n).toLocaleString("en-US"),
  className = "",
}: {
  value: number;
  duration?: number;
  format?: (n: number) => string;
  className?: string;
}) {
  const reduced = useReducedMotion();
  const [display, setDisplay] = useState(0);
  // The last settled value, so a re-render counts up from where it left off
  // rather than snapping back to zero.
  const from = useRef(0);
  const frame = useRef<number | null>(null);

  useEffect(() => {
    if (reduced) {
      // Settled where it stands, so turning the setting off later counts from here, not from zero.
      // display moves too: the render that follows the setting going off prints display before
      // the first frame lands, and a display still at its initial 0 flashed "0" for that frame.
      from.current = value;
      setDisplay(value);
      return;
    }
    const start = from.current;
    const startedAt = performance.now();
    const step = (now: number) => {
      // A frame's timestamp is when the frame began, which can be a moment before startedAt: unclamped,
      // the first frame eased below the start and a tile counting up from 0 read "-57".
      const t = Math.min(1, Math.max(0, (now - startedAt) / duration));
      setDisplay(start + (value - start) * (1 - Math.pow(1 - t, 3)));
      if (t < 1) frame.current = requestAnimationFrame(step);
      else from.current = value;
    };
    frame.current = requestAnimationFrame(step);
    return () => {
      if (frame.current) cancelAnimationFrame(frame.current);
    };
  }, [value, duration, reduced]);

  return <span className={className}>{format(reduced ? value : display)}</span>;
}

export function RadialGauge({
  value,
  max = 100,
  color = COLORS.primary,
  label,
}: {
  value: number;
  max?: number;
  color?: string;
  label?: string;
}) {
  const pct = Math.max(0, Math.min(1, value / max));
  const circumference = 2 * Math.PI * 52;

  return (
    <div className="relative flex h-full w-full items-center justify-center">
      <svg viewBox="0 0 120 120" className="h-full w-full -rotate-90">
        <circle
          cx="60"
          cy="60"
          r={52}
          fill="none"
          stroke="currentColor"
          strokeWidth="8"
          className="text-line"
        />
        <circle
          cx="60"
          cy="60"
          r={52}
          fill="none"
          stroke={color}
          strokeWidth="8"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - pct)}
          style={{ transition: "stroke-dashoffset 900ms ease-out" }}
        />
      </svg>
      <div className="absolute flex flex-col items-center">
        <span className="text-[20px] font-semibold leading-[26px] text-ink">
          {Math.round(value)}
        </span>
        {label && (
          <span className="text-[11px] text-ink2">{label}</span>
        )}
      </div>
    </div>
  );
}
