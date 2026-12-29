"use client";

import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { useProperty } from "@/components/providers/PropertyProvider";
import { askRoute, type Problem } from "@/lib/gsc/ask";
import { noteSiteError } from "@/lib/siteData";
import { SiteText } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import type { OverviewData } from "@/lib/reports/types";

/**
 * The Traffic Overview row on /dashboard/performance: Google Analytics sessions by channel beside
 * Search Console impressions and clicks, as six tiles.
 *
 * It is TrafficSources' compact row (components/data/TrafficSources.tsx, which /reports still
 * uses whole) with two differences. The numbers are printed as they are: TrafficSources counts
 * them up from zero with CountUp, which no reduced-motion setting stops, and this page has no
 * count-ups. And the two Search Console tiles show the page's own headline numbers:
 * /api/overview sets the current window's query×page totals against the previous window's site
 * totals, which also count the anonymised queries the first leaves out, so its deltas could
 * contradict the cards right above them.
 */

export interface SearchNumbers {
  impressions: number;
  clicks: number;
  /** Percent change against the previous 28 days, as the headline cards show it. */
  deltaImpressions: number;
  deltaClicks: number;
}

/** "12,345": whole numbers with separators, the way the tiles have always printed them. */
const whole = (n: number) => Math.round(n).toLocaleString("en-US");

const FROM = { GA: "Google Analytics sessions", GSC: "Google Search Console results" } as const;

export function TrafficTile({ label, src, value, delta }: { label: string; src: "GA" | "GSC"; value?: number; delta?: number | null }) {
  const hasValue = typeof value === "number" && Number.isFinite(value);
  const up = (delta ?? 0) >= 0;

  return (
    <div className="flex min-w-0 flex-col gap-px bg-panel px-2.5 py-1.5">
      <div className="flex min-w-0 items-center justify-between gap-1.5">
        <span title={label} className="min-w-0 truncate text-[11px] leading-4 text-ink2">
          {label}
        </span>
        <span title={`${label}: ${FROM[src]}`} className="rn-tag px-[5px] leading-[14px]">
          {src}
        </span>
      </div>
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-1.5">
        <div className="text-base font-semibold text-ink tabular-nums">{hasValue ? whole(value) : <span className="text-ink3">—</span>}</div>
        {hasValue && typeof delta === "number" && Number.isFinite(delta) && (
          <span className={`inline-flex items-center gap-0.5 text-[11px] font-medium tabular-nums ${up ? "text-acc-ink" : "text-danger"}`}>
            {up ? <ArrowUp className="h-3 w-3" aria-hidden /> : <ArrowDown className="h-3 w-3" aria-hidden />}
            <span className="sr-only">{up ? "up" : "down"} </span>
            {Math.abs(delta).toFixed(1)}%
          </span>
        )}
      </div>
    </div>
  );
}

export function TrafficOverview({ search }: { search: SearchNumbers }) {
  const { selected } = useProperty();
  const siteUrl = selected?.siteUrl ?? null;
  // Keyed by property, so a switch shows the skeleton rather than the last site's sessions.
  const [loaded, setLoaded] = useState<{ key: string; data: OverviewData | null; problem?: Problem } | null>(null);

  useEffect(() => {
    if (!siteUrl) return;
    const ctl = new AbortController();
    void askRoute<OverviewData & { error?: string }>(`/api/overview?${new URLSearchParams({ property: siteUrl, range: "28d" })}`, "Couldn't load the Google Analytics numbers.", {
      cache: "no-store",
      signal: ctl.signal,
      valid: (json) => !json.error,
    }).then(({ data, problem }) => {
      if (ctl.signal.aborted) return;
      noteSiteError(problem?.code, siteUrl);
      setLoaded({ key: siteUrl, data: data ?? null, problem });
    });
    return () => ctl.abort();
  }, [siteUrl]);

  const current = siteUrl && loaded?.key === siteUrl ? loaded : null;
  if (!current) return <div className="h-14 animate-pulse rounded-lg bg-raise motion-reduce:animate-none" />;

  const data = current.data;
  const buckets = data?.ga.ok ? data.buckets : null;
  const gaNote = !data
    ? (current.problem?.text ?? "Couldn't load the Google Analytics numbers.")
    : data.ga.ok
      ? null
      : `Connect Google Analytics to fill Total / Organic / Direct / Referral traffic. ${data.ga.message}`;

  return (
    <div>
      <div className="grid grid-cols-3 gap-px min-[1400px]:grid-cols-6 overflow-hidden rounded-lg border border-line bg-line">
        <TrafficTile label="Total Traffic" src="GA" value={buckets?.total} delta={data?.totalDelta} />
        <TrafficTile label="Organic" src="GA" value={buckets?.organic} />
        <TrafficTile label="Direct" src="GA" value={buckets?.direct} />
        <TrafficTile label="Referral" src="GA" value={buckets?.referral} />
        <TrafficTile label="Impressions" src="GSC" value={search.impressions} delta={search.deltaImpressions} />
        <TrafficTile label="Organic Clicks" src="GSC" value={search.clicks} delta={search.deltaClicks} />
      </div>
      {gaNote && (
        <p className="mt-2 text-xs text-ink2">
          <StatusMark tone="mid" wrap>
            <SiteText>{gaNote}</SiteText>
          </StatusMark>
        </p>
      )}
    </div>
  );
}
