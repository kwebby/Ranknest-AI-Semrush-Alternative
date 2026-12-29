"use client";

import { useMemo } from "react";
import { Download } from "lucide-react";
import { AreaChart, PALETTE } from "@/components/charts/Viz";
import { ShareArea } from "@/components/charts/engines";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { StatusMark } from "@/components/v2/StatusMark";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { downloadCsv } from "@/lib/export";
import type { BingCrawlIssue, BingMetricsResponse, BingSitemap } from "@/lib/bing/types";
import { pagePath } from "../home";
import { dayName } from "../performance";
import { BING_SERIES, ChartCard, Panel, Tile, Tiles } from "./parts";
import { SubmitToBing, type SubmitOutcome } from "./SubmitToBing";
import { ERROR_TYPES, chartDays, crawlSummary, errorDays, fileSize, issuesCsv, plural, whole, type Suggestion } from "./bing";

/**
 * Crawl & index: six months of Bing's daily crawl (pages crawled, pages in its index, errors by type on
 * one scale), the URLs it had trouble with (the flags in words), the sitemaps it reads, the pages with
 * the most links, and Submit to Bing.
 */

const ISSUE_SORT: SortColumns<BingCrawlIssue> = {
  url: (r) => r.url,
  code: (r) => r.httpCode,
  issues: (r) => r.issues.join(", "),
  inLinks: (r) => r.inLinks,
};
const SITEMAP_SORT: SortColumns<BingSitemap> = {
  url: (r) => r.url,
  status: (r) => r.status,
  urls: (r) => r.urlCount,
  size: (r) => r.fileSize,
  crawled: (r) => r.lastCrawled ?? "",
};

const ERROR_SERIES = ERROR_TYPES.map((t, i) => ({ key: t.key, label: t.label, color: PALETTE[i] }));

/** A sitemap's status as a mark and a word. */
function SitemapStatus({ status }: { status: string }) {
  const s = status.trim();
  const tone = /success|ok|processed/i.test(s) ? "ok" : /pending|processing|queued/i.test(s) ? "mid" : /error|fail|warn/i.test(s) ? "bad" : "off";
  return <StatusMark tone={tone}>{s || "Unknown"}</StatusMark>;
}

const dateOrDash = (iso: string | null) => (iso ? dayName(iso.slice(0, 10), false) : "—");

export function BingCrawl({
  bing,
  suggestions,
  send,
  onSent,
}: {
  bing: BingMetricsResponse;
  suggestions: Suggestion[];
  send: (urls: string[]) => Promise<SubmitOutcome>;
  onSent?: (outcome: SubmitOutcome) => void;
}) {
  const days = bing.crawl.days;
  const summary = useMemo(() => crawlSummary(days), [days]);
  const errors = useMemo(() => errorDays(days), [days]);
  const issues = useTableSort(bing.crawlIssues, ISSUE_SORT);
  const sitemaps = useTableSort(bing.sitemaps, SITEMAP_SORT);
  const linked = bing.links?.pages ?? [];
  const span = days.length ? `${dayName(days[0].date)} to ${dayName(days[days.length - 1].date)}` : "no days yet";
  const name = bing.property.displayName.replace(/[^\w.-]+/g, "-");
  const crawlFailed = bing.failed.includes("crawl");
  const latest = summary.latest;

  return (
    <>
      <Tiles label="Crawl and index">
        <Tile label="Crawled pages" mark={<BrandIcon name="bing" size={14} showTitle={false} />} value={latest ? whole(latest.crawled) : "—"} under={latest ? `${dayName(latest.date)} · ${whole(summary.recent.crawled)} in ${summary.recent.days} days` : "No crawl days"} />
        <Tile
          label="In Bing's index"
          value={latest ? whole(latest.inIndex) : "—"}
          under={summary.indexFrom !== null && summary.indexTo !== null ? `${summary.indexTo >= summary.indexFrom ? "Up" : "Down"} ${whole(Math.abs(summary.indexTo - summary.indexFrom))} in six months` : "—"}
        />
        <Tile label="Crawl errors" value={whole(summary.recent.errors)} under={`Last ${summary.recent.days} days`} />
        <Tile label="Blocked by robots.txt" value={whole(summary.recent.blockedByRobots)} under={`Last ${summary.recent.days} days`} />
        <Tile label="Inbound links" value={latest ? whole(latest.inLinks) : "—"} under={latest ? `Bing's count on ${dayName(latest.date)}` : "—"} />
        <Tile label="Submissions left" value={bing.quota ? whole(bing.quota.daily) : "—"} under={bing.quota ? `today · ${whole(bing.quota.monthly)} this month` : "Quota not read"} />
      </Tiles>

      {crawlFailed && (
        <p className="text-xs text-ink2">
          <StatusMark tone="mid" wrap>
            Bing&apos;s crawl stats couldn&apos;t be read this time. Refresh to try again.
          </StatusMark>
        </p>
      )}

      <div className="flex flex-wrap gap-3">
        <ChartCard id="bing-crawled" className="flex-[1_1_320px]" title="Pages crawled per day" note={span}>
          <AreaChart points={chartDays(days)} series={[{ key: "crawled", label: "Crawled pages", color: BING_SERIES.color }]} height={160} />
        </ChartCard>
        <ChartCard id="bing-index" className="flex-[1_1_320px]" title="Pages in Bing's index" note={span}>
          <AreaChart points={chartDays(days)} series={[{ key: "inIndex", label: "Pages in the index", color: BING_SERIES.color }]} height={160} />
        </ChartCard>
      </div>

      <div className="flex flex-wrap items-stretch gap-3">
        <ChartCard id="bing-errors" className="flex-[1_1_380px]" title="Crawl errors by type" note={`Per day, stacked on one scale · ${span}`}>
          <ShareArea points={errors} series={ERROR_SERIES} absolute label="Bing crawl errors per day, by type" unit="errors" height={190} />
        </ChartCard>
        <Panel
          title="Crawl issues"
          note={plural(bing.crawlIssues.length, "URL")}
          className="flex-[1_1_440px]"
          bodyClassName="max-h-[300px] overflow-y-auto"
          extra={
            bing.crawlIssues.length > 0 && (
              <button type="button" onClick={() => { const c = issuesCsv(bing); downloadCsv(`${name}-bing-crawl-issues`, c.headers, c.rows); }} className="rn-btn rn-btn-sm rn-btn-quiet">
                <Download aria-hidden /> CSV
              </button>
            )
          }
        >
          <div className="overflow-x-auto">
            <table className="rn-tbl min-w-[520px]">
              <thead>
                <tr>
                  <SortableTh sort={issues} col="url">URL</SortableTh>
                  <SortableTh sort={issues} col="code" align="right" className="text-right">HTTP</SortableTh>
                  <SortableTh sort={issues} col="issues">Issues</SortableTh>
                  <SortableTh sort={issues} col="inLinks" align="right" className="text-right">Links in</SortableTh>
                </tr>
              </thead>
              <tbody>
                {issues.rows.map((i) => (
                  <tr key={i.url}>
                    <td className="max-w-[260px]">
                      <a href={i.url} target="_blank" rel="noreferrer" title={i.url} className="flex max-w-full items-center gap-1.5 text-ink hover:text-acc-ink">
                        <SiteIcon site={i.url} size={14} />
                        <span className="truncate">{pagePath(i.url)}</span>
                      </a>
                    </td>
                    <td className="text-right tabular-nums">{i.httpCode || "—"}</td>
                    <td>
                      <StatusMark tone={i.flags & (4 | 8 | 32 | 64 | 128 | 256) ? "bad" : "mid"} wrap>
                        {i.issues.join(", ") || "No issue named"}
                      </StatusMark>
                    </td>
                    <td className="text-right tabular-nums">{whole(i.inLinks)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {bing.crawlIssues.length === 0 && <p className="px-4 py-8 text-center text-xs text-ink2">{bing.failed.includes("crawlIssues") ? "Bing's crawl issues couldn't be read this time." : "Bing reports no crawl issues."}</p>}
        </Panel>
      </div>

      <div className="flex flex-wrap items-stretch gap-3">
        <Panel title="Sitemaps" note={plural(bing.sitemaps.length, "sitemap")} className="flex-[1_1_440px]" bodyClassName="max-h-[280px] overflow-y-auto">
          <div className="overflow-x-auto">
            <table className="rn-tbl min-w-[540px]">
              <thead>
                <tr>
                  <SortableTh sort={sitemaps} col="url">Sitemap</SortableTh>
                  <SortableTh sort={sitemaps} col="status">Status</SortableTh>
                  <SortableTh sort={sitemaps} col="urls" align="right" className="text-right">URLs</SortableTh>
                  <SortableTh sort={sitemaps} col="size" align="right" className="text-right">Size</SortableTh>
                  <SortableTh sort={sitemaps} col="crawled" align="right" className="text-right">Last read</SortableTh>
                </tr>
              </thead>
              <tbody>
                {sitemaps.rows.map((s) => (
                  <tr key={s.url}>
                    <td className="max-w-[240px]">
                      <a href={s.url} target="_blank" rel="noreferrer" title={`${s.url}${s.submitted ? `, submitted ${dateOrDash(s.submitted)}` : ""}`} className="flex max-w-full items-center gap-1.5 text-ink hover:text-acc-ink">
                        <SiteIcon site={s.url} size={14} />
                        <span className="truncate">{pagePath(s.url)}</span>
                      </a>
                    </td>
                    <td>
                      <SitemapStatus status={s.status} />
                    </td>
                    <td className="text-right tabular-nums">{whole(s.urlCount)}</td>
                    <td className="text-right tabular-nums">{fileSize(s.fileSize)}</td>
                    <td className="text-right tabular-nums">{dateOrDash(s.lastCrawled)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {bing.sitemaps.length === 0 && <p className="px-4 py-8 text-center text-xs text-ink2">{bing.failed.includes("sitemaps") ? "Bing's sitemaps couldn't be read this time." : "No sitemaps are submitted to Bing for this site."}</p>}
        </Panel>
        <Panel
          title="Pages with the most links"
          note={bing.links ? (bing.links.totalPages > 1 ? `Bing's first page of ${whole(bing.links.totalPages)}` : "From Bing") : "Not read"}
          className="flex-[1_1_320px]"
          bodyClassName="max-h-[280px] overflow-y-auto"
        >
          <div className="overflow-x-auto">
            <table className="rn-tbl min-w-[300px]">
              <thead>
                <tr>
                  <th scope="col">Page</th>
                  <th scope="col" className="text-right">Links</th>
                </tr>
              </thead>
              <tbody>
                {linked.map((l) => (
                  <tr key={l.url}>
                    <td className="max-w-[260px]">
                      <a href={l.url} target="_blank" rel="noreferrer" title={l.url} className="flex max-w-full items-center gap-1.5 text-ink hover:text-acc-ink">
                        <SiteIcon site={l.url} size={14} />
                        <span className="truncate">{pagePath(l.url)}</span>
                      </a>
                    </td>
                    <td className="text-right tabular-nums">{whole(l.count)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {linked.length === 0 && <p className="px-4 py-8 text-center text-xs text-ink2">{bing.failed.includes("links") ? "Bing's link counts couldn't be read this time." : "Bing lists no links yet."}</p>}
        </Panel>
      </div>

      <SubmitToBing bingSite={bing.bingSite} quota={bing.quota} suggestions={suggestions} send={send} onSent={onSent} />
    </>
  );
}
