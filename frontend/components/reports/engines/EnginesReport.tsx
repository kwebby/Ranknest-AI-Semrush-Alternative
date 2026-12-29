"use client";

import { useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowRight, ArrowUp, RefreshCw, X } from "lucide-react";
import { Dumbbell, Lanes, QuadrantScatter, Waffle, gapWords, sortDumbbell } from "@/components/charts/engines";
import { BothMark, EngineMark } from "@/components/data/EngineMark";
import { ExportButtons } from "@/components/data/ExportButtons";
import { NotUpdated } from "@/components/data/NotUpdated";
import type { RowActionItem } from "@/components/actions/actionItems";
import { useProperty } from "@/components/providers/PropertyProvider";
import type { Column } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { Frame } from "@/components/v2/Frame";
import { PageTools } from "@/components/v2/PageTools";
import { Segmented } from "@/components/v2/Segmented";
import { Site } from "@/components/v2/SiteIcon";
import { downloadCsv } from "@/lib/export";
import { formatNumber } from "@/lib/gsc/core";
import { timeAgo } from "@/lib/hooks/useReports";
import { useSiteQuery } from "@/lib/hooks/useSiteQuery";
import { REPORT_META } from "@/lib/reports/meta";
import { ENGINE_COLOR } from "@/lib/search/engine";
import type { EngineReport, SearchMetricsResponse } from "@/lib/search/types";
import { useReducedMotion } from "@/lib/ui/useReducedMotion";
import { Facts, InspectorActions, InspectorHead, InspectorSection, Loading, PageBlock, Panel, useUrlChoice, useWide } from "../kit";
import { PickTable } from "../PickTable";
import {
  PAGE_ONE,
  QUADRANT_CORNER,
  QUADRANT_IDS,
  QUADRANT_NAMES,
  compareQueries,
  comparePages,
  dailySplit,
  fmtPct,
  fmtPos,
  fmtRate,
  onlyOn,
  pathOf,
  quadrantCounts,
  rankedOnBoth,
  standouts,
  topQueries,
  totalsOf,
  type DaySplit,
  type EngineSide,
  type PageCompare,
  type QuadrantId,
  type QueryCompare,
  type SectionId,
  type Standout,
} from "./compute";
import { BING_SERIES, BingStateNotice, EngineFacts, EngineNote, GOOGLE_SERIES, bingStateOf } from "./parts";
import { PagesButterfly, type ButterflyMode } from "./PagesButterfly";

/** A position as "#4": only digits can come out, so a prompt never carries other text in its place. */
const numberLabel = (position: number): string => `#${Math.round(Number(position)) || 0}`;

/**
 * /reports/search-engines: Google and Bing side by side for the property in the sidebar. Every number
 * comes from ./compute (worked out from GET /api/search/metrics?engine=both and the report split of GET
 * /api/gsc/reports?engine=both); this file only lays it out. Each section has its chart and its table
 * side by side, and anything picked in either opens in the inspector.
 */

const FAILED = "We couldn't fetch search data for this property. Try Refresh, or pick another property in the sidebar.";
const META = REPORT_META["search-engines"];

const SECTIONS: { id: SectionId | "standouts" | "share"; label: string }[] = [
  { id: "standouts", label: "What stands out" },
  { id: "totals", label: "Totals" },
  { id: "share", label: "Share by day" },
  { id: "positions", label: "Positions" },
  { id: "quadrants", label: "Quadrants" },
  { id: "only", label: "Only on one" },
  { id: "pages", label: "Pages" },
];

/** The dumbbell reads each engine's position from the query's own fields. */
const POSITION_SERIES = [
  { ...GOOGLE_SERIES, key: "googlePosition" },
  { ...BING_SERIES, key: "bingPosition" },
] as const;

/** What Bing's missing side of a query means: it lists only its top searches. */
const missing = (name: string) => (name === "Bing" ? "not in Bing's top searches" : "not in Google's data");
const gapText = (q: QueryCompare) => gapWords(q.googlePosition, q.bingPosition, { a: "Google", b: "Bing", lowerIsBetter: true, missing, format: (n) => n.toFixed(1) });
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** The gap in a table cell: "Bing by 10.3", "Google by 3.4", "Same", "Bing only". */
const gapShort = (q: QueryCompare): string => {
  if (q.googlePosition === null) return q.bingPosition === null ? "—" : "Bing only";
  if (q.bingPosition === null) return "Google only";
  const by = Math.abs(q.googlePosition - q.bingPosition);
  if (by < 0.05) return "Same";
  return `${q.googlePosition < q.bingPosition ? "Google" : "Bing"} by ${by.toFixed(1)}`;
};
const signedPts = (n: number | null) => (n === null ? "—" : `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toFixed(1)} pts`);

type Pick = { kind: "query" | "page"; key: string };
type Focus = Standout;

function build(m: SearchMetricsResponse, split: EngineReport["split"] | null) {
  const totals = totalsOf(m);
  const queries = compareQueries(split, m);
  const pages = comparePages(m.pages, totals.share.clicks);
  const ranked = rankedOnBoth(queries);
  return {
    totals,
    queries,
    pages,
    top: topQueries(queries),
    ranked,
    counts: quadrantCounts(ranked),
    only: onlyOn(queries, pages),
    notes: standouts({ totals, queries, pages }),
    days: dailySplit(m.daily, "clicks"),
  };
}
type Built = ReturnType<typeof build>;

/* ── rows as notes, copies and AI questions ──────────────────────────────── */

function queryItem(q: QueryCompare): RowActionItem {
  return {
    source: "Google vs Bing",
    title: q.query,
    fields: [
      ["Google position", fmtPos(q.googlePosition)],
      ["Bing position", fmtPos(q.bingPosition)],
      ["Gap", capital(gapText(q))],
      ["Where", q.quadrant ? QUADRANT_NAMES[q.quadrant] : null],
      ["Google clicks", q.google ? formatNumber(q.google.clicks) : null],
      ["Bing clicks", q.bing ? formatNumber(q.bing.clicks) : null],
      ["Impressions", formatNumber(q.impressions)],
    ],
    url: q.page || null,
  };
}

function pageItem(p: PageCompare): RowActionItem {
  return {
    source: "Google vs Bing",
    title: pathOf(p.page),
    fields: [
      ["Google clicks", formatNumber(p.googleClicks)],
      ["Bing clicks", formatNumber(p.bingClicks)],
      ["Bing's share", p.bingShare === null ? null : fmtPct(p.bingShare)],
      ["Against the site", p.lean === null ? null : signedPts(p.lean)],
    ],
    url: p.page,
  };
}

/* ── columns ─────────────────────────────────────────────────────────────── */

const right = <T,>(key: string, label: string, get: (r: T) => number | null, show: (n: number) => string, asc = false): Column<T> => ({
  key,
  label,
  align: "right",
  render: (r) => {
    const v = get(r);
    return v === null ? "—" : show(v);
  },
  value: (r) => get(r) ?? "",
  sortValue: (r) => get(r),
  ...(asc ? { sortFirst: "asc" as const } : {}),
});

const QUERY: Column<QueryCompare> = { key: "query", label: "Query", render: (q) => q.query, value: (q) => q.query, sortValue: (q) => q.query };
const POSITION_COLUMNS: Column<QueryCompare>[] = [
  QUERY,
  right<QueryCompare>("google", "Google", (q) => q.googlePosition, (n) => `#${n.toFixed(1)}`, true),
  right<QueryCompare>("bing", "Bing", (q) => q.bingPosition, (n) => `#${n.toFixed(1)}`, true),
  { key: "gap", label: "Better on", noSort: true, render: (q) => <span className="whitespace-nowrap text-ink2" title={capital(gapText(q))}>{gapShort(q)}</span>, value: (q) => capital(gapText(q)) },
  right<QueryCompare>("impressions", "Impr.", (q) => q.impressions, formatNumber),
];
const QUADRANT_COLUMNS: Column<QueryCompare>[] = [
  QUERY,
  right<QueryCompare>("google", "Google", (q) => q.googlePosition, (n) => `#${n.toFixed(1)}`, true),
  right<QueryCompare>("bing", "Bing", (q) => q.bingPosition, (n) => `#${n.toFixed(1)}`, true),
  {
    key: "where",
    label: "Where",
    render: (q) => <span className="whitespace-nowrap">{q.quadrant ? QUADRANT_NAMES[q.quadrant] : "—"}</span>,
    value: (q) => (q.quadrant ? QUADRANT_NAMES[q.quadrant] : ""),
    sortValue: (q) => q.quadrant ?? "",
  },
];
const ONLY_QUERY_COLUMNS: Column<QueryCompare>[] = [
  QUERY,
  right<QueryCompare>("clicks", "Clicks", (q) => q.clicks, formatNumber),
  right<QueryCompare>("impressions", "Impressions", (q) => q.impressions, formatNumber),
];
const PAGE: Column<PageCompare> = {
  key: "page",
  label: "Page",
  render: (p) => (
    <Site site={p.page} size={14} className="max-w-56">
      {pathOf(p.page)}
    </Site>
  ),
  value: (p) => p.page,
  sortValue: (p) => p.page,
};
const ONLY_PAGE_COLUMNS: Column<PageCompare>[] = [
  PAGE,
  right<PageCompare>("clicks", "Clicks", (p) => p.clicks, formatNumber),
  right<PageCompare>("impressions", "Impressions", (p) => p.impressions, formatNumber),
];
const PAGE_COLUMNS: Column<PageCompare>[] = [
  PAGE,
  right<PageCompare>("google", "Google", (p) => p.googleClicks, formatNumber),
  right<PageCompare>("bing", "Bing", (p) => p.bingClicks, formatNumber),
  right<PageCompare>("share", "Bing %", (p) => p.bingShare, (n) => fmtPct(n)),
  right<PageCompare>("lean", "vs site", (p) => p.lean, (n) => signedPts(n)),
];
const DAY_COLUMNS: Column<DaySplit>[] = [
  { key: "date", label: "Date", value: (d) => d.date },
  { key: "google", label: "Google clicks", value: (d) => d.google ?? "" },
  { key: "bing", label: "Bing clicks", value: (d) => d.bing ?? "" },
  { key: "share", label: "Bing's share", value: (d) => (d.google !== null && d.bing !== null && d.google + d.bing > 0 ? +((100 * d.bing) / (d.google + d.bing)).toFixed(1) : "") },
];
/** Everything compared, one row a query, for the toolbar's CSV. */
const ALL_COLUMNS: Column<QueryCompare>[] = [
  QUERY,
  { key: "gc", label: "Google clicks", value: (q) => q.google?.clicks ?? "" },
  { key: "bc", label: "Bing clicks", value: (q) => q.bing?.clicks ?? "" },
  { key: "gi", label: "Google impressions", value: (q) => q.google?.impressions ?? "" },
  { key: "bi", label: "Bing impressions", value: (q) => q.bing?.impressions ?? "" },
  { key: "gp", label: "Google position", value: (q) => q.googlePosition ?? "" },
  { key: "bp", label: "Bing position", value: (q) => q.bingPosition ?? "" },
  { key: "gap", label: "Gap", value: (q) => capital(gapText(q)) },
  { key: "where", label: "Where", value: (q) => (q.quadrant ? QUADRANT_NAMES[q.quadrant] : "") },
];

/* ── the page ────────────────────────────────────────────────────────────── */

export function EnginesReport() {
  const { selected, loading: propertyLoading } = useProperty();
  const wide = useWide();
  const reducedMotion = useReducedMotion();
  const metricsQ = useSiteQuery<SearchMetricsResponse>((site) => `/api/search/metrics?property=${encodeURIComponent(site)}&engine=both`, FAILED);
  const splitQ = useSiteQuery<EngineReport>((site) => `/api/gsc/reports?property=${encodeURIComponent(site)}&type=strikers&engine=both`, FAILED);
  const m = metricsQ.data;
  const ok = !!m && m.bing?.state === "ok" && !!m.parts.bing;
  const split = splitQ.data?.bing?.state === "ok" ? splitQ.data.split : null;
  const v = useMemo(() => (ok && m ? build(m, split) : null), [ok, m, split]);

  const [picked, setPicked] = useState<Pick | null>(null);
  const [focus, setFocus] = useState<Focus | null>(null);
  const [corner, setCorner] = useUrlChoice<"all" | QuadrantId>("corner", ["all", ...QUADRANT_IDS], "all");
  const [onlyKind, setOnlyKind] = useUrlChoice<"queries" | "pages">("only", ["queries", "pages"], "queries");
  const [pageMode, setPageMode] = useUrlChoice<ButterflyMode>("pages", ["clicks", "lean"], "clicks");
  const body = useRef<HTMLDivElement>(null);

  const refreshing = metricsQ.refreshing || splitQ.refreshing;
  const refresh = () => {
    metricsQ.refresh();
    splitQ.refresh();
  };
  const jump = (id: string) => body.current?.querySelector(`[data-section="${id}"]`)?.scrollIntoView({ block: "start", behavior: reducedMotion ? "auto" : "smooth" });

  // The dumbbell's rows in its own order (biggest gap first), so the table beside it reads the same.
  const dumbbellRows = useMemo(
    () => (v ? sortDumbbell(v.top.map((q) => ({ ...q, label: q.query, id: q.key })), "gap", "googlePosition", "bingPosition", true) : []),
    [v],
  );
  const focused = (section: SectionId) => (focus?.section === section && focus.keys.length ? new Set(focus.keys) : null);

  /* ── what's picked ── */
  const queryOf = (key: string) => v?.queries.find((q) => q.key === key) ?? null;
  const pageOf = (key: string) => v?.pages.find((p) => p.key === key) ?? null;
  const stillThere = picked && (picked.kind === "query" ? queryOf(picked.key) : pageOf(picked.key)) ? picked : null;
  const pick: Pick | null = stillThere ?? (wide && dumbbellRows[0] ? { kind: "query", key: dumbbellRows[0].key } : null);
  const onClose = wide ? undefined : () => setPicked(null);
  const choose = (kind: Pick["kind"], key: string) => setPicked({ kind, key });

  const follow = (s: Standout) => {
    setFocus(s.keys.length ? s : null);
    if (s.section === "quadrants") setCorner("all");
    if (s.section === "only") setOnlyKind("queries");
    if (s.keys[0]) choose(s.section === "pages" ? "page" : "query", s.keys[0]);
    requestAnimationFrame(() => jump(s.section));
  };

  let details: ReactNode = null;
  if (v && pick?.kind === "query") {
    const q = queryOf(pick.key);
    if (q)
      details = (
        <>
          <InspectorHead kind="Query" onClose={onClose}>
            {q.query}
          </InspectorHead>
          <EngineFacts split={{ google: q.google, bing: q.bing }} />
          <InspectorSection title="Compared">
            <Facts
              rows={[
                ["Gap", capital(gapText(q))],
                ["Where", q.quadrant ? QUADRANT_NAMES[q.quadrant] : "Ranked by one engine only"],
                ["Impressions", formatNumber(q.impressions)],
              ]}
            />
          </InspectorSection>
          {q.page && (
            <InspectorSection title="Page">
              <PageBlock url={q.page} />
            </InspectorSection>
          )}
          <InspectorActions item={() => queryItem(q)} />
        </>
      );
  } else if (v && pick?.kind === "page") {
    const p = pageOf(pick.key);
    if (p)
      details = (
        <>
          <InspectorHead kind="Page" site={p.page} onClose={onClose}>
            {pathOf(p.page)}
          </InspectorHead>
          <EngineFacts split={{ google: p.google, bing: p.bing }} />
          <InspectorSection title="Compared">
            <Facts
              rows={[
                ["Bing's share", p.bingShare === null ? "—" : fmtPct(p.bingShare)],
                ["The site's", v.totals.share.clicks === null ? "—" : fmtPct(v.totals.share.clicks)],
                ["Against the site", signedPts(p.lean)],
              ]}
            />
          </InspectorSection>
          <InspectorSection title="Page">
            <PageBlock url={p.page} />
          </InspectorSection>
          <InspectorActions item={() => pageItem(p)} />
        </>
      );
  }

  const exportAll = () => {
    if (!v) return;
    const rows = v.queries.map((q) => ALL_COLUMNS.map((c) => (c.value ? c.value(q) : "")));
    downloadCsv(`google-vs-bing-${selected?.displayName ?? "site"}`, ALL_COLUMNS.map((c) => c.label), rows);
  };

  const meta = (
    <span className="flex flex-wrap items-center justify-end gap-x-1.5 gap-y-0.5 text-ink2">
      {selected ? (
        <Site site={selected.siteUrl} size={14}>
          {selected.displayName}
        </Site>
      ) : (
        "—"
      )}
      {m && <span>· Synced {timeAgo(m.generatedAt)}</span>}
    </span>
  );

  let content: ReactNode;
  if (!selected && !propertyLoading) content = <EmptyState />;
  else if (!m && (metricsQ.loading || propertyLoading)) content = <Loading label="Loading Google and Bing" heights={[60, 220, 320, 320]} />;
  else if (!m) content = <EmptyState title="Couldn't load this report" message={metricsQ.problem?.text} />;
  else if (!ok || !v) {
    const state = m.bing && m.bing.state !== "ok" ? m.bing.state : bingStateOf(metricsQ.problem) ?? "failed";
    content = <BingStateNotice state={state} />;
  } else {
    content = (
      <div ref={body} className={`flex flex-col gap-3 transition-opacity motion-reduce:transition-none ${refreshing ? "opacity-70" : ""}`}>
        <NotUpdated problem={metricsQ.problem} onRetry={refresh} busy={refreshing} />
        <EngineNote engine="both" side={m.bing} notes={m.notes} />
        <Standouts notes={v.notes} onFollow={follow} />
        <Totals v={v} />
        <ShareByDay v={v} />
        <Section
          id="positions"
          title="Positions compared"
          subtitle={`The ${formatNumber(v.top.length)} queries with the most impressions on both engines, biggest gap first`}
          actions={<ExportButtons name="google-vs-bing-positions" columns={POSITION_COLUMNS} rows={dumbbellRows} />}
          chart={
            <Dumbbell
              rows={dumbbellRows}
              series={POSITION_SERIES}
              label="Position on Google against position on Bing, for the top queries"
              lowerIsBetter
              sort="gap"
              format={(n) => n.toFixed(1)}
              missing={missing}
              labelHeader="Query"
              maxHeight={286}
              picked={pick?.kind === "query" ? pick.key : null}
              onPick={(row) => choose("query", row.key)}
            />
          }
          table={
            <PickTable
              columns={POSITION_COLUMNS}
              rows={dumbbellRows}
              rowKey={(q) => q.key}
              picked={pick?.kind === "query" ? pick.key : null}
              onPick={(q) => choose("query", q.key)}
              pageSize={50}
              actions={queryItem}
            />
          }
        />
        <Quadrants v={v} corner={corner} setCorner={setCorner} focusKeys={focused("quadrants")} clearFocus={() => setFocus(null)} focusText={focus?.section === "quadrants" ? focus.text : null} pick={pick} choose={choose} />
        <OnlyOnOne v={v} kind={onlyKind} setKind={setOnlyKind} focusKeys={focused("only")} clearFocus={() => setFocus(null)} pick={pick} choose={choose} />
        <Section
          id="pages"
          title="Pages compared"
          subtitle={pageMode === "clicks" ? "Clicks per page on each engine, one scale: Google to the left, Bing to the right" : "Each page's Bing share of clicks against the site's: Bing to the right, Google to the left"}
          actions={
            <>
              <Segmented
                label="Measure"
                size="sm"
                options={[
                  { value: "clicks", label: "Clicks" },
                  { value: "lean", label: "Bing share" },
                ]}
                value={pageMode}
                onChange={setPageMode}
              />
              <ExportButtons name="google-vs-bing-pages" columns={PAGE_COLUMNS} rows={v.pages} />
            </>
          }
          chart={
            <PagesButterfly
              rows={v.pages.slice(0, 15)}
              mode={pageMode}
              siteShare={v.totals.share.clicks}
              picked={pick?.kind === "page" ? pick.key : null}
              onPick={(key) => choose("page", key)}
            />
          }
          table={
            <FocusTable focusKeys={focused("pages")} onClear={() => setFocus(null)}>
              {(keys) => (
                <PickTable
                  columns={PAGE_COLUMNS}
                  rows={keys ? v.pages.filter((p) => keys.has(p.key)) : v.pages}
                  rowKey={(p) => p.key}
                  picked={pick?.kind === "page" ? pick.key : null}
                  onPick={(p) => choose("page", p.key)}
                  link={(p) => p.page}
                  pageSize={50}
                  actions={pageItem}
                />
              )}
            </FocusTable>
          }
          note="Bing's pages are its own top pages (GetPageStats); the 50 with the most clicks on both engines are compared."
        />
      </div>
    );
  }

  return (
    <>
      <Frame
        title={META.title}
        subtitle={META.tagline}
        meta={meta}
        actions={
          <button type="button" onClick={refresh} disabled={refreshing || !m} aria-busy={refreshing || undefined} className="rn-btn rn-btn-pri">
            <RefreshCw className={refreshing ? "animate-spin motion-reduce:animate-none" : ""} />
            {refreshing ? "Refreshing…" : "Refresh"}
          </button>
        }
        tabs={
          v ? (
            <nav aria-label="On this page" className="-mx-4 flex gap-0.5 overflow-x-auto px-4 pb-0.5">
              {SECTIONS.map(({ id, label }) => (
                <button key={id} type="button" onClick={() => jump(id)} className="rn-btn rn-btn-quiet rn-btn-sm px-2">
                  {label}
                </button>
              ))}
            </nav>
          ) : undefined
        }
        inspector={details}
        inspectorLabel="Selection"
      >
        {content}
      </Frame>
      <PageTools
        onExport={v ? exportAll : undefined}
        exportLabel="Export CSV"
        ask={() => {
          const q = pick?.kind === "query" ? queryOf(pick.key) : null;
          return q
            ? `How is my site doing for “${q.query}”, ${q.googlePosition === null ? "which only Bing ranks" : q.bingPosition === null ? "which only Google ranks" : `at ${numberLabel(q.googlePosition)} on Google and ${numberLabel(q.bingPosition)} on Bing`}, and what should I change?`
            : "How is my site doing on Bing compared with Google, and which differences should I work on first?";
        }}
      />
    </>
  );
}

/* ── sections ────────────────────────────────────────────────────────────── */

/** A chart and its table side by side (one above the other in a narrow window), each scrolling inside. */
function Section({
  id,
  title,
  subtitle,
  actions,
  chart,
  table,
  note,
  height = 340,
}: {
  id: string;
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  chart: ReactNode;
  table: ReactNode;
  note?: ReactNode;
  height?: number;
}) {
  return (
    <div data-section={id} className="scroll-mt-3">
      <Panel title={title} subtitle={subtitle} actions={actions} label={typeof title === "string" ? title : undefined}>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(320px,100%),1fr))] gap-px bg-line">
          <div className="min-w-0 overflow-y-auto bg-panel px-3 py-3" style={{ height }}>
            {chart}
          </div>
          <div className="min-w-0 overflow-auto bg-panel" style={{ height }}>
            {table}
          </div>
        </div>
        {note && <p className="border-t border-line px-4 py-1.5 text-[11px] leading-4 text-ink2">{note}</p>}
      </Panel>
    </div>
  );
}

/** A table that shows only the rows a "What stands out" sentence is about, until that's cleared. */
function FocusTable({ focusKeys, onClear, text, children }: { focusKeys: Set<string> | null; onClear: () => void; text?: string | null; children: (keys: Set<string> | null) => ReactNode }) {
  return (
    <>
      {focusKeys && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-tint px-3 py-1.5 text-xs text-ink">
          <span className="min-w-0">
            Only the {formatNumber(focusKeys.size)} {focusKeys.size === 1 ? "row" : "rows"} from What stands out{text ? `: ${text}` : ""}
          </span>
          <button type="button" onClick={onClear} className="rn-btn rn-btn-quiet rn-btn-sm">
            <X /> Show all
          </button>
        </div>
      )}
      {children(focusKeys)}
    </>
  );
}

function Standouts({ notes, onFollow }: { notes: Standout[]; onFollow: (s: Standout) => void }) {
  const where: Record<SectionId, string> = { totals: "Totals", positions: "Positions", quadrants: "Quadrants", only: "Only on one", pages: "Pages" };
  return (
    <div data-section="standouts" className="scroll-mt-3">
      <Panel title="What stands out" subtitle="Worked out from the numbers below, not written by AI. Each one opens the rows it's about.">
        {notes.length ? (
          <ol className="flex flex-col py-1">
            {notes.map((s, i) => (
              <li key={s.id}>
                <button
                  type="button"
                  onClick={() => onFollow(s)}
                  className="flex w-full cursor-pointer items-start gap-2.5 px-4 py-1.5 text-left text-xs leading-5 text-ink hover:bg-raise focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc"
                >
                  <span className="rn-tag mt-px shrink-0">{i + 1}</span>
                  <span className="min-w-0 flex-1">{s.text}</span>
                  <span className="mt-px inline-flex shrink-0 items-center gap-1 text-[11px] text-ink2">
                    {where[s.section]} <ArrowRight aria-hidden className="size-3" />
                  </span>
                </button>
              </li>
            ))}
          </ol>
        ) : (
          <p className="px-4 py-4 text-xs text-ink2">Nothing stands out yet: the two engines rank the site much the same way.</p>
        )}
      </Panel>
    </div>
  );
}

function Change({ d }: { d: number }) {
  const up = d >= 0;
  const Arrow = up ? ArrowUp : ArrowDown;
  return (
    <span className="inline-flex items-center gap-0.5 whitespace-nowrap text-[11px] text-ink2">
      <Arrow aria-hidden className={`size-3 ${up ? "text-ok" : "text-bad"}`} />
      {Math.abs(d).toFixed(1)}% {up ? "up" : "down"}
    </span>
  );
}

function Totals({ v }: { v: Built }) {
  const { google: g, bing: b, merged, share } = v.totals;
  type Row = { key: string; mark: ReactNode; now: { clicks: number; impressions: number; ctr: number; position: number | null }; delta: EngineSide["delta"] };
  const rows: Row[] = [
    ...(g ? [{ key: "google", mark: <EngineMark engine="google" />, now: g.now, delta: g.delta }] : []),
    ...(b ? [{ key: "bing", mark: <EngineMark engine="bing" />, now: b.now, delta: b.delta }] : []),
    { key: "both", mark: <BothMark />, now: merged.now, delta: merged.delta },
  ];
  const csv: Column<Row>[] = [
    { key: "engine", label: "Engine", value: (r) => (r.key === "both" ? "Both" : r.key === "google" ? "Google" : "Bing") },
    { key: "clicks", label: "Clicks", value: (r) => r.now.clicks },
    { key: "clicksChange", label: "Clicks change %", value: (r) => +r.delta.clicks.toFixed(1) },
    { key: "impressions", label: "Impressions", value: (r) => r.now.impressions },
    { key: "ctr", label: "CTR %", value: (r) => +(100 * r.now.ctr).toFixed(2) },
    { key: "position", label: "Position", value: (r) => (r.now.position === null ? "" : +r.now.position.toFixed(1)) },
  ];
  const change = share.change;
  return (
    <Section
      id="totals"
      title="Totals"
      subtitle={[g?.label, b?.label].filter(Boolean).join(" · ")}
      actions={<ExportButtons name="google-vs-bing-totals" columns={csv} rows={rows} />}
      height={250}
      chart={
        <div className="flex flex-col gap-2">
          <Waffle
            items={[
              { key: "google", label: "Google", value: g?.now.clicks ?? 0, color: ENGINE_COLOR.google, icon: GOOGLE_SERIES.icon },
              { key: "bing", label: "Bing", value: b?.now.clicks ?? 0, color: ENGINE_COLOR.bing, icon: BING_SERIES.icon },
            ]}
            label="The last 28 days' search clicks by engine"
            unit="clicks"
            size={150}
          />
          {share.clicks !== null && (
            <p className="text-xs text-ink2">
              Bing&apos;s share of clicks: <span className="font-medium text-ink">{fmtPct(share.clicks)}</span>
              {change !== null && (
                <> ({Math.abs(change) < 0.05 ? "the same as the 28 days before" : `${change > 0 ? "up" : "down"} ${Math.abs(change).toFixed(1)} points on the 28 days before`})</>
              )}
            </p>
          )}
        </div>
      }
      table={
        <table className="rn-tbl">
          <thead className="sticky top-0 z-10">
            <tr>
              <th scope="col" className="pl-4 text-left">
                Engine
              </th>
              <th scope="col" className="text-right">
                Clicks
              </th>
              <th scope="col" className="text-right">
                Impressions
              </th>
              <th scope="col" className="text-right">
                CTR
              </th>
              <th scope="col" className="text-right">
                Position
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                <th scope="row" className="pl-4 text-left font-medium">
                  {r.mark}
                </th>
                <td className="text-right tabular-nums">
                  <span className="block">{formatNumber(r.now.clicks)}</span>
                  <Change d={r.delta.clicks} />
                </td>
                <td className="text-right tabular-nums">
                  <span className="block">{formatNumber(r.now.impressions)}</span>
                  <Change d={r.delta.impressions} />
                </td>
                <td className="text-right tabular-nums">
                  <span className="block">{fmtRate(r.now.ctr)}</span>
                  <Change d={r.delta.ctr} />
                </td>
                <td className="text-right tabular-nums">
                  <span className="block">{r.now.position === null ? "—" : r.now.position.toFixed(1)}</span>
                  {r.now.position !== null && <Change d={r.delta.position} />}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      }
      note="Both adds Google's property totals to Bing's daily totals (Copilot chat included). CTR comes from the sums and position is weighted by each engine's impressions; a position change above 0 means it got better."
    />
  );
}

function ShareByDay({ v }: { v: Built }) {
  return (
    <Section
      id="share"
      title="Share of clicks by day"
      subtitle="The smaller engine's share of each day's search clicks, on a scale that fits it"
      actions={<ExportButtons name="google-vs-bing-days" columns={DAY_COLUMNS} rows={v.days} />}
      height={260}
      chart={<Lanes mode="share" points={v.days} series={[GOOGLE_SERIES, BING_SERIES]} label="Share of clicks by search engine, day by day" unit="clicks" height={200} />}
      table={
        <table className="rn-tbl">
          <thead className="sticky top-0 z-10">
            <tr>
              <th scope="col" className="pl-4 text-left">
                Date
              </th>
              <th scope="col" className="text-right">
                <EngineMark engine="google" size={12} />
              </th>
              <th scope="col" className="text-right">
                <EngineMark engine="bing" size={12} />
              </th>
              <th scope="col" className="text-right">
                Bing&apos;s share
              </th>
            </tr>
          </thead>
          <tbody>
            {[...v.days].reverse().map((d) => {
              const total = (d.google ?? 0) + (d.bing ?? 0);
              return (
                <tr key={d.date}>
                  <td className="pl-4 tabular-nums">{d.date}</td>
                  <td className="text-right tabular-nums">{d.google === null ? "—" : formatNumber(d.google)}</td>
                  <td className="text-right tabular-nums">{d.bing === null ? "—" : formatNumber(d.bing)}</td>
                  <td className="text-right tabular-nums">{d.bing !== null && total > 0 ? fmtPct((100 * d.bing) / total) : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      }
    />
  );
}

/** Positions run 1 to this: past it, a dot sits on the edge. */
function axisEnd(rows: readonly QueryCompare[]): number {
  const all = rows.flatMap((q) => [q.googlePosition ?? 0, q.bingPosition ?? 0]).filter((n) => n > 0).sort((a, b) => a - b);
  if (!all.length) return 20;
  // Up past the 98th percentile, so few dots sit on the edge, but one stray #90 doesn't squash the rest.
  const p98 = all[Math.min(all.length - 1, Math.floor(all.length * 0.98))];
  return Math.max(20, Math.min(100, Math.ceil(p98 / 10) * 10));
}

function Quadrants({
  v,
  corner,
  setCorner,
  focusKeys,
  clearFocus,
  focusText,
  pick,
  choose,
}: {
  v: Built;
  corner: "all" | QuadrantId;
  setCorner: (c: "all" | QuadrantId) => void;
  focusKeys: Set<string> | null;
  clearFocus: () => void;
  focusText: string | null;
  pick: Pick | null;
  choose: (kind: Pick["kind"], key: string) => void;
}) {
  const end = axisEnd(v.ranked);
  const beyond = v.ranked.some((q) => (q.googlePosition ?? 0) > end || (q.bingPosition ?? 0) > end);
  const names = Object.fromEntries(QUADRANT_IDS.map((id) => [QUADRANT_CORNER[id], QUADRANT_NAMES[id]])) as Record<(typeof QUADRANT_CORNER)[QuadrantId], string>;
  const rows = v.ranked.filter((q) => (corner === "all" || q.quadrant === corner) && (!focusKeys || focusKeys.has(q.key)));
  return (
    <Section
      id="quadrants"
      title="Where each engine ranks you"
      subtitle={`${formatNumber(v.ranked.length)} queries both engines rank: Google's position across, Bing's up, page one (#${PAGE_ONE} or better) top right; bigger dots have more impressions`}
      actions={<ExportButtons name="google-vs-bing-quadrants" columns={QUADRANT_COLUMNS} rows={rows} />}
      height={380}
      chart={
        <QuadrantScatter
          points={v.ranked.map((q) => ({ id: q.key, label: q.query, x: q.googlePosition!, y: q.bingPosition!, size: q.impressions }))}
          label="Each query's position on Google against its position on Bing"
          xLabel="Google position"
          yLabel="Bing position"
          sizeLabel="Impressions"
          xSplit={PAGE_ONE}
          ySplit={PAGE_ONE}
          quadrants={names}
          xReversed
          yReversed
          xDomain={[1, end]}
          yDomain={[1, end]}
          named={6}
          color="var(--s3)"
          formatX={(n) => `#${n.toFixed(1)}`}
          formatY={(n) => `#${n.toFixed(1)}`}
          height={290}
          picked={pick?.kind === "query" ? pick.key : null}
          onPick={(p) => choose("query", p.id ?? p.label)}
        />
      }
      table={
        <>
          <div role="group" aria-label="Quadrant" className="flex flex-wrap gap-1.5 border-b border-line px-3 py-2">
            <button type="button" aria-pressed={corner === "all"} onClick={() => setCorner("all")} className="rn-chip">
              All <span className="tabular-nums">{formatNumber(v.ranked.length)}</span>
            </button>
            {QUADRANT_IDS.map((id) => (
              <button key={id} type="button" aria-pressed={corner === id} onClick={() => setCorner(id)} className="rn-chip">
                {QUADRANT_NAMES[id]} <span className="tabular-nums">{formatNumber(v.counts[id])}</span>
              </button>
            ))}
          </div>
          <FocusTable focusKeys={focusKeys} onClear={clearFocus} text={focusText}>
            {() => (
              <PickTable
                columns={QUADRANT_COLUMNS}
                rows={rows}
                rowKey={(q) => q.key}
                picked={pick?.kind === "query" ? pick.key : null}
                onPick={(q) => choose("query", q.key)}
                pageSize={50}
                emptyMessage="No queries in this corner."
                actions={queryItem}
              />
            )}
          </FocusTable>
        </>
      }
      note={beyond ? `Positions past #${end} are drawn on the chart's edge; the table has them all.` : undefined}
    />
  );
}

function OnlyOnOne({
  v,
  kind,
  setKind,
  focusKeys,
  clearFocus,
  pick,
  choose,
}: {
  v: Built;
  kind: "queries" | "pages";
  setKind: (k: "queries" | "pages") => void;
  focusKeys: Set<string> | null;
  clearFocus: () => void;
  pick: Pick | null;
  choose: (kind: Pick["kind"], key: string) => void;
}) {
  const sum = (list: { impressions: number }[]) => list.reduce((s, x) => s + x.impressions, 0);
  const side = (engine: "google" | "bing") => {
    const list = kind === "queries" ? v.only.queries[engine] : v.only.pages[engine];
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-line px-3 py-2 text-xs">
          <EngineMark engine={engine} className="font-medium text-ink" />
          <span className="text-ink2">
            only: {formatNumber(list.length)} {kind === "queries" ? (list.length === 1 ? "query" : "queries") : list.length === 1 ? "page" : "pages"}, {formatNumber(sum(list))} impressions
          </span>
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          {kind === "queries" ? (
            <PickTable
              columns={ONLY_QUERY_COLUMNS}
              rows={engine === "bing" && focusKeys ? (list as QueryCompare[]).filter((q) => focusKeys.has(q.key)) : (list as QueryCompare[])}
              rowKey={(q) => q.key}
              picked={pick?.kind === "query" ? pick.key : null}
              onPick={(q) => choose("query", q.key)}
              pageSize={25}
              emptyMessage={engine === "bing" ? "Every search Bing lists, Google has too." : "Google has nothing Bing doesn't."}
              actions={queryItem}
            />
          ) : (
            <PickTable
              columns={ONLY_PAGE_COLUMNS}
              rows={list as PageCompare[]}
              rowKey={(p) => p.key}
              picked={pick?.kind === "page" ? pick.key : null}
              onPick={(p) => choose("page", p.key)}
              link={(p) => p.page}
              pageSize={25}
              emptyMessage="None among the top pages."
              actions={pageItem}
            />
          )}
        </div>
      </div>
    );
  };
  const csvRows = (kind === "queries" ? [...v.only.queries.google, ...v.only.queries.bing] : [...v.only.pages.google, ...v.only.pages.bing]) as (QueryCompare | PageCompare)[];
  const csv: Column<QueryCompare | PageCompare>[] = [
    { key: "engine", label: "Only on", value: (r) => (r.google ? "Google" : "Bing") },
    { key: "what", label: kind === "queries" ? "Query" : "Page", value: (r) => ("query" in r ? r.query : r.page) },
    { key: "clicks", label: "Clicks", value: (r) => r.clicks },
    { key: "impressions", label: "Impressions", value: (r) => r.impressions },
  ];
  return (
    <div data-section="only" className="scroll-mt-3">
      <Panel
        title="Only on one engine"
        subtitle={kind === "queries" ? "Searches one engine shows the site for and the other doesn't" : "Top pages one engine sends clicks to and the other doesn't"}
        actions={
          <>
            <Segmented
              label="Show"
              size="sm"
              options={[
                { value: "queries", label: "Queries" },
                { value: "pages", label: "Pages" },
              ]}
              value={kind}
              onChange={setKind}
            />
            <ExportButtons name={`google-vs-bing-only-${kind}`} columns={csv} rows={csvRows} />
          </>
        }
      >
        {focusKeys && kind === "queries" && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-tint px-3 py-1.5 text-xs text-ink">
            <span>Only the {formatNumber(focusKeys.size)} from What stands out</span>
            <button type="button" onClick={clearFocus} className="rn-btn rn-btn-quiet rn-btn-sm">
              <X /> Show all
            </button>
          </div>
        )}
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(320px,100%),1fr))] gap-px bg-line">
          <div className="min-w-0 bg-panel" style={{ height: 320 }}>
            {side("google")}
          </div>
          <div className="min-w-0 bg-panel" style={{ height: 320 }}>
            {side("bing")}
          </div>
        </div>
        <p className="border-t border-line px-4 py-1.5 text-[11px] leading-4 text-ink2">
          {kind === "queries"
            ? "Bing lists only its top searches, so Only on Google also holds searches Bing may show the site for without listing them."
            : "Among the 50 pages with the most clicks on both engines."}
        </p>
      </Panel>
    </div>
  );
}
