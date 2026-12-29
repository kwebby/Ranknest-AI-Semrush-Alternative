/**
 * The Search Console service layer: everything the API routes actually call.
 *
 * It owns the caching contract. A property's 28-day dataset is fetched once, stored,
 * and all five reports are derived from that same snapshot so they can never disagree
 * with each other. Anything older than 24h (`isStale`) is rebuilt on next access;
 * `force` bypasses the cache.
 *
 * Failure convention: when Google isn't connected these throw `new Error("not_connected")`
 * and the routes turn that exact string into a 409. Every other failure keeps Google's
 * own message so a 403 can be recognised as a permissions problem.
 *
 * Server-only.
 */

import { REPORT_TYPES, isCrawlable, propertyBaseUrl, propertyDisplayName, propertyShape } from "@/lib/gsc/core";
import { rangeWindows } from "@/lib/gsc/ranges";
import { normalizeDaily, normalizeQueryPage } from "@/lib/gsc/normalize";
import { buildAnalytics } from "@/lib/gsc/analytics";
import { buildMetrics, buildReport, summarizeReport } from "@/lib/gsc/reports";
import { createSheet, getAccessToken, listSites, renewalFailure, searchAnalytics } from "@/lib/gsc/google";
import {
  PROPERTY_LIST_CACHE_KEY,
  inSignInTurn,
  isStale,
  liveConfigured,
  readAnalytics,
  readDataset,
  readReport,
  readSignInSites,
  readTokens,
  saveAnalytics,
  saveDataset,
  saveReport,
  saveSites,
  signInCount,
  signInId,
} from "@/lib/gsc/store";
import type {
  AnalyticsReport,
  GscDataset,
  GscProperty,
  MetricTotals,
  MetricsResponse,
  RangeKey,
  ReportType,
  ReportsOverview,
  SearchAnalyticsRow,
  SiteEntry,
  StoredDataset,
  StoredReport,
} from "@/lib/gsc/types";

/** Connected = credentials configured AND a token we can actually use right now. */
export async function isConnected(): Promise<boolean> {
  return !!(await liveConfigured()) && !!(await getAccessToken());
}

const SHAPE_LABEL = {
  domain: "Domain",
  "url-prefix": "URL prefix",
  "android-app": "App",
  other: "Other",
} as const;

function toProperty(entry: SiteEntry): GscProperty {
  const shape = propertyShape(entry.siteUrl);
  const host = propertyDisplayName(entry.siteUrl);
  let displayName = host;
  if (shape === "url-prefix" && entry.siteUrl.startsWith("http://")) {
    // an http:// prefix property is a different property from its https:// twin
    displayName = `${host} (http)`;
  } else if (shape === "android-app" || shape === "other") {
    // propertyDisplayName leans on new URL(), which yields nothing useful for these —
    // show the raw siteUrl so the picker never renders a blank row.
    displayName = entry.siteUrl;
  }
  return {
    siteUrl: entry.siteUrl,
    displayName,
    type: SHAPE_LABEL[shape],
    crawlable: isCrawlable(entry.siteUrl),
    permissionLevel: entry.permissionLevel,
    demo: false,
  };
}

/** Unverified sites can't be queried, so they never reach the picker. */
function verifiedOnly(entries: SiteEntry[]): SiteEntry[] {
  return entries.filter((e) => e.permissionLevel !== "siteUnverifiedUser");
}

/**
 * The property list is hit on nearly every page render — memoise it for a minute. It lives on
 * globalThis (PROPERTY_LIST_CACHE_KEY) so lib/gsc/store.ts can drop it the
 * moment the sign-in changes, whichever route module did the writing.
 */
type PropertyListCache = { at: number; result: PropertyList } | null;

export interface PropertyList {
  properties: GscProperty[];
  connected: boolean;
  /**
   * Google couldn't be asked and there's no saved list, so this empty one says nothing about which
   * sites the account has. Never call a site unknown because of it (lib/gsc/resolve accountSites).
   */
  unchecked?: true;
}
const cacheHolder = globalThis as unknown as Record<string, PropertyListCache | undefined>;

/**
 * The user's properties. Falls back to the last-saved list when sites.list fails (offline, transient
 * 5xx), or when the sign-in needs renewing and Google can't be reached, so the picker doesn't empty
 * itself mid-session and work that checks a site carries on. The saved list is always the current
 * sign-in's (lib/gsc/store). With none, sites.list's failure answers an empty list that's `unchecked`.
 * A renewal's throws, as does a sign-in that Google says has ended.
 *
 * If the user disconnects or signs in again while this runs, what it found belongs to the last
 * sign-in: it's never saved, remembered or returned. It starts again once. If the sign-in changes
 * during that too, the answer is no sites, which isn't remembered.
 */
export async function listProperties(force = false): Promise<PropertyList> {
  const cached = cacheHolder[PROPERTY_LIST_CACHE_KEY];
  if (!force && cached && Date.now() - cached.at < 60_000) return cached.result;
  return (await listForSignIn()) ?? (await listForSignIn()) ?? { properties: [], connected: false, unchecked: true };
}

/** One try for the current sign-in. null when the sign-in changed before its answer could be kept. */
async function listForSignIn(): Promise<PropertyList | null> {
  // First, before isConnected() reads the sign-in.
  const signIn = signInCount();
  /** Gets an answer and remembers it, only while that's still the sign-in (which can't change until it's done). */
  const keep = (answer: () => Promise<PropertyList>, remember = true) =>
    inSignInTurn(async () => {
      if (signInCount() !== signIn) return null;
      const result = await answer();
      // Again: a sign-in written straight to the store (writeTokens) doesn't wait for this turn.
      if (signInCount() !== signIn) return null;
      if (remember) cacheHolder[PROPERTY_LIST_CACHE_KEY] = { at: Date.now(), result };
      return result;
    });
  /** The saved list, only if it's this sign-in's (lib/gsc/store readSignInSites). */
  const lastSaved = async (): Promise<PropertyList> => {
    const now = await readTokens();
    const properties = now ? verifiedOnly(await readSignInSites(signInId(now))).map(toProperty) : [];
    return { properties, connected: true, ...(properties.length ? {} : { unchecked: true }) };
  };

  let token: string | null;
  try {
    if (!(await isConnected())) return await keep(async () => ({ properties: [], connected: false }));
    token = await getAccessToken();
  } catch (err) {
    // Renewing the last sign-in can fail because it has just been replaced.
    if (signInCount() !== signIn) return null;
    if (renewalFailure(err) !== "unreachable") throw err;
    console.error("[gsc] the sign-in couldn't be renewed, using the saved property list:", String((err as Error)?.message ?? err).slice(0, 200));
    // Not remembered: a failed renewal never was, so the next request tries Google again.
    const result = await keep(lastSaved, false);
    if (result?.unchecked) throw err;
    return result;
  }
  try {
    const sites = await listSites(token ?? "");
    return await keep(async () => {
      // Kept with the sign-in it's for. The count above says it's still the one that listed them.
      const now = await readTokens();
      if (now) await saveSites(sites, signInId(now));
      return { properties: verifiedOnly(sites).map(toProperty), connected: true };
    });
  } catch (err) {
    // Say why in the debug log; the picker still falls back to the last-saved list.
    console.error("[gsc] sites.list failed, using the saved property list:", String((err as Error)?.message ?? err).slice(0, 200));
    return keep(lastSaved);
  }
}

function ymd(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * The 28-day snapshot every report is derived from: the current window plus the
 * matching previous window (for deltas) plus a daily series. Ends 3 days back
 * because Search Console data for the last couple of days is still settling.
 */
async function buildDataset(siteUrl: string, at: Date): Promise<GscDataset> {
  const token = await getAccessToken();
  const windows = datasetWindows(at);

  const [current, previous, daily, totals] = await Promise.all([
    searchAnalytics(token ?? "", siteUrl, { ...windows.cur, dimensions: ["query", "page"] }),
    searchAnalytics(token ?? "", siteUrl, { ...windows.prev, dimensions: ["query", "page"] }),
    searchAnalytics(token ?? "", siteUrl, { ...windows.cur, dimensions: ["date"] }),
    propertyTotals(token ?? "", siteUrl, windows),
  ]);

  return {
    current: normalizeQueryPage(current),
    previous: normalizeQueryPage(previous),
    daily: normalizeDaily(daily),
    windowDays: 28,
    ...(totals ? { totals } : {}),
  };
}

/** The dataset's two 28-day windows as of `at`: the current one ends 3 days back (data still settling). */
function datasetWindows(at: Date) {
  const curEnd = new Date(at);
  curEnd.setUTCDate(curEnd.getUTCDate() - 3);
  const curStart = new Date(curEnd);
  curStart.setUTCDate(curEnd.getUTCDate() - 27);
  const prevEnd = new Date(curStart);
  prevEnd.setUTCDate(curStart.getUTCDate() - 1);
  const prevStart = new Date(prevEnd);
  prevStart.setUTCDate(prevEnd.getUTCDate() - 27);
  return {
    cur: { startDate: ymd(curStart), endDate: ymd(curEnd) },
    prev: { startDate: ymd(prevStart), endDate: ymd(prevEnd) },
  };
}

/**
 * Both windows' totals as Search Console reports them for the property (no dimensions, one row
 * each) — the same basis as the Performance report and /reports. Both or neither: a property total
 * against a query×page total would skew every delta. A refusal is logged and the headline falls back
 * to the query×page rows.
 */
async function propertyTotals(
  token: string,
  siteUrl: string,
  windows: ReturnType<typeof datasetWindows>,
): Promise<{ current: MetricTotals; previous: MetricTotals } | null> {
  try {
    const [cur, prev] = await Promise.all([
      searchAnalytics(token, siteUrl, { ...windows.cur }),
      searchAnalytics(token, siteUrl, { ...windows.prev }),
    ]);
    return { current: rowTotals(cur[0]), previous: rowTotals(prev[0]) };
  } catch (err) {
    console.error("[gsc] property totals failed, the headline uses the query×page rows:", String((err as Error)?.message ?? err).slice(0, 200));
    return null;
  }
}

/** Properties whose totals top-up was already tried in this process (one try each). */
const totalsTried = new Set<string>();
/** The top-up still running for a property, so a second reader waits on it instead of the stale headline. */
const totalsInFlight = new Map<string, Promise<StoredDataset>>();

/** How long a page waits for the totals top-up before it is served the stored dataset as it is. */
const TOTALS_TOPUP_WAIT_MS = 4000;

/**
 * An older dataset (or one whose totals call was refused) has no property totals, so its
 * headline undercounts until the next daily sync. Fetch just the two totals for the windows that
 * dataset covers — once per property per run of the app — instead of waiting for it. A slow network
 * never holds the page up: after TOTALS_TOPUP_WAIT_MS it gets the stored dataset, and the top-up
 * still saves when it lands, for the next read. Only the headline (getMetrics) asks for this.
 */
async function withTotals(stored: StoredDataset): Promise<StoredDataset> {
  if (stored.demo || stored.dataset.totals) return stored;
  let topUp = totalsInFlight.get(stored.siteUrl);
  if (!topUp) {
    if (totalsTried.has(stored.siteUrl)) return stored;
    totalsTried.add(stored.siteUrl);
    topUp = topUpTotals(stored).finally(() => totalsInFlight.delete(stored.siteUrl));
    totalsInFlight.set(stored.siteUrl, topUp);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waited = new Promise<StoredDataset>((resolve) => {
    timer = setTimeout(() => resolve(stored), TOTALS_TOPUP_WAIT_MS);
  });
  try {
    return await Promise.race([topUp, waited]);
  } finally {
    clearTimeout(timer);
  }
}

function rowTotals(row: SearchAnalyticsRow | undefined): MetricTotals {
  const clicks = row?.clicks ?? 0;
  const impressions = row?.impressions ?? 0;
  return { clicks, impressions, ctr: impressions ? clicks / impressions : 0, position: row?.position ?? 0 };
}

async function topUpTotals(stored: StoredDataset): Promise<StoredDataset> {
  try {
    if (!(await isConnected())) return stored;
    const totals = await propertyTotals(
      (await getAccessToken()) ?? "",
      stored.siteUrl,
      datasetWindows(new Date(stored.generatedAt)),
    );
    if (!totals) return stored;
    // A sync that landed meanwhile wins: only patch the dataset this top-up was for.
    const latest = await readDataset(stored.siteUrl);
    if (latest && latest.rev !== stored.rev) return latest;
    const next: StoredDataset = { ...stored, dataset: { ...stored.dataset, totals } };
    await saveDataset(next);
    return next;
  } catch (err) {
    console.error("[gsc] totals top-up failed:", String((err as Error)?.message ?? err).slice(0, 200));
    return stored;
  }
}

/**
 * Refetch a property from Google and regenerate every report from the new dataset.
 * `rev` increments so the UI can tell a rebuild apart from a cache hit.
 */
export async function syncProperty(siteUrl: string): Promise<StoredDataset> {
  if (!(await isConnected())) throw new Error("not_connected");

  const existing = await readDataset(siteUrl);
  const rev = (existing?.rev ?? 0) + 1;
  // One clock for the rows and the stamp, so datasetWindows(generatedAt) is exactly what was fetched.
  const startedAt = new Date();
  const dataset = await buildDataset(siteUrl, startedAt);
  const generatedAt = startedAt.toISOString();
  const stored: StoredDataset = { siteUrl, rev, generatedAt, demo: false, dataset };

  await saveDataset(stored);
  await Promise.all(
    REPORT_TYPES.map((type) => {
      const data = buildReport(type, dataset);
      const report: StoredReport = {
        siteUrl,
        type,
        rev,
        generatedAt,
        demo: false,
        data,
        summary: summarizeReport(data),
      };
      return saveReport(report);
    }),
  );
  return stored;
}

/** Cached dataset, rebuilt when missing or older than 24h. */
export async function ensureDataset(siteUrl: string): Promise<StoredDataset> {
  const stored = await readDataset(siteUrl);
  return !stored || isStale(stored) ? syncProperty(siteUrl) : stored;
}

export async function getMetrics(siteUrl: string): Promise<MetricsResponse> {
  const stored = await withTotals(await ensureDataset(siteUrl));
  return {
    metrics: buildMetrics(stored.dataset),
    generatedAt: stored.generatedAt,
    demo: stored.demo,
    property: {
      siteUrl,
      displayName: propertyDisplayName(siteUrl),
      baseUrl: propertyBaseUrl(siteUrl),
    },
  };
}

/**
 * One report. `force` re-syncs the underlying dataset first; otherwise a saved
 * report is served as-is and only rebuilt when it isn't there (e.g. a report type
 * added after the last sync).
 */
export async function getReport(
  siteUrl: string,
  type: ReportType,
  opts: { force?: boolean } = {},
): Promise<StoredReport> {
  if (opts.force) await syncProperty(siteUrl);
  else await ensureDataset(siteUrl);

  const saved = await readReport(siteUrl, type);
  if (saved) return saved;

  const stored = await ensureDataset(siteUrl);
  const data = buildReport(type, stored.dataset);
  const report: StoredReport = {
    siteUrl,
    type,
    rev: stored.rev,
    generatedAt: stored.generatedAt,
    demo: stored.demo,
    data,
    summary: summarizeReport(data),
  };
  await saveReport(report);
  return report;
}

/**
 * The Search Analytics explorer for an arbitrary range. Cached per (property, range);
 * `searchAppearance` is best-effort because it 400s on properties that have none.
 */
export async function getAnalytics(
  siteUrl: string,
  range: RangeKey,
  opts: { force?: boolean } = {},
): Promise<AnalyticsReport> {
  if (!opts.force) {
    const cached = await readAnalytics(siteUrl, range);
    if (cached && !isStale(cached)) return cached;
  }
  if (!(await isConnected())) throw new Error("not_connected");

  const token = await getAccessToken();
  const windows = rangeWindows(range);
  const [queryPage, countries, devices, appearance, daily, previousTotals, previousDaily] = await Promise.all([
    searchAnalytics(token ?? "", siteUrl, { ...windows.cur, dimensions: ["query", "page"] }),
    searchAnalytics(token ?? "", siteUrl, { ...windows.cur, dimensions: ["country"] }),
    searchAnalytics(token ?? "", siteUrl, { ...windows.cur, dimensions: ["device"] }),
    searchAnalytics(token ?? "", siteUrl, { ...windows.cur, dimensions: ["searchAppearance"] }).catch(() => []),
    searchAnalytics(token ?? "", siteUrl, { ...windows.cur, dimensions: ["date"] }),
    searchAnalytics(token ?? "", siteUrl, { ...windows.prev }),
    searchAnalytics(token ?? "", siteUrl, { ...windows.prev, dimensions: ["date"] }),
  ]);

  const report = buildAnalytics({
    siteUrl,
    displayName: propertyDisplayName(siteUrl),
    range,
    window: windows.cur,
    generatedAt: new Date().toISOString(),
    queryPage,
    countries,
    devices,
    appearance,
    daily,
    previousTotals,
    previousDaily,
  });
  await saveAnalytics(report);
  return report;
}

/** Which slice of a property the filtered explorer reads: pages or queries containing a text. */
export interface AnalyticsFilter {
  pageContains?: string;
  queryContains?: string;
}

/**
 * The explorer's own seven Search Analytics requests for one slice of the property (AI chat's
 * "how is /blog/x doing", "everything about pricing"): each request carries a "contains" filter on
 * page and/or query, and buildAnalytics turns the answers into the same report, so totals, deltas,
 * daily series, countries, devices and keyword views all describe that slice. Not cached: a slice
 * is a one-off question, and it uses only the property's Search Console API quota.
 */
export async function getAnalyticsFiltered(
  siteUrl: string,
  range: RangeKey,
  filter: AnalyticsFilter,
): Promise<AnalyticsReport> {
  if (!(await isConnected())) throw new Error("not_connected");
  const filters = [
    ...(filter.pageContains ? [{ dimension: "page", operator: "contains", expression: filter.pageContains }] : []),
    ...(filter.queryContains ? [{ dimension: "query", operator: "contains", expression: filter.queryContains }] : []),
  ];
  const groups = filters.length ? { dimensionFilterGroups: [{ groupType: "and", filters }] } : {};

  const token = await getAccessToken();
  const windows = rangeWindows(range);
  const [queryPage, countries, devices, appearance, daily, previousTotals, previousDaily] = await Promise.all([
    searchAnalytics(token ?? "", siteUrl, { ...windows.cur, dimensions: ["query", "page"], ...groups }),
    searchAnalytics(token ?? "", siteUrl, { ...windows.cur, dimensions: ["country"], ...groups }),
    searchAnalytics(token ?? "", siteUrl, { ...windows.cur, dimensions: ["device"], ...groups }),
    searchAnalytics(token ?? "", siteUrl, { ...windows.cur, dimensions: ["searchAppearance"], ...groups }).catch(() => []),
    searchAnalytics(token ?? "", siteUrl, { ...windows.cur, dimensions: ["date"], ...groups }),
    searchAnalytics(token ?? "", siteUrl, { ...windows.prev, ...groups }),
    searchAnalytics(token ?? "", siteUrl, { ...windows.prev, dimensions: ["date"], ...groups }),
  ]);

  return buildAnalytics({
    siteUrl,
    displayName: propertyDisplayName(siteUrl),
    range,
    window: windows.cur,
    generatedAt: new Date().toISOString(),
    queryPage,
    countries,
    devices,
    appearance,
    daily,
    previousTotals,
    previousDaily,
  });
}

/** Export an arbitrary table to a new Google Sheet on the connected account. */
export async function exportToSheet(
  title: string,
  headers: string[],
  rows: (string | number)[][],
): Promise<string> {
  if (!(await isConnected())) throw new Error("not_connected");
  const token = await getAccessToken();
  return createSheet(token ?? "", title, headers, rows);
}

/**
 * The reports index: just the stored summaries, no rebuilding. Missing reports are
 * simply omitted, so this stays fast and never triggers a Google call.
 */
export async function getReportsOverview(siteUrl: string): Promise<ReportsOverview> {
  const reports = (await Promise.all(REPORT_TYPES.map((type) => readReport(siteUrl, type)))).filter(
    (r): r is StoredReport => !!r,
  );
  return {
    generatedAt: reports[0]?.generatedAt ?? null,
    demo: reports[0]?.demo ?? !(await isConnected()),
    reports: reports.map((r) => ({ type: r.type, summary: r.summary, generatedAt: r.generatedAt })),
  };
}

/**
 * The dataset's two 28-day windows as of `at`, for comparing with lib/bing/core searchWindows (a test
 * keeps the two equal, so Bing is always cut to the same days as Search Console).
 */
export function datasetWindowsAt(at: Date): { cur: { startDate: string; endDate: string }; prev: { startDate: string; endDate: string } } {
  return datasetWindows(at);
}
