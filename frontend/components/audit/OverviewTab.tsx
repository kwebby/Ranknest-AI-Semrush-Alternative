"use client";

import { Meter, Panel } from "@/components/reports/kit";
import { RowActions } from "@/components/actions/RowActions";
import { StatusMark } from "@/components/v2/StatusMark";
import { compactNumber, formatNumber } from "@/lib/gsc/core";
import { BUCKET_LABELS, formatDuration, issueRowItem } from "./AuditParts";
import { CoreWebVitals } from "./CoreWebVitals";
import { BUCKETS, ScoreRing, ScoreRows, SEVERITIES, SEVERITY, SeverityMark, geoWord, gradeTone, pluralOf, reachOf, scoreTone } from "./reportParts";
import { useReport, type AuditTabKey } from "./reportState";

/**
 * The Overview section: both scores, the crawled pages by status, per-category scores, Core Web
 * Vitals and the top seven issues. Three of the four small tiles open the section with the detail.
 *
 * Every row of cards wraps by its own width, not the window's, because the details panel and the
 * sidebar take some of it.
 */

const COUNTS = { error: "errors", warning: "warnings", notice: "notices" } as const;
const TILE = "flex min-w-0 flex-col gap-1 rounded-lg border border-line bg-panel px-4 py-3 text-left";

export function OverviewTab() {
  const { report, openSection, pick, pickedKey } = useReport();
  const top = report.hints.slice(0, 7);
  const most = Math.max(1, report.pagesCrawled);
  const blocked = report.aiBots.filter((bot) => !bot.allowed && bot.critical).length;
  const tiles: { section: AuditTabKey; label: string; value: number }[] = [
    { section: "links", label: "Orphan pages", value: report.internalLinks.orphans },
    { section: "js", label: "JS-only content", value: report.jsDiff.affected },
    { section: "geo", label: "AI bots blocked", value: blocked },
  ];

  return (
    <>
      {/* All three fit side by side even in the smallest window. */}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(224px,100%),1fr))] gap-3">
        <section aria-label="Scores" className="flex items-center justify-around gap-3 rounded-lg border border-line bg-panel px-4 py-3.5">
          <ScoreRing size={88} value={report.siteHealth} label="Site Health" word={report.grade} tone={gradeTone(report.grade)} />
          <ScoreRing size={88} value={report.geoScore} label="GEO Score" word={geoWord(report.geoScore)} tone={scoreTone(report.geoScore)} />
        </section>

        <section aria-label="Crawled Pages" className="flex flex-col gap-2.5 rounded-lg border border-line bg-panel px-4 py-3.5 text-xs">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="font-semibold text-ink">Crawled Pages</h2>
            <span className="font-semibold text-ink">{formatNumber(report.pagesCrawled)}</span>
          </div>
          <ul className="flex flex-col gap-2">
            {BUCKETS.map((bucket) => {
              const n = report.buckets[bucket];
              const share = n / most;
              return (
                <li key={bucket} title={`${BUCKET_LABELS[bucket]}: ${n} (${Math.round(share * 100)}%)`} className="grid grid-cols-[76px_minmax(0,1fr)_auto] items-center gap-2.5">
                  <span className="text-ink">{BUCKET_LABELS[bucket]}</span>
                  <Meter share={share} />
                  <span className="min-w-7 text-right text-ink2">{formatNumber(n)}</span>
                </li>
              );
            })}
          </ul>
        </section>

        <section aria-label="Issues found" className="flex flex-col gap-2.5 rounded-lg border border-line bg-panel px-4 py-3.5 text-xs">
          <h2 className="font-semibold text-ink">Issues found</h2>
          <dl className="flex flex-col gap-2">
            {SEVERITIES.map((sev) => (
              <div key={sev} className="flex items-center justify-between gap-2 rounded-[5px] bg-raise px-2.5 py-1.5">
                <dt>
                  <StatusMark tone={SEVERITY[sev].tone}>{SEVERITY[sev].plural}</StatusMark>
                </dt>
                <dd className="text-[16px] leading-[22px] font-semibold text-ink">{formatNumber(report.counts[COUNTS[sev]])}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>

      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-3">
        <section aria-label="SEO Category Scores" className="flex flex-col gap-3 rounded-lg border border-line bg-panel px-4 py-3.5">
          <h2 className="text-xs font-semibold text-ink">SEO Category Scores</h2>
          <ScoreRows
            color="var(--s1)"
            rows={report.categories.map((cat) => {
              const found = cat.errors + cat.warnings;
              return { label: cat.label, score: cat.score, note: found > 0 ? pluralOf(found, "issue", "issues") : undefined };
            })}
          />
        </section>
        <section aria-label="GEO Readiness by Category" className="flex flex-col gap-3 rounded-lg border border-line bg-panel px-4 py-3.5">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <h2 className="text-xs font-semibold text-ink">GEO Readiness by Category</h2>
            <span className="text-[11px] text-ink2">Weighted: {report.geoScore}/100</span>
          </div>
          <ScoreRows color="var(--s3)" rows={report.geoCategories.map((cat) => ({ label: cat.label, score: cat.score, note: `${cat.weight}%` }))} />
        </section>
      </div>

      <CoreWebVitals />

      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(150px,100%),1fr))] gap-3">
        {tiles.map((tile) => (
          <button
            key={tile.section}
            type="button"
            onClick={() => openSection(tile.section)}
            className={`${TILE} cursor-pointer hover:border-line2 hover:bg-raise focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc`}
          >
            <span className="text-[11px] leading-4 text-ink2">{tile.label}</span>
            <span className="text-[20px] leading-[26px] font-semibold text-ink">{compactNumber(tile.value)}</span>
          </button>
        ))}
        <div className={TILE}>
          <span className="text-[11px] leading-4 text-ink2">Crawl time</span>
          <span className="text-[20px] leading-[26px] font-semibold text-ink">{report.crawl.durationMs > 0 ? formatDuration(report.crawl.durationMs) : "—"}</span>
        </div>
      </div>

      <Panel
        title="Top Issues"
        actions={
          <button type="button" onClick={() => openSection("issues")} className="rn-btn rn-btn-quiet rn-btn-sm">
            View all {report.hints.length}
          </button>
        }
      >
        {top.length === 0 && <p className="px-5 py-8 text-center text-xs text-ink2">No issues found.</p>}
        <ul>
          {top.map((hint) => {
            const on = pickedKey === `issue:${hint.id}`;
            return (
              <li key={hint.id} className={`group flex items-center border-t border-line first:border-t-0 ${on ? "bg-tint" : "hover:bg-raise"}`}>
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() => pick({ kind: "issue", id: hint.id })}
                  className="flex min-h-10 min-w-0 flex-1 cursor-pointer items-center gap-3 py-2 pr-2 pl-4 text-left text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc"
                >
                  <SeverityMark sev={hint.severity} className="w-[74px] shrink-0" />
                  <span className="min-w-0 flex-1 text-ink [overflow-wrap:anywhere]">{hint.label}</span>
                  <span className="shrink-0 text-[11px] text-ink2">{reachOf(hint)}</span>
                </button>
                <RowActions item={() => issueRowItem(hint, report.target)} className="shrink-0 pr-3" />
              </li>
            );
          })}
        </ul>
      </Panel>
    </>
  );
}
