"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { ChartBar, Columns3, Download, ExternalLink, LoaderCircle, Search, Table2, Users } from "lucide-react";
import { Facts, InspectorActions, InspectorHead, InspectorSection, useTopOnChange, useUrlChoice, useWide } from "@/components/reports/kit";
import { LlmPromptButton } from "@/components/ui/LlmPromptButton";
import { Pager } from "@/components/ui/Pager";
import { SortableTh, useTableSort } from "@/components/ui/SortableTh";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { Site, SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { buildAiVisibilityGapPrompt } from "@/lib/llm-prompt/aiVisibility";
import { PLATFORM_LABEL, PLATFORM_SHORT, type DomainShare, type GapRow, type RunSummary, type VisPlatform } from "@/lib/geo/visibility/types";
import { filterGaps, gapId } from "./competitors";
import { GapBars, GapBoard, Places, ShareChart } from "./CompetitorViews";
import { ReportScope, useReport } from "./ReportScope";
import { NothingChecked, SiteHead, TrackShell } from "./TrackShell";
import { Panel, PlatformIcon, PlatformName, ShareBar, btnGhost, download, fmt, linkCls, pathOf, pct, pickCls, plural, rowOn, tight } from "./ui";
import { trackFetch, useTrack, type Track } from "./useTrack";

/**
 * Competitors: share of citations against every domain the answers cite (free — they come with
 * the answers), and the gap list: each keyword where a competitor is cited and you are not, with
 * the pages cited instead. The gap list exports as CSV and as an LLM prompt (.md). All checks by
 * default (each keyword's latest result on each platform), or one run.
 *
 * Both tables are on the page in every view. The Share chart view adds charts above them, and the
 * Gap board view adds the gaps as columns above the gap list.
 */

const LAYOUTS = ["table", "share", "board"] as const;
type Layout = (typeof LAYOUTS)[number];
const VIEWS: PageView<Layout>[] = [
  { value: "table", label: "Table", icon: Table2 },
  { value: "share", label: "Share chart", icon: ChartBar },
  { value: "board", label: "Gap board", icon: Columns3 },
];

type Picked = { kind: "domain"; domain: string } | { kind: "gap"; gap: GapRow };
/** Every gap (not the page on screen): for the LLM prompt, the board and the counts. */
type AllGaps = { rows: GapRow[]; best: Record<string, string | null> };

export function CompetitorsPage() {
  const track = useTrack();
  const run = track.data?.latest;
  const summary = track.data?.summary;
  const { platforms, version } = useReport(track);
  const [layout, setLayout] = useUrlChoice("view", LAYOUTS, "table");
  useTopOnChange(layout);
  const wide = useWide();
  const ready = !!run && !!summary;

  const [picked, setPicked] = useState<Picked | null>(null);
  const about = `${track.property} ${track.target} ${track.run}`;
  useEffect(() => setPicked(null), [about]);

  const qs = track.qs;
  const [all, setAll] = useState<AllGaps | null>(null);
  useEffect(() => {
    let live = true;
    void trackFetch<AllGaps>(`/api/geo/ai-visibility/track/report?${qs({ view: "gaps", all: 1 })}`)
      .then((json) => live && setAll(json))
      .catch(() => live && setAll(null));
    return () => {
      live = false;
    };
  }, [qs, version]);
  const gaps = useMemo(() => all?.rows ?? [], [all]);

  // A wide window starts with the most-cited site that isn't you. A narrow one shows nothing until something is picked.
  const first = summary?.topDomains.find((d) => !d.isYou) ?? summary?.topDomains[0];
  const shown: Picked | null = picked ?? (wide && first ? { kind: "domain", domain: first.domain } : null);
  const domain = shown?.kind === "domain" ? (summary?.topDomains.find((d) => d.domain === shown.domain) ?? null) : null;
  const close = wide ? undefined : () => setPicked(null);

  const pickDomain = (d: string) => setPicked({ kind: "domain", domain: d });
  const pickGap = (gap: GapRow) => setPicked({ kind: "gap", gap });

  return (
    <>
      {ready && (
        <PageTools
          views={VIEWS}
          view={layout}
          onView={setLayout}
          onExport={() => download(`/api/geo/ai-visibility/track/export?${qs({ view: layout === "board" ? "gaps" : "competitors" })}`)}
          exportLabel={layout === "board" ? "Export the gap list as CSV" : "Export the share of citations as CSV"}
          ask={`Which competitors does AI cite instead of ${track.data?.target ?? "my site"}, and which gaps should I close first?`}
        />
      )}
      <TrackShell
        track={track}
        inspector={
          ready && shown?.kind === "gap" ? (
            <GapDetails track={track} gap={shown.gap} best={all?.best[shown.gap.key] ?? null} onClose={close} />
          ) : ready && domain ? (
            <DomainDetails domain={domain} platforms={platforms} gaps={gaps} onGap={pickGap} onClose={close} />
          ) : wide ? (
            <SiteHead track={track} />
          ) : null
        }
      >
        {!ready ? (
          <NothingChecked track={track} icon={<Users />}>
            Run a check on the Keywords tab: every domain the answers cite shows up here.
          </NothingChecked>
        ) : (
          <>
            <ReportScope track={track} />
            {layout === "share" && <ShareChart summary={summary} platforms={platforms} picked={domain?.domain ?? null} onPick={pickDomain} />}
            {layout !== "board" && <ShareTable track={track} summary={summary} platforms={platforms} picked={domain?.domain ?? null} onPick={pickDomain} />}
            {layout === "share" && (
              <>
                <Places summary={summary} platforms={platforms} />
                {all && <GapBars gaps={gaps} platforms={platforms} />}
              </>
            )}
            <Gaps track={track} version={version} platforms={platforms} all={all} board={layout === "board"} picked={shown?.kind === "gap" ? gapId(shown.gap) : null} onPick={pickGap} />
            {layout === "board" && <ShareTable track={track} summary={summary} platforms={platforms} picked={domain?.domain ?? null} onPick={pickDomain} />}
          </>
        )}
      </TrackShell>
    </>
  );
}

function ShareTable({ track, summary, platforms, picked, onPick }: { track: Track; summary: RunSummary; platforms: VisPlatform[]; picked: string | null; onPick: (domain: string) => void }) {
  const cols = useMemo(() => {
    const c: Record<string, (d: DomainShare) => unknown> = { domain: (d) => d.domain, citations: (d) => d.citations, share: (d) => d.share, keywords: (d) => d.keywords };
    for (const p of platforms) c[p] = (d) => d.byPlatform[p] ?? 0;
    return c;
  }, [platforms]);
  const [page, setPage] = useState(0);
  const sort = useTableSort(summary.topDomains, cols, { onSort: () => setPage(0) });
  const rows = sort.rows.slice(page * 25, page * 25 + 25);
  const most = summary.topDomains[0]?.share ?? 1;
  return (
    <Panel
      title="Share of citations"
      action={
        <>
          <span className="text-xs text-ink2">
            {plural(summary.totalCitations, "citation")} in all · {fmt(summary.topDomains.length)} sites listed
          </span>
          <a href={`/api/geo/ai-visibility/track/export?${track.qs({ view: "competitors" })}`} className={btnGhost}>
            <Download aria-hidden /> CSV
          </a>
        </>
      }
    >
      <div className="overflow-x-auto">
        <table className={`rn-tbl ${tight}`} style={{ minWidth: 470 + platforms.length * 92 }}>
          <caption className="sr-only">Domains cited by the AI answers for your keywords</caption>
          <thead>
            <tr>
              <SortableTh sort={sort} col="domain">Domain</SortableTh>
              <SortableTh sort={sort} col="share" className="min-w-[7.75rem]">Share</SortableTh>
              <SortableTh sort={sort} col="citations" align="right" className="text-right">Citations</SortableTh>
              <SortableTh sort={sort} col="keywords" align="right" className="text-right">Keywords</SortableTh>
              {platforms.map((p) => (
                <SortableTh key={p} sort={sort} col={p} align="right" className="text-right">
                  <span className="inline-flex items-center gap-1">
                    <PlatformIcon platform={p} size={14} /> {PLATFORM_SHORT[p]}
                  </span>
                </SortableTh>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((d) => (
              <tr key={d.domain} className={picked === d.domain ? rowOn : undefined}>
                <td className="min-w-[188px]">
                  <button type="button" aria-pressed={picked === d.domain} onClick={() => onPick(d.domain)} className={`max-w-full ${pickCls} ${d.isYou ? "font-semibold" : ""}`}>
                    <Site site={d.domain} wrap>
                      {d.domain}
                      {d.isYou && " (you)"}
                    </Site>
                  </button>
                </td>
                <td>
                  <span className="flex items-center gap-2">
                    <span className="w-11 shrink-0 text-right font-semibold tabular-nums">{pct(d.share)}</span>
                    <ShareBar value={d.share} you={d.isYou} max={most} />
                  </span>
                </td>
                <td className="text-right tabular-nums">{fmt(d.citations)}</td>
                <td className="text-right tabular-nums">{fmt(d.keywords)}</td>
                {platforms.map((p) => (
                  <td key={p} className="text-right tabular-nums">
                    {fmt(d.byPlatform[p] ?? 0)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="px-4 pb-4 empty:hidden">
        <Pager page={page} pageCount={Math.ceil(sort.rows.length / 25)} onChange={setPage} />
      </div>
    </Panel>
  );
}

const GAP_COLS = ["keyword", "impressions", "position", "competitors"];

function Gaps({
  track,
  version,
  platforms,
  all,
  board,
  picked: pickedGap,
  onPick,
}: {
  track: Track;
  version: string;
  platforms: VisPlatform[];
  all: AllGaps | null;
  board: boolean;
  picked: string | null;
  onPick: (gap: GapRow) => void;
}) {
  const qs = track.qs;
  const run = track.data?.latest;
  const { picked } = useReport(track);
  const coverage = track.data?.view?.mode === "set" ? track.data.view.coverage : null;
  const [platform, setPlatform] = useState<string>("");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<{ key: string | null; dir: "asc" | "desc" }>({ key: "impressions", dir: "desc" });
  const [page, setPage] = useState(0);
  const [rows, setRows] = useState<GapRow[]>([]);
  const [pages, setPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const done = version;

  useEffect(() => setPage(0), [platform, search, sort]);
  useEffect(() => {
    let live = true;
    setLoading(true);
    void trackFetch<{ rows: GapRow[]; pages: number; total: number }>(`/api/geo/ai-visibility/track/report?${qs({ view: "gaps", platform, search, sort: sort.key ?? undefined, dir: sort.dir, page: page + 1, size: 50 })}`)
      .then((json) => {
        if (!live) return;
        setRows(json.rows ?? []);
        setPages(json.pages ?? 1);
        setTotal(json.total ?? 0);
      })
      .catch(() => live && setRows([]))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [qs, platform, search, sort, page, done]);

  const sorter = {
    key: sort.key,
    dir: sort.dir,
    can: (k: string) => GAP_COLS.includes(k),
    toggle: (k: string) => setSort((s) => (s.key === k ? { key: k, dir: s.dir === "asc" ? "desc" : "asc" } : { key: k, dir: k === "keyword" || k === "position" ? "asc" : "desc" })),
  };
  const onBoard = useMemo(() => (board && all ? filterGaps(all.rows, platform, search) : []), [board, all, platform, search]);

  return (
    <Panel
      title="Gap list: a competitor is cited, you are not"
      action={
        <>
          <span className="text-xs text-ink2">{plural(total, "gap")}</span>
          <select aria-label="Platform" value={platform} onChange={(e) => setPlatform(e.target.value)} className="rn-in w-40">
            <option value="">Every platform</option>
            {platforms.map((p) => (
              <option key={p} value={p}>
                {PLATFORM_LABEL[p]}
              </option>
            ))}
          </select>
          <label className="relative">
            <span className="sr-only">Search keywords or domains</span>
            <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink3" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Keyword or domain" className="rn-in w-44 pl-8" />
          </label>
          <a href={`/api/geo/ai-visibility/track/export?${qs({ view: "gaps", platform, search })}`} className={btnGhost}>
            <Download aria-hidden /> CSV
          </a>
          <LlmPromptButton
            disabled={!all || !run}
            hint="Every gap keyword with the pages cited instead and how to earn the citation — for ChatGPT, Claude, a coding agent or a writer"
            build={() =>
              all && run
                ? buildAiVisibilityGapPrompt({
                    target: run.target,
                    property: track.data?.own ? track.property : null,
                    // All checks: dated by the latest result, counting every keyword checked so far.
                    checkedAt: picked ? picked.createdAt : (coverage?.latestAt ?? run.createdAt),
                    platforms: platforms.map((p) => PLATFORM_LABEL[p]),
                    locationName: (picked ?? run).locationName,
                    languageCode: (picked ?? run).languageCode,
                    keywordsChecked: picked ? picked.keywordCount : (coverage?.keywords ?? run.keywordCount),
                    gaps: all.rows.map((g) => ({ ...g, platform: PLATFORM_LABEL[g.platform] })),
                    bestPages: all.best,
                  })
                : null
            }
          />
        </>
      }
    >
      {onBoard.length > 0 && <GapBoard gaps={onBoard} picked={pickedGap} onPick={onPick} />}
      <div className="overflow-x-auto">
        <table className="rn-tbl min-w-[720px]">
          <caption className="sr-only">Keywords where an AI platform cites a competitor and not you</caption>
          <thead>
            <tr>
              <SortableTh sort={sorter} col="keyword">Keyword</SortableTh>
              <th scope="col">Platform</th>
              <SortableTh sort={sorter} col="impressions" align="right" className="text-right">Impr.</SortableTh>
              <SortableTh sort={sorter} col="position" align="right" className="text-right">Pos.</SortableTh>
              <SortableTh sort={sorter} col="competitors">Cited instead</SortableTh>
            </tr>
          </thead>
          <tbody>
            {!rows.length ? (
              <tr>
                <td colSpan={5} className="py-8! text-center text-ink2">
                  {loading ? (
                    <span role="status" className="inline-flex items-center gap-1.5">
                      <LoaderCircle aria-hidden className="size-3.5 motion-safe:animate-spin" /> Loading…
                    </span>
                  ) : (
                    "No gap here: where the answers cite sources, you are among them."
                  )}
                </td>
              </tr>
            ) : (
              rows.map((g) => {
                const on = pickedGap === gapId(g);
                return (
                  <tr key={gapId(g)} className={`align-top ${on ? rowOn : ""}`}>
                    <td className="min-w-[160px] py-2!">
                      <button type="button" aria-pressed={on} onClick={() => onPick(g)} className={pickCls}>
                        <SiteText untrusted>{g.keyword}</SiteText>
                      </button>
                    </td>
                    <td className="py-2! whitespace-nowrap">
                      <PlatformName platform={g.platform} short={PLATFORM_SHORT[g.platform]} />
                    </td>
                    <td className="py-2! text-right tabular-nums">{fmt(g.impressions)}</td>
                    <td className="py-2! text-right tabular-nums">{g.position != null ? g.position.toFixed(1) : "—"}</td>
                    <td className="min-w-[240px] py-2!">
                      <CitedInstead gap={g} most={4} />
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
      <div className="px-4 pb-4 empty:hidden">
        <Pager page={page} pageCount={pages} onChange={setPage} />
      </div>
    </Panel>
  );
}

/** The pages cited where you aren't, in order. They come from engines that only saw the keyword. */
function CitedInstead({ gap, most }: { gap: GapRow; most: number }) {
  return (
    <ol className="flex flex-col gap-1">
      {gap.competitors.slice(0, most).map((c) => (
        <li key={c.d} className="flex items-start gap-1.5">
          <span className="w-5 shrink-0 text-ink3 tabular-nums">#{c.p}</span>
          <a href={c.u || `https://${c.d}`} target="_blank" rel="noopener noreferrer" className={`flex min-w-0 items-start gap-1.5 ${linkCls}`}>
            <SiteIcon site={c.u || c.d} size={14} className="mt-px" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{c.u ? pathOf(c.u) : c.d}</span>
          </a>
        </li>
      ))}
      {gap.competitors.length > most && <li className="text-ink2">+{gap.competitors.length - most} more</li>}
    </ol>
  );
}

function DomainDetails({ domain: d, platforms, gaps, onGap, onClose }: { domain: DomainShare; platforms: VisPlatform[]; gaps: GapRow[]; onGap: (gap: GapRow) => void; onClose?: () => void }) {
  const first = gaps.filter((g) => g.competitors[0]?.d === d.domain);
  return (
    <>
      <InspectorHead kind={d.isYou ? "Your site" : "Cited domain"} site={d.domain} onClose={onClose}>
        {d.domain}
      </InspectorHead>
      <InspectorSection title="Citations">
        <Facts
          rows={[
            ["Share", <b key="share">{pct(d.share)}</b>],
            ["Citations", fmt(d.citations)],
            ["Keywords", fmt(d.keywords)],
            ...platforms.map((p): [string, ReactNode] => [PLATFORM_LABEL[p], fmt(d.byPlatform[p] ?? 0)]),
          ]}
        />
        <p className="text-[11px] leading-4 text-ink2">The platforms add up to its citations. Each answer counts a site once.</p>
      </InspectorSection>
      {!d.isYou && (
        <InspectorSection title={`Gaps where it's cited first (${fmt(first.length)})`}>
          {first.length ? (
            <ul className="flex flex-col gap-1.5">
              {first.slice(0, 5).map((g) => (
                <li key={gapId(g)}>
                  <button type="button" onClick={() => onGap(g)} className="flex w-full cursor-pointer items-start gap-2 rounded-md bg-raise px-2.5 py-2 text-left hover:text-acc-ink focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-acc">
                    <PlatformIcon platform={g.platform} size={16} />
                    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                      <SiteText untrusted>{g.keyword}</SiteText>
                      <span className="sr-only"> on {PLATFORM_LABEL[g.platform]}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-ink2">No gap has this site first.</p>
          )}
        </InspectorSection>
      )}
      <InspectorActions
        item={{
          source: "AI visibility",
          title: d.domain,
          fields: [["Share of citations", pct(d.share)], ["Citations", d.citations], ["Keywords", d.keywords], ...platforms.map((p) => [PLATFORM_LABEL[p], d.byPlatform[p] ?? 0] as const), ["You", d.isYou || null]],
          url: `https://${d.domain}`,
        }}
      >
        <a href={`https://${d.domain}`} target="_blank" rel="noopener noreferrer" className={`${btnGhost} w-full`}>
          <ExternalLink aria-hidden /> Open site
        </a>
      </InspectorActions>
    </>
  );
}

function GapDetails({ track, gap, best, onClose }: { track: Track; gap: GapRow; best: string | null; onClose?: () => void }) {
  return (
    <>
      <InspectorHead kind={<span className="flex items-center gap-1.5">Gap on <PlatformName platform={gap.platform} /></span>} onClose={onClose}>
        <SiteText untrusted>{gap.keyword}</SiteText>
      </InspectorHead>
      <InspectorSection title="Keyword">
        <Facts
          rows={[
            ["Impressions", fmt(gap.impressions)],
            ["Position", gap.position != null ? gap.position.toFixed(1) : "—"],
          ]}
        />
        {best && (
          <p className="text-ink2">
            Your best page for it:{" "}
            <a href={best} target="_blank" rel="noopener noreferrer" className={linkCls}>
              <SiteIcon site={best} size={14} className="mr-1" />
              <span className="[overflow-wrap:anywhere]">{pathOf(best)}</span>
            </a>
          </p>
        )}
      </InspectorSection>
      <InspectorSection title="Cited instead">
        <CitedInstead gap={gap} most={8} />
      </InspectorSection>
      <InspectorActions
        item={{
          source: "AI visibility gap",
          title: gap.keyword,
          fields: [
            ["Platform", PLATFORM_LABEL[gap.platform]],
            ["Impressions", gap.impressions],
            ["Position", gap.position],
            ["Cited instead", gap.competitors.map((c) => `#${c.p} ${c.u ? pathOf(c.u) : c.d}`).join(", ")],
            ["Your best page", best],
          ],
        }}
      >
        <Link href={track.href("/geo/ai-visibility/results", { search: gap.keyword })} className={`${btnGhost} w-full`}>
          Open in Results
        </Link>
      </InspectorActions>
    </>
  );
}
