"use client";

import { useMemo } from "react";
import { ShareArea } from "@/components/charts/engines";
import { EngineMark } from "@/components/data/EngineMark";
import { Site } from "@/components/v2/SiteIcon";
import { useSiteQuery } from "@/lib/hooks/useSiteQuery";
import { formatNumber } from "@/lib/gsc/core";
import type { BingCrawlDay, BingCrawlIssue, BingMetricsResponse } from "@/lib/bing/types";
import { ENGINE_COLOR } from "@/lib/search/engine";
import { Meter, Panel } from "../kit";
import { BING_SERIES, BingStateNotice, bingStateOf } from "./parts";

/**
 * Indexation → the two engines' indexes side by side: Google's coverage (from the indexation report)
 * beside Bing's pages in its index over six months, its crawl errors by type and the URLs it has crawl
 * issues with (GET /api/bing/metrics). Without Bing, one line says how to connect it.
 */

/** Bing's crawl error kinds, as its crawl stats count them, in words. */
export const CRAWL_ERROR_TYPES: { key: keyof BingCrawlDay; label: string }[] = [
  { key: "code4xx", label: "Not found and other 4xx" },
  { key: "code5xx", label: "Server errors (5xx)" },
  { key: "blockedByRobots", label: "Blocked by robots.txt" },
  { key: "timeouts", label: "Timed out" },
  { key: "dnsFailures", label: "DNS failures" },
  { key: "malware", label: "Malware found" },
  { key: "otherCodes", label: "Other status codes" },
];

/** Each error kind's total over the days given, biggest first; kinds with none are left out. */
export function crawlErrorsByType(days: readonly BingCrawlDay[]): { key: string; label: string; count: number }[] {
  return CRAWL_ERROR_TYPES.map((t) => ({ key: String(t.key), label: t.label, count: days.reduce((s, d) => s + (Number(d[t.key]) || 0), 0) }))
    .filter((t) => t.count > 0)
    .sort((a, b) => b.count - a.count);
}

/** How many URLs carry each issue word ("Not found (4xx)" …), most first. */
export function issuesByWord(issues: readonly BingCrawlIssue[]): { word: string; urls: number }[] {
  const counts = new Map<string, number>();
  for (const i of issues) for (const w of i.issues) counts.set(w, (counts.get(w) ?? 0) + 1);
  return [...counts].map(([word, urls]) => ({ word, urls })).sort((a, b) => b.urls - a.urls || a.word.localeCompare(b.word));
}

const BING_FAILED = "Bing's crawl data couldn't be loaded.";

export function useBingMetrics() {
  return useSiteQuery<BingMetricsResponse>((site) => `/api/bing/metrics?property=${encodeURIComponent(site)}`, BING_FAILED);
}

export function BingIndexPanel({ google }: { google: { indexed: number; universe: number; notIndexed: number; coveragePct: number } }) {
  const { data, problem, loading } = useBingMetrics();
  const state = bingStateOf(problem);
  const days = useMemo(() => data?.crawl.days ?? [], [data]);
  const errors = useMemo(() => crawlErrorsByType(days), [days]);
  const words = useMemo(() => issuesByWord(data?.crawlIssues ?? []), [data]);
  const points = useMemo(() => days.map((d) => ({ date: d.date, bing: d.inIndex })), [days]);

  if (!data) {
    if (loading) return null;
    if (state) return <BingStateNotice compact onlyGoogle={false} state={state} />;
    return problem ? <p className="text-xs text-ink2">{problem.text}</p> : null;
  }

  const latest = data.crawl.latest;
  const first = days.find((d) => d.inIndex > 0) ?? null;
  const change = latest && first ? latest.inIndex - first.inIndex : null;
  const mostErrors = Math.max(1, ...errors.map((e) => e.count));

  return (
    <Panel
      title="Google and Bing indexes"
      subtitle={
        <span className="inline-flex flex-wrap items-center gap-x-1">
          Google from the URL Inspection API; Bing from its crawl stats for
          <Site site={data.bingSite} size={12}>
            {data.bingSite.replace(/^https?:\/\//, "").replace(/\/$/, "")}
          </Site>
          over the last 6 months
        </span>
      }
      label="Google and Bing indexes"
    >
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-px bg-line">
        <section aria-label="Google's coverage" className="flex min-w-0 flex-col gap-2 bg-panel px-4 py-3 text-xs">
          <EngineMark engine="google" className="font-medium text-ink" />
          <dl className="grid grid-cols-3 gap-2">
            <Stat label="Indexed" value={formatNumber(google.indexed)} />
            <Stat label="Not indexed" value={formatNumber(google.notIndexed)} />
            <Stat label="Coverage" value={`${Math.round(10 * google.coveragePct) / 10}%`} />
          </dl>
          <p className="text-[11px] leading-4 text-ink2">Of {formatNumber(google.universe)} pages found in your sitemaps and Search Console.</p>
        </section>
        <section aria-label="Bing's index" data-bing-index className="flex min-w-0 flex-col gap-2 bg-panel px-4 py-3 text-xs">
          <EngineMark engine="bing" className="font-medium text-ink" />
          <dl className="grid grid-cols-3 gap-2">
            <Stat label="In Bing's index" value={latest ? formatNumber(latest.inIndex) : "—"} />
            <Stat label="6-month change" value={change === null ? "—" : `${change > 0 ? "+" : change < 0 ? "−" : ""}${formatNumber(Math.abs(change))}`} />
            <Stat label="Crawl issues" value={formatNumber(data.crawlIssues.length)} />
          </dl>
          {points.length > 1 ? (
            <ShareArea points={points} series={[BING_SERIES]} absolute label="Pages in Bing's index, day by day" unit="pages" height={120} />
          ) : (
            <p className="text-ink2">Bing hasn&apos;t sent crawl stats for this site yet.</p>
          )}
        </section>
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-px border-t border-line bg-line">
        <section aria-label="Bing's crawl errors by type" className="min-w-0 bg-panel px-4 py-3 text-xs">
          <h3 className="mb-2 flex items-center gap-1.5 font-medium text-ink">
            <EngineMark engine="bing" showName={false} size={12} /> Crawl errors by type, last 6 months
          </h3>
          {errors.length ? (
            <ul className="flex flex-col gap-1.5">
              {errors.map((e) => (
                <li key={e.key} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5">
                  <span className="truncate text-ink2">{e.label}</span>
                  <span className="tabular-nums">{formatNumber(e.count)}</span>
                  <span className="col-span-2">
                    <Meter share={e.count / mostErrors} color={ENGINE_COLOR.bing} className="h-1" />
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-ink2">No crawl errors in the last 6 months.</p>
          )}
        </section>
        <section aria-label="Bing's crawl issues" className="min-w-0 bg-panel px-4 py-3 text-xs">
          <h3 className="mb-2 flex items-center gap-1.5 font-medium text-ink">
            <EngineMark engine="bing" showName={false} size={12} /> {formatNumber(data.crawlIssues.length)} {data.crawlIssues.length === 1 ? "URL" : "URLs"} with crawl issues now
          </h3>
          {words.length ? (
            <ul className="flex flex-col gap-1">
              {words.map((w) => (
                <li key={w.word} className="flex justify-between gap-3">
                  <span className="min-w-0 truncate text-ink2">{w.word}</span>
                  <span className="shrink-0 tabular-nums">
                    {formatNumber(w.urls)} {w.urls === 1 ? "URL" : "URLs"}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-ink2">Bing lists no crawl issues for this site.</p>
          )}
        </section>
      </div>
    </Panel>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-[5px] bg-raise px-2 py-1.5">
      <dt className="truncate text-[11px] text-ink2">{label}</dt>
      <dd className="text-[15px] font-semibold tabular-nums text-ink">{value}</dd>
    </div>
  );
}
