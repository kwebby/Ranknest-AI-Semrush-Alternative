"use client";

import { useMemo, type ReactNode } from "react";
import { ArrowDown, ArrowUp, RefreshCw } from "lucide-react";
import type { Column } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { Lanes, ShareArea } from "@/components/charts/engines";
import { EngineMark, EngineSplit } from "@/components/data/EngineMark";
import { ExportButtons } from "@/components/data/ExportButtons";
import { NotUpdated } from "@/components/data/NotUpdated";
import type { RowActionItem } from "@/components/actions/actionItems";
import { Site } from "@/components/v2/SiteIcon";
import { useSiteQuery } from "@/lib/hooks/useSiteQuery";
import type { Problem } from "@/lib/gsc/ask";
import { formatNumber } from "@/lib/gsc/core";
import type { Engine } from "@/lib/search/engine";
import type { EngineDay, EnginePart, EngineSplit as Split, MergedPageRow, MergedQueryRow, SearchMetricsResponse } from "@/lib/search/types";
import { Figure, Figures, Loading, PageLink, Panel, pathOf } from "../kit";
import { PickTable } from "../PickTable";
import { BING_SERIES, BingStateNotice, EngineNote, GOOGLE_SERIES, SplitCell, bingStateOf, engineFields } from "./parts";
import { fmtPos, fmtRate } from "./compute";

/**
 * All Reports → Search Analytics Data in Bing or Both: the same questions as Google's sections (how
 * traffic changed, which queries and pages bring it) from GET /api/search/metrics?engine=, with each
 * number's Google and Bing parts. Bing has no countries, devices or search appearance, so those stay
 * Google's (one line says so, with a button back to Google).
 */

export type EngineSection = "engineTraffic" | "engineQueries" | "enginePages";
export const ENGINE_SECTIONS: { id: EngineSection; label: string }[] = [
  { id: "engineTraffic", label: "Traffic Change" },
  { id: "engineQueries", label: "Top Queries" },
  { id: "enginePages", label: "Top Pages" },
];

const FAILED = "We couldn't fetch search data for this property. Try Refresh, or pick another property at the top left.";
const BING_FAILED = "We couldn't fetch Bing Webmaster Tools data for this property. Try Refresh, or check the Bing key in Settings → API keys.";

/** GET /api/search/metrics for the selected property, as Bing alone or both engines merged. */
export function useSearchMetrics(engine: Exclude<Engine, "google">) {
  return useSiteQuery<SearchMetricsResponse>(
    (site) => `/api/search/metrics?property=${encodeURIComponent(site)}&engine=${engine}`,
    engine === "bing" ? BING_FAILED : FAILED,
  );
}

/** What the section needs of useSearchMetrics. */
export interface MetricsState {
  data: SearchMetricsResponse | null;
  problem: Problem | null;
  loading: boolean;
  refreshing: boolean;
  refresh: () => void;
}

const ctrOf = (r: { clicks: number; impressions: number }) => (r.impressions ? r.clicks / r.impressions : 0);

/* ── rows as notes, copies and AI questions ──────────────────────────────── */

const engineWords = (engine: Exclude<Engine, "google">) => (engine === "both" ? "Google and Bing" : "Bing");

function dayItem(engine: Exclude<Engine, "google">, d: EngineDay): RowActionItem {
  const split: Split = {
    google: d.google ? { ...d.google, ctr: ctrOf(d.google), position: null } : null,
    bing: d.bing ? { ...d.bing, ctr: ctrOf(d.bing), position: null } : null,
  };
  return {
    source: `Traffic change, ${engineWords(engine)}`,
    title: d.date,
    fields: [
      ["Clicks", formatNumber(d.clicks)],
      ["Impressions", formatNumber(d.impressions)],
      ["CTR", fmtRate(ctrOf(d))],
      ...(engine === "both" ? engineFields(split) : []),
    ],
  };
}

function queryItem(engine: Exclude<Engine, "google">, q: MergedQueryRow): RowActionItem {
  return {
    source: `Top queries, ${engineWords(engine)}`,
    title: q.query,
    fields: [
      ["Clicks", formatNumber(q.clicks)],
      ["Impressions", formatNumber(q.impressions)],
      ["CTR", fmtRate(q.ctr)],
      ["Position", fmtPos(q.position)],
      ...(engine === "both" ? engineFields(q.parts) : []),
    ],
    url: q.page || null,
  };
}

function pageItem(engine: Exclude<Engine, "google">, p: MergedPageRow): RowActionItem {
  return {
    source: `Top pages, ${engineWords(engine)}`,
    title: pathOf(p.page),
    fields: [
      ["Clicks", formatNumber(p.clicks)],
      ["Impressions", formatNumber(p.impressions)],
      ["CTR", fmtRate(p.ctr)],
      ["Position", fmtPos(p.position)],
      ...(engine === "both" ? engineFields(p.parts) : []),
    ],
    url: p.page,
  };
}

/** The row a section's key names, as the inspector and the row actions describe it. */
export function engineItemFor(engine: Exclude<Engine, "google">, data: SearchMetricsResponse | null, section: string, key: string): RowActionItem | null {
  if (!data) return null;
  if (section === "engineTraffic") {
    const d = data.daily.find((x) => x.date === key);
    return d ? dayItem(engine, d) : null;
  }
  if (section === "engineQueries") {
    const q = data.queries.find((x) => x.key === key);
    return q ? queryItem(engine, q) : null;
  }
  if (section === "enginePages") {
    const p = data.pages.find((x) => x.key === key);
    return p ? pageItem(engine, p) : null;
  }
  return null;
}

/** The parts of what's picked, for the inspector in Both. */
export function engineSplitFor(data: SearchMetricsResponse | null, section: string, key: string): Split | null {
  if (!data) return null;
  if (section === "engineQueries") return data.queries.find((x) => x.key === key)?.parts ?? null;
  if (section === "enginePages") return data.pages.find((x) => x.key === key)?.parts ?? null;
  if (section === "engineTraffic") {
    const d = data.daily.find((x) => x.date === key);
    return d ? { google: d.google ? { ...d.google, ctr: ctrOf(d.google), position: null } : null, bing: d.bing ? { ...d.bing, ctr: ctrOf(d.bing), position: null } : null } : null;
  }
  return null;
}

/* ── columns ─────────────────────────────────────────────────────────────── */

const num = (key: "clicks" | "impressions", label: string): Column<{ clicks: number; impressions: number }> => ({
  key,
  label,
  align: "right",
  render: (r) => formatNumber(r[key]),
  value: (r) => r[key],
  sortValue: (r) => r[key],
});
const CTR: Column<{ clicks: number; impressions: number }> = {
  key: "ctr",
  label: "CTR",
  align: "right",
  render: (r) => fmtRate(ctrOf(r)),
  value: (r) => +(100 * ctrOf(r)).toFixed(2),
  sortValue: (r) => ctrOf(r),
};
const POSITION: Column<{ position: number | null }> = {
  key: "position",
  label: "Position",
  align: "right",
  render: (r) => (r.position === null ? "—" : r.position.toFixed(1)),
  value: (r) => (r.position === null ? "" : +r.position.toFixed(1)),
  sortValue: (r) => r.position,
  sortFirst: "asc",
};

function partsColumns<T>(parts: (row: T) => Split, withPosition: boolean): { table: Column<T>[]; csv: Column<T>[] } {
  const v = (engine: "google" | "bing", what: "clicks" | "impressions") => (row: T) => parts(row)[engine]?.[what] ?? "";
  const p = (engine: "google" | "bing") => (row: T) => {
    const pos = parts(row)[engine]?.position;
    return pos !== null && pos !== undefined && pos > 0 ? +pos.toFixed(1) : "";
  };
  return {
    table: [
      { key: "by-engine", label: "Clicks by engine", noSort: true, render: (row) => <SplitCell split={parts(row)} measure="clicks" />, value: () => "" },
      ...(withPosition ? [{ key: "pos-by-engine", label: "Position by engine", noSort: true, render: (row: T) => <SplitCell split={parts(row)} measure="position" />, value: () => "" } as Column<T>] : []),
    ],
    csv: [
      { key: "g-clicks", label: "Google clicks", value: v("google", "clicks") },
      { key: "b-clicks", label: "Bing clicks", value: v("bing", "clicks") },
      { key: "g-impr", label: "Google impressions", value: v("google", "impressions") },
      { key: "b-impr", label: "Bing impressions", value: v("bing", "impressions") },
      ...(withPosition
        ? [
            { key: "g-pos", label: "Google position", value: p("google") } as Column<T>,
            { key: "b-pos", label: "Bing position", value: p("bing") } as Column<T>,
          ]
        : []),
    ],
  };
}

const daySplit = (d: EngineDay): Split => ({
  google: d.google ? { ...d.google, ctr: ctrOf(d.google), position: null } : null,
  bing: d.bing ? { ...d.bing, ctr: ctrOf(d.bing), position: null } : null,
});

/* ── the section ─────────────────────────────────────────────────────────── */

/** What a pick in the section is: the row's item for the inspector and its actions, and its parts. */
export interface EngineFound {
  item: RowActionItem | null;
  split: Split | null;
}

/** The section with its own data: All Reports mounts it only in Bing or Both, so Google never asks. */
export function EngineSearchSection({
  engine,
  picked,
  onPick,
  onGoogle,
  stateShown = false,
}: {
  engine: Exclude<Engine, "google">;
  picked: (section: EngineSection) => string | null;
  onPick: (section: EngineSection, key: string, found: EngineFound) => void;
  onGoogle: () => void;
  /** A full notice about Bing's state is already on the page: say it in one line here. */
  stateShown?: boolean;
}) {
  const state = useSearchMetrics(engine);
  return (
    <EngineSearchData
      engine={engine}
      state={state}
      picked={picked}
      onPick={(section, key) => onPick(section, key, { item: engineItemFor(engine, state.data, section, key), split: engineSplitFor(state.data, section, key) })}
      onGoogle={onGoogle}
      stateShown={stateShown}
    />
  );
}

export function EngineSearchData({
  engine,
  state,
  picked,
  onPick,
  onGoogle,
  stateShown = false,
}: {
  engine: Exclude<Engine, "google">;
  state: MetricsState;
  /** The key picked in a section, or null. */
  picked: (section: EngineSection) => string | null;
  onPick: (section: EngineSection, key: string) => void;
  onGoogle: () => void;
  stateShown?: boolean;
}) {
  const { data, problem, loading, refreshing, refresh } = state;
  const both = engine === "both" && data?.bing?.state === "ok";

  const dayCols = useMemo(() => {
    const base: Column<EngineDay>[] = [
      { key: "date", label: "Date", render: (r) => r.date, value: (r) => r.date, sortValue: (r) => r.date },
      num("clicks", "Clicks") as Column<EngineDay>,
      num("impressions", "Impressions") as Column<EngineDay>,
      CTR as Column<EngineDay>,
    ];
    const extra = both ? partsColumns<EngineDay>(daySplit, false) : null;
    return { table: extra ? [...base, ...extra.table] : base, csv: extra ? [...base, ...extra.csv] : base };
  }, [both]);

  const queryCols = useMemo(() => {
    const base: Column<MergedQueryRow>[] = [
      { key: "query", label: "Query", render: (r) => r.query, value: (r) => r.query, sortValue: (r) => r.query },
      num("clicks", "Clicks") as Column<MergedQueryRow>,
      num("impressions", "Impressions") as Column<MergedQueryRow>,
      CTR as Column<MergedQueryRow>,
      POSITION as Column<MergedQueryRow>,
    ];
    const page: Column<MergedQueryRow> = { key: "page", label: "Page", noSort: true, render: (r) => <PageLink url={r.page} />, value: (r) => r.page };
    const extra = both ? partsColumns<MergedQueryRow>((r) => r.parts, true) : null;
    return { table: extra ? [...base, ...extra.table, page] : [...base, page], csv: extra ? [...base, ...extra.csv, page] : [...base, page] };
  }, [both]);

  const pageCols = useMemo(() => {
    const base: Column<MergedPageRow>[] = [
      {
        key: "page",
        label: "Page",
        render: (r) => (
          <Site site={r.page} size={14} className="min-w-0">
            <span className="max-w-60 truncate">{pathOf(r.page)}</span>
          </Site>
        ),
        value: (r) => r.page,
        sortValue: (r) => r.page,
      },
      num("clicks", "Clicks") as Column<MergedPageRow>,
      num("impressions", "Impressions") as Column<MergedPageRow>,
      CTR as Column<MergedPageRow>,
      POSITION as Column<MergedPageRow>,
    ];
    const extra = both ? partsColumns<MergedPageRow>((r) => r.parts, true) : null;
    return { table: extra ? [...base, ...extra.table] : base, csv: extra ? [...base, ...extra.csv] : base };
  }, [both]);

  if (loading && !data) return <Loading label="Loading search data" heights={[256, 256, 256]} />;
  if (!data) {
    const bingState = engine === "bing" ? bingStateOf(problem) : null;
    if (bingState) return stateShown ? <BingStateNotice compact onlyGoogle={false} state={bingState} /> : <BingStateNotice state={bingState} onGoogle={onGoogle} />;
    return <EmptyState title="Couldn't load data" message={problem?.text} />;
  }

  // Both draws each engine in its own lane (Bing is often a few % of Google's numbers, a sliver when
  // stacked); with no Bing days in it, Google's numbers alone.
  const lanes = both && data.daily.some((d) => d.bing);
  const series = engine === "bing" ? [BING_SERIES] : lanes ? [GOOGLE_SERIES, BING_SERIES] : [GOOGLE_SERIES];
  const points = (measure: "clicks" | "impressions") =>
    data.daily.map((d) => ({ date: d.date, google: d.google ? d.google[measure] : null, bing: d.bing ? d.bing[measure] : null }));
  const exportName = (what: string) => `${what}-${engine}`;

  return (
    <div className={`flex flex-col gap-3 transition-opacity motion-reduce:transition-none ${refreshing ? "opacity-70" : ""}`}>
      <NotUpdated problem={problem} onRetry={refresh} busy={refreshing} />
      {engine === "both" && data.bing && data.bing.state !== "ok" && <BingStateNotice compact state={data.bing.state} />}
      <EngineNote engine={engine} side={data.bing} notes={data.notes} />

      <div data-section="engineTraffic" className="scroll-mt-3">
        <Panel
          title="Traffic Change"
          count={data.daily.length}
          subtitle={both ? "Daily clicks & impressions, each engine on its own scale" : engine === "bing" ? "Bing's daily clicks & impressions" : "Daily clicks & impressions"}
          actions={
            <>
              <ExportButtons name={exportName("traffic")} columns={dayCols.csv} rows={data.daily} />
              <button type="button" onClick={refresh} disabled={refreshing} aria-busy={refreshing || undefined} className="rn-btn rn-btn-sm">
                <RefreshCw className={refreshing ? "animate-spin motion-reduce:animate-none" : ""} /> Refresh
              </button>
            </>
          }
        >
          <EngineTotals data={data} engine={engine} both={both} />
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-x-5 gap-y-3 border-b border-line px-4 py-2.5">
            <ChartBox title="Clicks">
              {lanes ? (
                <Lanes points={points("clicks")} series={series} label={`Daily clicks, ${engineWords(engine)}`} unit="clicks" height={176} />
              ) : (
                <ShareArea points={points("clicks")} series={series} absolute label={`Daily clicks, ${engineWords(engine)}`} unit="clicks" height={150} />
              )}
            </ChartBox>
            <ChartBox title="Impressions">
              {lanes ? (
                <Lanes points={points("impressions")} series={series} label={`Daily impressions, ${engineWords(engine)}`} unit="impressions" height={176} />
              ) : (
                <ShareArea points={points("impressions")} series={series} absolute label={`Daily impressions, ${engineWords(engine)}`} unit="impressions" height={150} />
              )}
            </ChartBox>
          </div>
          <PickTable
            columns={dayCols.table}
            rows={data.daily}
            rowKey={(r) => r.date}
            picked={picked("engineTraffic")}
            onPick={(r) => onPick("engineTraffic", r.date)}
            actions={(r) => dayItem(engine, r)}
          />
        </Panel>
      </div>

      <div data-section="engineQueries" className="scroll-mt-3">
        <Panel
          title="Top Queries"
          count={data.queries.length}
          subtitle={both ? "The 50 queries with the most clicks on both engines together" : "The 50 queries with the most clicks"}
          actions={<ExportButtons name={exportName("top-queries")} columns={queryCols.csv} rows={data.queries} />}
        >
          <PickTable
            columns={queryCols.table}
            rows={data.queries}
            rowKey={(r) => r.key}
            picked={picked("engineQueries")}
            onPick={(r) => onPick("engineQueries", r.key)}
            emptyMessage="No queries in this window."
            actions={(r) => queryItem(engine, r)}
          />
        </Panel>
      </div>

      <div data-section="enginePages" className="scroll-mt-3">
        <Panel
          title="Top Pages"
          count={data.pages.length}
          subtitle={both ? "The 50 pages with the most clicks on both engines together" : "The 50 pages with the most clicks"}
          actions={<ExportButtons name={exportName("top-pages")} columns={pageCols.csv} rows={data.pages} />}
        >
          <PickTable
            columns={pageCols.table}
            rows={data.pages}
            rowKey={(r) => r.key}
            picked={picked("enginePages")}
            onPick={(r) => onPick("enginePages", r.key)}
            link={(r) => r.page}
            emptyMessage="No pages in this window."
            actions={(r) => pageItem(engine, r)}
          />
        </Panel>
      </div>

      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink2">
        <BrandIcon name="google" size={14} showTitle={false} />
        Countries, devices and search appearance come from Google Search Console only: Bing&apos;s API has no such split.
        <button type="button" onClick={onGoogle} className="rn-btn rn-btn-quiet rn-btn-sm px-2">
          Show Google&apos;s sections
        </button>
      </p>
    </div>
  );
}

function ChartBox({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <h3 className="mb-1 text-[11px] font-medium text-ink2">{title}</h3>
      {children}
    </div>
  );
}

/** The four headline numbers (merged as the server sends them) with each engine's part under them. */
function EngineTotals({ data, engine, both }: { data: SearchMetricsResponse; engine: Exclude<Engine, "google">; both: boolean }) {
  const m = data.metrics;
  const g = data.parts.google?.totals ?? null;
  const b = data.parts.bing?.totals ?? null;
  const pos = (p: EnginePart | null) => (p && p.position !== null && p.position > 0 ? +p.position.toFixed(1) : null);
  const tiles: { label: string; value: string; d: number; split?: ReactNode }[] = [
    { label: "Clicks", value: formatNumber(m.clicks), d: m.delta.clicks, split: both && <EngineSplit google={g?.clicks ?? null} bing={b?.clicks ?? null} label="Clicks" /> },
    { label: "Impressions", value: formatNumber(m.impressions), d: m.delta.impressions, split: both && <EngineSplit google={g?.impressions ?? null} bing={b?.impressions ?? null} label="Impressions" /> },
    {
      label: "Avg CTR",
      value: fmtRate(m.ctr),
      d: m.delta.ctr,
      split: both && <EngineSplit google={g ? 100 * g.ctr : null} bing={b ? 100 * b.ctr : null} format={(n) => `${n.toFixed(2)}%`} bar={false} label="CTR" />,
    },
    {
      label: "Avg Position",
      value: m.position > 0 ? m.position.toFixed(1) : "—",
      d: m.delta.position,
      split: both && <EngineSplit google={pos(g)} bing={pos(b)} format={(n) => n.toFixed(1)} bar={false} label="Position" />,
    },
  ];
  return (
    <div className="p-2.5">
      <Figures label={`Totals, ${engineWords(engine)}`}>
        {tiles.map((t) => {
          const up = t.d >= 0;
          const Arrow = up ? ArrowUp : ArrowDown;
          return (
            <Figure
              key={t.label}
              label={
                <>
                  {t.label}
                  <span className="text-ink3">·</span>
                  {engine === "both" ? <EngineMark engine="both" size={12} /> : <EngineMark engine="bing" size={12} />}
                </>
              }
              hint={
                <span className="flex flex-col gap-1">
                  <span className="inline-flex items-center gap-1">
                    <Arrow aria-hidden className={`size-3 ${up ? "text-ok" : "text-bad"}`} />
                    {Math.abs(t.d).toFixed(1)}% {up ? "up" : "down"}
                  </span>
                  {t.split}
                </span>
              }
            >
              {t.value}
            </Figure>
          );
        })}
      </Figures>
    </div>
  );
}
