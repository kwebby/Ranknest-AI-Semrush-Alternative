"use client";

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ChevronDown, ChevronRight, Download, ExternalLink, Grid3x3, ListPlus, LoaderCircle, Network, PenLine, RefreshCw, ScanEye, Split, Table2, TriangleAlert } from "lucide-react";
import { useProperty } from "@/components/providers/PropertyProvider";
import { Empty, Panel, btnGhost, btnPrimary, download, fmt, linkCls, pickCls, plural, rowOn, tight } from "@/components/aivis/track/ui";
import { useViewParam } from "@/components/dashboard/useViewParam";
import { Facts, InspectorHead, InspectorSection, useTopOnChange, useWide } from "@/components/reports/kit";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { LlmPromptButton } from "@/components/ui/LlmPromptButton";
import { Pager } from "@/components/ui/Pager";
import { SortableTh, useServerSort } from "@/components/ui/SortableTh";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { buildFanoutQueriesPrompt } from "@/lib/llm-prompt/fanout";
import { BRAND_STATES, COVERAGE_LABEL, ENGINES, ENGINE_ICON, ENGINE_LABEL, brandText, type BrandState, type CoverageLevel, type FanoutQueryRow, type QueryFilter } from "@/lib/geo/fanout/model";
import type { Market } from "@/lib/geo/fanout/history";
import { queriesPrompt } from "@/lib/geo/fanout/write";
import { keywordKey } from "@/lib/geo/visibility/keywords";
import { FanoutPage } from "./FanoutPage";
import { KeywordBox, keywordHref } from "./KeywordBox";
import { EngineCell, QueryMap, SharedSearches, searches, type QueryPick } from "./QueryViews";
import { BRAND_WORD, BackfillProgress, BrandCell, CoverageBadge, CoveragePage, EngineChip, Loading, PageRef, PredictedBadge, Problem, SearchText, TrackedMark, brandRow, fanoutFetch, noteCls, shortDate, useWriteHandoff, type BackfillState } from "./ui";
import { useVisit } from "./useVisit";

/**
 * GEO → Query Fan-Out → Queries: every search an AI ran (or, for Google, is predicted to run) to
 * answer the property's keywords, one row per query: which engines, from which keywords, whether the
 * brand was in those answers, whether AI Visibility tracks it, and the Knowledge Base coverage once
 * the Opportunities tab searched it. The keyword box opens one keyword's own page (./KeywordPage),
 * where a fresh lookup is asked for; "Check in AI Visibility" and "Write" act on the rows.
 *
 * The table is paged, filtered, searched and sorted on the server (a Brain can hold tens of thousands
 * of queries): the page holds one page of rows and asks again when the user changes the view. The
 * maps show that same page of rows, above the table, so they never ask for anything themselves.
 */

interface Totals {
  queries: number;
  keywords: number;
  cited: number;
  named: number;
  absent: number;
  predicted: number;
}

interface Overview {
  property: string | null;
  site: string;
  tracking: boolean;
  dfs: boolean;
  market: Market;
  backfill: BackfillState;
  bound: { kept: number; pruned: number };
  coverage: { id: string; createdAt: string; counts: Record<CoverageLevel, number>; kbPages: number } | null;
  totals: Totals | null;
  rows: FanoutQueryRow[];
  total: number;
  page: number;
  pages: number;
  untracked: number;
}

const PAGE = 50;
const BRAND_FILTER_LABEL: Record<BrandState, string> = { cited: "Cited", named: "Named, not cited", absent: "Not mentioned", none: "No answer (predicted)" };
const NO_TOTALS: Totals = { queries: 0, keywords: 0, cited: 0, named: 0, absent: 0, predicted: 0 };

const LAYOUTS = ["list", "map", "engines"] as const;
type Layout = (typeof LAYOUTS)[number];
const VIEWS: PageView<Layout>[] = [
  { value: "list", label: "Queries", icon: Table2 },
  { value: "map", label: "Map", icon: Network },
  { value: "engines", label: "Engines", icon: Grid3x3 },
];

/** The table's view: filters, sort and page — what the server is asked for. */
function viewParams(property: string, filter: QueryFilter, sort: { key: string | null; dir: string }, page?: number): URLSearchParams {
  const sp = new URLSearchParams();
  if (property) sp.set("property", property);
  if (filter.engine) sp.set("engine", filter.engine);
  if (filter.brand) sp.set("brand", filter.brand);
  if (filter.coverage) sp.set("coverage", filter.coverage);
  if (filter.notTracked) sp.set("notTracked", "1");
  if (filter.search?.trim()) sp.set("search", filter.search.trim());
  if (sort.key) {
    sp.set("sort", sort.key);
    sp.set("dir", sort.dir);
  }
  if (page) {
    sp.set("page", String(page));
    sp.set("size", String(PAGE));
  }
  return sp;
}

/** Where a message shows: beside the button that was pressed. */
type Place = "table" | "details";
interface Note {
  kind: "ok" | "error";
  text: string;
  at: Place;
}

/** What can be done with searches. Each is only ever called by its own button. */
interface RowTools {
  busy: boolean;
  note: Note | null;
  track: (queries: string[], at: Place) => void;
  write: (rows: FanoutQueryRow[], at: Place) => void;
}

/** Everything on the page that's about one property. */
interface Held {
  data: Overview | null;
  /** Which load is the newest. */
  load: number;
  refreshing: boolean;
  error: string | null;
  chosen: QueryPick | null;
  /** Checked rows by key, with the row itself: the selection holds across pages. */
  checked: Map<string, FanoutQueryRow>;
  busy: boolean;
  note: Note | null;
}
const START: Held = { data: null, load: 0, refreshing: false, error: null, chosen: null, checked: new Map(), busy: false, note: null };

export function QueriesPage() {
  const { selected, loading: propertyLoading } = useProperty();
  const property = selected?.siteUrl ?? "";
  const [layout, setLayout] = useViewParam(LAYOUTS, "list");
  useTopOnChange(layout);
  const wide = useWide();
  // Cleared as soon as the property changes: one site's searches can't be added to another's keywords.
  const { state, update, isCurrent } = useVisit(property, START);
  const { data, refreshing, error, chosen, checked, busy, note } = state;
  const setChosen = (next: QueryPick | null) => update({ chosen: next });
  const setChecked = (next: Map<string, FanoutQueryRow>) => update({ checked: next });
  const setNote = (next: Note | null) => update({ note: next });
  const [filter, setFilter] = useState<QueryFilter>({});
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const sort = useServerSort({ query: "asc", engines: "desc", keywords: "desc", brand: "desc", tracked: "desc", coverage: "asc", seen: "desc" }, { onSort: () => setPage(1) });
  const loads = useRef(0);
  const keywordRef = useRef<HTMLInputElement>(null);
  const { fits, send } = useWriteHandoff();

  // The search box asks the server once typing pauses, not on every key.
  useEffect(() => {
    const t = setTimeout(() => {
      setFilter((f) => (f.search === search ? f : { ...f, search }));
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const load = useCallback(async () => {
    const id = (loads.current += 1);
    update({ load: id, refreshing: true });
    try {
      const json = await fanoutFetch<Overview>(`/api/geo/query-fan-out?${viewParams(property, filter, sort, page)}`);
      // Only the newest one counts: an older reply can come back after it.
      update((now) => (now.load !== id ? {} : { data: json, error: null, refreshing: false }));
    } catch (err) {
      update((now) => (now.load !== id ? {} : { error: (err as Error).message, refreshing: false }));
    }
  }, [update, property, filter, sort.key, sort.dir, page]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (propertyLoading) return;
    void load();
  }, [propertyLoading, load]);

  if (!data && !error)
    return (
      <FanoutPage>
        <Loading>Loading the fan-out queries…</Loading>
      </FanoutPage>
    );
  if (error && !data)
    return (
      <FanoutPage>
        <Empty icon={<TriangleAlert />} title="Could not load the fan-out queries">
          <p>{error}</p>
          <button type="button" onClick={() => void load()} className={`${btnGhost} mt-3`}>
            <RefreshCw aria-hidden /> Try again
          </button>
        </Empty>
      </FanoutPage>
    );
  if (!data) return <FanoutPage>{null}</FanoutPage>;

  const track = async (queries: string[], at: Place) => {
    // The property these rows came from.
    if (!data.property) return setNote({ kind: "error", at, text: "Pick a property first, with the picker at the top: queries are added to its keywords." });
    update({ busy: true, note: null });
    try {
      const json = await fanoutFetch<{ added: number; total: number }>("/api/geo/query-fan-out", { method: "POST", body: JSON.stringify({ property: data.property, action: "track", queries }) });
      setNote({ kind: "ok", at, text: `${fmt(json.added)} added to your AI Visibility keywords as “From query fan-out” (${fmt(queries.length - json.added)} were there already). Nothing was checked or spent: they are checked on your next AI Visibility run.` });
      setChecked(new Map());
      if (isCurrent()) void load();
    } catch (err) {
      setNote({ kind: "error", at, text: (err as Error).message });
    } finally {
      update({ busy: false });
    }
  };

  const write = (rows: FanoutQueryRow[], at: Place) => {
    const target = rows.find((r) => r.coverage?.url)?.coverage?.url ?? null;
    const ok = send(queriesPrompt(rows.map((r) => r.query), data.site || property, fits, target));
    if (!ok) setNote({ kind: "error", at, text: "That is too much text to hand to AI chat at once. Pick fewer queries." });
  };
  const tools: RowTools = { busy, note, track: (queries, at) => void track(queries, at), write };

  const filtered = !!(filter.engine || filter.brand || filter.coverage || filter.notTracked || filter.search?.trim());
  const empty = data.backfill.done && !data.totals?.queries;
  const hasTable = data.backfill.done && !(empty && !filtered);
  const totals = data.totals ?? NO_TOTALS;
  const exportQs = viewParams(property, { ...filter, search }, sort);
  const csv = `/api/geo/query-fan-out/export?${exportQs}&format=csv`;

  // What's selected, if it's still on this page of the table. A wide window starts with the first search.
  const row = chosen?.kind === "query" ? data.rows.find((r) => r.key === chosen.key) : undefined;
  const hasKeyword = chosen?.kind === "keyword" && data.rows.some((r) => r.from.some((f) => keywordKey(f.keyword) === chosen.key));
  const picked: QueryPick | null = row || hasKeyword ? chosen : wide && data.rows[0] ? { kind: "query", key: data.rows[0].key } : null;
  const shownRow = picked?.kind === "query" ? data.rows.find((r) => r.key === picked.key) : undefined;
  const pick = (next: QueryPick) => {
    setChosen(next);
    if (note?.at === "details") setNote(null);
  };
  const close = wide ? undefined : () => setChosen(null);

  return (
    <>
      {hasTable && (
        <PageTools
          views={VIEWS}
          view={layout}
          onView={setLayout}
          onExport={data.total ? () => download(csv) : undefined}
          exportLabel="Export CSV"
          ask={`Which of the searches AI runs for ${data.site || "my site"}'s keywords should I cover first, and on which page?`}
        />
      )}
      <FanoutPage
        meta={hasTable ? `${searches(totals.queries)} from ${plural(totals.keywords, "keyword")}` : undefined}
        inspectorLabel="Selection"
        inspector={
          !hasTable || !picked ? null : shownRow ? (
            <QueryDetails row={shownRow} hasCoverage={!!data.coverage} tools={tools} onClose={close} />
          ) : picked.kind === "keyword" ? (
            <KeywordDetails keyword={picked.key} rows={data.rows} onPick={(key) => pick({ kind: "query", key })} onClose={close} />
          ) : null
        }
      >
        {error && <Problem onRetry={() => void load()}>Could not refresh the list: {error}</Problem>}
        {(layout === "list" || !hasTable) && <KeywordBox property={property} inputRef={keywordRef} />}
        {!data.backfill.done ? (
          <BackfillProgress key={data.property} property={data.property} start={data.backfill} onDone={() => void load()} />
        ) : !hasTable ? (
          <Empty icon={<Split />} title="No fan-out queries yet">
            <p>
              They fill in three ways: check your keywords on <strong>ChatGPT</strong> or Claude in AI Visibility (each answer lists the searches it ran), get every mention on ChatGPT in AI Visibility → Mentions, or get the fan-out for one keyword above.
            </p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              <Link href="/geo/ai-visibility/keywords" className={btnPrimary}>
                <ScanEye aria-hidden /> Check keywords on ChatGPT
              </Link>
              <button type="button" onClick={() => keywordRef.current?.focus()} className={btnGhost}>
                <Split aria-hidden /> Get fan-out for a keyword
              </button>
            </div>
          </Empty>
        ) : (
          <QueryTable
            data={data}
            totals={totals}
            property={property}
            layout={layout}
            refreshing={refreshing}
            filter={filter}
            setFilter={(f) => {
              setFilter(f);
              setPage(1);
            }}
            search={search}
            setSearch={setSearch}
            sort={sort}
            setPage={setPage}
            csv={csv}
            exportQs={exportQs}
            picked={picked}
            onPick={pick}
            checked={checked}
            setChecked={setChecked}
            tools={tools}
          />
        )}
      </FanoutPage>
    </>
  );
}

/* ───────────────────────────── the table ───────────────────────────── */

type ServerSort = ReturnType<typeof useServerSort>;

function QueryTable({
  data,
  totals,
  property,
  layout,
  refreshing,
  filter,
  setFilter,
  search,
  setSearch,
  sort,
  setPage,
  csv,
  exportQs,
  picked,
  onPick,
  checked,
  setChecked,
  tools,
}: {
  data: Overview;
  totals: Totals;
  property: string;
  layout: Layout;
  refreshing: boolean;
  filter: QueryFilter;
  setFilter: (f: QueryFilter) => void;
  search: string;
  setSearch: (s: string) => void;
  sort: ServerSort;
  setPage: (p: number) => void;
  csv: string;
  exportQs: URLSearchParams;
  picked: QueryPick | null;
  onPick: (pick: QueryPick) => void;
  checked: Map<string, FanoutQueryRow>;
  setChecked: (next: Map<string, FanoutQueryRow>) => void;
  tools: RowTools;
}) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const hasCoverage = !!data.coverage;
  const shown = data.rows;
  const checkedRows = [...checked.values()];
  const isFiltered = !!(filter.engine || filter.brand || filter.coverage || filter.notTracked || search.trim());
  const clear = () => {
    setSearch("");
    setFilter({});
  };

  const toggleCheck = (r: FanoutQueryRow) => {
    const next = new Map(checked);
    if (next.has(r.key)) next.delete(r.key);
    else next.set(r.key, r);
    setChecked(next);
  };
  const allOnPage = shown.length > 0 && shown.every((r) => checked.has(r.key));
  const togglePage = () => {
    const next = new Map(checked);
    if (allOnPage) shown.forEach((r) => next.delete(r.key));
    else shown.forEach((r) => next.set(r.key, r));
    setChecked(next);
  };
  const toggleOpen = (key: string) =>
    setOpen((s) => {
      const next = new Set(s);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const filterWords = [
    filter.engine ? (filter.engine === "real" ? "searched by a real engine" : ENGINE_LABEL[filter.engine]) : "",
    filter.brand ? BRAND_FILTER_LABEL[filter.brand] : "",
    filter.coverage ? COVERAGE_LABEL[filter.coverage] : "",
    filter.notTracked ? "not tracked" : "",
    search.trim() ? `matching “${search.trim()}”` : "",
  ]
    .filter(Boolean)
    .join(", ");

  const maps = { rows: shown, picked, onPick, covered: hasCoverage };
  const byEngine = layout === "engines";
  const columns = 7 + (hasCoverage ? 1 : 0) + (byEngine ? ENGINES.length - 1 : 0);
  const thWrap = "whitespace-normal! leading-[14px]";

  return (
    <Panel
      title={
        <>
          Fan-out queries{" "}
          <span className="font-normal text-ink2">
            {fmt(data.total)}
            {data.total !== totals.queries ? ` of ${fmt(totals.queries)}` : ""}
          </span>
        </>
      }
      action={
        <>
          {data.total ? (
            <a href={csv} className="rn-btn rn-btn-sm" download>
              <Download aria-hidden /> CSV
            </a>
          ) : (
            <button type="button" disabled className="rn-btn rn-btn-sm">
              <Download aria-hidden /> CSV
            </button>
          )}
          <LlmPromptButton
            siteUrl={data.property}
            disabled={!data.total}
            disabledReason="Nothing to export"
            hint="A Markdown prompt that writes the passage each fan-out query needs — for ChatGPT, Claude, a coding agent or a writer"
            build={async () => {
              const json = await fanoutFetch<{ total: number; rows: FanoutQueryRow[] }>(`/api/geo/query-fan-out/export?${exportQs}&format=json`);
              return buildFanoutQueriesPrompt({
                site: data.site || property,
                property: data.property,
                at: new Date().toISOString(),
                filter: filterWords,
                ...(json.total > json.rows.length ? { partial: `This file holds the first ${json.rows.length.toLocaleString("en-US")} of ${json.total.toLocaleString("en-US")} fan-out queries (the ones the most keywords led to, in the table's order); the rest are left out.` } : {}),
                queries: json.rows.map((r) => ({
                  query: r.query,
                  engines: r.engines.map((e) => ENGINE_LABEL[e]),
                  predictedOnly: r.predictedOnly,
                  keywords: [...new Set(r.from.map((f) => f.keyword))],
                  keywordCount: r.keywordCount,
                  brand: brandText(r),
                  coverage: r.coverage ? COVERAGE_LABEL[r.coverage.level] : null,
                  page: r.coverage?.url ?? null,
                  heading: r.coverage?.heading ?? null,
                })),
              });
            }}
          />
        </>
      }
    >
      <p className={noteCls}>
        {fmt(totals.queries)} searches from {fmt(totals.keywords)} keywords · your brand cited in the answers behind {fmt(totals.cited)}, named in {fmt(totals.named)}, not mentioned in {fmt(totals.absent)} · {fmt(totals.predicted)} only predicted · {fmt(data.untracked)} not tracked in AI Visibility.
        {data.bound.pruned > 0 && ` Up to ${fmt(data.bound.kept)} fan-out rows are kept per site: ${fmt(data.bound.pruned)} seen least recently were dropped.`}
        {!hasCoverage && (
          <>
            {" "}
            <Link href="/geo/query-fan-out/opportunities" className={linkCls}>
              Check which ones your site answers (free)
            </Link>
          </>
        )}
      </p>

      <div role="group" aria-label="Filters" className="flex flex-wrap items-end gap-x-2.5 gap-y-2 border-b border-line px-4 pt-2 pb-2.5">
        <label htmlFor="fo-search" className="rn-label flex-[1_1_130px] gap-1!">
          Search
          <input id="fo-search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="query or keyword" className="rn-in" />
        </label>
        <label htmlFor="fo-engine" className="rn-label flex-[1_1_130px] gap-1!">
          Engine
          <select id="fo-engine" value={filter.engine ?? ""} onChange={(e) => setFilter({ ...filter, engine: e.target.value as QueryFilter["engine"] })} className="rn-in">
            <option value="">Every engine</option>
            <option value="real">Real searches only</option>
            {ENGINES.map((e) => (
              <option key={e} value={e}>
                {ENGINE_LABEL[e]}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor="fo-brand" className="rn-label flex-[1_1_130px] gap-1!">
          Your brand
          <select id="fo-brand" value={filter.brand ?? ""} onChange={(e) => setFilter({ ...filter, brand: e.target.value as QueryFilter["brand"] })} className="rn-in">
            <option value="">Any</option>
            {BRAND_STATES.map((b) => (
              <option key={b} value={b}>
                {BRAND_FILTER_LABEL[b]}
              </option>
            ))}
          </select>
        </label>
        {hasCoverage && (
          <label htmlFor="fo-coverage" className="rn-label flex-[1_1_110px] gap-1!">
            Coverage
            <select id="fo-coverage" value={filter.coverage ?? ""} onChange={(e) => setFilter({ ...filter, coverage: e.target.value as QueryFilter["coverage"] })} className="rn-in">
              <option value="">Any</option>
              <option value="covered">Covered</option>
              <option value="weak">Weak</option>
              <option value="none">Not covered</option>
            </select>
          </label>
        )}
        <label className="flex h-8 cursor-pointer items-center gap-2 text-xs whitespace-nowrap text-ink2">
          <input type="checkbox" className="accent-acc" checked={!!filter.notTracked} onChange={(e) => setFilter({ ...filter, notTracked: e.target.checked })} />
          Not tracked only
        </label>
        {isFiltered && (
          <button type="button" onClick={clear} className="rn-btn rn-btn-quiet">
            Clear filters
          </button>
        )}
        {refreshing && (
          <span className="inline-flex h-8 items-center gap-1.5 text-[11px] text-ink2" role="status">
            <LoaderCircle aria-hidden className="size-3.5 motion-safe:animate-spin" /> Updating…
          </span>
        )}
      </div>

      {/* The checked rows' actions */}
      {checked.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-b border-line bg-tint px-4 py-2" role="region" aria-label="Selected queries">
          <span className="text-xs font-semibold text-ink">{fmt(checked.size)} selected</span>
          <button type="button" disabled={tools.busy} onClick={() => tools.track(checkedRows.map((r) => r.query), "table")} className="rn-btn rn-btn-sm">
            <ListPlus aria-hidden /> Check in AI Visibility
          </button>
          <button type="button" onClick={() => tools.write(checkedRows, "table")} className="rn-btn rn-btn-sm">
            <PenLine aria-hidden /> Write
          </button>
          <button type="button" onClick={() => setChecked(new Map())} className="rn-btn rn-btn-quiet rn-btn-sm">
            Clear
          </button>
        </div>
      )}
      {tools.note?.at === "table" && (
        <p className="border-b border-line px-4 py-2 text-xs" role={tools.note.kind === "error" ? "alert" : "status"}>
          <NoteText note={tools.note} />
        </p>
      )}

      {shown.length === 0 ? (
        <div className="flex flex-col items-center gap-3 px-4 py-10 text-xs text-ink2" role="status">
          <p>No query matches these filters.</p>
          <button type="button" onClick={clear} className="rn-btn">
            Clear filters
          </button>
        </div>
      ) : (
        <>
          {layout === "list" && (
            <div className="border-b border-line">
              <SharedSearches {...maps} />
            </div>
          )}
          {layout === "map" && (
            <div className="border-b border-line">
              <QueryMap {...maps} />
            </div>
          )}
          <div className={`overflow-x-auto transition-opacity motion-reduce:transition-none ${refreshing ? "opacity-60" : ""}`} aria-busy={refreshing}>
            <table className={`rn-tbl table-fixed ${tight}`} style={{ minWidth: (hasCoverage ? 876 : 724) + (byEngine ? 5 * 96 - 108 : 0) }}>
              <caption className="sr-only">Fan-out queries for your keywords, with your brand in each answer</caption>
              <thead>
                <tr>
                  <th scope="col" className="w-11">
                    <input type="checkbox" className="accent-acc" checked={allOnPage} onChange={togglePage} aria-label="Select every query on this page" />
                  </th>
                  <SortableTh sort={sort} col="query">
                    Fan-out query
                  </SortableTh>
                  {byEngine ? (
                    ENGINES.map((e) => (
                      <th key={e} scope="col" className={`w-24 ${thWrap}`} title={ENGINE_LABEL[e]}>
                        <span className="inline-flex items-center gap-1.5">
                          <BrandIcon name={ENGINE_ICON[e]} size={14} showTitle={false} />
                          {e === "google_predicted" ? "Google" : ENGINE_LABEL[e]}
                        </span>
                      </th>
                    ))
                  ) : (
                    <SortableTh sort={sort} col="engines" className="w-[108px]">
                      Searched by
                    </SortableTh>
                  )}
                  <SortableTh sort={sort} col="keywords" align="right" className={`w-[84px] text-right ${thWrap}`}>
                    From keywords
                  </SortableTh>
                  <SortableTh sort={sort} col="brand" className="w-[140px]">
                    Your brand
                  </SortableTh>
                  <SortableTh sort={sort} col="tracked" className="w-24">
                    Tracked
                  </SortableTh>
                  {hasCoverage && (
                    <SortableTh sort={sort} col="coverage" className="w-[116px]">
                      Coverage
                    </SortableTh>
                  )}
                  <th scope="col" className="w-[116px]">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => {
                  const expanded = open.has(r.key);
                  const on = picked?.kind === "query" && picked.key === r.key;
                  const detailId = `fo-detail-${r.key.replace(/[^a-z0-9]/gi, "-").slice(0, 60)}`;
                  const keywords = new Set(r.from.map((f) => f.keyword.toLowerCase())).size;
                  return (
                    <Fragment key={r.key}>
                      <tr className={on ? rowOn : undefined}>
                        <td>
                          <input type="checkbox" className="accent-acc" checked={checked.has(r.key)} onChange={() => toggleCheck(r)} aria-label={`Select “${r.query}”`} />
                        </td>
                        <td>
                          <button type="button" aria-pressed={on} onClick={() => onPick({ kind: "query", key: r.key })} className={`${pickCls} font-medium`}>
                            <SearchText>{r.query}</SearchText>
                          </button>
                          {r.predictedOnly && (
                            <span className="ml-1.5">
                              <PredictedBadge />
                            </span>
                          )}
                        </td>
                        {byEngine ? (
                          ENGINES.map((e) => (
                            <td key={e} className={r.engines.includes(e) && e !== "google_predicted" && !on ? "bg-tint" : ""}>
                              <EngineCell row={r} engine={e} />
                            </td>
                          ))
                        ) : (
                          <td>
                            <span className="flex flex-col gap-1 py-0.5">
                              {r.engines.map((e) => (
                                <EngineChip key={e} engine={e} />
                              ))}
                            </span>
                          </td>
                        )}
                        <td className="text-right">
                          <button
                            type="button"
                            onClick={() => toggleOpen(r.key)}
                            aria-expanded={expanded}
                            aria-controls={detailId}
                            className="rn-btn rn-btn-quiet rn-btn-sm px-1.5! text-ink! tabular-nums"
                            title="Which keywords led here"
                          >
                            {expanded ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
                            {fmt(r.keywordCount)}
                            <span className="sr-only"> keywords — show them</span>
                          </button>
                        </td>
                        <td>
                          <BrandCell row={r} />
                        </td>
                        <td>
                          <TrackedMark tracked={r.tracked} />
                        </td>
                        {hasCoverage && (
                          <td>
                            <CoverageBadge level={r.coverage?.level} />
                            <CoveragePage row={r.coverage} className="mt-0.5" />
                          </td>
                        )}
                        <td className="text-right">
                          <span className="inline-flex gap-1">
                            {!r.tracked && (
                              <button
                                type="button"
                                disabled={tools.busy}
                                onClick={() => tools.track([r.query], "table")}
                                className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm"
                                aria-label={`Check “${r.query}” in AI Visibility`}
                                title="Add it to AI Visibility's keywords, so a run checks your brand for it"
                              >
                                <ListPlus aria-hidden />
                              </button>
                            )}
                            <button type="button" onClick={() => tools.write([r], "table")} className="rn-btn rn-btn-quiet rn-btn-sm px-2!" title="Write content that answers it, in AI chat">
                              <PenLine aria-hidden /> Write
                            </button>
                          </span>
                        </td>
                      </tr>
                      {expanded && (
                        <tr id={detailId}>
                          <td className="bg-sunk" />
                          <td colSpan={columns - 1} className="bg-sunk py-2.5!">
                            <ul className="flex flex-col gap-1.5">
                              {r.from.map((f, i) => (
                                <li key={`${f.keyword}-${f.engine}-${i}`} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                                  <Link href={keywordHref(f.keyword)} className={linkCls}>
                                    <SearchText>{f.keyword}</SearchText>
                                  </Link>
                                  <EngineChip engine={f.engine} />
                                  <BrandCell row={brandRow(f.brand)} label={BRAND_WORD[f.brand]} />
                                  {f.kind && <span className="text-ink2">({f.kind})</span>}
                                  <span className="text-ink2">{seenText(f)}</span>
                                </li>
                              ))}
                              {r.keywordCount > keywords && <li className="text-ink2">…and {fmt(r.keywordCount - keywords)} more keywords (search finds them all).</li>}
                            </ul>
                            {r.coverage?.passage && (
                              <p className="mt-2 text-[11px] text-ink2">
                                Your closest passage{r.coverage.heading ? ` (“${r.coverage.heading}”)` : ""}: “{r.coverage.passage}”
                              </p>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
      <div className="px-4 pb-4 empty:hidden">
        {/* Pager counts from 0; the server's pages from 1. */}
        <Pager page={data.page - 1} pageCount={data.pages} onChange={(p) => setPage(p + 1)} />
      </div>
    </Panel>
  );
}

const seenText = (f: FanoutQueryRow["from"][number]) => `${f.times > 1 ? `seen ${f.times} times · ` : ""}last ${shortDate(f.lastSeen)}`;

function NoteText({ note }: { note: Note }) {
  if (note.kind === "error") return <span className="font-medium text-danger">{note.text}</span>;
  return (
    <>
      {note.text}{" "}
      <Link href="/geo/ai-visibility/keywords" className={linkCls}>
        Open AI Visibility keywords
      </Link>
    </>
  );
}

/* ───────────────────────────── what's selected ───────────────────────────── */

function QueryDetails({ row: r, hasCoverage, tools, onClose }: { row: FanoutQueryRow; hasCoverage: boolean; tools: RowTools; onClose?: () => void }) {
  const first = r.from[0]?.keyword;
  return (
    <>
      <InspectorHead kind={r.predictedOnly ? "Predicted search" : "Search"} onClose={onClose}>
        <SearchText>{r.query}</SearchText>
      </InspectorHead>
      <InspectorSection title="Details">
        <Facts
          rows={[
            ["From keywords", fmt(r.keywordCount)],
            ["Your brand", <BrandCell key="brand" row={r} />],
            ["Coverage", <CoverageBadge key="coverage" level={hasCoverage ? r.coverage?.level : null} />],
            ["Tracked", <TrackedMark key="tracked" tracked={r.tracked} />],
            ["Last seen", shortDate(r.lastSeen)],
          ]}
        />
        {r.coverage?.url && (
          <div className="flex flex-col gap-1 rounded-md bg-raise px-2.5 py-2">
            <span className="text-[11px] text-ink2">{r.coverage.level === "none" ? "Your closest page" : "Your page"}</span>
            <PageRef url={r.coverage.url} />
          </div>
        )}
      </InspectorSection>
      <InspectorSection title="Actions">
        <button type="button" onClick={() => tools.write([r], "details")} className="rn-btn rn-btn-pri w-full">
          <PenLine aria-hidden /> Write
        </button>
        {!r.tracked && (
          <button type="button" disabled={tools.busy} onClick={() => tools.track([r.query], "details")} className="rn-btn w-full">
            <ListPlus aria-hidden /> Check in AI Visibility
          </button>
        )}
        {r.coverage?.url && (
          <a href={r.coverage.url} target="_blank" rel="noopener noreferrer" className="rn-btn w-full">
            <ExternalLink aria-hidden /> Open your page
          </a>
        )}
        {first && (
          <Link href={keywordHref(first)} className="rn-btn w-full">
            <Split aria-hidden /> Open the keyword
          </Link>
        )}
        {tools.note?.at === "details" && (
          <p role={tools.note.kind === "error" ? "alert" : "status"} className="leading-[18px]">
            <NoteText note={tools.note} />
          </p>
        )}
      </InspectorSection>
      <InspectorSection title="Searched by">
        <ul className="flex flex-col gap-2">
          {r.from.map((f, i) => (
            <li key={`${f.keyword}-${f.engine}-${i}`} className="flex flex-col gap-1 rounded-md bg-raise px-2.5 py-2">
              <span className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                <EngineChip engine={f.engine} />
                <BrandCell row={brandRow(f.brand)} label={BRAND_WORD[f.brand]} />
              </span>
              <Link href={keywordHref(f.keyword)} className={linkCls}>
                <SearchText>{f.keyword}</SearchText>
              </Link>
              <span className="text-[11px] text-ink2">
                {f.kind ? `(${f.kind}) ` : ""}
                {seenText(f)}
              </span>
            </li>
          ))}
        </ul>
      </InspectorSection>
      {r.coverage?.passage && (
        <InspectorSection title="Your closest passage">
          {r.coverage.heading && <p className="text-[11px] text-ink2">{r.coverage.heading}</p>}
          <p className="leading-[18px] text-ink2 [overflow-wrap:anywhere]">{r.coverage.passage}</p>
        </InspectorSection>
      )}
    </>
  );
}

function KeywordDetails({ keyword, rows, onPick, onClose }: { keyword: string; rows: FanoutQueryRow[]; onPick: (query: string) => void; onClose?: () => void }) {
  const seen = rows.flatMap((r) => r.from.filter((f) => keywordKey(f.keyword) === keyword));
  const own = rows.filter((r) => r.from.some((f) => keywordKey(f.keyword) === keyword));
  const name = seen[0]?.keyword ?? keyword;
  return (
    <>
      <InspectorHead kind="Keyword" onClose={onClose}>
        <SearchText>{name}</SearchText>
      </InspectorHead>
      <InspectorSection title="On this page of the table">
        <Facts
          rows={[
            ["Searches", fmt(own.length)],
            ["Shared with other keywords", fmt(own.filter((r) => r.keywordCount > 1).length)],
            ["Last seen", shortDate(seen.map((f) => f.lastSeen).sort().at(-1))],
          ]}
        />
      </InspectorSection>
      <InspectorSection title="Actions">
        <Link href={keywordHref(name)} className="rn-btn rn-btn-pri w-full">
          <Split aria-hidden /> Open the keyword
        </Link>
      </InspectorSection>
      <InspectorSection title="Its searches">
        <ul className="flex flex-col gap-1.5">
          {own.map((r) => (
            <li key={r.key}>
              <button type="button" onClick={() => onPick(r.key)} className={`w-full rounded-md bg-raise px-2.5 py-2 ${pickCls}`}>
                <SearchText>{r.query}</SearchText>
              </button>
            </li>
          ))}
        </ul>
      </InspectorSection>
    </>
  );
}
