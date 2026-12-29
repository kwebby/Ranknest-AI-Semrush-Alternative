"use client";

import { Fragment, useState, type ReactNode } from "react";
import { AtSign, ChevronDown, ChevronRight, ExternalLink, FileText, GitCompareArrows, LoaderCircle, Plus, X } from "lucide-react";
import { RowActions, RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import type { RowActionItem } from "@/components/actions/actionItems";
import { OTHER, PALETTE } from "@/components/charts/Viz";
import { Figure, Figures, Meter } from "@/components/reports/kit";
import { SiteInput } from "@/components/settings/primitives";
import { ExportMenu } from "@/components/ui/ExportMenu";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { Site, SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { compact, normalizeDomain } from "@/lib/geo/aivis-demo";
import type { AiVisCompare, AiVisCompareRow, AiVisMentionKeyword, AiVisReport, AiVisSovRow, AiVisTopPage } from "@/lib/geo/types";
import { Empty, Panel, ShareBar, btnGhost, btnPrimary, pickCls, rowOn } from "../track/ui";
import { MonthRow, MonthlyChart } from "./MonthlyChart";
import { PlatformLabel, type PickedRow, type Picking } from "./parts";
import { shareSlices } from "./weeks";

/**
 * The saved report's tabs: its totals, the keywords that cite you, the share of voice, the pages cited,
 * and the comparison with competitors. The database's answers are to public questions, so the sites
 * and pages in them may show their own icons. Only Compare can spend, and its button asks first.
 *
 * The totals and the keywords also show what the user's own keyword checks and searches found (./CheckFinds):
 * an answer that cites the site is a mention, whether or not it names the brand.
 */

const percent = (share: number) => `${Math.round(100 * share)}%`;
const OPEN = "rounded-sm text-ink2 hover:text-acc-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";

/** Month-over-month change of the last complete month (ignores a half-filled tail). */
function audienceDelta(report: AiVisReport): number {
  let volumes = report.trend.map((t) => t.volume);
  if (volumes.length < 2) return 0;
  const peak = Math.max(1, ...volumes.slice(0, -1));
  if (volumes[volumes.length - 1] < 0.4 * peak) volumes = volumes.slice(0, -1);
  if (volumes.length < 2) return 0;
  const last = volumes[volumes.length - 1];
  const prev = volumes[volumes.length - 2] || 1;
  return Math.max(-99, Math.min(999, Math.round(((last - prev) / prev) * 100)));
}

const alongside = (report: AiVisReport) => report.coMentions.filter((c) => !c.isYou).slice(0, 6);

/** The whole report as something to keep, copy or ask about. */
function reportItem(report: AiVisReport): RowActionItem {
  const delta = audienceDelta(report);
  return {
    source: "AI visibility",
    title: `${report.brand} (${report.domain})`,
    fields: [
      ["AI Visibility Score", report.score],
      ["Mentions", report.mentions],
      ["Citations", report.citations],
      ["Cited Pages", report.citedPages],
      ["Monthly Audience", `${compact(report.audience)}${delta ? ` (${delta > 0 ? "+" : ""}${delta}% MoM)` : ""}`],
      ["Rank among cited domains", report.rank ? `#${report.rank}` : null],
      ["Share of citations", percent(report.sovShare)],
      ["Distribution by LLM", report.platforms.map((p) => `${p.platform} ${compact(p.mentions)}`).join(", ")],
      ["Brands AI names alongside you", alongside(report).map((c) => c.brand).join(", ")],
      ["Location", `${report.locationName} · ${report.languageCode}`],
    ],
  };
}

export const reportPick = (report: AiVisReport, demo: boolean): PickedRow => ({ id: "report", kind: demo ? "Sample report" : "Report summary", item: reportItem(report), site: report.domain });

/** "2026-10" as a month's numbers. Null when it isn't a month. */
function monthOf(point: { date: string; volume: number }) {
  const [year, month] = point.date.split("-").map(Number);
  return year && month >= 1 && month <= 12 ? { year, month, value: point.volume } : null;
}

function Bars({ title, note, empty, rows }: { title: string; note?: string; empty: string; rows: { key: string; label: ReactNode; value: string; n: number; you?: boolean }[] }) {
  const most = Math.max(1e-9, ...rows.map((r) => r.n));
  return (
    <Panel title={title}>
      <div className="flex flex-col gap-2.5 px-4 py-3 text-xs">
        {rows.length ? (
          <ul className="flex flex-col gap-2.5">
            {rows.map((r) => (
              <li key={r.key} className="flex flex-col gap-1">
                <span className="flex items-center justify-between gap-2">
                  <span className={`min-w-0 truncate text-ink ${r.you ? "font-semibold" : ""}`}>{r.label}</span>
                  <span className="shrink-0 text-ink tabular-nums">{r.value}</span>
                </span>
                <Meter share={r.n / most} color={r.you ? "var(--acc)" : "var(--s1)"} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="py-4 text-center text-ink2">{empty}</p>
        )}
        {note && <p className="text-[11px] leading-4 text-ink2">{note}</p>}
      </div>
    </Panel>
  );
}

export function OverviewTab({ report, demo, picked, onPick, more }: { report: AiVisReport; demo: boolean; /** What your own checks found on top (./CheckFinds CheckFindsLine). */ more?: ReactNode } & Picking) {
  const delta = audienceDelta(report);
  const months = report.trend.flatMap((t) => monthOf(t) ?? []);
  const on = picked === "report";

  return (
    <>
      <Figures label="Report totals">
        <Figure label="AI Visibility Score" hint="0–100 citation dominance">
          {report.score}
        </Figure>
        <Figure label="Mentions" hint="prompts mentioning the brand">
          {compact(report.mentions)}
        </Figure>
        <Figure label="Citations" hint="answers citing your domain">
          {compact(report.citations)}
        </Figure>
        <Figure label="Cited Pages" hint="your pages AI cites">
          {report.citedPages}
        </Figure>
        <Figure
          label="Monthly Audience"
          hint="AI search volume reached"
          tag={
            delta !== 0 && (
              <span className={`text-[11px] font-medium whitespace-nowrap ${delta > 0 ? "text-acc-ink" : "text-bad"}`} title="Compared with the month before">
                <span aria-hidden>{delta > 0 ? "▲" : "▼"}</span>
                <span className="sr-only">{delta > 0 ? "Up" : "Down"}</span> {Math.abs(delta)}%
              </span>
            )
          }
        >
          {compact(report.audience)}
        </Figure>
      </Figures>
      {more}

      <div className="flex flex-wrap items-start gap-3">
        <Panel className="flex-[3_1_440px]" title="AI search volume reached" action={<span className="text-[11px] text-ink2">monthly, across prompts that mention {report.brand}</span>}>
          {months.length < 2 ? (
            <p className="px-4 py-10 text-center text-xs text-ink2">Not enough trend data yet</p>
          ) : (
            <>
              <div className="px-4 pt-3 pb-1">
                <MonthlyChart height={190} label={`AI search volume reached each month, across prompts that mention ${report.brand}`} unit="AI search volume" series={[{ key: "volume", label: "AI search volume", color: "var(--s1)", points: months }]} />
              </div>
              <div className="border-t border-line">
                <MonthRow label="AI search volume reached" months={months} />
              </div>
            </>
          )}
        </Panel>

        <section aria-labelledby="aivis-score" className={`flex min-w-0 flex-[1_1_240px] flex-col gap-2 rounded-lg border bg-panel px-4 py-3 text-xs ${on ? "border-acc" : "border-line"}`}>
          <div className="flex items-start justify-between gap-2">
            <h2 id="aivis-score" className="min-w-0 font-semibold text-ink">
              <button type="button" aria-pressed={on} onClick={() => onPick(reportPick(report, demo))} className={`flex items-start gap-1.5 ${pickCls}`}>
                <SiteIcon site={report.domain} className="mt-px" />
                <span className="min-w-0">
                  {report.brand} ({report.domain})
                </span>
              </button>
            </h2>
            <RowActions alwaysVisible className="-mt-1.5 -mr-2" item={() => reportItem(report)} />
          </div>
          <p>
            <span className="text-[20px] leading-[26px] font-semibold text-ink tabular-nums">{report.score}</span> <span className="text-ink2">of 100</span>
          </p>
          <span role="img" aria-label={`Visibility score: ${report.score} of 100`}>
            <Meter share={report.score / 100} color="var(--acc)" />
          </span>
          <p className="text-[13px] leading-5 text-ink">
            {report.rank ? (
              <>
                <b>{report.brand}</b> ranks <b>#{report.rank}</b> among domains AI cites for this topic
              </>
            ) : (
              <>{report.brand} isn’t among the top cited domains for this topic yet</>
            )}
          </p>
          <p className="text-ink2">{percent(report.sovShare)} share of citations</p>
        </section>
      </div>

      <div className="grid grid-cols-[repeat(auto-fit,minmax(230px,1fr))] items-start gap-3">
        <Bars
          title="Distribution by LLM"
          empty="No platform data"
          note="Index covers Google AI Overviews & ChatGPT (US)."
          rows={report.platforms.map((p) => ({ key: p.key, label: <PlatformLabel label={p.platform} />, value: compact(p.mentions), n: p.mentions }))}
        />
        <Bars
          title="Share of voice"
          empty="No cited domains yet"
          rows={report.sov.slice(0, 8).map((s) => ({ key: s.domain, label: <Site site={s.domain}>{`${s.domain}${s.isYou ? " (you)" : ""}`}</Site>, value: percent(s.share), n: s.share, you: s.isYou }))}
        />
        <Bars title="Brands AI names alongside you" empty="No co-mentions" rows={alongside(report).map((c) => ({ key: c.brand, label: c.brand, value: compact(c.mentions), n: c.mentions }))} />
      </div>
    </>
  );
}

/** The cited page as the table prints it: the path, "/" for the home page. */
const pagePath = (url: string) => (url ? url.replace(/^https?:\/\/[^/]+/, "") || "/" : null);

const KEYWORD_SORT: SortColumns<AiVisMentionKeyword> = {
  keyword: (k) => k.keyword,
  platform: (k) => k.platform,
  position: { value: (k) => k.position, first: "asc" },
  volume: (k) => k.volume,
  page: (k) => pagePath(k.citedUrl),
};

export function MentionKeywordsTab({
  report,
  picked,
  onPick,
  checks,
  checksFound,
}: {
  report: AiVisReport;
  /** The keywords your own checks and searches find you cited in (./CheckFinds CheckCitedKeywords), below the report's. */
  checks?: ReactNode;
  /** How many those are (null while loading). */
  checksFound?: number | null;
} & Picking) {
  const keywords = report.mentionKeywords;
  const sort = useTableSort(keywords, KEYWORD_SORT);

  if (!keywords.length)
    return (
      <>
        {checksFound ? (
          <p className="rounded-lg border border-line bg-panel px-4 py-2 text-xs text-ink2">
            The AI mentions database report has no keywords where <Site site={report.domain} size={14} className="align-bottom font-medium text-ink" /> is cited. Your own checks and searches found the ones below.
          </p>
        ) : (
          <Empty icon={<AtSign />} title="No AI mention keywords">
            No AI mention keywords found where <Site site={report.domain} size={14} className="align-bottom font-medium text-ink" /> is cited. As the domain earns more citations, the queries it appears in will show up here.
          </Empty>
        )}
        {checks}
      </>
    );

  const item = (k: AiVisMentionKeyword): RowActionItem => ({
    source: "AI visibility",
    title: k.keyword,
    fields: [
      ["Cited domain", report.domain],
      ["Platform", k.platform],
      ["Position", k.position != null ? `#${k.position}` : null],
      ["AI volume", compact(k.volume)],
      ["Cited page", pagePath(k.citedUrl)],
    ],
    url: k.citedUrl,
  });

  return (
    <>
      <Panel
        title={
          <span className="inline-flex max-w-full flex-wrap items-center gap-x-1.5">
            Keywords where <Site site={report.domain} /> is cited
          </span>
        }
        action={
          <>
            <span className="text-[11px] text-ink2">the queries AI answers using your domain as a source</span>
            <ExportMenu
              name="ai-visibility-mention-keywords"
              getData={() => ({
                headers: ["Keyword", "Platform", "Position", "AI volume", "Cited URL"],
                rows: keywords.map((k) => [k.keyword, k.platform, k.position ?? "", k.volume, k.citedUrl]),
              })}
            />
          </>
        }
      >
        <div className="overflow-x-auto">
          <table className="rn-tbl min-w-[720px]">
            <thead>
              <tr>
                <SortableTh sort={sort} col="keyword">Keyword / prompt</SortableTh>
                <SortableTh sort={sort} col="platform">Platform</SortableTh>
                <SortableTh sort={sort} col="position" align="right" className="text-right">Position</SortableTh>
                <SortableTh sort={sort} col="volume" align="right" className="text-right">AI volume</SortableTh>
                <SortableTh sort={sort} col="page">Cited page</SortableTh>
                <RowActionsHeader />
              </tr>
            </thead>
            <tbody>
              {sort.rows.map((k) => {
                const id = `keyword:${k.platform}:${k.keyword}`;
                const on = picked === id;
                return (
                  <tr key={id} className={`group ${on ? rowOn : ""}`}>
                    <td className="min-w-[200px]">
                      <button type="button" aria-pressed={on} onClick={() => onPick({ id, kind: "Keyword", item: item(k) })} className={pickCls}>
                        <SiteText untrusted>{k.keyword}</SiteText>
                      </button>
                    </td>
                    <td>
                      <PlatformLabel label={k.platform} />
                    </td>
                    <td className="text-right font-medium tabular-nums">{k.position != null ? `#${k.position}` : "—"}</td>
                    <td className="text-right tabular-nums">{compact(k.volume)}</td>
                    <td className="max-w-[260px]">
                      {k.citedUrl ? (
                        <a href={k.citedUrl} target="_blank" rel="noopener noreferrer" title={k.citedUrl} className={`inline-flex max-w-full items-center gap-1.5 ${OPEN}`}>
                          <SiteIcon site={k.citedUrl} size={14} />
                          <span className="truncate">{pagePath(k.citedUrl)}</span>
                          <ExternalLink aria-hidden className="size-3 shrink-0" />
                        </a>
                      ) : (
                        "—"
                      )}
                    </td>
                    <RowActionsCell item={() => item(k)} />
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>
      {checks}
    </>
  );
}

// The rank sorts #1-first, like the positions elsewhere on the page.
const SOV_SORT: SortColumns<AiVisSovRow> = {
  rank: { value: (r) => r.rank, first: "asc" },
  domain: (r) => r.domain,
  mentions: (r) => r.mentions,
  volume: (r) => r.volume,
  share: (r) => r.share,
};

/** The citation shares as a ring, with the same shares as the table. Yours is marked in words. */
function ShareRing({ rows }: { rows: AiVisSovRow[] }) {
  const slices = shareSlices(rows);
  if (!slices.length) return <p className="py-6 text-center text-ink2">No cited domains yet</p>;
  const others = rows.length - slices.filter((s) => s.domain).length;
  const name = (s: (typeof slices)[number]) => (s.domain ? `${s.domain}${s.isYou ? " (you)" : ""}` : others > 0 ? "Other sites" : "Sites not listed");
  const color = (s: (typeof slices)[number], i: number) => (s.domain ? PALETTE[i] : OTHER);
  return (
    <div className="flex items-center gap-4">
      <svg role="img" aria-label={slices.map((s) => `${name(s)} ${percent(s.share)}`).join(", ")} viewBox="0 0 42 42" width={104} height={104} className="shrink-0 -rotate-90">
        {slices.map((s, i) => (
          <circle key={name(s)} cx={21} cy={21} r={16} pathLength={100} fill="none" strokeWidth={7} stroke={color(s, i)} strokeDasharray={`${Math.max(0.4, s.share * 100 - (slices.length > 1 ? 0.8 : 0))} 100`} strokeDashoffset={-s.from * 100}>
            <title>{`${name(s)}: ${percent(s.share)}`}</title>
          </circle>
        ))}
      </svg>
      <ul className="flex min-w-0 flex-1 flex-col gap-1">
        {slices.map((s, i) => (
          <li key={name(s)} className="flex items-center justify-between gap-2 text-[11px] leading-4">
            <span className="flex min-w-0 items-center gap-1.5">
              <span aria-hidden className="size-[9px] shrink-0 rounded-sm" style={{ backgroundColor: color(s, i) }} />
              {s.domain ? (
                <Site site={s.domain} size={14} className={s.isYou ? "font-semibold" : ""}>
                  {name(s)}
                </Site>
              ) : (
                name(s)
              )}
            </span>
            <span className="shrink-0 tabular-nums">{percent(s.share)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ShareOfVoiceTab({ report, picked, onPick }: { report: AiVisReport } & Picking) {
  const rows = report.sov;
  const sort = useTableSort(rows, SOV_SORT);
  const most = Math.max(0, ...rows.map((r) => r.share));
  const item = (row: AiVisSovRow): RowActionItem => ({
    source: "AI visibility",
    title: row.domain,
    fields: [
      ["Brand / topic", report.brand],
      ["Rank", `#${row.rank}`],
      ["Mentions", compact(row.mentions)],
      ["AI volume", compact(row.volume)],
      ["Share", percent(row.share)],
      ["You", row.isYou || null],
    ],
    url: `https://${row.domain}`,
  });

  return (
    <>
      <div className="flex flex-wrap gap-3">
        <section aria-label="Your rank" className="flex flex-[1_1_170px] flex-col gap-1 rounded-lg border border-line bg-panel px-4 py-3 text-xs">
          <h2 className="text-[11px] text-ink2">Your rank</h2>
          <p className="text-[20px] leading-[26px] font-semibold text-ink">{report.rank ? `#${report.rank}` : "—"}</p>
          <p className="text-ink2">of domains AI cites for “{report.brand}”</p>
        </section>
        <section aria-label="Your citation share" className="flex flex-[1_1_170px] flex-col gap-1 rounded-lg border border-line bg-panel px-4 py-3 text-xs">
          <h2 className="text-[11px] text-ink2">Your citation share</h2>
          <p className="text-[20px] leading-[26px] font-semibold text-ink">{percent(report.sovShare)}</p>
          <p className="text-ink2">{compact(report.citations)} of cited-domain mentions</p>
        </section>
        <section aria-label="Citation share" className="flex min-w-0 flex-[2_1_360px] flex-col gap-2 rounded-lg border border-line bg-panel px-4 py-3 text-xs">
          <h2 className="font-semibold text-ink">Citation share</h2>
          <ShareRing rows={rows} />
        </section>
      </div>

      <Panel
        title="Most-cited domains for this topic"
        action={
          <ExportMenu
            name="ai-visibility-share-of-voice"
            getData={() => ({
              headers: ["Rank", "Domain", "Mentions", "AI volume", "Share"],
              rows: rows.map((r) => [r.rank, r.domain, r.mentions, r.volume, percent(r.share)]),
            })}
          />
        }
      >
        <div className="overflow-x-auto">
          <table className="rn-tbl min-w-[640px]">
            <thead>
              <tr>
                <SortableTh sort={sort} col="rank">
                  <span aria-hidden>#</span>
                  <span className="sr-only">Rank</span>
                </SortableTh>
                <SortableTh sort={sort} col="domain">Domain</SortableTh>
                <SortableTh sort={sort} col="mentions" align="right" className="text-right">Mentions</SortableTh>
                <SortableTh sort={sort} col="volume" align="right" className="text-right">AI volume</SortableTh>
                <SortableTh sort={sort} col="share">Share</SortableTh>
                <RowActionsHeader />
              </tr>
            </thead>
            <tbody>
              {sort.rows.map((row) => {
                const id = `domain:${row.domain}`;
                const on = picked === id;
                return (
                  <tr key={row.domain} className={`group ${on ? rowOn : ""}`}>
                    <td className="text-ink2 tabular-nums">{row.rank}</td>
                    <td className="min-w-[200px]">
                      <span className="flex items-center gap-1.5">
                        <button type="button" aria-pressed={on} onClick={() => onPick({ id, kind: "Cited site", item: item(row), site: row.domain })} className={`${pickCls} ${row.isYou ? "font-semibold" : ""}`}>
                          <Site site={row.domain} wrap />
                        </button>
                        {row.isYou && <span className="rn-tag border-acc">You</span>}
                        <a href={`https://${row.domain}`} target="_blank" rel="noopener noreferrer" aria-label={`Open ${row.domain}`} title="Open site" className={OPEN}>
                          <ExternalLink aria-hidden className="size-3" />
                        </a>
                      </span>
                    </td>
                    <td className="text-right font-medium tabular-nums">{compact(row.mentions)}</td>
                    <td className="text-right tabular-nums">{compact(row.volume)}</td>
                    <td>
                      <span className="flex items-center gap-2">
                        <span className="w-32">
                          <ShareBar value={row.share} you={row.isYou} max={most} />
                        </span>
                        <span className="tabular-nums">{percent(row.share)}</span>
                      </span>
                    </td>
                    <RowActionsCell item={() => item(row)} />
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>
    </>
  );
}

const PAGE_SORT: SortColumns<AiVisTopPage> = {
  page: (p) => p.url.replace(/^https?:\/\//, ""),
  prompts: (p) => p.prompts.length || null,
  mentions: (p) => p.mentions,
  volume: (p) => p.volume,
};

export function CitedPagesTab({ report, picked, onPick }: { report: AiVisReport } & Picking) {
  const pages = report.topPages;
  const mine = pages.filter((p) => p.isYou).length;
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const sort = useTableSort(pages, PAGE_SORT);

  if (!pages.length)
    return (
      <Empty icon={<FileText />} title="No cited pages">
        No cited pages found for “{report.brand}”. Try a broader brand/topic term.
      </Empty>
    );

  const item = (page: AiVisTopPage): RowActionItem => ({
    source: "AI visibility",
    title: page.url.replace(/^https?:\/\//, ""),
    fields: [
      ["Brand / topic", report.brand],
      ["Your page", page.isYou],
      ["Prompts", page.prompts.length || null],
      ["Mentions", compact(page.mentions)],
      ["AI volume", compact(page.volume)],
    ],
    text: page.prompts.length ? `Prompts that cite this page: ${page.prompts.map((q) => `${q.question} (${compact(q.volume)} vol)`).join("; ")}` : null,
    url: page.url,
    thirdParty: !page.isYou,
  });

  return (
    <Panel
      title="Pages AI cites for this topic"
      action={
        <>
          <span className="text-[11px] text-ink2">
            {mine} yours, {pages.length - mine} from other sites · open a page to see the prompts that cite it
          </span>
          <ExportMenu
            name="ai-visibility-cited-pages"
            getData={() => ({
              headers: ["URL", "Owner", "Mentions", "AI volume", "Prompts citing"],
              rows: pages.map((p) => [p.url, p.isYou ? "you" : "other", p.mentions, p.volume, p.prompts.map((q) => q.question).join(" | ")]),
            })}
          />
        </>
      }
    >
      <div className="overflow-x-auto">
        <table className="rn-tbl min-w-[640px]">
          <thead>
            <tr>
              <SortableTh sort={sort} col="page">Page</SortableTh>
              <SortableTh sort={sort} col="prompts" align="right" className="text-right">Prompts</SortableTh>
              <SortableTh sort={sort} col="mentions" align="right" className="text-right">Mentions</SortableTh>
              <SortableTh sort={sort} col="volume" align="right" className="text-right">AI volume</SortableTh>
              <RowActionsHeader />
            </tr>
          </thead>
          <tbody>
            {sort.rows.map((page) => {
              const id = `page:${page.url}`;
              const on = picked === id;
              const isOpen = expanded.has(page.url);
              const hasPrompts = page.prompts.length > 0;
              const open = () => {
                onPick({ id, kind: "Cited page", item: item(page), site: page.url });
                if (hasPrompts)
                  setExpanded((prev) => {
                    const next = new Set(prev);
                    if (next.has(page.url)) next.delete(page.url);
                    else next.add(page.url);
                    return next;
                  });
              };
              return (
                <Fragment key={page.url}>
                  <tr className={`group ${on ? rowOn : ""}`}>
                    <td className="min-w-[280px]">
                      <span className="flex items-start gap-1.5">
                        <button type="button" aria-expanded={hasPrompts ? isOpen : undefined} aria-pressed={hasPrompts ? undefined : on} onClick={open} className={`flex min-w-0 items-start gap-1.5 ${pickCls}`}>
                          {hasPrompts ? isOpen ? <ChevronDown aria-hidden className="mt-px size-3.5 shrink-0 text-ink2" /> : <ChevronRight aria-hidden className="mt-px size-3.5 shrink-0 text-ink2" /> : <span className="w-3.5 shrink-0" />}
                          <SiteIcon site={page.url} className="mt-px" />
                          <span className="min-w-0">{page.url.replace(/^https?:\/\//, "")}</span>
                        </button>
                        {page.isYou && <span className="rn-tag border-acc">Your page</span>}
                        <a href={page.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${page.url.replace(/^https?:\/\//, "")}`} title="Open page" className={`mt-0.5 ${OPEN}`}>
                          <ExternalLink aria-hidden className="size-3" />
                        </a>
                      </span>
                    </td>
                    <td className="text-right tabular-nums">{hasPrompts ? page.prompts.length : "—"}</td>
                    <td className="text-right font-medium tabular-nums">{compact(page.mentions)}</td>
                    <td className="text-right tabular-nums">{compact(page.volume)}</td>
                    <RowActionsCell item={() => item(page)} />
                  </tr>
                  {isOpen && (
                    <tr>
                      <td colSpan={5} className="bg-sunk py-2.5! pl-10!">
                        <p className="mb-1.5 text-[11px] text-ink2">Prompts that cite this page</p>
                        <ul className="flex flex-col gap-1.5">
                          {page.prompts.map((prompt, j) => (
                            <li key={j} className="flex items-start justify-between gap-3">
                              <span className="min-w-0 [overflow-wrap:anywhere]">
                                <SiteText untrusted>{prompt.question}</SiteText>
                              </span>
                              <span className="shrink-0 text-ink2 tabular-nums">{compact(prompt.volume)} vol</span>
                            </li>
                          ))}
                        </ul>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

// Score shows "—" for a brand with no citations, so it sorts with the empty cells.
const COMPARE_SORT: SortColumns<AiVisCompareRow> = {
  domain: (r) => r.label,
  mentions: (r) => r.mentions,
  score: (r) => (r.citations > 0 ? r.score : null),
  citations: (r) => r.citations,
  audience: (r) => r.audience,
};
const NO_COMPARE_ROWS: AiVisCompareRow[] = [];
/** The most competitors one comparison takes. */
const MOST = 4;

export function CompareTab({
  report,
  compare,
  comparing,
  compareError,
  onCompare,
  picked,
  onPick,
}: {
  report: AiVisReport;
  compare: AiVisCompare | null;
  comparing: boolean;
  compareError: string | null;
  /** Asks, with the price. It doesn't compare anything by itself. */
  onCompare: (competitors: string[]) => void;
} & Picking) {
  const [competitors, setCompetitors] = useState<string[]>([]);
  const [draft, setDraft] = useState("");

  const add = () => {
    const value = normalizeDomain(draft);
    if (value && value !== normalizeDomain(report.domain) && !competitors.includes(value) && competitors.length < MOST) {
      setCompetitors((prev) => [...prev, value]);
    }
    setDraft("");
  };

  const peak = compare ? Math.max(1, ...compare.rows.map((r) => r.mentions)) : 1;
  const sort = useTableSort(compare?.rows ?? NO_COMPARE_ROWS, COMPARE_SORT);
  const item = (row: AiVisCompareRow): RowActionItem => ({
    source: "AI visibility",
    title: row.label,
    fields: [
      ["Brand", row.brand],
      ["Mentions", compact(row.mentions)],
      ["Score", row.citations > 0 ? row.score : null],
      ["Citations", compact(row.citations)],
      ["Monthly audience", compact(row.audience)],
      ["You", row.isYou || null],
    ],
  });

  return (
    <>
      <Panel title="Compare AI visibility vs competitors">
        <div className="flex flex-col gap-2.5 px-4 py-3 text-xs">
          <p className="text-ink2">
            Add up to {MOST} competitors to benchmark <Site site={report.domain} size={14} className="align-bottom font-medium text-ink" /> against them. Use the brand name (e.g. <span className="font-mono">lumeno optical</span>) for multi-word brands, or a domain.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex h-7 max-w-full items-center rounded-md border border-acc bg-tint px-2.5">
              <Site site={report.domain}>{report.domain} (you)</Site>
            </span>
            {competitors.map((c) => (
              <span key={c} className="inline-flex h-7 max-w-full items-center gap-1 rounded-md border border-line2 pr-0.5 pl-2.5">
                <Site site={c} />
                <button type="button" aria-label={`Remove ${c}`} title="Remove" onClick={() => setCompetitors((prev) => prev.filter((x) => x !== c))} className="rounded-sm p-1 text-ink2 hover:bg-raise hover:text-ink focus-visible:outline-2 focus-visible:outline-acc">
                  <X aria-hidden className="size-3" />
                </button>
              </span>
            ))}
            {competitors.length < MOST && (
              <div className="flex items-center gap-1">
                <SiteInput
                  aria-label="Competitor"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && add()}
                  placeholder="competitor.com"
                  className="w-44"
                />
                <button type="button" onClick={add} aria-label="Add competitor" title="Add competitor" className={`${btnGhost} rn-btn-icon`}>
                  <Plus aria-hidden />
                </button>
              </div>
            )}
            <button type="button" onClick={() => onCompare(competitors)} disabled={!competitors.length || comparing} className={`${btnPrimary} ml-auto`}>
              {comparing ? <LoaderCircle aria-hidden className="motion-safe:animate-spin" /> : <GitCompareArrows aria-hidden />} Compare
            </button>
          </div>
          {compareError && (
            <p className="text-danger" role="alert">
              Compare failed: {compareError}. Add valid competitor domains and try again.
            </p>
          )}
        </div>
      </Panel>

      {compare && (
        <Panel
          title="AI visibility comparison"
          action={
            <ExportMenu
              name="ai-visibility-compare"
              getData={() => ({
                headers: ["Domain", "Brand", "Score", "Mentions", "Citations", "Monthly audience"],
                rows: compare.rows.map((r) => [r.label, r.brand, r.score, r.mentions, r.citations, r.audience]),
              })}
            />
          }
        >
          <div className="overflow-x-auto">
            <table className="rn-tbl min-w-[640px]">
              <thead>
                <tr>
                  <SortableTh sort={sort} col="domain">Domain</SortableTh>
                  <SortableTh sort={sort} col="mentions">Mentions</SortableTh>
                  <SortableTh sort={sort} col="score" align="right" className="text-right">Score</SortableTh>
                  <SortableTh sort={sort} col="citations" align="right" className="text-right">Citations</SortableTh>
                  <SortableTh sort={sort} col="audience" align="right" className="text-right">Monthly audience</SortableTh>
                  <RowActionsHeader />
                </tr>
              </thead>
              <tbody>
                {sort.rows.map((row) => {
                  const id = `compare:${row.key}`;
                  const on = picked === id;
                  return (
                    <tr key={row.key} className={`group ${on ? rowOn : ""}`}>
                      <td className="min-w-[180px]">
                        <button type="button" aria-pressed={on} onClick={() => onPick({ id, kind: "Compared site", item: item(row), site: row.label })} className={`${pickCls} ${row.isYou ? "font-semibold" : ""}`}>
                          <Site site={row.label} wrap />
                        </button>
                        {row.isYou && <span className="rn-tag ml-2 border-acc">You</span>}
                      </td>
                      <td>
                        <span className="flex items-center gap-2">
                          <span className="w-32">
                            <ShareBar value={row.mentions} you={row.isYou} max={peak} />
                          </span>
                          <span className="font-medium tabular-nums">{compact(row.mentions)}</span>
                        </span>
                      </td>
                      <td className="text-right font-medium tabular-nums">{row.citations > 0 ? row.score : "—"}</td>
                      <td className="text-right tabular-nums">{compact(row.citations)}</td>
                      <td className="text-right tabular-nums">{compact(row.audience)}</td>
                      <RowActionsCell item={() => item(row)} />
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
    </>
  );
}
