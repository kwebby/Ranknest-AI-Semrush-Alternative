"use client";

import { useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowRight, ChartLine, Globe, ListPlus, LoaderCircle, Quote, RefreshCw, Table2 } from "lucide-react";
import { Facts, InspectorHead, InspectorSection, Key, useTopOnChange, useUrlChoice, useWide } from "@/components/reports/kit";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { Site } from "@/components/v2/SiteIcon";
import { usd } from "@/lib/dataforseo/prices";
import { PLATFORM_LABEL, PLATFORM_SHORT, type PlatformSummary, type RunSummary, type TrendPoint, type VisPlatform } from "@/lib/geo/visibility/types";
import { answerRate, ratePoints, squares, sumPlatforms } from "./figures";
import { MentionsHeadline } from "./MentionsHeadline";
import { PARTS, PlatformCharts } from "./PlatformCharts";
import { ReportScope, useReport } from "./ReportScope";
import { SiteHead, TrackShell } from "./TrackShell";
import { Empty, Panel, PlatformIcon, PlatformName, ShareBar, btnGhost, btnPrimary, dateOf, dayOf, fmt, linkCls, pct, pickCls, plural, rowOn, tight } from "./ui";
import { ACTIVE, useTrack, type Track } from "./useTrack";

/**
 * Overview: per platform cited / named / absent, your share of citations, the top cited domains, the
 * trend — over all checks by default (each keyword's latest result on each platform; runs check the
 * next batch), or one run picked above the report. On top, whether or not anything was checked, the
 * headline mention numbers (./MentionsHeadline).
 *
 * The charts and the trend table always show together. The Table view lists the platforms' numbers
 * side by side, with their total.
 */

const LAYOUTS = ["charts", "table"] as const;
type Layout = (typeof LAYOUTS)[number];
const VIEWS: PageView<Layout>[] = [
  { value: "charts", label: "Charts", icon: ChartLine },
  { value: "table", label: "Table", icon: Table2 },
];

export function OverviewPage() {
  const track = useTrack();
  const { data } = track;
  const [layout, setLayout] = useUrlChoice("view", LAYOUTS, "charts");
  useTopOnChange(layout);
  const wide = useWide();
  const [picked, setPicked] = useState<VisPlatform | null>(null);

  const summary = data?.target && data.set?.count ? data.summary : null;
  // A wide window starts with the first platform. A narrow one shows nothing until something is picked.
  const shown = summary ? (summary.platforms.find((p) => p.platform === picked) ?? (wide ? summary.platforms[0] : undefined)) : undefined;

  return (
    <>
      {summary && (
        <PageTools
          views={VIEWS}
          view={layout}
          onView={setLayout}
          ask={`Where is ${data?.target ?? "my site"} cited by AI, where is a competitor cited instead, and what should I work on first?`}
        />
      )}
      <TrackShell
        track={track}
        inspector={
          shown ? (
            <PlatformDetails track={track} platform={shown} onClose={wide ? undefined : () => setPicked(null)} />
          ) : wide ? (
            <>
              <SiteHead track={track} />
              <Actions track={track} />
            </>
          ) : null
        }
        inspectorLabel="Platform details"
      >
        <MentionsHeadline track={track} />
        <Overview track={track} layout={layout} picked={shown?.platform ?? null} onPick={setPicked} />
      </TrackShell>
    </>
  );
}

function Overview({ track, layout, picked: platform, onPick }: { track: Track; layout: Layout; picked: VisPlatform | null; onPick: (p: VisPlatform) => void }) {
  const { data, loading, error } = track;
  const { picked } = useReport(track);
  if (loading && !data)
    return (
      <div className="flex items-center justify-center gap-2 py-16 text-xs text-ink2" role="status">
        <LoaderCircle aria-hidden className="size-4 motion-safe:animate-spin" /> Loading AI Visibility…
      </div>
    );
  if (error && !data) return <Empty icon={<Globe />} title="AI Visibility could not load">{error}</Empty>;
  if (!data?.target)
    return (
      <Empty icon={<Globe />} title="Pick a property">
        AI Visibility checks the keywords of the site picked at the top of the sidebar — or a competitor you open with “+ Competitor”.
      </Empty>
    );
  const summary = data.summary;
  if (!data.set?.count)
    return (
      <Empty icon={<ListPlus />} title="Start with the keywords">
        <p>
          {data.own
            ? "Load this site's Search Console queries (free), then check the top ones — or all of them — on each AI platform."
            : `Look up ${data.target}'s ranked keywords, then check them on each AI platform.`}
        </p>
        {data.own && !data.gsc && (
          <p className="mt-2">
            Search Console is not connected:{" "}
            <Link href="/properties" className={linkCls}>
              connect it in Properties
            </Link>
            , paste keywords, or open a competitor to use its ranked keywords.
          </p>
        )}
        <Link href={track.href("/geo/ai-visibility/keywords")} className={`${btnPrimary} mt-4`}>
          Choose keywords <ArrowRight aria-hidden />
        </Link>
      </Empty>
    );
  if (!summary && data.latest && ACTIVE.has(data.latest.status))
    return (
      <Empty icon={<LoaderCircle className="motion-safe:animate-spin" />} title={data.latest.status === "posting" ? "Sending the checks" : "Waiting for the first answers"}>
        <p>
          {data.latest.status === "posting"
            ? `Sending ${fmt(data.latest.total)} checks to DataForSEO, 100 at a time. `
            : `${fmt(data.latest.total)} checks are queued at DataForSEO. `}
          Answers usually start arriving within minutes ({data.latest.queue === "priority" ? "Priority: each within 5 minutes" : "Standard: each within 45 minutes"}), and this report fills in as they do.
        </p>
      </Empty>
    );
  if (!summary)
    return (
      <Empty icon={<Quote />} title={`${plural(data.set.count, "keyword")} saved, none checked yet`}>
        <p>Pick the platforms and see the price of the top keywords next to the price of all of them before anything runs.</p>
        <Link href={track.href("/geo/ai-visibility/keywords")} className={`${btnPrimary} mt-4`}>
          See the price <ArrowRight aria-hidden />
        </Link>
      </Empty>
    );

  const latest = data.latest!;
  // The run the line below describes: the picked one, else the newest (all checks include it).
  const shown = picked ?? latest;
  const finished = shown.status === "done" || shown.status === "stopped";
  const trend = (
    <Panel title="Trend: all checks after each run" action={<span className="text-[11px] text-ink2">Change in points</span>}>
      {data.trend.length < 2 ? (
        <p className="px-4 py-8 text-center text-xs text-ink2">The trend appears after the second run of this keyword set.</p>
      ) : (
        <TrendTable trend={data.trend} platforms={summary.platforms.map((p) => p.platform)} />
      )}
    </Panel>
  );

  return (
    <>
      <section aria-label="What the report shows" className="flex flex-col gap-2 rounded-lg border border-line bg-panel px-4 py-2">
        <ReportScope track={track} />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[11px] leading-4 text-ink2">
          <p className="min-w-0 flex-[1_1_300px]">
            <span className="font-medium text-ink">{(picked ? "This run: " : "Latest run: ") + (finished ? `checked ${dateOf(shown.createdAt)}` : "filling in as answers arrive")}</span>
            {` · ${plural(shown.keywordCount, "keyword")} · ${shown.platforms.map((p) => PLATFORM_LABEL[p]).join(", ")} · ${shown.locationName}, ${shown.languageCode}`}
            {finished && ` · DataForSEO reported ${usd(shown.cost)} (approved ${usd(shown.estimate)})`}
          </p>
          {!ACTIVE.has(latest.status) && latest.status !== "paused" && (
            <div className="flex flex-wrap gap-2">
              <Link href={track.href("/geo/ai-visibility/keywords", { kind: "all", recheck: "1", run: "" })} className={`${btnGhost} rn-btn-sm`}>
                <RefreshCw aria-hidden /> Re-check everything
              </Link>
              {data.own && (
                <Link href={track.href("/geo/ai-visibility/keywords", { kind: "changed", run: "" })} className={`${btnGhost} rn-btn-sm`}>
                  <RefreshCw aria-hidden /> Re-check keywords whose impressions changed
                </Link>
              )}
            </div>
          )}
        </div>
      </section>

      {layout === "table" ? (
        <>
          <PlatformTable summary={summary} picked={platform} onPick={onPick} />
          {trend}
          <TopDomains track={track} summary={summary} />
        </>
      ) : (
        <>
          <PlatformCharts platforms={summary.platforms} trend={data.trend} picked={platform} onPick={onPick} />
          <div className="flex flex-wrap items-start gap-3">
            <div className="min-w-0 flex-[1_1_280px]">
              <TopDomains track={track} summary={summary} />
            </div>
            {/* Wide enough for every column, or on its own row. */}
            <div className="min-w-0" style={{ flex: `1.7 1 ${232 + summary.platforms.length * 88}px` }}>
              {trend}
            </div>
          </div>
        </>
      )}

      <CitedKeywords track={track} summary={summary} />
    </>
  );
}

/** Who the answers cite, most first. Your own row always shows. */
function TopDomains({ track, summary }: { track: Track; summary: RunSummary }) {
  const top = summary.topDomains.slice(0, 10);
  const you = summary.topDomains.find((d) => d.isYou);
  const rows = you && !top.includes(you) ? [...top, you] : top;
  const most = top[0]?.share ?? 1;
  return (
    <Panel
      title="Who AI cites for your keywords"
      action={
        <Link href={track.href("/geo/ai-visibility/competitors")} className={`text-xs ${linkCls}`}>
          All domains and the gap list
        </Link>
      }
    >
      <ol className="flex flex-col gap-2 px-4 py-3 text-xs">
        {rows.map((d, i) => (
          <li key={d.domain} className="grid grid-cols-[1.25rem_minmax(0,1fr)_3rem] items-center gap-2.5">
            <span className="text-ink3 tabular-nums">{i < 10 ? i + 1 : "…"}</span>
            <span className="flex min-w-0 flex-col gap-1">
              <Site site={d.domain} className={d.isYou ? "font-semibold text-ink" : "text-ink"}>
                {d.domain}
                {d.isYou && " (you)"}
              </Site>
              <ShareBar value={d.share} you={d.isYou} max={most} />
            </span>
            <span className={`text-right text-ink tabular-nums ${d.isYou ? "font-semibold" : ""}`}>{pct(d.share)}</span>
          </li>
        ))}
      </ol>
      <p className="px-4 pb-3 text-[11px] leading-4 text-ink2">Share of every citation the answers gave ({fmt(summary.totalCitations)} in all). It covers only the keywords checked.</p>
    </Panel>
  );
}

/** How many keywords are cited somewhere, with a square for each. */
function CitedKeywords({ track, summary }: { track: Track; summary: RunSummary }) {
  const { keywordsCited, keywords, share } = summary.overall;
  const grid = squares(keywordsCited, keywords);
  return (
    <section aria-label="Keywords cited on at least one platform" className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 rounded-lg border border-line bg-panel px-4 py-3 text-xs">
      <div className="flex min-w-0 flex-[1_1_300px] flex-col gap-1.5">
        <p className="text-[13px] leading-5 text-ink">
          <b>{fmt(keywordsCited)}</b> of {fmt(keywords)} keywords are cited on at least one platform · your share of all citations is <b>{pct(share)}</b>.
        </p>
        <span>
          <Link href={track.href("/geo/ai-visibility/results", { show: "rank_uncited" })} className={linkCls}>
            Keywords you rank for but no AI cites
          </Link>
        </span>
      </div>
      {grid.total > 0 && (
        <div className="flex flex-col gap-1.5">
          <div
            role="img"
            aria-label={`${fmt(keywordsCited)} of ${fmt(keywords)} keywords are cited on at least one platform`}
            title={`${fmt(keywordsCited)} cited, ${fmt(keywords - keywordsCited)} not cited`}
            className="grid grid-cols-[repeat(25,12px)] gap-1"
          >
            {Array.from({ length: grid.total }, (_, i) => (
              <span key={i} className={`h-3 rounded-[3px] border ${i < grid.filled ? "border-acc bg-acc" : "border-line2 bg-(--h0)"}`} />
            ))}
          </div>
          <div className="flex flex-wrap gap-4">
            <Key color="var(--acc)" shape="square">
              Cited
            </Key>
            <Key color="var(--line2)" shape="square">
              Not cited
            </Key>
            {grid.each === "percent" && <span className="text-[11px] text-ink2">Each square is 1% of the keywords</span>}
          </div>
        </div>
      )}
    </section>
  );
}

const PLATFORM_SORT: SortColumns<PlatformSummary> = {
  platform: (p) => PLATFORM_LABEL[p.platform],
  rate: answerRate,
  checked: (p) => p.checked,
  cited: (p) => p.cited,
  mentioned: (p) => p.mentioned,
  absent: (p) => p.absent,
  noAnswer: (p) => p.noAnswer,
  failed: (p) => p.failed + p.skipped,
  position: { value: (p) => p.avgPosition, first: "asc" },
  share: (p) => p.share,
};

/** Every platform's numbers, with their total. */
function PlatformTable({ summary, picked, onPick }: { summary: RunSummary; picked: VisPlatform | null; onPick: (p: VisPlatform) => void }) {
  const sort = useTableSort(summary.platforms, PLATFORM_SORT);
  const all = sumPlatforms(summary.platforms);
  return (
    <Panel title="Results by platform" action={<span className="text-[11px] text-ink2">Cited, named, absent and no AI answer add up to checked</span>}>
      <div className="overflow-x-auto">
        <table className={`rn-tbl min-w-[860px] ${tight} [&_thead_th]:py-1.5 [&_thead_th]:whitespace-normal [&_thead_th:not(:first-child)_button]:text-right`}>
          <thead>
            <tr>
              <SortableTh sort={sort} col="platform">Platform</SortableTh>
              <SortableTh sort={sort} col="rate" align="right" className="text-right">Answers citing you</SortableTh>
              <SortableTh sort={sort} col="checked" align="right" className="text-right">Checked</SortableTh>
              {PARTS.map((part) => (
                <SortableTh key={part.key} sort={sort} col={part.key} align="right" className="text-right">
                  {part.label}
                </SortableTh>
              ))}
              <SortableTh sort={sort} col="failed" align="right" className="text-right">Failed / skipped</SortableTh>
              <SortableTh sort={sort} col="position" align="right" className="text-right">Avg position</SortableTh>
              <SortableTh sort={sort} col="share" align="right" className="text-right">Share of citations</SortableTh>
            </tr>
          </thead>
          <tbody className="text-right tabular-nums">
            {sort.rows.map((p) => (
              <tr key={p.platform} className={picked === p.platform ? rowOn : undefined}>
                <td className="text-left whitespace-nowrap">
                  <button type="button" aria-pressed={picked === p.platform} onClick={() => onPick(p.platform)} className={pickCls}>
                    <PlatformName platform={p.platform} />
                  </button>
                </td>
                <td className="font-semibold">{pct(answerRate(p), 0)}</td>
                <td className="font-semibold">{fmt(p.checked)}</td>
                {PARTS.map((part) => (
                  <td key={part.key}>{fmt(p[part.key])}</td>
                ))}
                <td>
                  {fmt(p.failed)} / {fmt(p.skipped)}
                </td>
                <td>{p.avgPosition != null ? `#${p.avgPosition}` : "—"}</td>
                <td>{pct(p.share)}</td>
              </tr>
            ))}
            <tr className="font-semibold">
              <th scope="row" className="border-t border-b-0! border-line text-left text-xs font-semibold text-ink">
                All platforms
              </th>
              <td>{pct(all.answered ? all.cited / all.answered : null, 0)}</td>
              <td>{fmt(all.checked)}</td>
              {PARTS.map((part) => (
                <td key={part.key}>{fmt(all[part.key])}</td>
              ))}
              <td>
                {fmt(all.failed)} / {fmt(all.skipped)}
              </td>
              <td>—</td>
              <td>{pct(summary.overall.share)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

interface TrendRow {
  runId: string;
  at: string;
  label: string;
  rates: Partial<Record<VisPlatform, { rate: number; delta: number | null }>>;
  share: number;
}

/** The trend, one row per check: each platform's cited rate (and its change from the check before), sortable. */
function TrendTable({ trend, platforms }: { trend: TrendPoint[]; platforms: VisPlatform[] }) {
  // Newest first until a header is clicked. Changes are from the run before, worked out before any sorting.
  const rows = useMemo<TrendRow[]>(() => {
    const byPlatform = platforms.map((p) => [p, ratePoints(trend, p)] as const);
    return trend
      .map((t, i) => ({
        runId: t.runId,
        at: t.at,
        label: `${fmt(t.keywords)} kw checked so far${t.kind === "changed" ? " · changed only" : ""}${t.stopped ? " · stopped" : ""}`,
        rates: Object.fromEntries(byPlatform.flatMap(([p, points]) => (points[i] ? [[p, points[i]]] : []))) as TrendRow["rates"],
        share: t.overallShare,
      }))
      .reverse();
  }, [trend, platforms.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  const cols = useMemo(() => {
    const c: SortColumns<TrendRow> = { at: { value: (r) => r.at, first: "desc" }, share: (r) => r.share };
    for (const p of platforms) c[p] = (r) => r.rates[p]?.rate ?? null;
    return c;
  }, [platforms.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  const sort = useTableSort(rows, cols);
  return (
    <div className="overflow-x-auto">
      <table className={`rn-tbl ${tight}`} style={{ minWidth: 200 + platforms.length * 88 }}>
        <caption className="sr-only">Share of checked keywords that cite you, per platform, over every keyword checked so far after each run (change in points)</caption>
        <thead>
          <tr>
            <SortableTh sort={sort} col="at">Checked</SortableTh>
            {platforms.map((p) => (
              <SortableTh key={p} sort={sort} col={p} align="right" className="text-right">
                <span className="inline-flex items-center gap-1">
                  <PlatformIcon platform={p} size={14} />
                  {PLATFORM_SHORT[p]}
                </span>
              </SortableTh>
            ))}
            <SortableTh sort={sort} col="share" align="right" className="text-right">Share</SortableTh>
          </tr>
        </thead>
        <tbody>
          {sort.rows.map((r) => (
            <tr key={r.runId}>
              <th scope="row" className="h-auto! border-t border-b-0! border-line py-1 [tr:first-child>&]:border-t-0">
                <span className="block text-xs font-medium text-ink">{dateOf(r.at)}</span>
                <span className="block text-[11px] font-normal whitespace-normal text-ink2">{r.label}</span>
              </th>
              {platforms.map((p) => (
                <td key={p} className="text-right whitespace-nowrap tabular-nums">
                  {pct(r.rates[p]?.rate, 0)}
                  <Change points={r.rates[p]?.delta ?? 0} />
                </td>
              ))}
              <td className="text-right font-semibold tabular-nums">{pct(r.share)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** "▲ 3" or "▼ 2", in words for screen readers. Nothing when it didn't change. */
function Change({ points }: { points: number }): ReactNode {
  if (!points) return null;
  const up = points > 0;
  return (
    <span className={`ml-1 text-[11px] ${up ? "text-acc-ink" : "text-bad"}`}>
      <span aria-hidden>{up ? "▲" : "▼"}</span>
      <span className="sr-only">{up ? "up" : "down"}</span> {Math.abs(points)}
    </span>
  );
}

const ACTIONS = [
  { label: "Open every result", path: "/geo/ai-visibility/results" },
  { label: "Open Mentions", path: "/geo/ai-visibility/mentions" },
  { label: "Check more keywords", path: "/geo/ai-visibility/keywords" },
];

function Actions({ track }: { track: Track }) {
  return (
    <InspectorSection title="Actions">
      {ACTIONS.map((a, i) => (
        <Link key={a.path} href={track.href(a.path)} className={`${i ? btnGhost : btnPrimary} w-full`}>
          {a.label}
        </Link>
      ))}
    </InspectorSection>
  );
}

/** One platform: its result, and its rate after each run. */
function PlatformDetails({ track, platform: p, onClose }: { track: Track; platform: PlatformSummary; onClose?: () => void }) {
  const trend = track.data?.trend ?? [];
  const runs = ratePoints(trend, p.platform)
    .flatMap((point) => (point ? [point] : []))
    .reverse();
  return (
    <>
      <InspectorHead kind="Platform" onClose={onClose}>
        <PlatformName platform={p.platform} />
      </InspectorHead>
      <InspectorSection title="Result">
        <Facts
          rows={[
            ["Answers citing you", <b key="rate">{pct(answerRate(p), 0)}</b>],
            ["Checked", fmt(p.checked)],
            ...PARTS.map((part): [string, ReactNode] => [part.label, fmt(p[part.key])]),
            ["Failed / skipped", p.failed + p.skipped > 0 ? `${fmt(p.failed)} / ${fmt(p.skipped)}` : null],
            ["Avg position", p.avgPosition != null ? `#${p.avgPosition}` : "—"],
            ["Share of citations", pct(p.share)],
          ]}
        />
      </InspectorSection>
      {runs.length > 1 && (
        <InspectorSection title="After each run">
          {/* Not Facts: two runs on one day would have the same label. */}
          <dl className="flex flex-col gap-2">
            {runs.map((r) => (
              <div key={r.runId} className="flex justify-between gap-2.5 rounded-[5px] bg-raise px-2 py-1.5">
                <dt className="text-ink2">
                  {dayOf(r.at)}, {fmt(r.checked)} checked
                </dt>
                <dd className="tabular-nums">
                  {pct(r.rate, 0)}
                  <Change points={r.delta ?? 0} />
                </dd>
              </div>
            ))}
          </dl>
          <p className="text-[11px] leading-4 text-ink2">Share of all the keywords checked so far, so a small run doesn&apos;t look like a drop.</p>
        </InspectorSection>
      )}
      <Actions track={track} />
    </>
  );
}
