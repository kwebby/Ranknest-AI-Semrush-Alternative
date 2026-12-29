/**
 * The dashboard's AI Insights engine (described in ./types): answer at once from the stored row,
 * keep it current in the background.
 *
 * GET /api/insights (and the insights_read chat tool) call getInsights. It reads the newest
 * gsc_insights row for the property — a ~7 KB row, well under a millisecond — and, when Search
 * Console has a newer day than that row (or there is none), starts ONE background recompute for
 * the property. Concurrent opens join it; nothing else ever runs two for one property. The client
 * polls GET /api/insights/status until the status is no longer `computing` / `stale`.
 *
 * A recompute writes the row as it goes, so the cards appear first and the rest fills in:
 *   dataset     the cached 28+28-day dataset; re-synced when it is behind the newest final day
 *   cards       movers, new keywords (query×page) and new pages (two ['page'] calls, so pages fed
 *               only by anonymized queries count), first-seen history
 *   series      the featured items' 56-day sparklines: one regex call per dimension
 *   indexation  sitemaps (with <lastmod>), new pages without impressions, URL Inspection
 *               (≤ 10 per open, ≤ 50 a day, from the shared 2,000/day) — crawlable properties only
 *   narration   the AI's line per card and the research suggestion (optional; plain words without)
 * then prunes to 90 rows and files one Brain event.
 *
 * Between recomputes, an open may "top up" the not-indexed card: inspect a few more new pages that
 * are still waiting, within the same budgets, at most every 10 minutes. A top-up that fails is
 * logged and nothing more: it neither shows the user an error nor holds back the next recompute.
 *
 * After a failed recompute, opens show the error with the previous cards for 10 minutes before
 * trying again — except the dashboard's own "Try again" (GET /api/insights?retry=1), which tries
 * at once.
 *
 * Server-only.
 */

import { recordInsights } from "@/lib/brain/activity";
import { withoutSpend } from "@/lib/ai/no-spend";
import { brainScopeOf } from "@/lib/brain/scope";
import { propertyDisplayName } from "@/lib/gsc/core";
import { getAccessToken, searchAnalytics, searchAnalyticsSeries } from "@/lib/gsc/google";
import { INSPECT_DAILY_LIMIT } from "@/lib/gsc/indexation";
import { ensureDataset, listProperties, syncProperty } from "@/lib/gsc/service";
import { getInspectQuotaUsed, readReport } from "@/lib/gsc/store";
import type { GscDataset } from "@/lib/gsc/types";
import {
  INSPECT_PER_DAY,
  MIN_NEW_IMPRESSIONS,
  TOP_ITEMS,
  addDays,
  shiftCounts,
  aggregate,
  aggregatePageRows,
  coverageOf,
  datasetThrough,
  expectedDataThrough,
  firstDayWithImpressions,
  isBaselineSource,
  pickMovers,
  pickNew,
  seenKeys,
  seenRowsFor,
  tallyToday,
  urlMatchKey,
  windowsEndingOn,
  ymd,
  type Agg,
  type InsightWindows,
  type Mover,
  type SeenRow,
} from "./compute";
import {
  buildCards,
  notIndexedCard,
  notIndexedCounts,
  quoteSafe,
  researchCard,
  CARD_ORDER,
  type CardInputs,
  type NotIndexedSummary,
} from "./cards";
import {
  hasSeen,
  notIndexedHistory,
  pruneInsights,
  pruneSeen,
  readLatestInsights,
  readSeen,
  refineFirstSeen,
  saveInsights,
  upsertSeen,
  type InsightsMeta,
  type InsightsNarrative,
  type StoredInsights,
} from "./db";
import { narrate, type LineAnchor } from "./narrate";
import { inspectStep, notIndexedPass } from "./notindexed";
import { fetchDailySeries, type DailySeries, type SeriesFetcher } from "./series";
import type { InsightKind, InsightsResponse, InsightsStage } from "./types";

/** After a failed recompute, opens show the error (with the previous cards) this long before trying again. */
const RETRY_AFTER_FAILURE_MS = 10 * 60_000;
/** A per-open inspection top-up runs at most this often per property. */
const TOP_UP_EVERY_MS = 10 * 60_000;
/**
 * A job that has not finished in this long is taken to have hung (a Google call that never
 * answered). A new open may start another; the old one, if it ever ends, only rewrites the row.
 */
const STUCK_AFTER_MS = 15 * 60_000;
/** Search Console keeps 16 months; first-seen rows older than that are dropped. */
const SEEN_KEEP_DAYS = 480;

type JobKind = "full" | "inspect";

interface InsightsJob {
  property: string;
  kind: JobKind;
  stage: InsightsStage;
  startedAt: number;
  done: Promise<void>;
}

/** How a property's last full recompute ended. Top-ups are not recorded here (see startJob). */
interface Outcome {
  at: number;
  ok: boolean;
  /** Plain words for the user. */
  message?: string;
}

interface EngineState {
  jobs: Map<string, InsightsJob>;
  last: Map<string, Outcome>;
  /** When each property's last top-up was claimed (claimTopUp), failed or not. */
  topUps: Map<string, number>;
}

/** On globalThis: Next can load this module more than once (dev reloads, separate route bundles). */
const g = globalThis as typeof globalThis & { __rnInsightsEngine?: EngineState };
const engine = (): EngineState => (g.__rnInsightsEngine ??= { jobs: new Map(), last: new Map(), topUps: new Map() });

function activeJob(property: string, now: number): InsightsJob | null {
  const job = engine().jobs.get(property);
  if (!job) return null;
  if (now - job.startedAt > STUCK_AFTER_MS) {
    engine().jobs.delete(property);
    return null;
  }
  return job;
}

/** Plain words for a failed recompute; Google's raw body never reaches the user. */
function failureMessage(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (message === "not_connected") return "Search Console is not connected.";
  if (/sufficient permission|does not have|\b403\b/i.test(message)) return "Search Console refused access to this property.";
  if (/\b429\b|quota|rate/i.test(message)) return "Search Console is limiting requests right now. The insights will refresh in a few minutes.";
  return "Search Console could not be reached. The insights will refresh in a few minutes.";
}

/**
 * Start a property's one job. Only a full recompute's outcome is kept: a top-up works on cards
 * that are already current, so its failure (a database hiccup reading the Indexation report, a
 * URL Inspection error) must not turn them into "Search Console could not be reached", and must
 * not start the cool-down that would hold back the next day's recompute.
 */
function startJob(property: string, kind: JobKind): InsightsJob {
  const job: InsightsJob = { property, kind, stage: kind === "full" ? "dataset" : "indexation", startedAt: Date.now(), done: Promise.resolve() };
  engine().jobs.set(property, job);
  if (kind === "inspect") engine().topUps.set(property, job.startedAt);
  // A recompute is a side effect of opening the dashboard, not something the user asked for:
  // nothing it starts may spend embeddings (lib/ai/no-spend) — the Brain keeps the insights it
  // records for keyword search. Its one AI call (narrate) is not covered by this
  // guard: RANKNEST_DASHBOARD_AI=off stops that one.
  job.done = withoutSpend(() => (kind === "full" ? runFull(job) : runTopUp(job)))
    .then(() => {
      if (kind === "full") engine().last.set(property, { at: Date.now(), ok: true });
    })
    .catch((err: unknown) => {
      console.error(`[insights] ${kind} recompute for ${property} failed:`, String((err as Error)?.message ?? err).slice(0, 300));
      if (kind === "full") engine().last.set(property, { at: Date.now(), ok: false, message: failureMessage(err) });
    })
    .finally(() => {
      if (engine().jobs.get(property) === job) engine().jobs.delete(property);
    });
  return job;
}

/**
 * Wait for a property's running recompute (tests, and a chat tool that can afford a few seconds).
 * Resolves at once when nothing runs; never rejects.
 */
export async function waitForInsights(property: string, timeoutMs = 60_000): Promise<void> {
  const job = engine().jobs.get(property);
  if (!job) return;
  await Promise.race([job.done.catch(() => undefined), new Promise((resolve) => setTimeout(resolve, timeoutMs).unref?.())]);
}

/** For tests: forget running jobs, failures and top-up times. */
export function resetInsightsEngine(): void {
  g.__rnInsightsEngine = { jobs: new Map(), last: new Map(), topUps: new Map() };
}

/* ───────────────────────────── the answer ───────────────────────────── */

function respond(property: string, row: StoredInsights | null, job: InsightsJob | null, last: Outcome | undefined): InsightsResponse {
  const base = {
    property,
    dataThrough: row?.dataThrough ?? null,
    computedAt: row?.computedAt ?? null,
    cards: row?.cards ?? [],
  };
  if (job) return { ...base, status: row && row.cards.length ? "stale" : "computing", stage: job.stage };
  if (row?.status === "demo") {
    return { ...base, cards: [], status: "demo", message: "This property shows demo data, so there are no insights for it." };
  }
  if (last && !last.ok && (!row || Date.parse(row.computedAt) <= last.at)) {
    return { ...base, status: "error", message: last.message ?? "The insights could not be refreshed." };
  }
  if (!row) return { ...base, status: "ready", message: "No insights yet. They are worked out when the dashboard opens." };
  // A row a recompute was still filling in when the app stopped: cards without their sparklines,
  // not-indexed check or AI lines. Stale, not ready — the next dashboard open recomputes it.
  if (row.status === "partial") {
    return { ...base, status: "stale", message: "These insights were cut off before they finished; they are worked out again when the dashboard opens." };
  }
  return { ...base, status: "ready" };
}

/**
 * Whether an open should top up the not-indexed card with a few more inspections — and if so,
 * the claim on it. The claim is taken before the one await in here, so opens arriving in the same
 * moment (React's double effect in development, two windows) see it and stay out: each would
 * otherwise start a job of its own and spend the same 10 inspections again.
 */
async function claimTopUp(row: StoredInsights, now: number): Promise<boolean> {
  const ni = row.narrative.meta.notIndexed;
  if (row.status !== "ready" || !ni || ni.source !== "sitemap" || ni.inspectable <= 0) return false;
  if (now - Date.parse(row.computedAt) < TOP_UP_EVERY_MS) return false;
  const lastTopUp = engine().topUps.get(row.property) ?? 0;
  if (now - lastTopUp < TOP_UP_EVERY_MS) return false;
  if (tallyToday(row.narrative.meta.inspect, ymd(now)) >= INSPECT_PER_DAY) return false;
  // Claimed even when the shared quota turns out to be spent: that answer holds for a while too.
  engine().topUps.set(row.property, now);
  try {
    return (await getInspectQuotaUsed(row.property)) < INSPECT_DAILY_LIMIT;
  } catch {
    return false;
  }
}

/**
 * Today's insight cards for a property, answered from storage, starting a background recompute
 * when Search Console has a newer day (unless `start` is false — a read that must not spend).
 *
 * `property` is a Search Console siteUrl. `scope` is the Brain the caller works in (a chat tool
 * passes ctx.scope): when given, a property outside that Brain is refused, so a tool can only
 * read the insights of the property its chat is about. `retry` is the user pressing "Try again"
 * on the error: it skips the cool-down a failure otherwise starts.
 */
export async function getInsights(
  property: string | null | undefined,
  scope?: string,
  opts: { start?: boolean; retry?: boolean } = {},
): Promise<InsightsResponse> {
  const empty = { property: property || null, dataThrough: null, computedAt: null, cards: [] };
  let listed: Awaited<ReturnType<typeof listProperties>>;
  try {
    listed = await listProperties();
  } catch {
    listed = { properties: [], connected: false };
  }
  if (!listed.connected) return { ...empty, status: "not_connected", message: "Connect Search Console to see insights." };
  if (!property) return { ...empty, status: "no_property", message: "Pick a property in the header to see its insights." };
  const prop = listed.properties.find((p) => p.siteUrl === property);
  if (!prop) return { ...empty, status: "no_property", message: "That property is not in the connected Search Console account." };
  if (scope !== undefined && brainScopeOf(prop.siteUrl) !== scope) {
    return { ...empty, status: "no_property", message: "That property is not the one this chat is about." };
  }
  if (prop.demo) return { ...empty, property: prop.siteUrl, status: "demo", message: "This property shows demo data." };

  const siteUrl = prop.siteUrl;
  const now = Date.now();
  const row = await readLatestInsights(siteUrl);
  let job = activeJob(siteUrl, now);
  const last = engine().last.get(siteUrl);

  if (opts.start !== false && !job) {
    const behind = !row || row.dataThrough < expectedDataThrough(now) || row.status === "partial";
    const cooling = !opts.retry && !!last && !last.ok && now - last.at < RETRY_AFTER_FAILURE_MS;
    if (behind && !cooling) job = startJob(siteUrl, "full");
    // Another open may have started a job while claimTopUp awaited: join it rather than add one.
    else if (!behind && row && (await claimTopUp(row, now))) job = activeJob(siteUrl, Date.now()) ?? startJob(siteUrl, "inspect");
  }
  return respond(siteUrl, row, job, engine().last.get(siteUrl));
}

/** What GET /api/insights/status answers while the dashboard polls: the same, never starting work. */
export function getInsightsStatus(property: string | null | undefined, scope?: string): Promise<InsightsResponse> {
  return getInsights(property, scope, { start: false });
}

/* ───────────────────────────── the recompute ───────────────────────────── */

/** Our own report summaries, offered to "research more" as extra data (never AI text). */
async function reportExtras(siteUrl: string): Promise<string[]> {
  const out: string[] = [];
  for (const type of ["strikers", "cannibalization"] as const) {
    try {
      const report = await readReport(siteUrl, type);
      if (report?.summary && !report.demo) out.push(`${type === "strikers" ? "Strikers report" : "Cannibalization report"}: ${quoteSafe(report.summary, 300)}`);
    } catch {
      // Context only.
    }
  }
  return out;
}

const featuredQueries = (declining: Mover[], increasing: Mover[], fresh: Agg[]): string[] => [
  ...declining.slice(0, TOP_ITEMS).map((m) => m.query),
  ...increasing.slice(0, TOP_ITEMS).map((m) => m.query),
  ...fresh.slice(0, TOP_ITEMS).map((a) => a.key),
];

/** Trusted first-seen dates for the featured new items (not a first pass's "on or before"). */
function shownFirstSeen(seen: Map<string, SeenRow>, items: Agg[], w: InsightWindows): Map<string, string> {
  const out = new Map<string, string>();
  for (const a of items.slice(0, TOP_ITEMS)) {
    const s = seen.get(a.key);
    if (s && !isBaselineSource(s.source) && s.firstSeen >= w.curStart) out.set(a.key, s.firstSeen);
  }
  return out;
}

async function runFull(job: InsightsJob): Promise<void> {
  const siteUrl = job.property;
  const now = Date.now();
  const listed = await listProperties();
  const crawlable = listed.properties.find((p) => p.siteUrl === siteUrl)?.crawlable ?? false;

  job.stage = "dataset";
  let stored = await ensureDataset(siteUrl);
  if (datasetThrough(stored.generatedAt) < expectedDataThrough(now)) stored = await syncProperty(siteUrl);
  const dataThrough = datasetThrough(stored.generatedAt);
  const previous = await readLatestInsights(siteUrl);
  const meta: InsightsMeta = { stage: "cards", inspect: previous?.narrative.meta.inspect, warnings: [] };
  const row: StoredInsights = {
    property: siteUrl,
    dataThrough,
    datasetRev: `${stored.rev}:${stored.generatedAt}`,
    computedAt: new Date().toISOString(),
    status: "partial",
    cards: [],
    narrative: { meta },
  };
  const save = async (status: StoredInsights["status"] = "partial") => {
    row.status = status;
    row.computedAt = new Date().toISOString();
    await saveInsights(row);
  };
  if (stored.demo) {
    meta.stage = "done";
    await save("demo");
    return;
  }

  // ── cards ──
  job.stage = "cards";
  const dataset: GscDataset = stored.dataset;
  const w = windowsEndingOn(dataThrough);
  const token = (await getAccessToken()) ?? "";
  const [curPages, prevPages] = await Promise.allSettled([
    searchAnalytics(token, siteUrl, { startDate: w.curStart, endDate: w.curEnd, dimensions: ["page"] }),
    searchAnalytics(token, siteUrl, { startDate: w.prevStart, endDate: w.prevEnd, dimensions: ["page"] }),
  ]);
  const pageCalls = curPages.status === "fulfilled" && prevPages.status === "fulfilled";
  const curPageAgg = pageCalls ? aggregatePageRows(curPages.value) : aggregate(dataset.current, "page");
  const prevPageAgg = pageCalls ? aggregatePageRows(prevPages.value) : aggregate(dataset.previous, "page");
  const prevPageCoverage = pageCalls ? coverageOf(prevPages.value) : coverageOf(dataset.previous);
  if (!pageCalls) meta.warnings?.push("New pages were worked out from keyword rows only: the page totals call failed.");

  const { declining, increasing } = pickMovers(dataset.current, dataset.previous);
  const curQ = aggregate(dataset.current, "query");
  const prevQ = aggregate(dataset.previous, "query");

  // First-seen history: read what we knew before this pass (to drop keys that are back rather
  // than new), then record this pass.
  const lastThrough = previous ? (previous.dataThrough < dataThrough ? previous.dataThrough : addDays(dataThrough, -1)) : null;
  const queryBaseline = !(await hasSeen(siteUrl, "query"));
  const pageBaseline = !(await hasSeen(siteUrl, "page"));
  const absent = (cur: Map<string, Agg>, prev: Map<string, Agg>) =>
    [...cur.values()].filter((a) => !prev.has(a.key) && a.impressions >= MIN_NEW_IMPRESSIONS).map((a) => a.key);
  const seenQBefore = queryBaseline ? new Map<string, SeenRow>() : await readSeen(siteUrl, "query", absent(curQ, prevQ));
  const seenPBefore = pageBaseline ? new Map<string, SeenRow>() : await readSeen(siteUrl, "page", absent(curPageAgg, prevPageAgg));
  const before = (seen: Map<string, SeenRow>) => (key: string) => {
    const s = seen.get(key);
    return !!s && s.firstSeen < w.prevStart;
  };
  const newKeywords = pickNew(curQ, prevQ, coverageOf(dataset.previous), { seenBefore: before(seenQBefore) });
  const newPages = pickNew(curPageAgg, prevPageAgg, prevPageCoverage, { seenBefore: before(seenPBefore) });
  // Queries: only the ones with a few impressions somewhere (seenKeys); pages are few, all kept.
  const recordQ = seenKeys(curQ, prevQ);
  await upsertSeen(siteUrl, "query", seenRowsFor(recordQ.cur, recordQ.prev, w, { baseline: queryBaseline, lastThrough }));
  await upsertSeen(siteUrl, "page", seenRowsFor(curPageAgg.keys(), prevPageAgg.keys(), w, { baseline: pageBaseline, lastThrough }));
  const firstSeen = {
    query: shownFirstSeen(await readSeen(siteUrl, "query", newKeywords.items.slice(0, TOP_ITEMS).map((a) => a.key)), newKeywords.items, w),
    page: shownFirstSeen(await readSeen(siteUrl, "page", newPages.items.slice(0, TOP_ITEMS).map((a) => a.key)), newPages.items, w),
  };

  const extraData = await reportExtras(siteUrl);
  // Until this pass reaches the indexation stage, keep showing the last pass's not-indexed card —
  // if it reads as one: a malformed stored card must not fail every recompute after it.
  const last = previous?.narrative.meta.notIndexed;
  const carried = last && Array.isArray(last.entries) ? last : null;
  const history = (await notIndexedHistory(siteUrl)).filter((h) => h.day < dataThrough).map((h) => h.count);
  const inputs: CardInputs = {
    siteUrl,
    dataThrough,
    windows: w,
    declining,
    increasing,
    newKeywords: newKeywords.items,
    newPages: newPages.items,
    firstSeen,
    notIndexed:
      crawlable && carried
        ? { source: carried.source, universe: carried.universe, entries: carried.entries, counts: carried.counts, partial: carried.partial }
        : null,
    notIndexedHistory: history,
    extraData,
  };
  const rebuild = () => {
    const built = buildCards(inputs);
    row.cards = built.cards;
    meta.dataLines = built.dataLines;
    meta.extraData = extraData;
    return built;
  };
  meta.notIndexed = crawlable ? (carried ?? null) : null;
  rebuild();
  meta.stage = "series";
  await save();

  // ── sparklines ──
  job.stage = "series";
  try {
    const fetcher: SeriesFetcher = (req) => searchAnalyticsSeries(token, siteUrl, req);
    const window = { startDate: w.prevStart, endDate: w.curEnd };
    const queries = featuredQueries(declining, increasing, newKeywords.items);
    const pages = newPages.items.slice(0, TOP_ITEMS).map((a) => a.key);
    const empty = { series: new Map<string, DailySeries>(), calls: 0, fallbackTerms: 0, failed: [] as string[] };
    const [qs, ps] = await Promise.all([
      queries.length ? fetchDailySeries(fetcher, "query", queries, window) : empty,
      pages.length ? fetchDailySeries(fetcher, "page", pages, window) : empty,
    ]);
    if (qs.failed.length || ps.failed.length) meta.warnings?.push(`No sparkline for ${qs.failed.length + ps.failed.length} item(s).`);
    inputs.series = { query: qs.series, page: ps.series };
    // The series knows the exact first day with impressions: better than any pass-level date.
    for (const [dim, items, map] of [
      ["query", newKeywords.items, firstSeen.query],
      ["page", newPages.items, firstSeen.page],
    ] as const) {
      const exact = new Map<string, string>();
      for (const a of items.slice(0, TOP_ITEMS)) {
        const s = (dim === "query" ? qs : ps).series.get(a.key);
        const day = s ? firstDayWithImpressions(s.impressions, w.prevStart) : null;
        if (day && day >= w.curStart) {
          map.set(a.key, day);
          exact.set(a.key, day);
        }
      }
      await refineFirstSeen(siteUrl, dim, exact);
    }
  } catch (err) {
    meta.warnings?.push(`Sparklines were skipped (${failureMessage(err)})`);
  }
  rebuild();
  meta.stage = crawlable ? "indexation" : "narration";
  await save();

  // ── new pages not indexed ──
  if (crawlable) {
    job.stage = "indexation";
    try {
      const impressionsByKey = new Map<string, number>();
      for (const [url, a] of curPageAgg) impressionsByKey.set(urlMatchKey(url), (impressionsByKey.get(urlMatchKey(url)) ?? 0) + a.impressions);
      const pass = await notIndexedPass({ siteUrl, token, impressionsByKey, tally: meta.inspect, now });
      if (pass) {
        const summary: NotIndexedSummary = { source: pass.source, universe: pass.universe, entries: pass.entries, counts: pass.counts, partial: pass.partial };
        const counts = notIndexedCounts(summary);
        meta.notIndexed = {
          source: pass.source,
          universe: pass.universe,
          confirmed: counts.confirmed,
          pending: counts.pending,
          inspectable: pass.inspectableLeft,
          entries: pass.entries,
          counts: pass.counts,
          partial: pass.partial,
          at: new Date().toISOString(),
        };
        meta.inspect = pass.tally;
        meta.warnings?.push(...pass.warnings);
        inputs.notIndexed = summary;
        inputs.notIndexedHistory = [...history, counts.confirmed];
      } else {
        meta.notIndexed = null;
        inputs.notIndexed = null;
      }
    } catch (err) {
      meta.warnings?.push(`New pages could not be checked (${String((err as Error)?.message ?? err).slice(0, 100)}).`);
    }
    rebuild();
    meta.stage = "narration";
    await save();
  }

  // ── the AI's lines ──
  job.stage = "narration";
  const plain = rebuild();
  // Each AI line has to repeat its card's own change, in order (narrate's checkLine) — all but the
  // "sitemaps read in part" notice, which has no count to repeat.
  const anchors: Partial<Record<InsightKind, LineAnchor>> = {};
  for (const c of plain.cards) {
    if (c.kind === "research" || !c.change || (c.change.from === null && c.change.to === 0)) continue;
    anchors[c.kind] = { from: c.change.from, to: c.change.to };
  }
  const narration = await narrate(propertyDisplayName(siteUrl), dataThrough, plain.dataLines, { extra: extraData, anchors });
  if (narration.note) console.error(`[insights] ${siteUrl}: ${narration.note}`);
  inputs.lines = narration.lines;
  inputs.research = narration.research;
  rebuild();
  row.narrative = { lines: narration.lines, research: narration.research, model: narration.model, meta: { ...meta, stage: "done" } };
  await save("ready");

  await pruneInsights(siteUrl);
  await pruneSeen(siteUrl, addDays(dataThrough, -SEEN_KEEP_DAYS));
  recordInsights({ siteUrl, dataThrough, computedAt: row.computedAt, cards: row.cards });
}

/** A per-open top-up: inspect a few more waiting pages and redraw the not-indexed card in place. */
async function runTopUp(job: InsightsJob): Promise<void> {
  const siteUrl = job.property;
  job.stage = "indexation";
  const row = await readLatestInsights(siteUrl);
  const ni = row?.narrative.meta.notIndexed;
  if (!row || !ni) return;
  const now = Date.now();
  const warnings: string[] = [];
  const step = await inspectStep({ siteUrl, entries: ni.entries, tally: row.narrative.meta.inspect, now, warnings });
  // The row keeps part of the list; its counts cover all of it, so they move by what changed in
  // the kept part (a row from before the counts were kept counts its entries, as it always did).
  const totals = ni.counts ? shiftCounts(ni.counts, ni.entries, step.entries) : undefined;
  const summary: NotIndexedSummary = { source: ni.source, universe: ni.universe, entries: step.entries, counts: totals, partial: ni.partial };
  const counts = notIndexedCounts(summary);
  const narrative: InsightsNarrative = row.narrative;
  const meta = narrative.meta;
  const changed = counts.confirmed !== ni.confirmed || counts.pending !== ni.pending;
  meta.notIndexed = {
    ...ni,
    confirmed: counts.confirmed,
    pending: counts.pending,
    inspectable: step.inspectableLeft,
    entries: step.entries,
    ...(totals ? { counts: totals } : {}),
  };
  meta.inspect = step.tally;
  if (!changed && step.inspected === 0) {
    await saveInsights(row);
    return;
  }
  // The AI wrote its line for the old counts; the plain line is right for the new ones.
  if (changed && narrative.lines?.not_indexed) delete narrative.lines.not_indexed;
  const ctx = { siteUrl, dataThrough: row.dataThrough, windows: windowsEndingOn(row.dataThrough) };
  const history = (await notIndexedHistory(siteUrl)).filter((h) => h.day < row.dataThrough).map((h) => h.count);
  const built = notIndexedCard(summary, ctx, [...history, counts.confirmed], narrative.lines?.not_indexed);
  const others = row.cards.filter((c) => c.kind !== "not_indexed" && c.kind !== "research");
  const research = row.cards.find((c) => c.kind === "research");
  const dataLines: Partial<Record<InsightKind, string>> = { ...(meta.dataLines ?? {}) };
  if (built) dataLines.not_indexed = built.data;
  else delete dataLines.not_indexed;
  meta.dataLines = dataLines;
  const cards = [...others, ...(built ? [built.card] : [])];
  if (research) {
    const lines = CARD_ORDER.map((k) => dataLines[k] ?? "").filter(Boolean);
    cards.push(researchCard(research.subject, lines, ctx, meta.extraData ?? [], !!narrative.research));
  }
  row.cards = cards.sort((a, b) => CARD_ORDER.indexOf(a.kind) - CARD_ORDER.indexOf(b.kind));
  row.computedAt = new Date().toISOString();
  if (warnings.length) meta.warnings = [...(meta.warnings ?? []), ...warnings].slice(-10);
  await saveInsights(row);
}
