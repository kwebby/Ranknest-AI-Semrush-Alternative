"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { CalendarClock, History, LoaderCircle, RefreshCw, Search, Split, Table2, TriangleAlert } from "lucide-react";
import { useProperty } from "@/components/providers/PropertyProvider";
import { Empty, Panel, btnGhost, btnPrimary, fmt, linkCls, pickCls, plural, rowOn } from "@/components/aivis/track/ui";
import { useViewParam } from "@/components/dashboard/useViewParam";
import { Facts, InspectorHead, InspectorSection, moveBetweenMarks, useTopOnChange, useWide } from "@/components/reports/kit";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { Pager } from "@/components/ui/Pager";
import { SortableTh, useServerSort } from "@/components/ui/SortableTh";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { usd } from "@/lib/dataforseo/prices";
import type { HistoryRow } from "@/lib/geo/fanout/history";
import { ENGINES, ENGINE_ICON, ENGINE_LABEL } from "@/lib/geo/fanout/model";
import type { AnswerLimits } from "@/lib/geo/fanout/runs";
import type { FanoutEngine } from "@/lib/geo/fanout/types";
import { FanoutPage } from "./FanoutPage";
import { keywordHref } from "./KeywordBox";
import { LimitsNote } from "./KeywordPage";
import { cardCls } from "./MapStage";
import { searches } from "./QueryViews";
import { byDay, costText } from "./historyDays";
import { BRAND_WORD, BackfillProgress, BrandCell, EngineChip, Loading, Problem, SearchText, brandRow, dateTime, fanoutFetch, noteCls, type BackfillState } from "./ui";
import { useVisit } from "./useVisit";

/**
 * GEO → Query Fan-Out → History: every lookup, one row each, with what it cost. Opening a row shows that
 * run exactly as it was saved, free. Optionally a row per keyword AI Visibility checks recorded searches
 * for; those have no answer text, and the row says so. Paged, sorted and searched on the server. The
 * Timeline view draws the same page of rows by day, above the table.
 *
 * SPENDING: nothing on this page can buy anything. It only reads, and its links only open saved runs.
 */

interface Data {
  property: string | null;
  backfill: BackfillState;
  limits: AnswerLimits;
  lookups: number;
  checks: number;
  rows: HistoryRow[];
  total: number;
  page: number;
  pages: number;
}

const LAYOUTS = ["table", "timeline"] as const;
type Layout = (typeof LAYOUTS)[number];
const VIEWS: PageView<Layout>[] = [
  { value: "table", label: "Table", icon: Table2 },
  { value: "timeline", label: "Timeline", icon: CalendarClock },
];

const NO_COST = "Paid as part of its AI Visibility run";
const hrefOfRow = (r: HistoryRow) => keywordHref(r.keyword, r.kind === "lookup" ? r.id : null);
const marketOf = (r: HistoryRow) => (r.market ? `${r.market.locationName}, ${r.market.languageCode}` : null);
/** A lookup counts its answers. A check keyword keeps a state, with no answers to count. */
const Brand = ({ row: r }: { row: HistoryRow }) => (r.brandCounts ? <BrandCell row={{ brand: r.brandCounts }} /> : <BrandCell row={brandRow(r.brand)} label={BRAND_WORD[r.brand]} />);

/** Everything on the page that's about one property. */
interface Held {
  data: Data | null;
  /** Which load is the newest. */
  load: number;
  refreshing: boolean;
  error: string | null;
  chosen: string | null;
}
const START: Held = { data: null, load: 0, refreshing: false, error: null, chosen: null };

export function HistoryPage() {
  const { selected, loading: propertyLoading } = useProperty();
  const property = selected?.siteUrl ?? "";
  const [layout, setLayout] = useViewParam(LAYOUTS, "table");
  useTopOnChange(layout);
  const wide = useWide();
  // Cleared as soon as the property changes: one site's lookups can't show under another.
  const { state, update } = useVisit(property, START);
  const { data, refreshing, error, chosen } = state;
  const setChosen = (next: string | null) => update({ chosen: next });
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  const [engine, setEngine] = useState<FanoutEngine | "">("");
  const [checks, setChecks] = useState(false);
  const [page, setPage] = useState(1);
  const sort = useServerSort({ when: "desc", keyword: "asc", searches: "desc", brand: "desc", cost: "desc" }, { onSort: () => setPage(1) });
  const loads = useRef(0);

  // Asks the server once typing pauses, not on every key.
  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(text.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [text]);

  const load = useCallback(async () => {
    const id = (loads.current += 1);
    update({ load: id, refreshing: true });
    try {
      const sp = new URLSearchParams({ ...(property ? { property } : {}), page: String(page), size: "50", ...(search ? { search } : {}), ...(engine ? { engine } : {}), ...(checks ? { checks: "1" } : {}), ...(sort.key ? { sort: sort.key, dir: sort.dir } : {}) });
      const json = await fanoutFetch<Data>(`/api/geo/query-fan-out/history?${sp}`);
      // Only the newest one counts: an older reply can come back after it.
      update((now) => (now.load !== id ? {} : { data: json, error: null, refreshing: false }));
    } catch (err) {
      update((now) => (now.load !== id ? {} : { error: (err as Error).message, refreshing: false }));
    }
  }, [update, property, page, search, engine, checks, sort.key, sort.dir]);

  useEffect(() => {
    if (propertyLoading) return;
    void load();
  }, [propertyLoading, load]);

  if (!data && !error)
    return (
      <FanoutPage>
        <Loading>Loading your lookups…</Loading>
      </FanoutPage>
    );
  if (!data)
    return (
      <FanoutPage>
        <Empty icon={<TriangleAlert />} title="Could not load the history">
          <p>{error}</p>
          <button type="button" onClick={() => void load()} className={`${btnGhost} mt-3`}>
            <RefreshCw aria-hidden /> Try again
          </button>
        </Empty>
      </FanoutPage>
    );

  const filtered = !!(search || engine);
  const nothing = !data.total && !filtered && !checks;
  const row = data.rows.find((r) => r.id === chosen) ?? (wide ? data.rows[0] : undefined);
  const clear = () => {
    setText("");
    setSearch("");
    setEngine("");
    setPage(1);
  };
  // What they cost together, when they're all on this page.
  const cost = data.pages === 1 && data.rows.length ? `, ${costText(data.rows)} in total` : "";

  return (
    <>
      {!nothing && <PageTools views={VIEWS} view={layout} onView={setLayout} ask="What do my saved fan-out lookups say about the searches AI keeps running for my keywords?" />}
      <FanoutPage meta="Opening a saved run is free" inspectorLabel="Saved run" inspector={row && !nothing ? <RowDetails row={row} onClose={wide ? undefined : () => setChosen(null)} /> : null}>
        {error && <Problem onRetry={() => void load()}>Could not refresh the list: {error}</Problem>}
        {checks && !data.backfill.done && <BackfillProgress key={data.property} property={data.property} start={data.backfill} onDone={() => void load()} />}
        {nothing ? (
          <Empty icon={<History />} title="No lookups yet">
            <p>Each time you get fresh fan-out for a keyword it is saved here, with its date, engines, market and what it cost, and you can open it again for free.</p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              <Link href="/geo/query-fan-out" className={btnPrimary}>
                <Search aria-hidden /> Look up a keyword
              </Link>
              <button type="button" onClick={() => setChecks(true)} className={btnGhost}>
                Show keywords from AI Visibility checks
              </button>
            </div>
          </Empty>
        ) : (
          <Panel
            title="Your lookups"
            action={
              <span className="text-xs text-ink2 tabular-nums">
                {plural(data.total, checks ? "row" : "lookup")}
                {cost}
              </span>
            }
          >
            <div role="group" aria-label="Filters" className="flex flex-wrap items-end gap-x-3 gap-y-2 border-b border-line px-4 pt-2 pb-2.5">
              <label htmlFor="fh-search" className="rn-label w-52 gap-1!">
                Search
                <input id="fh-search" value={text} maxLength={200} onChange={(e) => setText(e.target.value)} placeholder="keyword" className="rn-in" />
              </label>
              <label htmlFor="fh-engine" className="rn-label w-44 gap-1!">
                Engine
                <select
                  id="fh-engine"
                  value={engine}
                  onChange={(e) => {
                    setEngine(e.target.value as FanoutEngine | "");
                    setPage(1);
                  }}
                  className="rn-in"
                >
                  <option value="">Every engine</option>
                  {ENGINES.map((e) => (
                    <option key={e} value={e}>
                      {ENGINE_LABEL[e]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex h-8 cursor-pointer items-center gap-2 text-xs text-ink2">
                <input
                  type="checkbox"
                  className="accent-acc"
                  checked={checks}
                  onChange={(e) => {
                    setChecks(e.target.checked);
                    setPage(1);
                  }}
                />
                Also show keywords from AI Visibility checks
              </label>
              {refreshing && (
                <span className="inline-flex h-8 items-center gap-1.5 text-[11px] text-ink2" role="status">
                  <LoaderCircle aria-hidden className="size-3.5 motion-safe:animate-spin" /> Updating…
                </span>
              )}
            </div>
            {checks && <p className={noteCls}>A keyword from a check shows the date its searches were last seen. No answer text exists for these: checks keep the searches and your brand, not the answer.</p>}
            {!data.rows.length ? (
              <div className="flex flex-col items-center gap-3 px-4 py-10 text-xs text-ink2" role="status">
                <p>{filtered ? "No lookup matches." : "Nothing here yet."}</p>
                {filtered && (
                  <button type="button" onClick={clear} className="rn-btn">
                    Clear filters
                  </button>
                )}
              </div>
            ) : (
              <div className={`transition-opacity motion-reduce:transition-none ${refreshing ? "opacity-60" : ""}`} aria-busy={refreshing}>
                {layout === "timeline" && <Timeline rows={data.rows} picked={row?.id ?? null} onPick={setChosen} />}
                <div className="overflow-x-auto">
                  <table className="rn-tbl" style={{ minWidth: 860 }}>
                    <caption className="sr-only">Every fan-out lookup, one row each</caption>
                    <thead>
                      <tr>
                        <SortableTh sort={sort} col="when">
                          When
                        </SortableTh>
                        <SortableTh sort={sort} col="keyword">
                          Keyword
                        </SortableTh>
                        <th scope="col">Engines</th>
                        <th scope="col">Market</th>
                        <SortableTh sort={sort} col="searches" align="right" className="text-right">
                          Searches
                        </SortableTh>
                        <SortableTh sort={sort} col="brand">
                          Your brand
                        </SortableTh>
                        <SortableTh sort={sort} col="cost" align="right" className="text-right">
                          Cost
                        </SortableTh>
                      </tr>
                    </thead>
                    <tbody>
                      {data.rows.map((r) => {
                        const on = row?.id === r.id;
                        return (
                          <tr key={r.id} className={on ? rowOn : undefined}>
                            <td className="whitespace-nowrap">
                              <button type="button" aria-pressed={on} aria-label={`Select the ${r.kind === "check" ? "check" : "lookup"} of ${r.keyword}, ${dateTime(r.at)}`} onClick={() => setChosen(r.id)} className={pickCls}>
                                {dateTime(r.at)}
                              </button>
                            </td>
                            <td className="min-w-44">
                              <Link href={hrefOfRow(r)} className={`[overflow-wrap:anywhere] ${linkCls}`}>
                                <SearchText>{r.keyword}</SearchText>
                              </Link>
                              {r.kind === "check" && <span className="block text-[11px] text-ink2">From AI Visibility checks · no answer saved</span>}
                              {r.trimmed && <span className="block text-[11px] text-ink2">Part of this run was dropped by the limit</span>}
                            </td>
                            <td>
                              <span className="flex flex-col gap-1 py-0.5">
                                {r.engines.map((e) => (
                                  <span key={e.engine} className="inline-flex flex-wrap items-center gap-1.5">
                                    <EngineChip engine={e.engine} />
                                    {e.failed && <span className="text-[11px] font-medium text-danger">failed</span>}
                                  </span>
                                ))}
                              </span>
                            </td>
                            <td className="text-ink2">{marketOf(r) ?? "—"}</td>
                            <td className="text-right font-semibold tabular-nums">{fmt(r.searches)}</td>
                            <td className="max-w-48">
                              <Brand row={r} />
                            </td>
                            <td className="text-right whitespace-nowrap tabular-nums">{r.cost == null ? <span title={NO_COST}>—</span> : costText([r])}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
            <div className="px-4 pb-4 empty:hidden">
              {/* Pager counts from 0; the server's pages from 1. */}
              <Pager page={data.page - 1} pageCount={data.pages} onChange={(p) => setPage(p + 1)} />
            </div>
          </Panel>
        )}
        <LimitsNote limits={data.limits} />
      </FanoutPage>
    </>
  );
}

/* ───────────────────────────── the timeline ───────────────────────────── */

/** This page's rows by day, newest first, with what each day cost. */
function Timeline({ rows, picked, onPick }: { rows: HistoryRow[]; picked: string | null; onPick: (id: string) => void }) {
  const days = useMemo(() => byDay(rows), [rows]);
  const first = days[0]?.rows[0]?.id;
  return (
    <div role="group" aria-label="Lookups by day. Use the arrow keys to move between them." onKeyDown={moveBetweenMarks} className="max-h-[clamp(300px,52vh,540px)] overflow-y-auto border-b border-line px-4 py-3 text-xs">
      {days.map((d, n) => (
        <section key={d.day} aria-label={d.label} className="grid grid-cols-[88px_14px_minmax(0,1fr)] gap-x-3">
          <div className="flex flex-col pt-2.5 pb-4">
            <h3 className="font-semibold text-ink">{d.label}</h3>
            <span className="text-[11px] text-ink2 tabular-nums">{d.cost}</span>
          </div>
          <div aria-hidden className="relative">
            <span className={`absolute left-1.5 w-0.5 bg-line2 ${n === 0 ? "top-3.5" : "top-0"} ${n === days.length - 1 ? "h-3.5" : "bottom-0"}`} />
            <span className="absolute top-3.5 left-0.5 size-2.5 rounded-full bg-acc" />
          </div>
          <ul className="flex min-w-0 flex-col gap-2 pb-4">
            {d.rows.map((r) => {
              const on = picked === r.id;
              return (
                <li key={r.id}>
                  <button
                    type="button"
                    data-mark
                    tabIndex={on || (!picked && r.id === first) ? 0 : -1}
                    aria-pressed={on}
                    onClick={() => onPick(r.id)}
                    className={`flex w-full flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-lg px-3 py-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc ${cardCls(on)}`}
                  >
                    <span className="flex min-w-0 flex-col gap-1">
                      <span className="font-medium [overflow-wrap:anywhere]">
                        <SearchText>{r.keyword}</SearchText>
                      </span>
                      <span className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-ink2">
                        {r.engines.map((e) => (
                          <span key={e.engine} className="inline-flex items-center gap-1">
                            <BrandIcon name={ENGINE_ICON[e.engine]} size={14} showTitle={false} />
                            {ENGINE_LABEL[e.engine]}
                            {e.failed && <span className="font-medium text-danger">failed</span>}
                          </span>
                        ))}
                      </span>
                    </span>
                    <span className="flex items-center gap-4 tabular-nums">
                      <span>{searches(r.searches)}</span>
                      <span className="min-w-14 text-right text-ink2">{r.kind === "check" ? "From a check" : costText([r])}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

/* ───────────────────────────── what's selected ───────────────────────────── */

function RowDetails({ row: r, onClose }: { row: HistoryRow; onClose?: () => void }) {
  const check = r.kind === "check";
  return (
    <>
      <InspectorHead kind={check ? "AI Visibility check" : "Lookup"} onClose={onClose}>
        <SearchText>{r.keyword}</SearchText>
      </InspectorHead>
      <InspectorSection title={check ? "As it was recorded" : "As it was saved"}>
        <Facts
          rows={[
            [check ? "Last seen" : "When", dateTime(r.at)],
            ["Market", marketOf(r) ?? (check ? "" : "Market not recorded")],
            ["Searches", fmt(r.searches)],
            ["Your brand", <Brand key="brand" row={r} />],
            ["Cost", r.cost == null ? NO_COST : costText([r])],
          ]}
        />
        {r.trimmed && <p className="text-[11px] leading-4 text-ink2">Part of this run was dropped by the limit.</p>}
      </InspectorSection>
      <InspectorSection title="Actions">
        <Link href={hrefOfRow(r)} className="rn-btn rn-btn-pri w-full">
          <Split aria-hidden /> {check ? "Open the keyword" : "Open this run"}
        </Link>
      </InspectorSection>
      <InspectorSection title="Engines">
        <ul className="flex flex-col gap-2">
          {r.engines.map((e) => (
            <li key={e.engine} className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-md bg-raise px-2.5 py-2">
              <EngineChip engine={e.engine} />
              {e.failed ? (
                <span className="font-medium text-danger">Failed</span>
              ) : e.searches === null ? null : (
                <span className="text-ink2">{e.searches ? (e.predicted ? `${fmt(e.searches)} predicted` : searches(e.searches)) : e.engine === "perplexity" ? "Not reported" : "None listed"}</span>
              )}
            </li>
          ))}
        </ul>
        <p className="text-[11px] leading-4 text-ink2">{check ? "Checks keep the searches and your brand, not the answer." : "Each answer and its searches are kept exactly as they were."}</p>
      </InspectorSection>
    </>
  );
}
