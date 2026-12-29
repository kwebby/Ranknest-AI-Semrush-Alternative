/**
 * The engine-aware reads: the Performance page's numbers (GET /api/search/metrics) and the search
 * reports for Bing or Both (GET /api/gsc/reports?engine=). Google's own reads are untouched: for
 * engine=google `metrics` is exactly lib/gsc/service getMetrics' answer.
 *
 * Bing is cut to the Google dataset's windows for Both (its own snapshot day's for Bing alone), so the
 * two engines always cover the same 28 days. When Bing isn't there, Both answers Google's numbers with
 * `bing.state` saying why; Bing alone throws the state for the route to answer.
 *
 * Server-only.
 */

import { bingNotes, positionBuckets as bucketsOf, aggregateWeeks } from "@/lib/bing/metrics";
import { searchWindows, googleWindowLabel } from "@/lib/bing/core";
import { BingStateError, ensureSnapshot, toStateError } from "@/lib/bing/service";
import { readBing, saveBing } from "@/lib/gsc/store";
import { propertyBaseUrl, propertyDisplayName, REPORT_TYPES } from "@/lib/gsc/core";
import { buildMetrics, buildReport, summarizeReport } from "@/lib/gsc/reports";
import { ensureDataset, getMetrics, syncProperty } from "@/lib/gsc/service";
import type { BingSnapshot } from "@/lib/bing/types";
import type { GscDataset, GscMetrics, ReportType, StoredDataset } from "@/lib/gsc/types";
import type { Engine } from "./engine";
import { queryKey } from "./keys";
import {
  bingDataset,
  bingPageTallies,
  deltaOf,
  engineDays,
  groupPages,
  mergeDatasets,
  mergePageTables,
  mergeQueryTables,
  rowsTotals,
  singleSplit,
  totalsPart,
  type BingDataset,
} from "./merge";
import type { BingSide, EngineReport, EngineReportsOverview, EngineSummary, ReportSplit, SearchMetricsResponse, SearchNote } from "./types";

/* ── Bing's side ─────────────────────────────────────────────────────────── */

type BingRead = { ok: true; snapshot: BingSnapshot } | { ok: false; side: BingSide; error: BingStateError };

async function readBingSide(siteUrl: string, force: boolean): Promise<BingRead> {
  try {
    return { ok: true, snapshot: await ensureSnapshot(siteUrl, { force }) };
  } catch (err) {
    const error = toStateError(err);
    return { ok: false, error, side: { state: error.answer.state, message: error.answer.message, site: null, window: null, generatedAt: null } };
  }
}

const bingSide = (snapshot: BingSnapshot, bd: BingDataset): BingSide => ({ state: "ok", message: null, site: snapshot.bingSite, window: bd.window, generatedAt: snapshot.generatedAt });

function bingSummary(snapshot: BingSnapshot, bd: BingDataset): EngineSummary {
  const t = bd.dataset.totals!;
  const totals = { ...totalsPart(t.current), position: bd.positions.current };
  const previous = { ...totalsPart(t.previous), position: bd.positions.previous };
  const agg = aggregateWeeks(snapshot.queries, new Set(bd.window.weeks.cur), queryKey);
  return {
    engine: "bing",
    totals,
    previous,
    delta: deltaOf(previous, totals),
    daily: bd.dataset.daily,
    positionBuckets: bucketsOf([...agg.values()].map((a) => a.position)),
    window: { cur: bd.window.cur, prev: bd.window.prev },
    label: bd.window.label,
    generatedAt: snapshot.generatedAt,
  };
}

function googleSummary(metrics: GscMetrics, stored: StoredDataset): EngineSummary {
  const windows = searchWindows(new Date(stored.generatedAt));
  const previous = totalsPart(stored.dataset.totals?.previous ?? rowsTotals(stored.dataset.previous));
  return {
    engine: "google",
    totals: totalsPart({ clicks: metrics.clicks, impressions: metrics.impressions, ctr: metrics.ctr, position: metrics.position }),
    previous,
    delta: metrics.delta,
    daily: metrics.daily,
    positionBuckets: metrics.positionBuckets,
    window: windows,
    label: googleWindowLabel(windows.cur),
    generatedAt: stored.generatedAt,
  };
}

const MERGE_NOTES: SearchNote[] = [
  { id: "both_totals", text: "Both adds Google's property totals to Bing's daily totals for the same 28 days. CTR is worked out from the sums, and position is weighted by each engine's impressions." },
  { id: "both_pages", text: "Bing names pages only for its top 25 queries. Its other queries are counted with the page Google shows most for them." },
];

const noDevices = (m: GscMetrics): GscMetrics => ({ ...m, devices: [] });

/* ── GET /api/search/metrics ─────────────────────────────────────────────── */

export async function getSearchMetrics(siteUrl: string, engine: Engine, opts: { force?: boolean } = {}): Promise<SearchMetricsResponse> {
  const force = !!opts.force;
  const property = { siteUrl, displayName: propertyDisplayName(siteUrl), baseUrl: propertyBaseUrl(siteUrl) };

  if (engine === "bing") {
    const snapshot = await ensureSnapshot(siteUrl, { force });
    const bd = bingDataset(snapshot, searchWindows(new Date(snapshot.generatedAt)));
    return {
      engine,
      metrics: noDevices(buildMetrics(bd.dataset)),
      generatedAt: snapshot.generatedAt,
      demo: false,
      property,
      parts: { google: null, bing: bingSummary(snapshot, bd) },
      daily: engineDays(null, bd.dataset.daily),
      queries: mergeQueryTables(null, { current: bd.dataset.current, previous: bd.dataset.previous }),
      pages: mergePageTables(null, bingPageTallies(snapshot, new Set(bd.window.weeks.cur))),
      bing: bingSide(snapshot, bd),
      notes: bingNotes(snapshot, bd.window),
    };
  }

  if (force) await syncProperty(siteUrl);
  const google = await getMetrics(siteUrl);
  const stored = await ensureDataset(siteUrl);
  const gTables = { current: stored.dataset.current, previous: stored.dataset.previous };

  if (engine === "google") {
    return {
      engine,
      metrics: google.metrics,
      generatedAt: google.generatedAt,
      demo: google.demo,
      property: google.property,
      parts: { google: googleSummary(google.metrics, stored), bing: null },
      daily: engineDays(google.metrics.daily, null),
      queries: mergeQueryTables(gTables, null),
      pages: mergePageTables(groupPages(stored.dataset.current), null),
      bing: null,
      notes: [],
    };
  }

  const read = await readBingSide(siteUrl, force);
  if (!read.ok) {
    return {
      engine,
      metrics: noDevices(google.metrics),
      generatedAt: google.generatedAt,
      demo: google.demo,
      property: google.property,
      parts: { google: googleSummary(google.metrics, stored), bing: null },
      daily: engineDays(google.metrics.daily, null),
      queries: mergeQueryTables(gTables, null),
      pages: mergePageTables(groupPages(stored.dataset.current), null),
      bing: read.side,
      notes: [{ id: "bing_missing", text: `Only Google is shown. ${read.side.message ?? ""}`.trim() }],
    };
  }

  const snapshot = read.snapshot;
  const bd = bingDataset(snapshot, searchWindows(new Date(stored.generatedAt)));
  const merged = mergeDatasets(stored.dataset, bd.dataset);
  return {
    engine,
    metrics: noDevices(buildMetrics(merged.dataset)),
    generatedAt: snapshot.generatedAt > google.generatedAt ? snapshot.generatedAt : google.generatedAt,
    demo: google.demo,
    property: google.property,
    parts: { google: googleSummary(google.metrics, stored), bing: bingSummary(snapshot, bd) },
    daily: engineDays(google.metrics.daily, bd.dataset.daily),
    queries: mergeQueryTables(gTables, { current: bd.dataset.current, previous: bd.dataset.previous }),
    pages: mergePageTables(groupPages(stored.dataset.current), bingPageTallies(snapshot, new Set(bd.window.weeks.cur))),
    bing: bingSide(snapshot, bd),
    notes: [...MERGE_NOTES, ...bingNotes(snapshot, bd.window)],
  };
}

/* ── GET /api/gsc/reports?engine=bing|both ───────────────────────────────── */

/**
 * What a Bing snapshot adds to a saved report's sources: its site, rev and day, how far its pages got,
 * and whether it's being served out of date. KEYS_VERSION changes when lib/search/keys matches pages
 * differently, so reports saved with the old keys are built again.
 */
const KEYS_VERSION = 2;
const bingSources = (s: BingSnapshot): string =>
  `bing:${s.bingSite}:${s.rev}:${s.generatedAt}:${s.queryPagesState}:${s.queryPages?.length ?? 0}:${s.servedStale ? `stale-${s.servedStale.reason}` : "live"}:k${KEYS_VERSION}`;

/** What an engine report was built from, so a saved one is reused only while both sources are the same. */
interface Built {
  sources: string;
  report: EngineReport;
}

const reportKey = (engine: "bing" | "both", type: ReportType) => `report-${engine}-${type}`;

function build(type: ReportType, engine: "bing" | "both", siteUrl: string, dataset: GscDataset, split: ReportSplit, rev: number, generatedAt: string, demo: boolean, side: BingSide, notes: SearchNote[]): EngineReport {
  const data = buildReport(type, dataset);
  return { siteUrl, type, rev, generatedAt, demo, data, summary: summarizeReport(data), engine, split, bing: side, notes };
}

/**
 * One report on Bing's data, or on Google + Bing. It's buildReport, unchanged, on that engine's
 * dataset; `split` gives each row's Google and Bing parts. Saved per engine (its key names the engine),
 * and rebuilt when either source changes.
 */
export async function getEngineReport(siteUrl: string, type: ReportType, engine: "bing" | "both", opts: { force?: boolean } = {}): Promise<EngineReport> {
  const force = !!opts.force;
  if (engine === "bing") {
    const snapshot = await ensureSnapshot(siteUrl, { force });
    const sources = bingSources(snapshot);
    const saved = await readBing<Built>(siteUrl, reportKey(engine, type));
    if (saved && saved.sources === sources && !force) return saved.report;
    const bd = bingDataset(snapshot, searchWindows(new Date(snapshot.generatedAt)));
    const report = build(type, engine, siteUrl, bd.dataset, singleSplit("bing", bd.dataset), snapshot.rev, snapshot.generatedAt, false, bingSide(snapshot, bd), bingNotes(snapshot, bd.window));
    await saveBing(siteUrl, reportKey(engine, type), { sources, report } satisfies Built);
    return report;
  }

  if (force) await syncProperty(siteUrl);
  const stored = await ensureDataset(siteUrl);
  const read = await readBingSide(siteUrl, force);
  const sources = `google:${stored.rev}:${stored.generatedAt}|${read.ok ? bingSources(read.snapshot) : `bing:${read.side.state}:${read.side.message ?? ""}:k${KEYS_VERSION}`}`;
  const saved = await readBing<Built>(siteUrl, reportKey(engine, type));
  if (saved && saved.sources === sources && !force) return saved.report;

  let report: EngineReport;
  if (!read.ok) {
    report = build(type, engine, siteUrl, stored.dataset, singleSplit("google", stored.dataset), stored.rev, stored.generatedAt, stored.demo, read.side, [
      { id: "bing_missing", text: `Only Google is shown. ${read.side.message ?? ""}`.trim() },
    ]);
  } else {
    const bd = bingDataset(read.snapshot, searchWindows(new Date(stored.generatedAt)));
    const merged = mergeDatasets(stored.dataset, bd.dataset);
    const generatedAt = read.snapshot.generatedAt > stored.generatedAt ? read.snapshot.generatedAt : stored.generatedAt;
    report = build(type, engine, siteUrl, merged.dataset, merged.split, stored.rev, generatedAt, stored.demo, bingSide(read.snapshot, bd), [...MERGE_NOTES, ...bingNotes(read.snapshot, bd.window)]);
  }
  await saveBing(siteUrl, reportKey(engine, type), { sources, report } satisfies Built);
  return report;
}

/** The reports index for Bing or Both: each report's one-line summary, and the notes that go with them. */
export async function getEngineReportsOverview(siteUrl: string, engine: "bing" | "both"): Promise<EngineReportsOverview> {
  const reports: EngineReport[] = [];
  for (const type of REPORT_TYPES) reports.push(await getEngineReport(siteUrl, type, engine));
  // Said once for the index: Both on Google alone, Bing served out of date …
  const notes = (reports[0]?.notes ?? []).filter((n) => OVERVIEW_NOTES.has(n.id));
  return {
    engine,
    generatedAt: reports[0]?.generatedAt ?? null,
    demo: reports[0]?.demo ?? false,
    reports: reports.map((r) => ({ type: r.type, summary: r.summary, generatedAt: r.generatedAt })),
    bing: reports[0]?.bing ?? { state: "failed", message: null, site: null, window: null, generatedAt: null },
    notes,
  };
}

/** The notes the reports index repeats: what changes how every report there reads. */
const OVERVIEW_NOTES = new Set(["bing_missing", "stale", "partial_site", "query_pages"]);
