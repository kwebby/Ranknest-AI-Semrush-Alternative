"use client";

import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Download, Grid3x3, LoaderCircle, Search, Table2 } from "lucide-react";
import { Facts, InspectorHead, InspectorSection, useTopOnChange, useUrlChoice, useWide } from "@/components/reports/kit";
import { Pager } from "@/components/ui/Pager";
import { SortableTh } from "@/components/ui/SortableTh";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { SiteText } from "@/components/v2/SiteIcon";
import { PLATFORM_LABEL, PLATFORM_SHORT, type CheckState, type KeywordRow, type VisPlatform } from "@/lib/geo/visibility/types";
import { Answer, KeptNote, KeywordDrawer, stateOfCheck, useKeywordDetail, type KeywordDetail } from "./KeywordAnswers";
import { ReportScope, useReport } from "./ReportScope";
import { ResultsMatrix, type Cell } from "./ResultsMatrix";
import { NothingChecked, SiteHead, TrackShell } from "./TrackShell";
import { Panel, PlatformIcon, PlatformName, StateCell, btnGhost, btnPrimary, download, fmt, pickCls, plural, rowOn } from "./ui";
import { trackFetch, useTrack } from "./useTrack";

/**
 * Results: every keyword on every platform — cited (with your position), named, absent, no answer —
 * next to its Search Console numbers, for sets of tens of thousands of keywords: the server sorts
 * and pages (100 rows a page), the headers are the app's shared sortable headers, the CSV is the
 * whole table. All checks by default (each keyword's latest result on each platform), or one run.
 *
 * The Matrix view draws the same page of keywords above the table. Picking one anywhere shows its
 * answers in the details panel; a keyword's name in the table opens them all in a drawer.
 */

const LAYOUTS = ["table", "matrix"] as const;
type Layout = (typeof LAYOUTS)[number];
const VIEWS: PageView<Layout>[] = [
  { value: "table", label: "Table", icon: Table2 },
  { value: "matrix", label: "Matrix", icon: Grid3x3 },
];

const SHOWS: { key: string; label: string }[] = [
  { key: "all", label: "All" },
  { key: "cited", label: "Cited somewhere" },
  { key: "uncited", label: "Cited nowhere" },
  { key: "rank_uncited", label: "You rank top 10, no AI cites you" },
  { key: "unbranded", label: "Unbranded" },
  { key: "branded", label: "Branded" },
];

export function ResultsPage() {
  const track = useTrack();
  const params = useSearchParams();
  const run = track.data?.latest;
  const report = useReport(track);
  const platforms = report.platforms;
  const [layout, setLayout] = useUrlChoice("view", LAYOUTS, "table");
  useTopOnChange(layout);
  const wide = useWide();

  const [show, setShow] = useState(params.get("show") ?? "all");
  // ?search=: the Competitors and Keywords tabs link to one keyword's results.
  const [search, setSearch] = useState(params.get("search") ?? "");
  const [sort, setSort] = useState<{ key: string | null; dir: "asc" | "desc" }>({ key: "impressions", dir: "desc" });
  const [page, setPage] = useState(0);
  const [rows, setRows] = useState<KeywordRow[]>([]);
  const [pages, setPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [picked, setPicked] = useState<Cell | null>(null);
  const [drawer, setDrawer] = useState(false);
  const qs = track.qs;
  // Refreshes the page as answers arrive.
  const done = report.version;

  useEffect(() => setPage(0), [show, search, sort]);
  useEffect(() => {
    if (!run) return;
    let live = true;
    setLoading(true);
    const timer = setTimeout(() => {
      void trackFetch<{ rows: KeywordRow[]; pages: number; total: number }>(`/api/geo/ai-visibility/track/report?${qs({ view: "keywords", page: page + 1, size: 100, sort: sort.key ?? undefined, dir: sort.dir, search, show })}`)
        .then((json) => {
          if (!live) return;
          setRows(json.rows ?? []);
          setPages(json.pages ?? 1);
          setTotal(json.total ?? 0);
        })
        .catch(() => live && setRows([]))
        .finally(() => live && setLoading(false));
    }, 150);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // `done` refreshes the page as answers arrive.
  }, [run?.id, qs, page, sort, search, show, done]); // eslint-disable-line react-hooks/exhaustive-deps

  // A wide window starts with the first keyword. A narrow one shows nothing until something is picked.
  const shown: Cell | null = picked ?? (wide && rows[0] ? { key: rows[0].key, platform: null } : null);
  const row = shown ? rows.find((r) => r.key === shown.key) : undefined;
  const { detail, error } = useKeywordDetail(track, run ? (shown?.key ?? null) : null, done);

  // Another site or run has other keywords.
  const about = `${track.property} ${track.target} ${track.run}`;
  useEffect(() => {
    setPicked(null);
    setDrawer(false);
  }, [about]);

  const csv = `/api/geo/ai-visibility/track/export?${qs({ view: "keywords", sort: sort.key ?? undefined, dir: sort.dir, search, show })}`;

  return (
    <>
      {run && (
        <PageTools
          views={VIEWS}
          view={layout}
          onView={setLayout}
          onExport={() => download(csv)}
          exportLabel="Export CSV"
          ask={`Which of ${track.data?.target ?? "my site"}'s keywords rank well on Google but aren't cited by any AI platform, and what should I change?`}
        />
      )}
      <TrackShell
        track={track}
        inspector={
          shown && run ? (
            <KeywordDetails
              name={row?.keyword ?? shown.key}
              row={row}
              platforms={platforms}
              platform={shown.platform}
              detail={detail}
              error={error}
              onPlatform={(platform) => setPicked({ key: shown.key, platform })}
              onOpen={() => {
                setPicked(shown);
                setDrawer(true);
              }}
              onClose={wide ? undefined : () => setPicked(null)}
            />
          ) : wide ? (
            <SiteHead track={track} />
          ) : null
        }
        inspectorLabel="Keyword details"
      >
        {!run ? (
          <NothingChecked track={track} icon={<Grid3x3 />}>
            Choose keywords and run a check on the Keywords tab.
          </NothingChecked>
        ) : (
          <>
            <ReportScope track={track} />
            <Panel
              title="Every keyword on every platform"
              action={
                <>
                  <span className="text-xs text-ink2">{plural(total, "keyword")}</span>
                  <label className="relative">
                    <span className="sr-only">Search keywords</span>
                    <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink3" />
                    <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search" className="rn-in w-44 pl-8" />
                  </label>
                  <a href={csv} className={btnGhost}>
                    <Download aria-hidden /> CSV
                  </a>
                </>
              }
            >
              <div className="flex flex-wrap gap-1.5 border-b border-line px-4 py-2" role="group" aria-label="Which keywords to show">
                {SHOWS.map((s) => (
                  <button key={s.key} type="button" aria-pressed={show === s.key} onClick={() => setShow(s.key)} className="rn-chip">
                    {s.label}
                  </button>
                ))}
              </div>
              {layout === "matrix" && rows.length > 0 && (
                <div className="border-b border-line">
                  <ResultsMatrix rows={rows} platforms={platforms} picked={shown} onPick={setPicked} />
                </div>
              )}
              <ResultsTable
                rows={rows}
                platforms={platforms}
                loading={loading}
                picked={shown?.key ?? null}
                sort={sort}
                onSort={setSort}
                onOpen={(key) => {
                  setPicked({ key, platform: null });
                  setDrawer(true);
                }}
              />
              <div className="px-4 pb-4 empty:hidden">
                <Pager page={page} pageCount={pages} onChange={setPage} />
              </div>
            </Panel>
          </>
        )}
      </TrackShell>
      {drawer && shown && <KeywordDrawer name={row?.keyword ?? shown.key} detail={detail} error={error} onClose={() => setDrawer(false)} />}
    </>
  );
}

function ResultsTable({
  rows,
  platforms,
  loading,
  picked,
  sort,
  onSort,
  onOpen,
}: {
  rows: KeywordRow[];
  platforms: VisPlatform[];
  loading: boolean;
  picked: string | null;
  sort: { key: string | null; dir: "asc" | "desc" };
  onSort: (next: { key: string; dir: "asc" | "desc" }) => void;
  onOpen: (key: string) => void;
}) {
  const cols = useMemo(() => ["keyword", "impressions", "position", "citedOn", ...platforms], [platforms]);
  const sorter = {
    key: sort.key,
    dir: sort.dir,
    can: (k: string) => cols.includes(k),
    toggle: (k: string) => onSort(sort.key === k ? { key: k, dir: sort.dir === "asc" ? "desc" : "asc" } : { key: k, dir: k === "keyword" || k === "position" ? "asc" : "desc" }),
  };
  return (
    <div className="overflow-x-auto">
      <table className="rn-tbl" style={{ minWidth: 420 + platforms.length * 112 }}>
        <caption className="sr-only">Keyword by platform: cited with your position, named, absent or no AI answer</caption>
        <thead>
          <tr>
            <SortableTh sort={sorter} col="keyword">Keyword</SortableTh>
            <SortableTh sort={sorter} col="impressions" align="right" className="text-right">Impr.</SortableTh>
            <SortableTh sort={sorter} col="position" align="right" className="text-right">Pos.</SortableTh>
            {platforms.map((p) => (
              <SortableTh key={p} sort={sorter} col={p}>
                <span className="inline-flex items-center gap-1">
                  <PlatformIcon platform={p} size={14} />
                  {PLATFORM_SHORT[p]}
                </span>
              </SortableTh>
            ))}
            <SortableTh sort={sorter} col="citedOn" align="right" className="text-right">Cited on</SortableTh>
          </tr>
        </thead>
        <tbody>
          {!rows.length ? (
            <tr>
              <td colSpan={4 + platforms.length} className="py-10! text-center text-ink2">
                {loading ? (
                  <span role="status" className="inline-flex items-center gap-1.5">
                    <LoaderCircle aria-hidden className="size-3.5 motion-safe:animate-spin" /> Loading…
                  </span>
                ) : (
                  "No keyword matches."
                )}
              </td>
            </tr>
          ) : (
            rows.map((r) => (
              <tr key={r.key} className={picked === r.key ? rowOn : undefined}>
                <td className="min-w-[200px]">
                  <button type="button" aria-haspopup="dialog" onClick={() => onOpen(r.key)} title="See every platform's answer" className={pickCls}>
                    <SiteText untrusted>{r.keyword}</SiteText>
                  </button>
                  {r.branded && <span className="rn-tag ml-2">Brand</span>}
                </td>
                <td className="text-right tabular-nums">{fmt(r.impressions)}</td>
                <td className="text-right tabular-nums">{r.position != null ? r.position.toFixed(1) : r.organicRank != null ? `#${r.organicRank}` : "—"}</td>
                {platforms.map((p) => (
                  <td key={p}>
                    <StateCell state={r.checks[p]?.s as CheckState | null | undefined} position={r.checks[p]?.p} />
                  </td>
                ))}
                <td className="text-right font-semibold tabular-nums">{r.citedOn}</td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

/** The details panel: one keyword's result on each platform, then its answers (or only the one that's picked). */
function KeywordDetails({
  name,
  row,
  platforms,
  platform,
  detail,
  error,
  onPlatform,
  onOpen,
  onClose,
}: {
  name: string;
  row: KeywordRow | undefined;
  platforms: VisPlatform[];
  platform: VisPlatform | null;
  detail: KeywordDetail | null;
  error: string | null;
  onPlatform: (p: VisPlatform | null) => void;
  onOpen: () => void;
  onClose?: () => void;
}) {
  const k = detail?.keyword;
  const checks = detail?.checks.filter((c) => !platform || c.platform === platform) ?? [];
  return (
    <>
      <InspectorHead kind={platform ? <PlatformName platform={platform} /> : "Keyword"} onClose={onClose}>
        <SiteText untrusted>{k?.keyword ?? name}</SiteText>
      </InspectorHead>
      <InspectorSection title="Result on each platform">
        <ul className="-mx-2 flex flex-col">
          {platforms.map((p) => {
            const here = platform === p;
            const check = row?.checks[p];
            const saved = detail?.checks.find((c) => c.platform === p);
            return (
              <li key={p}>
                <button
                  type="button"
                  aria-pressed={here}
                  title={here ? "Show every platform's answer" : `Show only ${PLATFORM_LABEL[p]}'s answer`}
                  onClick={() => onPlatform(here ? null : p)}
                  className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-acc ${here ? "bg-tint" : "hover:bg-raise"}`}
                >
                  <PlatformName platform={p} />
                  <StateCell state={check ? check.s : saved ? stateOfCheck(saved) : undefined} position={check ? check.p : saved?.facts?.p} />
                </button>
              </li>
            );
          })}
        </ul>
        <button type="button" onClick={onOpen} className={`${btnPrimary} w-full`}>
          Read every answer
        </button>
      </InspectorSection>
      {error && (
        <InspectorSection>
          <p className="text-danger" role="alert">
            {error}
          </p>
        </InspectorSection>
      )}
      {!detail && !error && (
        <InspectorSection>
          <p className="flex items-center gap-1.5 text-ink2" role="status">
            <LoaderCircle aria-hidden className="size-3.5 motion-safe:animate-spin" /> Loading…
          </p>
        </InspectorSection>
      )}
      {checks.map((c) => (
        <InspectorSection key={c.platform} title={undefined}>
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-semibold">
              <PlatformName platform={c.platform} />
            </h2>
            <StateCell state={stateOfCheck(c)} position={c.facts?.p} />
          </div>
          <Answer check={c} />
        </InspectorSection>
      ))}
      {k && (k.impressions != null || k.volume != null) && (
        <InspectorSection title={k.impressions != null ? "Search Console" : "Search volume"}>
          <Facts
            two
            rows={[
              ["Impr.", k.impressions != null ? fmt(k.impressions) : null],
              ["Clicks", k.impressions != null ? fmt(k.clicks) : null],
              ["Position", k.impressions != null ? (k.position?.toFixed(1) ?? "—") : null],
              ["Volume", k.volume != null ? fmt(k.volume) : null],
              ["Cited on", row ? `${row.citedOn} of ${platforms.length}` : null],
            ]}
          />
        </InspectorSection>
      )}
      {detail && (
        <InspectorSection>
          <KeptNote />
        </InspectorSection>
      )}
    </>
  );
}
