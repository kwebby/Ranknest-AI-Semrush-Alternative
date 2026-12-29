"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { Download, ExternalLink, FileText, LoaderCircle, Table2, Waypoints } from "lucide-react";
import { Facts, InspectorActions, InspectorHead, InspectorSection, PageBlock, useTopOnChange, useUrlChoice, useWide } from "@/components/reports/kit";
import { Pager } from "@/components/ui/Pager";
import { SortableTh } from "@/components/ui/SortableTh";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { PLATFORM_LABEL, PLATFORM_SHORT, type CitedPageRow, type VisPlatform } from "@/lib/geo/visibility/types";
import { pageLabel, pagesMap, type MapPage, type MapPlatform, type PagesMapModel } from "./pagesMap";
import { BigMap, SmallMap, type MapPick } from "./PagesMaps";
import { ReportScope, useReport } from "./ReportScope";
import { NothingChecked, SiteHead, TrackShell } from "./TrackShell";
import { Empty, Panel, PlatformIcon, PlatformName, btnGhost, download, fmt, pathOf, pickCls, plural, rowOn, tight } from "./ui";
import { trackFetch, useTrack, type Track } from "./useTrack";

/**
 * Your pages AI cites: which pages earn the citations, on which platforms, for which keywords (all
 * checks by default, or one run). The server sorts and pages the table. The map above it joins each
 * page to the platforms that cite it, and the Map view draws more of it, at a size you can read.
 */

const LAYOUTS = ["pages", "map"] as const;
type Layout = (typeof LAYOUTS)[number];
const VIEWS: PageView<Layout>[] = [
  { value: "pages", label: "Pages", icon: Table2 },
  { value: "map", label: "Map", icon: Waypoints },
];

/** How many pages each map names. The rest share a box. */
const ON_MAP: Record<Layout, number> = { pages: 8, map: 30 };
/** The most rows the server sends at once. The maps add up what it sends, and say so when there are more. */
const MAP_ROWS = 500;

interface PageRows {
  rows: CitedPageRow[];
  pages: number;
  total: number;
}
const NO_ROWS: PageRows = { rows: [], pages: 1, total: 0 };

export function CitedPagesPage() {
  const track = useTrack();
  const run = track.data?.latest;
  const { platforms, version } = useReport(track);
  const site = track.data?.target ?? "";
  const [layout, setLayout] = useUrlChoice("view", LAYOUTS, "pages");
  useTopOnChange(layout);
  const wide = useWide();
  const qs = track.qs;

  const [page, setPage] = useState(0);
  const [sort, setSort] = useState<{ key: string | null; dir: "asc" | "desc" }>({ key: null, dir: "desc" });
  const [list, setList] = useState<PageRows>(NO_ROWS);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setPage(0), [sort]);
  useEffect(() => {
    if (!run) return;
    let live = true;
    void trackFetch<PageRows>(`/api/geo/ai-visibility/track/report?${qs({ view: "pages", page: page + 1, size: 50, sort: sort.key ?? undefined, dir: sort.dir })}`)
      .then((json) => {
        if (!live) return;
        setList({ rows: json.rows ?? [], pages: json.pages ?? 1, total: json.total ?? 0 });
        setError(null);
      })
      .catch((err) => {
        if (!live) return;
        setList(NO_ROWS);
        setError((err as Error).message);
      })
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [run?.id, qs, page, version, sort]); // eslint-disable-line react-hooks/exhaustive-deps

  // The maps show every page, whatever the table's order and page.
  const [every, setEvery] = useState<PageRows>(NO_ROWS);
  useEffect(() => {
    if (!run) return;
    let live = true;
    void trackFetch<PageRows>(`/api/geo/ai-visibility/track/report?${qs({ view: "pages", page: 1, size: MAP_ROWS })}`)
      .then((json) => live && setEvery({ rows: json.rows ?? [], pages: json.pages ?? 1, total: json.total ?? 0 }))
      .catch(() => live && setEvery(NO_ROWS));
    return () => {
      live = false;
    };
  }, [run?.id, qs, version]); // eslint-disable-line react-hooks/exhaustive-deps
  const model = useMemo(() => pagesMap(every.rows, platforms, site, ON_MAP[layout]), [every.rows, platforms.join(","), site, layout]); // eslint-disable-line react-hooks/exhaustive-deps

  const [picked, setPicked] = useState<MapPick | null>(null);
  const about = `${track.property} ${track.target} ${track.run}`;
  useEffect(() => setPicked(null), [about]);
  // A wide window starts with the most-cited page. A narrow one shows nothing until something is picked.
  const shown: MapPick | null = picked ?? (wide && model.pages[0] ? { kind: "page", id: model.pages[0].id } : null);
  const row = shown?.kind === "page" ? (list.rows.find((r) => r.url === shown.id) ?? every.rows.find((r) => r.url === shown.id)) : undefined;
  const rest = shown?.kind === "page" && !row ? model.pages.find((p) => p.id === shown.id && !p.url) : undefined;
  const platform = shown?.kind === "platform" ? model.platforms.find((p) => p.platform === shown.platform) : undefined;
  const close = wide ? undefined : () => setPicked(null);

  const csv = `/api/geo/ai-visibility/track/export?${qs({ view: "pages" })}`;
  const cols = ["url", "citations", "keywords", ...platforms];
  const sorter = {
    key: sort.key,
    dir: sort.dir,
    can: (k: string) => cols.includes(k),
    toggle: (k: string) => setSort((s) => (s.key === k ? { key: k, dir: s.dir === "asc" ? "desc" : "asc" } : { key: k, dir: k === "url" ? "asc" : "desc" })),
  };

  return (
    <>
      {list.rows.length > 0 && (
        <PageTools
          views={VIEWS}
          view={layout}
          onView={setLayout}
          onExport={() => download(csv)}
          exportLabel="Export CSV"
          ask={`Which of ${site || "my site"}'s pages does AI cite most, and how can I get more of my pages cited?`}
        />
      )}
      <TrackShell
        track={track}
        inspector={
          row ? (
            <PageDetails track={track} row={row} site={site} platforms={platforms} onClose={close} />
          ) : rest ? (
            <RestDetails rest={rest} platforms={platforms} onClose={close} />
          ) : platform ? (
            <PlatformDetails platform={platform} model={model} rows={every.rows} site={site} onPick={setPicked} onClose={close} />
          ) : wide ? (
            <SiteHead track={track} />
          ) : null
        }
      >
        {!run ? (
          <NothingChecked track={track} icon={<FileText />}>
            Run a check on the Keywords tab first.
          </NothingChecked>
        ) : loading && !list.rows.length ? (
          <p className="flex items-center justify-center gap-2 py-16 text-xs text-ink2" role="status">
            <LoaderCircle aria-hidden className="size-4 motion-safe:animate-spin" /> Loading…
          </p>
        ) : error ? (
          <>
            <ReportScope track={track} />
            <Empty icon={<FileText />} title="Your pages could not be loaded">
              {error}
            </Empty>
          </>
        ) : !list.rows.length ? (
          <>
            <ReportScope track={track} />
            <Empty icon={<FileText />} title="No page of yours is cited yet">
              As answers cite your site, the pages they cite show up here.
            </Empty>
          </>
        ) : (
          <>
            <ReportScope track={track} />
            <Panel
              title="Your pages AI cites"
              action={
                <>
                  <span className="text-xs text-ink2">
                    {every.total > every.rows.length
                      ? `The map covers your ${fmt(every.rows.length)} most-cited pages of ${fmt(every.total)}`
                      : `${plural(list.total, "page")} earned ${plural(model.total, "citation")}`}
                  </span>
                  <a href={csv} className={btnGhost}>
                    <Download aria-hidden /> CSV
                  </a>
                </>
              }
            >
              {model.pages.length > 0 && (
                <div className="border-b border-line">
                  <p className="px-4 pt-2 text-[11px] leading-4 text-ink2">
                    {layout === "map" ? "A thicker line means more citations. Drag to move the map. Hold ⌘ or Ctrl and scroll to zoom." : "A thicker line means more citations."}
                  </p>
                  {layout === "map" ? (
                    <div className="px-4 pt-2 pb-3">
                      <div className="overflow-hidden rounded-lg border border-line">
                        <BigMap model={model} picked={shown} onPick={setPicked} />
                      </div>
                    </div>
                  ) : (
                    <SmallMap model={model} picked={shown} onPick={setPicked} />
                  )}
                </div>
              )}
              <div className="overflow-x-auto">
                <table className={`rn-tbl ${tight}`} style={{ minWidth: 500 + platforms.length * 86 }}>
                  <caption className="sr-only">Your pages cited by the AI answers</caption>
                  <thead>
                    <tr>
                      <SortableTh sort={sorter} col="url">Page</SortableTh>
                      <SortableTh sort={sorter} col="citations" align="right" className="text-right">Citations</SortableTh>
                      <SortableTh sort={sorter} col="keywords" align="right" className="text-right">Keywords</SortableTh>
                      {platforms.map((p) => (
                        <SortableTh key={p} sort={sorter} col={p} align="right" className="text-right">
                          <span className="inline-flex items-center gap-1">
                            <PlatformIcon platform={p} size={14} /> {PLATFORM_SHORT[p]}
                          </span>
                        </SortableTh>
                      ))}
                      <th scope="col">For</th>
                    </tr>
                  </thead>
                  <tbody>
                    {list.rows.map((r) => {
                      const on = shown?.kind === "page" && shown.id === r.url;
                      return (
                        <tr key={r.url} className={`align-top ${on ? rowOn : ""}`}>
                          <td className="min-w-[180px] py-2!">
                            <span className="flex items-start gap-1.5">
                              <SiteIcon site={r.url} className="mt-px" />
                              <button type="button" aria-pressed={on} title={r.url} onClick={() => setPicked({ kind: "page", id: r.url })} className={`min-w-0 ${pickCls}`}>
                                {pageLabel(r.url, site)}
                              </button>
                              <a href={r.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${pageLabel(r.url, site)}`} title="Open page" className="mt-0.5 shrink-0 rounded-sm text-ink2 hover:text-acc-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc">
                                <ExternalLink aria-hidden className="size-3" />
                              </a>
                            </span>
                          </td>
                          <td className="py-2! text-right font-semibold tabular-nums">{fmt(r.citations)}</td>
                          <td className="py-2! text-right tabular-nums">{fmt(r.keywords)}</td>
                          {platforms.map((p) => (
                            <td key={p} className="py-2! text-right tabular-nums">
                              {fmt(r.byPlatform[p] ?? 0)}
                            </td>
                          ))}
                          <td className="min-w-[136px] py-2! text-ink2">
                            <SiteText untrusted>{r.sample.join(" · ")}</SiteText>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="px-4 pb-4 empty:hidden">
                <Pager page={page} pageCount={list.pages} onChange={setPage} />
              </div>
            </Panel>
          </>
        )}
      </TrackShell>
    </>
  );
}

const byPlatform = (by: Partial<Record<VisPlatform, number>>, platforms: VisPlatform[]) => platforms.map((p): [string, ReactNode] => [PLATFORM_LABEL[p], fmt(by[p] ?? 0)]);

function PageDetails({ track, row, site, platforms, onClose }: { track: Track; row: CitedPageRow; site: string; platforms: VisPlatform[]; onClose?: () => void }) {
  const more = row.keywords - row.sample.length;
  return (
    <>
      <InspectorHead kind="Your page" site={row.url} onClose={onClose}>
        {pageLabel(row.url, site)}
      </InspectorHead>
      <InspectorSection title="Citations">
        <Facts rows={[["Citations", <b key="n">{fmt(row.citations)}</b>], ["Keywords", fmt(row.keywords)], ...byPlatform(row.byPlatform, platforms)]} />
      </InspectorSection>
      <InspectorSection title="Address">
        <PageBlock url={row.url} />
      </InspectorSection>
      <InspectorSection title="For these keywords">
        <ul className="flex flex-col gap-1.5">
          {row.sample.map((k) => (
            <li key={k}>
              <Link
                href={track.href("/geo/ai-visibility/results", { search: k })}
                title="See its results"
                className="block rounded-md bg-raise px-2.5 py-1.5 [overflow-wrap:anywhere] hover:text-acc-ink focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-acc"
              >
                <SiteText untrusted>{k}</SiteText>
              </Link>
            </li>
          ))}
        </ul>
        {more > 0 && <p className="text-[11px] text-ink2">And {fmt(more)} more.</p>}
      </InspectorSection>
      <InspectorActions
        item={{
          source: "AI visibility",
          title: pathOf(row.url),
          fields: [["Citations", row.citations], ["Keywords", row.keywords], ...platforms.map((p) => [PLATFORM_LABEL[p], row.byPlatform[p] ?? 0] as const), ["Cited for", row.sample.join(", ")]],
          url: row.url,
        }}
      >
        <Link href={track.href("/geo/ai-visibility/competitors")} className={`${btnGhost} w-full`}>
          See who is cited instead
        </Link>
      </InspectorActions>
    </>
  );
}

function RestDetails({ rest, platforms, onClose }: { rest: MapPage; platforms: VisPlatform[]; onClose?: () => void }) {
  return (
    <>
      <InspectorHead kind="Your other cited pages" onClose={onClose}>
        {rest.label}
      </InspectorHead>
      <InspectorSection title="Citations">
        <Facts rows={[["Citations", <b key="n">{fmt(rest.citations)}</b>], ["Pages", fmt(rest.pages)], ...byPlatform(rest.by, platforms)]} />
        <p className="text-[11px] leading-4 text-ink2">Each of them is in the table.</p>
      </InspectorSection>
    </>
  );
}

function PlatformDetails({
  platform: p,
  model,
  rows,
  site,
  onPick,
  onClose,
}: {
  platform: MapPlatform;
  model: PagesMapModel;
  rows: CitedPageRow[];
  site: string;
  onPick: (pick: MapPick) => void;
  onClose?: () => void;
}) {
  const cited = rows.filter((r) => r.byPlatform[p.platform]).sort((a, b) => (b.byPlatform[p.platform] ?? 0) - (a.byPlatform[p.platform] ?? 0));
  return (
    <>
      <InspectorHead kind="Platform" onClose={onClose}>
        <PlatformName platform={p.platform} />
      </InspectorHead>
      <InspectorSection title="Citations">
        <Facts
          rows={[
            ["Citations", <b key="n">{fmt(p.citations)}</b>],
            ["Your pages cited", `${fmt(p.pages)} of ${fmt(rows.length)}`],
            ["Share of your citations", model.total ? `${Math.round((p.citations / model.total) * 100)}%` : "—"],
          ]}
        />
      </InspectorSection>
      <InspectorSection title="Pages it cites">
        {cited.length ? (
          <ul className="flex flex-col gap-1.5">
            {cited.slice(0, 20).map((r) => (
              <li key={r.url}>
                <button
                  type="button"
                  onClick={() => onPick({ kind: "page", id: r.url })}
                  className="flex w-full cursor-pointer items-start gap-2 rounded-md bg-raise px-2.5 py-1.5 text-left hover:text-acc-ink focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-acc"
                >
                  <SiteIcon site={r.url} size={14} className="mt-px" />
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{pageLabel(r.url, site)}</span>
                  <span className="shrink-0 text-ink2 tabular-nums">{fmt(r.byPlatform[p.platform])}</span>
                </button>
              </li>
            ))}
            {cited.length > 20 && <li className="text-[11px] text-ink2">And {fmt(cited.length - 20)} more.</li>}
          </ul>
        ) : (
          <p className="text-ink2">It doesn&apos;t cite any of your pages yet.</p>
        )}
      </InspectorSection>
    </>
  );
}
