"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, ArrowUpRight, RefreshCw, TriangleAlert } from "lucide-react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import type { Column } from "@/components/ui/DataTable";
import { CountUp } from "@/components/charts/Charts";
import { ExportButtons } from "@/components/data/ExportButtons";
import { NotUpdated } from "@/components/data/NotUpdated";
import { rangeLabel } from "@/components/data/RangeToggle";
import { SourceIcon } from "@/components/data/SourceIcon";
import { useSiteQuery } from "@/lib/hooks/useSiteQuery";
import { EmptyState } from "@/components/ui/EmptyState";
import { Figure, Figures, MARK, Panel, num, useTip } from "@/components/reports/kit";
import { PickTable } from "@/components/reports/PickTable";
import { AI_BRANDS, BRAND_ICONS, SOCIAL_BRANDS, type BrandKey } from "@/lib/brand-icons";
import { formatNumber } from "@/lib/gsc/core";
import type { RangeKey } from "@/lib/gsc/types";
import type { GaChannelRow, GaReportOk, GaSourceRow, OverviewData } from "@/lib/reports/types";
import type { RowActionItem } from "@/components/actions/actionItems";

/**
 * "Total Traffic & Sources" — the GSC + GA4 mash-up at the bottom of /reports (full), with a
 * one-row version (`compact`).
 *
 * GA4 is optional: without it the six stat tiles still render from Search Console
 * and the rest degrades into the connect-Analytics pitch, which is why every GA
 * read goes through the `ga.ok` discriminant instead of optional chaining.
 *
 * TrafficSources loads its own data. /reports loads it once with useOverview and passes it to
 * TrafficSourcesView, because its inspector shows these rows too (trafficItem).
 */

interface GaMetricRow {
  sessions?: number;
  totalUsers?: number;
  engagementRate?: number;
  keyEvents?: number;
}

const SESSIONS: Column<GaMetricRow> = {
  key: "sessions",
  label: "Sessions",
  align: "right",
  render: (row) => formatNumber(num(row.sessions)),
  value: (row) => num(row.sessions),
  sortValue: (row) => num(row.sessions),
};

const USERS: Column<GaMetricRow> = {
  key: "totalUsers",
  label: "Users",
  align: "right",
  render: (row) => formatNumber(num(row.totalUsers)),
  value: (row) => num(row.totalUsers),
  sortValue: (row) => num(row.totalUsers),
};

const ENGAGEMENT: Column<GaMetricRow> = {
  key: "engagementRate",
  label: "Engagement",
  align: "right",
  render: (row) => (100 * num(row.engagementRate)).toFixed(1) + "%",
  value: (row) => +(100 * num(row.engagementRate)).toFixed(1),
  sortValue: (row) => num(row.engagementRate),
};

const KEY_EVENTS: Column<GaMetricRow> = {
  key: "keyEvents",
  label: "Key events",
  align: "right",
  render: (row) => formatNumber(num(row.keyEvents)),
  value: (row) => num(row.keyEvents),
  sortValue: (row) => num(row.keyEvents),
};

const CHANNEL_COLUMNS: Column<GaChannelRow>[] = [
  {
    key: "channel",
    label: "Channel",
    render: (row) => String(row.channel),
    value: (row) => String(row.channel),
    sortValue: (row) => String(row.channel),
  },
  SESSIONS,
  USERS,
  ENGAGEMENT,
  KEY_EVENTS,
];

const SOURCE_COLUMNS: Column<GaSourceRow>[] = [
  {
    key: "source",
    label: "Source",
    render: (row) => {
      const label = (row.brand && BRAND_ICONS[row.brand]?.label) || String(row.source);
      return (
        <span className="flex items-center gap-2" title={String(row.source)}>
          <SourceIcon source={String(row.source)} size={18} showTitle={false} />
          {label}
        </span>
      );
    },
    value: (row) => String(row.source),
    sortValue: (row) => String(row.source),
  },
  SESSIONS,
  USERS,
  ENGAGEMENT,
  KEY_EVENTS,
];

/** Sessions · Users · Engagement · Key events as the tables print them, then the range. */
const gaFields = (row: GaMetricRow, range: RangeKey): [string, string][] => [
  ["Sessions", formatNumber(num(row.sessions))],
  ["Users", formatNumber(num(row.totalUsers))],
  ["Engagement", (100 * num(row.engagementRate)).toFixed(1) + "%"],
  ["Key events", formatNumber(num(row.keyEvents))],
  ["Range", rangeLabel(range)],
];

const channelItem =
  (range: RangeKey) =>
  (row: GaChannelRow): RowActionItem => ({
    source: "Traffic by channel",
    title: String(row.channel),
    fields: gaFields(row, range),
  });

/** A referring source, named the way the table shows it (brand label), with its hostname kept. */
const sourceItem =
  (source: string, range: RangeKey) =>
  (row: GaSourceRow): RowActionItem => {
    const label = (row.brand && BRAND_ICONS[row.brand]?.label) || String(row.source);
    return {
      source,
      title: label,
      fields: [["Source", label === row.source ? null : String(row.source)], ...gaFields(row, range)],
    };
  };

/** Loads /api/overview for the selected property + range. While another range loads, or if it fails, this property's last one stays. */
export const useOverview = (range: RangeKey) =>
  useSiteQuery<OverviewData>((site) => `/api/overview?property=${encodeURIComponent(site)}&range=${range}`, "The traffic numbers couldn't be loaded.", { sameSite: true });

export type OverviewState = ReturnType<typeof useOverview>;

/** The four tables, and what their rows are called in notes and AI questions. */
export type TrafficSection = "channels" | "ai" | "social" | "referrals";
const SECTION_SOURCE: Record<Exclude<TrafficSection, "channels">, string> = {
  ai: "AI traffic",
  social: "Social traffic",
  referrals: "Referral traffic",
};

/** One row as the inspector, notes and AI questions describe it. Null when it's no longer in the data. */
export function trafficItem(data: OverviewData | null, section: TrafficSection, key: string): RowActionItem | null {
  if (!data?.ga.ok) return null;
  if (section === "channels") {
    const row = data.ga.channels.find((r) => r.channel === key);
    return row ? channelItem(data.range)(row) : null;
  }
  const row = (data.ga[section] ?? []).find((r) => r.source === key);
  return row ? sourceItem(SECTION_SOURCE[section], data.range)(row) : null;
}

function StatTile({
  label,
  src,
  value,
  delta,
}: {
  label: string;
  src: "GA" | "GSC";
  value?: number;
  delta?: number;
}) {
  const hasValue = typeof value === "number";
  const up = (delta ?? 0) >= 0;
  const Arrow = up ? ArrowUp : ArrowDown;

  return (
    <Figure
      label={label}
      tag={
        <span className="rn-tag" title={src === "GA" ? "Google Analytics" : "Google Search Console"}>
          {src}
        </span>
      }
      hint={
        hasValue && typeof delta === "number" ? (
          <span className="inline-flex items-center gap-1">
            <Arrow aria-hidden className={`size-3 ${up ? "text-ok" : "text-bad"}`} />
            {Math.abs(delta).toFixed(1)}% {up ? "up" : "down"}
          </span>
        ) : undefined
      }
    >
      {hasValue ? <CountUp value={value} format={formatNumber} /> : <span className="text-ink3">—</span>}
    </Figure>
  );
}

function StatTiles({ data }: { data: OverviewData }) {
  const buckets = data.buckets;
  const search = data.search;

  return (
    <Figures label="Total traffic">
      <StatTile label="Total Traffic" src="GA" value={buckets?.total} delta={data.totalDelta ?? undefined} />
      <StatTile label="Organic" src="GA" value={buckets?.organic} />
      <StatTile label="Direct" src="GA" value={buckets?.direct} />
      <StatTile label="Referral" src="GA" value={buckets?.referral} />
      <StatTile label="Impressions" src="GSC" value={search?.impressions} delta={search?.deltaImpressions} />
      <StatTile label="Organic Clicks" src="GSC" value={search?.clicks} delta={search?.deltaClicks} />
    </Figures>
  );
}

export function TrafficSources({ range, compact = false }: { range: RangeKey; compact?: boolean }) {
  return <TrafficSourcesView state={useOverview(range)} range={range} compact={compact} />;
}

export function TrafficSourcesView({
  state: { data, problem, loading, refreshing, refresh },
  range,
  compact = false,
  picked = null,
  onPick,
}: {
  state: OverviewState;
  range: RangeKey;
  compact?: boolean;
  picked?: { section: string; key: string } | null;
  onPick?: (section: TrafficSection, key: string) => void;
}) {
  const [own, setOwn] = useState<{ section: string; key: string } | null>(null);
  const [turnTo, setTurnTo] = useState(0);
  const chosen = onPick ? picked : own;
  const pick = (section: TrafficSection, key: string) => (onPick ? onPick(section, key) : setOwn({ section, key }));
  const pickFromChart = (key: string) => {
    pick("channels", key);
    setTurnTo((n) => n + 1);
  };
  const keyIn = (section: TrafficSection) => (chosen?.section === section ? chosen.key : null);

  if (loading && !data) {
    return (
      <div
        role="status"
        aria-label="Loading traffic sources"
        className={`animate-pulse rounded-lg bg-raise motion-reduce:animate-none ${compact ? "h-28" : "h-64"}`}
      />
    );
  }
  if (!data) return problem ? <EmptyState title="Couldn't load data" message={problem.text} /> : null;

  const hasGa = data.ga.ok && data.buckets;
  const gaMessage = data.ga.ok ? "" : data.ga.message;

  if (compact) {
    return (
      <div>
        <StatTiles data={data} />
        {!hasGa && (
          <p className="mt-2 flex items-center gap-1.5 text-xs text-ink2">
            <TriangleAlert aria-hidden className="h-3.5 w-3.5 shrink-0 text-mid" />
            Connect Google Analytics to fill Total / Organic / Direct / Referral traffic.{" "}
            {gaMessage}
          </p>
        )}
      </div>
    );
  }

  const sourceCard = (
    section: Exclude<TrafficSection, "channels">,
    props: { title: string; subtitle: string; exportName: string; preview: BrandKey[]; empty: string; href: string },
    rows: GaSourceRow[],
  ) => (
    <SourceCard
      {...props}
      rows={rows}
      picked={keyIn(section)}
      onPick={(key) => pick(section, key)}
      actions={sourceItem(SECTION_SOURCE[section], data.range)}
    />
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-xs font-bold text-ink">Total Traffic &amp; Sources</h2>
          <span className="rn-tag">GSC + Analytics</span>
          {data.ga.ok && <span className="text-[11px] text-ink2">{data.ga.gaProperty.displayName}</span>}
        </div>
        <button type="button" onClick={refresh} disabled={refreshing} aria-busy={refreshing || undefined} className="rn-btn rn-btn-sm">
          <RefreshCw className={refreshing ? "animate-spin motion-reduce:animate-none" : ""} /> Refresh
        </button>
      </div>

      <StatTiles data={data} />

      {hasGa && data.ga.ok ? (
        <>
          <Panel title="Traffic by channel" count={data.ga.channels.length} subtitle="Sessions by GA4 channel">
            <ChannelBars ga={data.ga} picked={keyIn("channels")} onPick={pickFromChart} />
            <PickTable
              columns={CHANNEL_COLUMNS}
              rows={data.ga.channels}
              rowKey={(row) => row.channel}
              picked={keyIn("channels")}
              onPick={(row) => pick("channels", row.channel)}
              turnTo={turnTo}
              actions={channelItem(data.range)}
            />
          </Panel>

          {sourceCard(
            "ai",
            {
              title: "AI Traffic",
              subtitle: "Referrals from AI assistants",
              exportName: `ai-traffic-${range}`,
              preview: AI_BRANDS,
              empty: "No AI-assistant referrals yet for this range.",
              href: "/reports/ai-traffic",
            },
            data.ga.ai,
          )}
          {sourceCard(
            "social",
            {
              title: "Social",
              subtitle: "Traffic from social platforms",
              exportName: `social-${range}`,
              preview: SOCIAL_BRANDS,
              empty: "No social referrals for this range.",
              href: "/reports/social-traffic",
            },
            data.ga.social,
          )}
          {sourceCard(
            "referrals",
            {
              title: "Referrals",
              subtitle: "Referring sites & domains",
              exportName: `referrals-${range}`,
              preview: [],
              empty: "No referral traffic for this range.",
              href: "/reports/referrals",
            },
            data.ga.referrals ?? [],
          )}
        </>
      ) : (
        <ConnectAnalyticsCard message={gaMessage} />
      )}
    </div>
  );
}

/** How many channels get a block of their own. GA4 has about twenty, and the rest share one. */
const CHANNELS_SHOWN = 6;

/**
 * GA4's channels as one bar that adds up to every session. Under it, the Referral channel split into
 * AI assistants, social platforms and other websites: GA4 counts all three as Referral, so drawing
 * them beside Referral would count those sessions twice.
 */
function ChannelBars({ ga, picked, onPick }: { ga: GaReportOk; picked: string | null; onPick: (channel: string) => void }) {
  const tip = useTip();
  const channels = ga.channels.filter((row) => num(row.sessions) > 0);
  const total = channels.reduce((sum, row) => sum + num(row.sessions), 0);
  if (!total) return null;

  // Referral goes last, so the split sits under its end of the bar.
  const isReferral = (row: GaChannelRow) => row.channel.trim().toLowerCase() === "referral";
  const referral = channels.find(isReferral);
  const direct = channels.filter((row) => !isReferral(row)).sort((a, b) => num(b.sessions) - num(a.sessions));
  const named = direct.slice(0, direct.length > CHANNELS_SHOWN ? CHANNELS_SHOWN - 1 : CHANNELS_SHOWN);
  const rest = direct.slice(named.length);
  const restTotal = rest.reduce((sum, row) => sum + num(row.sessions), 0);

  const ai = new Set(ga.ai.map((row) => row.source));
  const social = new Set(ga.social.map((row) => row.source));
  const split = { ai: 0, social: 0, sites: 0 };
  for (const row of ga.referrals ?? []) split[ai.has(row.source) ? "ai" : social.has(row.source) ? "social" : "sites"] += num(row.sessions);
  const parts = [
    { label: "AI", sessions: split.ai },
    { label: "Social", sessions: split.social },
    { label: "Referring websites", sessions: split.sites },
  ].filter((part) => part.sessions > 0);
  const splitTotal = parts.reduce((sum, part) => sum + part.sessions, 0);

  const percent = (n: number, of: number) => `${((100 * n) / of).toFixed(1)}%`;
  const info = (title: string, sessions: number, of: number, what: string) => ({
    title,
    rows: [
      ["Sessions", formatNumber(sessions)],
      [what, percent(sessions, of)],
    ] as [string, string][],
  });
  const block = "flex min-w-20 flex-col overflow-hidden rounded-[5px] border px-2.5 py-1.5 text-left text-xs text-ink";
  const text = (label: ReactNode, sessions: number) => (
    <>
      <span className="w-full truncate font-medium">{label}</span>
      <span className="tabular-nums text-ink2">{formatNumber(sessions)}</span>
    </>
  );
  const channel = (row: GaChannelRow) => (
    <button
      key={row.channel}
      type="button"
      aria-pressed={row.channel === picked}
      aria-label={`${row.channel}, ${formatNumber(num(row.sessions))} sessions, ${percent(num(row.sessions), total)}`}
      onClick={() => onPick(row.channel)}
      {...tip.on(info(row.channel, num(row.sessions), total, "Share of sessions"))}
      className={`${MARK} ${block} ${row.channel === picked ? "border-acc" : "border-line2 hover:border-ink3"} ${isReferral(row) ? "bg-tint" : "bg-raise"}`}
      style={{ flex: `${num(row.sessions)} 1 0` }}
    >
      {text(row.channel, num(row.sessions))}
    </button>
  );

  return (
    <div ref={tip.box} className="relative border-b border-line px-4 py-2.5">
      <div role="group" aria-label="Sessions by channel" className="flex gap-0.5">
        {named.map(channel)}
        {restTotal > 0 && (
          <span
            className={`${block} border-line2 bg-panel`}
            style={{ flex: `${restTotal} 1 0` }}
            title={rest.map((row) => `${row.channel}: ${formatNumber(num(row.sessions))}`).join("\n")}
          >
            {text(`${rest.length} others, in the table`, restTotal)}
          </span>
        )}
        {referral && channel(referral)}
      </div>
      {referral && parts.length > 0 && (
        <>
          <svg aria-hidden viewBox="0 0 100 22" preserveAspectRatio="none" className="block h-[22px] w-full">
            <path
              d={`M${100 - (100 * num(referral.sessions)) / total} 1L0 21M100 1L100 21`}
              fill="none"
              stroke="var(--line2)"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          <div role="group" aria-label="Referral sessions by type" className="flex gap-0.5">
            {parts.map((part) => (
              <span
                key={part.label}
                className={`${block} border-line2 bg-raise`}
                style={{ flex: `${part.sessions} 1 0` }}
                title={`${part.label}: ${formatNumber(part.sessions)} sessions, ${percent(part.sessions, splitTotal)} of referrals`}
              >
                {text(part.label, part.sessions)}
              </span>
            ))}
          </div>
          <p className="mt-2 text-[11px] text-ink2">The Referral total here covers AI, social and website visits together.</p>
        </>
      )}
      {tip.card}
    </div>
  );
}

function SourceCard({
  title,
  subtitle,
  exportName,
  rows,
  empty,
  preview,
  href,
  actions,
  picked,
  onPick,
}: {
  title: string;
  subtitle: string;
  exportName: string;
  rows: GaSourceRow[];
  empty: string;
  preview: BrandKey[];
  href: string;
  /** Describes a row for its Add to notes · Copy · Ask AI actions. */
  actions: (row: GaSourceRow) => RowActionItem;
  picked: string | null;
  onPick: (source: string) => void;
}) {
  return (
    <Panel
      title={title}
      count={rows.length}
      subtitle={subtitle}
      actions={
        <>
          <Link href={href} className="flex items-center gap-1 rounded text-xs text-acc-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc">
            View report <ArrowUpRight aria-hidden className="h-3.5 w-3.5" />
          </Link>
          <ExportButtons name={exportName} columns={SOURCE_COLUMNS} rows={rows} />
        </>
      }
    >
      {rows.length === 0 ? (
        <div className="px-4 py-5 text-xs text-ink2">
          <p>
            {empty}
            {preview.length ? " Tracking:" : ""}
          </p>
          {preview.length > 0 && <Brands keys={preview} />}
        </div>
      ) : (
        <PickTable
          columns={SOURCE_COLUMNS}
          rows={rows}
          rowKey={(row) => row.source}
          picked={picked}
          onPick={(row) => onPick(row.source)}
          emptyMessage={empty}
          actions={actions}
        />
      )}
    </Panel>
  );
}

const Brands = ({ keys }: { keys: BrandKey[] }) => (
  <div className="mt-2 flex flex-wrap gap-x-3 gap-y-2">
    {keys.map((key) => (
      <BrandIcon key={key} name={key} size={20} showLabel />
    ))}
  </div>
);

function ConnectAnalyticsCard({ message }: { message: string }) {
  return (
    <Panel label="Connect Google Analytics">
      <div className="flex items-start gap-3 px-4 py-4 text-xs text-ink">
        <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-mid" />
        <div className="min-w-0 flex-1">
          <h3 className="text-[13px] font-bold">Connect Google Analytics for total traffic</h3>
          <p className="mt-1 text-ink2">{message || "Loading…"}</p>
          <p className="mt-3 font-medium">Once connected you&apos;ll see traffic from:</p>
          <p className="mt-2 text-[11px] text-ink2">AI assistants</p>
          <Brands keys={AI_BRANDS} />
          <p className="mt-3 text-[11px] text-ink2">Social platforms</p>
          <Brands keys={SOCIAL_BRANDS} />
        </div>
      </div>
    </Panel>
  );
}
