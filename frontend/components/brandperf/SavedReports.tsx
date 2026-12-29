"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { FileText, History, Trash2 } from "lucide-react";
import { Pick, pickedRow } from "@/components/airesponses/parts";
import type { HistoryItem } from "@/components/history/HistoryModal";
import { Facts, InspectorHead, InspectorSection, MARK, Panel, moveBetweenMarks, useTip } from "@/components/reports/kit";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { timeAgo } from "@/lib/gsc/hooks";
import { comparable, opensHere, readSaved, usedText, type SavedReport } from "./model";

/**
 * The user's saved reports: the History menu, and the Saved reports view with how the newest brand
 * has changed. The built-in sample is never one of them. They're the selected property's (forProperty),
 * and a line says how many more the other properties have, so none looks lost.
 *
 * SPENDING: listing and opening reports only reads them. Deleting one asks first, because it can't be
 * undone and running it again costs money.
 *
 * AI chat can start a report, so the site it names is untrusted.
 */

export const reportHref = (id: string) => `/geo/brand-performance/${id}`;

export interface SavedList {
  saved: SavedReport[];
  /** Null until the list has been read. */
  state: "loading" | "ready" | "failed";
  reload: () => Promise<void>;
  /** The report being asked about, before it's deleted. */
  ask: (report: SavedReport) => void;
  /** The question, when there is one. Draw it at page level. */
  question: React.ReactNode;
  /** How many more there are for other properties. */
  elsewhere: number;
  /** Some property is selected, so a report that isn't filed under one says so. */
  selected: boolean;
}

/** The list for the property whose Brain is `brain` ("" for none). Until that's known, there's nothing to show. */
export function forProperty(list: SavedList, brain: string, known: boolean): SavedList {
  if (!known) return { ...list, saved: [], state: list.state === "ready" ? "loading" : list.state };
  const saved = list.saved.filter((report) => opensHere(report.scope, brain));
  return { ...list, saved, elsewhere: list.saved.length - saved.length, selected: !!brain };
}

/** Where the other properties' reports are. */
function Elsewhere({ count, className }: { count: number; className: string }) {
  if (!count) return null;
  return (
    <p className={`text-[11px] leading-4 text-ink2 ${className}`}>
      {count === 1 ? "1 more report is" : `${count} more reports are`} saved for other properties. Select a property in the sidebar to see its reports.
    </p>
  );
}

const NoProperty = () => <span className="rn-tag shrink-0 font-normal">No property</span>;

export function useSavedReports(): SavedList {
  const [saved, setSaved] = useState<SavedReport[]>([]);
  const [state, setState] = useState<SavedList["state"]>("loading");
  const [asking, setAsking] = useState<SavedReport | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [failed, setFailed] = useState(false);

  const reload = useCallback(async () => {
    try {
      const res = await fetch("/api/history?tool=brandperf", { cache: "no-store" });
      const json = (await res.json()) as { items?: HistoryItem[]; error?: string };
      if (!res.ok || json.error) throw new Error(json.error ?? "failed");
      setSaved((json.items ?? []).map(readSaved));
      setState("ready");
    } catch {
      // What's already listed stays.
      setState((was) => (was === "ready" ? was : "failed"));
    }
  }, []);

  useEffect(() => {
    void Promise.resolve().then(reload);
  }, [reload]);

  const ask = useCallback((report: SavedReport) => {
    setFailed(false);
    setAsking(report);
  }, []);

  /** Runs only from the question's own button. */
  const remove = async () => {
    if (!asking) return;
    setDeleting(true);
    setFailed(false);
    const res = await fetch(`/api/history/${encodeURIComponent(asking.id)}`, { method: "DELETE" }).catch(() => null);
    setDeleting(false);
    if (!res?.ok) {
      setFailed(true);
      return;
    }
    setAsking(null);
    void reload();
  };

  return {
    saved,
    state,
    reload,
    ask,
    elsewhere: 0,
    selected: false,
    question: asking && (
      <ConfirmDialog
        title={`Delete the report on ${asking.brand}?`}
        detail={
          <>
            This deletes the report saved {timeAgo(asking.at)}{asking.line ? ` (${asking.line})` : ""}. This can’t be undone, and running it again costs money.
            {failed && (
              <span role="alert" className="mt-2 block font-medium text-bad">
                It couldn’t be deleted. Please try again.
              </span>
            )}
          </>
        }
        busy={deleting}
        onConfirm={() => void remove()}
        onCancel={() => setAsking(null)}
      />
    ),
  };
}

function DeleteButton({ report, ask }: { report: SavedReport; ask: SavedList["ask"] }) {
  return (
    <button type="button" onClick={() => ask(report)} aria-label={`Delete the report on ${report.brand}, saved ${timeAgo(report.at)}`} title="Delete" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
      <Trash2 aria-hidden />
    </button>
  );
}

const EMPTY = "No saved reports yet.";
const FAILED = "Your saved reports couldn’t be read. Open this again to retry.";

/** The History button and its menu: each report opens on its own page. */
export function HistoryMenu({ list }: { list: SavedList }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  return (
    <div
      ref={box}
      className="relative"
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls="bp-history"
        onClick={() => {
          if (!open) void list.reload();
          setOpen(!open);
        }}
        className="rn-btn"
      >
        <History aria-hidden /> History
      </button>
      {open && (
        <div id="bp-history" className="rn-pop absolute right-0 z-50 mt-1 max-h-96 w-[340px] max-w-[80vw] overflow-y-auto">
          {list.saved.length === 0 ? (
            <p role="status" className="px-3 py-4 text-center text-xs text-ink2">
              {list.state === "failed" ? FAILED : list.state === "loading" ? "Loading…" : EMPTY}
            </p>
          ) : (
            <ul>
              {list.saved.map((report) => (
                <li key={report.id} className="flex items-center gap-1 rounded-md pr-1 hover:bg-raise">
                  <Link href={reportHref(report.id)} className="flex min-w-0 flex-1 items-start gap-2 rounded-md px-2.5 py-2 text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc">
                    <SiteIcon site={report.domain} untrusted className="mt-px" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium text-ink">{report.title}</span>
                        {list.selected && !report.scope && <NoProperty />}
                        <span className="shrink-0 text-[11px] text-ink2">{timeAgo(report.at)}</span>
                      </span>
                      {report.line && (
                        <span className="block truncate text-[11px] leading-4 text-ink2">
                          {report.line}
                          {report.location ? ` · ${report.location}` : ""}
                        </span>
                      )}
                    </span>
                  </Link>
                  <DeleteButton
                    report={report}
                    ask={(r) => {
                      setOpen(false);
                      list.ask(r);
                    }}
                  />
                </li>
              ))}
            </ul>
          )}
          <Elsewhere count={list.elsewhere} className="border-t border-line px-3 py-2" />
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------- view */

const SORT: SortColumns<SavedReport> = {
  brand: (r) => r.brand,
  sov: (r) => r.sov,
  sentiment: (r) => r.sentiment,
  mentions: (r) => r.mentions,
  country: (r) => r.location || null,
  saved: { value: (r) => r.at, first: "desc" },
};

const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const fullDay = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

/** The saved reports, and three charts when the newest brand has been run more than once. */
export function SavedReports({ list, picked, onPick }: { list: SavedList; picked: string | null; onPick: (id: string) => void }) {
  const { saved, state, ask } = list;
  const sort = useTableSort(saved, SORT);
  const series = comparable(saved);
  return (
    <>
      {series.length > 1 ? (
        <div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(240px,100%),1fr))]">
          <Trend title="Share of Voice" unit="%" points={series.map((r) => ({ id: r.id, at: r.at, value: r.sov, text: `${r.sov}%` }))} picked={picked} onPick={onPick} />
          <Trend title="Sentiment Score" points={series.map((r) => ({ id: r.id, at: r.at, value: r.sentiment, text: String(r.sentiment) }))} picked={picked} onPick={onPick} />
          <Trend title="Mentions" points={series.map((r) => ({ id: r.id, at: r.at, value: r.mentions, text: r.mentionsText ?? "" }))} picked={picked} onPick={onPick} />
        </div>
      ) : (
        saved.length > 0 && (
          <p className="rounded-lg border border-line bg-panel px-4 py-3 text-xs leading-[18px] text-ink2">
            <span className="font-medium text-ink">{saved[0].brand}</span> has one report{saved[0].location ? ` (${saved[0].location})` : ""}. Run the same brand and country again to see how it changes over time. A different brand name or country is a different search, so they aren’t compared.
          </p>
        )
      )}

      <Panel title="Saved reports" count={state === "ready" ? saved.length : undefined} subtitle={series.length > 1 ? `The charts follow ${series[0].brand}${series[0].location ? ` (${series[0].location})` : ""}. Share of Voice also depends on which competitors each report has.` : undefined}>
        {saved.length === 0 ? (
          <p role="status" className="px-4 py-8 text-center text-xs text-ink2">
            {state === "failed" ? FAILED : state === "loading" ? "Loading…" : EMPTY}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="rn-tbl min-w-[660px] [&_:is(th,td):not(:first-child,:last-child)]:px-1.5">
              <thead>
                <tr>
                  <SortableTh sort={sort} col="brand">Brand</SortableTh>
                  <SortableTh sort={sort} col="sov" align="right" className="text-right">Share of Voice</SortableTh>
                  <SortableTh sort={sort} col="sentiment" align="right" className="text-right">Sentiment</SortableTh>
                  <SortableTh sort={sort} col="mentions" align="right" className="text-right">Mentions</SortableTh>
                  <SortableTh sort={sort} col="country">Country</SortableTh>
                  <SortableTh sort={sort} col="saved">Saved</SortableTh>
                  <th scope="col" className="relative w-px">
                    <span className="sr-only">Open or delete</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {sort.rows.map((r) => (
                  <tr key={r.id} className={pickedRow(r.id === picked)}>
                    <td className="max-w-[220px]">
                      <Pick on={r.id === picked} onPick={() => onPick(r.id)} className="flex max-w-full items-center gap-1.5 py-1 font-medium">
                        <SiteIcon site={r.domain} untrusted />
                        {/* Under the name, so it doesn't widen the table. */}
                        <span className="flex min-w-0 flex-col items-start gap-0.5">
                          <span className="max-w-full truncate" title={r.brand}>
                            {r.brand}
                          </span>
                          {list.selected && !r.scope && <NoProperty />}
                        </span>
                        {r.byChat && <span className="rn-tag shrink-0 font-normal">AI chat</span>}
                      </Pick>
                    </td>
                    <td className="text-right">{r.sov === null ? "—" : `${r.sov}%`}</td>
                    <td className="text-right">{r.sentiment ?? "—"}</td>
                    <td className="text-right">{r.mentionsText ?? "—"}</td>
                    <td className="whitespace-nowrap text-ink2">{r.location || "—"}</td>
                    <td className="whitespace-nowrap text-ink2" title={new Date(r.at).toLocaleString()}>
                      {fullDay(r.at)}
                    </td>
                    <td className="whitespace-nowrap">
                      <span className="flex items-center justify-end gap-1">
                        <Link href={reportHref(r.id)} aria-label={`Open the report on ${r.brand}, ${fullDay(r.at)}`} className="rn-btn rn-btn-sm">
                          Open
                        </Link>
                        <DeleteButton report={r} ask={ask} />
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Elsewhere count={list.elsewhere} className="border-t border-line px-4 py-2.5" />
      </Panel>
    </>
  );
}

/** The report picked in that view. */
export function SavedDetails({ report, ask, onClose }: { report: SavedReport; ask: SavedList["ask"]; onClose?: () => void }) {
  return (
    <>
      <InspectorHead kind="Saved report" site={report.domain} untrusted onClose={onClose}>
        {report.brand}, {fullDay(report.at)}
      </InspectorHead>
      <InspectorSection title="Results">
        <Facts
          rows={[
            ["Share of Voice", report.sov === null ? null : `${report.sov}%`],
            ["Sentiment", report.sentiment],
            ["Mentions", report.mentionsText],
            ["Domain", report.domain],
            ["Country", report.location],
            ["Competitors", <SiteText key="used" untrusted>{usedText(report.used)}</SiteText>],
            ["Made in", report.byChat ? "AI chat" : null],
          ]}
        />
        <p className="leading-[18px] text-ink2">Analyzing the same domain, brand and country opens the newest saved report, whichever competitors it used. Re-run makes a new one.</p>
      </InspectorSection>
      <InspectorSection title="Actions">
        <Link href={reportHref(report.id)} className="rn-btn rn-btn-pri w-full">
          <FileText aria-hidden /> Open the report
        </Link>
        <button type="button" onClick={() => ask(report)} className="rn-btn w-full">
          <Trash2 aria-hidden /> Delete
        </button>
      </InspectorSection>
    </>
  );
}

interface TrendPoint {
  id: string;
  at: string;
  value: number;
  text: string;
}

/** Three round lines: the lowest at or under every value, the highest at or over them. */
export function trendAxis(values: readonly number[]): { low: number; step: number } {
  const min = Math.min(...values);
  const max = Math.max(...values);
  for (let power = 1; ; power *= 10) {
    for (const m of [1, 2, 5]) {
      const step = m * power;
      const low = Math.floor(min / step) * step;
      if (low + 2 * step >= max) return { low, step };
    }
  }
}

/** One measure, with its points as far apart as their dates. */
function Trend({ title, unit = "", points, picked, onPick }: { title: string; unit?: string; points: TrendPoint[]; picked: string | null; onPick: (id: string) => void }) {
  const tip = useTip();
  const { low, step } = trendAxis(points.map((p) => p.value));
  const first = points[0];
  const last = points[points.length - 1];
  const start = Date.parse(first.at);
  const span = Date.parse(last.at) - start || 1;
  const x = (p: TrendPoint) => (100 * (Date.parse(p.at) - start)) / span;
  const y = (p: TrendPoint) => 100 - (100 * (p.value - low)) / (2 * step);
  const entry = (points.find((p) => p.id === picked) ?? last).id;
  return (
    <Panel title={title} actions={<span className="text-[13px] font-semibold text-ink">{last.text}</span>}>
      <div ref={tip.box} className="relative px-4 py-3 text-[11px] leading-4 text-ink3">
        <div className="flex gap-3">
          <div aria-hidden className="relative h-[130px] w-9 shrink-0">
            {[2, 1, 0].map((n) => (
              <span key={n} className="absolute right-0 -translate-y-1/2" style={{ top: `${100 - 50 * n}%` }}>
                {low + n * step}
                {unit}
              </span>
            ))}
          </div>
          <div role="group" aria-label={`${title}: ${first.text} on ${fullDay(first.at)}, ${last.text} on ${fullDay(last.at)}`} onKeyDown={moveBetweenMarks} className="relative mr-3 h-[130px] min-w-0 flex-1">
            <svg aria-hidden viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible">
              {[0, 50, 100].map((at) => (
                <line key={at} x1={0} x2={100} y1={at} y2={at} className={at === 100 ? "stroke-line2" : "stroke-line"} vectorEffect="non-scaling-stroke" />
              ))}
              <polyline points={points.map((p) => `${x(p).toFixed(2)},${y(p).toFixed(2)}`).join(" ")} fill="none" stroke="var(--s1)" strokeWidth={2} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
            </svg>
            {points.map((p) => (
              <button
                key={p.id}
                type="button"
                data-mark
                tabIndex={p.id === entry ? 0 : -1}
                aria-pressed={p.id === picked}
                aria-label={`${fullDay(p.at)}: ${p.text}`}
                onClick={() => onPick(p.id)}
                {...tip.on({ title: fullDay(p.at), rows: [[title, p.text]] })}
                className={`absolute flex size-6 -translate-1/2 items-center justify-center rounded-full ${MARK}`}
                style={{ left: `${x(p)}%`, top: `${y(p)}%` }}
              >
                <span className={`rounded-full border-2 border-panel ${p.id === picked ? "size-3.5 bg-acc" : "size-2.5 bg-s1"}`} />
              </button>
            ))}
          </div>
        </div>
        <div aria-hidden className="mt-2 ml-12 flex justify-between">
          <span>{day(first.at)}</span>
          <span>{day(last.at)}</span>
        </div>
        {tip.card}
      </div>
    </Panel>
  );
}
