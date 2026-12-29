"use client";

/**
 * Every keyword gap: its searches, difficulty and intent, each compared site's position, yours, and the
 * score. Row actions: follow the keyword (free) and scan it on the map (opens the grid with the keyword
 * chosen; nothing starts there by itself). With `site` (GET /api/local/gaps, from the website's Knowledge
 * Base): whether the business's site already has a page about each keyword, or not yet.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Check, CircleDashed, Grid3x3, Plus, UserCheck, UserPlus } from "lucide-react";
import { SortableTh, useTableSort } from "@/components/ui/SortableTh";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { LOCAL_WORD, type GapRunData, type Opportunity } from "@/lib/local/gaps/types";
import type { GapSite, SitePage } from "@/lib/local/kb";
import { businessHref } from "../LocalShell";
import { Button, FOCUS } from "../ui";

const PAGE = 100;

const INTENT: Record<string, string> = { commercial: "Commercial", transactional: "Transactional", informational: "Informational", navigational: "Navigational" };

/** A position as the table shows it: a number, "—" for not in the top 100, "?" when that site's list didn't come back. */
function Pos({ value, label }: { value: number | null | undefined; label: string }) {
  if (value === undefined) return <span className="text-ink3" title={`${label}: didn't come back`}>?</span>;
  if (value === null) return <span className="text-ink3" title={`${label}: not in the top 100`}>—</span>;
  return <span title={`${label}: #${value}`} className={value <= 3 ? "font-semibold" : ""}>{value}</span>;
}

/** The key the site's matches are kept under: lib/local/kb gapKey (a server module, so its rule is repeated here). */
export const pageKey = (keyword: string): string => keyword.toLowerCase().normalize("NFKC").replace(/\s+/g, " ").trim();
const LEVEL_ORDER: Record<SitePage["level"], number> = { high: 0, medium: 1, low: 2, none: 3 };

const pathOf = (url: string): string => {
  try {
    const u = new URL(url);
    return decodeURIComponent(u.pathname) || "/";
  } catch {
    return url;
  }
};

/** The site's page for a keyword: its address and how sure the match is, or that there's none yet. */
export function PageCell({ page }: { page: SitePage | undefined }) {
  if (!page || page.status === "none" || !page.url) {
    return (
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-ink2">
        <CircleDashed className="size-3.5 shrink-0" aria-hidden /> No page yet: write one
      </span>
    );
  }
  const sure = `${Math.round(page.confidence * 100)}% sure`;
  return (
    <span className="inline-flex max-w-full items-center gap-1.5">
      <SiteIcon site={page.url} size={14} untrusted />
      <a href={page.url} target="_blank" rel="noreferrer noopener" className={`truncate text-ink hover:underline ${FOCUS}`} title={`${page.title ? `${page.title}: ` : ""}${page.url} (${sure})`}>
        {pathOf(page.url)}
      </a>
      <span className="rn-tag shrink-0" title={page.status === "mention" ? `The page mentions it, but isn't about it (${sure})` : `Its title, address or headings say it (${sure})`}>
        {page.status === "mention" ? "Only mentioned" : page.level === "high" ? "Strong" : "Likely"}
      </span>
    </span>
  );
}

export function GapTable({
  rows,
  data,
  businessId,
  tracked,
  onTrack,
  busyKeyword,
  watched,
  onFollow,
  selected,
  onSelect,
  site,
}: {
  rows: Opportunity[];
  data: GapRunData;
  businessId: string;
  /** The business's keywords: tracked ones show "Tracked". */
  tracked: string[];
  onTrack: (keyword: string) => void;
  busyKeyword: string | null;
  /** The competitors the business follows (cids). */
  watched: string[];
  onFollow: (cid: string) => void;
  selected: string | null;
  onSelect: (keyword: string | null) => void;
  /** The website's page about each keyword, from its Knowledge Base. No column without one. */
  site?: GapSite | null;
}) {
  const pages = site?.kb ? site.matches : null;
  const [limit, setLimit] = useState(PAGE);
  // Made once per check, so the sorted rows keep their identity between renders.
  const columns = useMemo(() => {
    const out: Record<string, (r: Opportunity) => unknown> = {
      keyword: (r) => r.keyword.toLowerCase(),
      volume: (r) => r.volume,
      kd: (r) => r.kd ?? 50,
      intent: (r) => r.intent,
      you: (r) => r.you ?? 101,
      score: (r) => r.score,
    };
    for (const c of data.competitors) out[`c:${c.domain}`] = (r) => (typeof r.positions[c.domain] === "number" ? r.positions[c.domain] : 101);
    if (pages) out.page = (r) => LEVEL_ORDER[pages[pageKey(r.keyword)]?.level ?? "none"];
    return out;
  }, [data.competitors, pages]);
  const sort = useTableSort(rows, columns, { onSort: () => setLimit(PAGE) });
  const isTracked = new Set(tracked.map((k) => k.toLowerCase()));
  const body = useRef<HTMLTableSectionElement>(null);

  // A dot picked on the chart: show its row, even past the first page.
  useEffect(() => {
    if (!selected) return;
    const at = sort.rows.findIndex((r) => r.keyword === selected);
    setLimit((n) => (at >= n ? Math.ceil((at + 1) / PAGE) * PAGE : n));
    const frame = requestAnimationFrame(() => body.current?.querySelector('[data-selected="true"]')?.scrollIntoView({ block: "nearest" }));
    return () => cancelAnimationFrame(frame);
  }, [selected, sort.rows]);

  return (
    <div className="flex flex-col">
      <div className="overflow-x-auto">
        <table className={`rn-tbl ${pages ? "min-w-[980px]" : "min-w-[780px]"}`}>
          <thead>
            <tr>
              <SortableTh sort={sort} col="keyword">Keyword</SortableTh>
              <SortableTh sort={sort} col="volume" align="right" title="Searches a month">Searches</SortableTh>
              <SortableTh sort={sort} col="kd" align="right" title="Keyword difficulty, 0–100">Difficulty</SortableTh>
              <SortableTh sort={sort} col="intent">Intent</SortableTh>
              {data.competitors.map((c) => (
                <SortableTh
                  key={c.domain}
                  sort={sort}
                  col={`c:${c.domain}`}
                  align="right"
                  title={c.name ? `${c.name} (${c.domain})` : c.domain}
                  after={
                    c.cid ? (
                      <button
                        type="button"
                        aria-pressed={watched.includes(c.cid)}
                        onClick={() => onFollow(c.cid!)}
                        title={watched.includes(c.cid) ? `Following ${c.name ?? c.domain}. Click to stop.` : `Follow ${c.name ?? c.domain}: Tracking and Competitors show it`}
                        className={`rounded-sm p-0.5 text-ink2 hover:text-ink aria-pressed:text-acc-ink ${FOCUS}`}
                      >
                        {watched.includes(c.cid) ? <UserCheck className="size-3.5" aria-hidden /> : <UserPlus className="size-3.5" aria-hidden />}
                        <span className="sr-only">{watched.includes(c.cid) ? "Following" : "Follow"} {c.name ?? c.domain}</span>
                      </button>
                    ) : undefined
                  }
                >
                  {/* Below 1500 px the site's icon stands for it (its name is the tooltip and the screen reader's). */}
                  <span className="inline-flex max-w-[92px] items-center gap-1">
                    <SiteIcon site={c.domain} size={14} untrusted />
                    <span className="truncate max-[1500px]:sr-only">{c.domain}</span>
                  </span>
                </SortableTh>
              ))}
              <SortableTh sort={sort} col="you" align="right">You</SortableTh>
              {pages && (
                <SortableTh sort={sort} col="page" title="Your website's page about it, from its Knowledge Base">
                  Your page
                </SortableTh>
              )}
              <SortableTh sort={sort} col="score" align="right">Score</SortableTh>
              <th scope="col" className="text-right">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody ref={body}>
            {sort.rows.slice(0, limit).map((r) => {
              const on = r.keyword === selected;
              const followed = isTracked.has(r.keyword.toLowerCase());
              return (
                <tr key={r.keyword} data-selected={on} className={on ? "[&>td]:bg-tint" : ""}>
                  <td className="min-w-[164px] max-w-[280px]">
                    <button type="button" onClick={() => onSelect(on ? null : r.keyword)} aria-pressed={on} className={`rounded-sm text-left font-medium text-ink hover:underline ${FOCUS}`}>
                      {r.keyword}
                    </button>
                    <div className="mt-0.5 flex flex-wrap gap-1">
                      {r.local && <span className="rn-tag">{LOCAL_WORD[r.local]}</span>}
                      {r.mapGap && <span className="rn-tag" title="Scanned on the map: you're outside the top 3 at most points">Map gap too</span>}
                    </div>
                  </td>
                  <td className="text-right tabular-nums">{r.volume.toLocaleString("en-US")}</td>
                  <td className="text-right tabular-nums">{r.kd ?? <span className="text-ink3">—</span>}</td>
                  <td className="text-ink2">{INTENT[r.intent] ?? (r.intent || "—")}</td>
                  {data.competitors.map((c) => (
                    <td key={c.domain} className="text-right tabular-nums">
                      {r.kind === "behind" && r.positions[c.domain] == null ? <span className="text-ink3" title="Not asked: this keyword came from your own list">·</span> : <Pos value={r.positions[c.domain]} label={c.domain} />}
                    </td>
                  ))}
                  <td className="text-right tabular-nums">{r.you === null ? <span className="text-ink3" title="Not in the top 100">—</span> : r.you}</td>
                  {pages && (
                    <td className="max-w-[240px]">
                      <PageCell page={pages[pageKey(r.keyword)]} />
                    </td>
                  )}
                  <td className="text-right font-semibold tabular-nums">{r.score.toLocaleString("en-US")}</td>
                  <td className="text-right whitespace-nowrap">
                    <span className="inline-flex gap-1">
                      <Button
                        size="sm"
                        variant="quiet"
                        disabled={followed || busyKeyword !== null || tracked.length >= 50}
                        onClick={() => onTrack(r.keyword)}
                        title={followed ? "Tracked: the map grid and Tracking use it" : tracked.length >= 50 ? "50 keywords are tracked already" : "Track it: adds it to this business's keywords (free)"}
                      >
                        {followed ? <Check className="size-3.5" aria-hidden /> : <Plus className="size-3.5" aria-hidden />}
                        {followed ? "Tracked" : busyKeyword === r.keyword ? "Adding…" : "Track"}
                        <span className="sr-only"> {r.keyword}</span>
                      </Button>
                      <Link
                        href={businessHref(businessId, "grid", { keyword: r.keyword })}
                        className="rn-btn rn-btn-sm rn-btn-quiet"
                        title="Scan on the map: opens the map grid with this keyword chosen. Nothing is scanned until you start it."
                      >
                        <Grid3x3 className="size-3.5" aria-hidden /> Scan
                        <span className="sr-only"> {r.keyword} on the map</span>
                      </Link>
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {sort.rows.length > limit && (
        <div className="flex items-center justify-center gap-2 border-t border-line px-4 py-2.5 text-[11px] text-ink2">
          Showing {limit.toLocaleString("en-US")} of {sort.rows.length.toLocaleString("en-US")}
          <Button size="sm" onClick={() => setLimit((n) => n + PAGE)}>Show {Math.min(PAGE, sort.rows.length - limit)} more</Button>
        </div>
      )}
    </div>
  );
}
