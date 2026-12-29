/**
 * "New page not indexed" for the dashboard insights: which pages are new on the site, which of
 * them Google shows no impressions for, and what URL Inspection says about them — spending at
 * most 10 inspections per dashboard open and 50 a day, out of the 2,000/day the property shares
 * with the Indexation page.
 *
 * The page list is the property's sitemaps (the same roots the Indexation report reads, with each
 * URL's <lastmod> kept, the newest child sitemaps first when an index is past the caps), or — when
 * a site has no readable sitemap — the latest saved audit's indexable pages. Only crawlable
 * properties get here (never App/Other properties: nothing may fetch those). A list read in part
 * (the 50-file and 5,000-URL caps) says so, on the card and in the row's warnings: for a feature
 * whose job is to find new pages, a silent partial read is a silent false negative.
 *
 * Inspections go through inspectUrls, so they land in the Indexation report, count against the
 * shared counter, and are never re-spent within a week. inspectUrls only inspects URLs the
 * Indexation report knows; a brand-new sitemap URL is brought in by rebuilding that report once.
 * Pages known only from an audit are outside that report and stay "not checked yet".
 *
 * Server-only.
 */

import { brainScopeOf } from "@/lib/brain/scope";
import { normalizeDomain } from "@/lib/audit/domain";
import { auditScopesFor, getAuditRun, listAuditRuns } from "@/lib/audit/runs";
import { propertyBaseUrl } from "@/lib/gsc/core";
import { listSitemaps, readSitemapEntries } from "@/lib/gsc/google";
import { INSPECT_DAILY_LIMIT } from "@/lib/gsc/indexation";
import { getIndexation, inspectUrls } from "@/lib/gsc/indexation-service";
import { getInspectQuotaUsed, readIndexation } from "@/lib/gsc/store";
import type { IndexationPage, IndexationReport } from "@/lib/gsc/types";
import {
  addToTally,
  classifyNew,
  countEntries,
  inspectCandidates,
  inspectionBudget,
  isBaselineSource,
  isSightingBurst,
  keepForTopUp,
  lastmodTrust,
  newZeroImpressionUrls,
  sitemapHostAllowed,
  tallyToday,
  urlMatchKey,
  ymd,
  type EntryCounts,
  type InspectTally,
  type NotIndexedEntry,
  type PartialRead,
  type UniverseUrl,
} from "./compute";
import { readSeen, upsertSeen, hasSeen } from "./db";

/** The same ceiling the Indexation report puts on sitemap URLs. */
const MAX_SITEMAP_URLS = 5000;
/** Entries kept with a row for the per-open top-up (keepForTopUp); the counts cover them all. */
export const MAX_KEPT_ENTRIES = 200;
/** A report older than this is rebuilt (once) to bring in brand-new sitemap URLs before inspecting. */
const REPORT_FRESH_MS = 60 * 60_000;

export interface UniverseRead {
  urls: { url: string; lastmod: number | null }[];
  /** Sitemap files behind the list, and how many were read, failed, or were skipped on another host. */
  files: number;
  read: number;
  failed: number;
  offHost: number;
  /** The caps left URLs out (files past 50, URLs past 5,000, a body past its ceiling). */
  capped: boolean;
}

/**
 * Sitemap URLs with <lastmod>: the property's registered sitemaps, or /sitemap.xml when it has
 * none. A child sitemap is fetched only on the property's own host or a subdomain of it.
 */
export async function sitemapUniverse(token: string, siteUrl: string): Promise<UniverseRead> {
  let roots: string[] = [];
  try {
    roots = (await listSitemaps(token, siteUrl)).map((e) => e.path);
  } catch {
    roots = [];
  }
  if (!roots.length) roots = [`${propertyBaseUrl(siteUrl)}sitemap.xml`];
  const allowChild = sitemapHostAllowed(siteUrl);
  const byUrl = new Map<string, number | null>();
  const out: UniverseRead = { urls: [], files: 0, read: 0, failed: 0, offHost: 0, capped: false };
  for (const root of roots) {
    if (byUrl.size >= MAX_SITEMAP_URLS) {
      // A registered sitemap the cap left unread: one file not read, at the least.
      out.files++;
      out.capped = true;
      continue;
    }
    const got = await readSitemapEntries(root, { maxUrls: MAX_SITEMAP_URLS - byUrl.size, allowChild });
    out.files += got.files;
    out.read += got.read;
    out.failed += got.failed;
    out.offHost += got.offHost;
    out.capped ||= got.capped;
    for (const entry of got.entries) {
      // The same URL in two sitemaps: keep the newer <lastmod>.
      const stamps = [byUrl.get(entry.url), entry.lastmod].filter((v): v is number => typeof v === "number" && Number.isFinite(v));
      byUrl.set(entry.url, stamps.length ? Math.max(...stamps) : null);
    }
  }
  out.urls = [...byUrl].map(([url, lastmod]) => ({ url, lastmod }));
  return out;
}

/** The latest saved audit's indexable, answering pages for this property's site, or [] when there is none. */
export async function auditUniverse(siteUrl: string): Promise<{ url: string; lastmod: number | null }[]> {
  const domain = normalizeDomain(siteUrl);
  if (!domain) return [];
  const scopes = auditScopesFor(brainScopeOf(siteUrl), domain);
  try {
    const { runs } = await listAuditRuns({ scope: scopes, domain, limit: 1 });
    if (!runs[0]) return [];
    const run = await getAuditRun(runs[0].id, scopes);
    const pages = run?.report.pages ?? [];
    return pages
      .filter((p) => p.indexable && p.statusCode >= 200 && p.statusCode < 300 && !!p.url)
      .slice(0, MAX_SITEMAP_URLS)
      .map((p) => ({ url: p.url, lastmod: null }));
  } catch {
    return [];
  }
}

/** Index a report's pages by exact URL and by match key, for classifyNew. */
export function inspectionsOf(report: IndexationReport | null): Map<string, IndexationPage> {
  const map = new Map<string, IndexationPage>();
  for (const p of report?.pages ?? []) {
    map.set(p.url, p);
    const key = urlMatchKey(p.url);
    if (!map.has(key)) map.set(key, p);
  }
  return map;
}

export interface NotIndexedPass {
  source: "sitemap" | "audit";
  universe: number;
  /** What the row keeps (keepForTopUp): the featured pages and what a top-up would inspect next. */
  entries: NotIndexedEntry[];
  /** Over the whole list, not just `entries`: what the card counts. */
  counts: EntryCounts;
  /** Set when the caps left part of the sitemaps unread. */
  partial: PartialRead | null;
  /** Inspections this pass spent. */
  inspected: number;
  inspectableLeft: number;
  tally: InspectTally;
  warnings: string[];
}

const plural = (n: number, one: string, many: string): string => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

export interface InspectStepInput {
  siteUrl: string;
  entries: NotIndexedEntry[];
  tally: InspectTally | undefined;
  now: number;
  warnings: string[];
  /**
   * Rebuild the Indexation report (once) when candidates are missing from it. Only the daily pass
   * does; a per-open top-up never walks the sitemaps again.
   */
  allowRebuild?: boolean;
}

export interface InspectStepResult {
  entries: NotIndexedEntry[];
  tally: InspectTally;
  inspected: number;
  /** Candidates still waiting that inspectUrls can reach (they are in the Indexation report). */
  inspectableLeft: number;
}

/**
 * Spend this open's inspection budget on the entries that need it, then re-read Google's answers
 * into them (including ones the user got on the Indexation page in the meantime).
 */
export async function inspectStep(input: InspectStepInput): Promise<InspectStepResult> {
  const { siteUrl, now, warnings } = input;
  const today = ymd(now);
  let tally = addToTally(input.tally, today, 0);
  let report = await readIndexation(siteUrl);
  let entries = classifyNew(input.entries, inspectionsOf(report));
  const known = (r: IndexationReport | null) => new Set((r?.pages ?? []).map((p) => p.url));
  let inReport = known(report);
  const left = () => inspectCandidates(entries, now).filter((u) => inReport.has(u)).length;

  const candidates = inspectCandidates(entries, now);
  if (!candidates.length) return { entries, tally, inspected: 0, inspectableLeft: 0 };

  const budget = inspectionBudget({
    insightsUsedToday: tallyToday(tally, today),
    sharedUsedToday: await getInspectQuotaUsed(siteUrl),
    sharedLimit: INSPECT_DAILY_LIMIT,
  });
  if (budget <= 0) return { entries, tally, inspected: 0, inspectableLeft: left() };

  const missing = candidates.filter((u) => !inReport.has(u));
  const age = report ? now - Date.parse(report.generatedAt) : Infinity;
  if (input.allowRebuild && missing.length && !(age < REPORT_FRESH_MS)) {
    try {
      report = await getIndexation(siteUrl, { force: !!report });
      inReport = known(report);
    } catch (err) {
      warnings.push(`The Indexation report could not be rebuilt (${String((err as Error)?.message ?? err).slice(0, 80)}).`);
    }
  }
  const urls = candidates.filter((u) => inReport.has(u)).slice(0, budget);
  if (!urls.length) return { entries, tally, inspected: 0, inspectableLeft: 0 };

  let inspected = 0;
  try {
    const result = await inspectUrls(siteUrl, { urls, max: budget });
    inspected = result.inspected;
    report = result.report;
    inReport = known(report);
    if (result.errors.length) warnings.push(`${result.errors.length} inspection${result.errors.length === 1 ? "" : "s"} failed.`);
  } catch (err) {
    warnings.push(`URL Inspection failed (${String((err as Error)?.message ?? err).slice(0, 80)}).`);
  }
  tally = addToTally(tally, today, inspected);
  entries = classifyNew(entries, inspectionsOf(report));
  return { entries, tally, inspected, inspectableLeft: left() };
}

/**
 * The whole pass for one recompute: read the page list, record first sightings, keep the new
 * pages with no impressions, inspect what the budget allows, classify. Null when the property
 * has neither a readable sitemap nor a saved audit.
 */
export async function notIndexedPass(o: {
  siteUrl: string;
  token: string;
  /** Impressions per page in the current window (match keys), from the ['page'] call. */
  impressionsByKey: Map<string, number>;
  tally: InspectTally | undefined;
  now: number;
}): Promise<NotIndexedPass | null> {
  const warnings: string[] = [];
  let source: "sitemap" | "audit" = "sitemap";
  const read = await sitemapUniverse(o.token, o.siteUrl);
  let urls = read.urls;
  let partial: PartialRead | null = null;
  if (!urls.length) {
    source = "audit";
    urls = await auditUniverse(o.siteUrl);
  } else {
    if (read.capped) {
      partial = { read: read.read, files: read.files };
      warnings.push(
        read.read < read.files
          ? `Only ${read.read.toLocaleString("en-US")} of ${plural(read.files, "sitemap file", "sitemap files")} were read (the newest first): pages in the rest were not checked.`
          : `Only the first ${plural(urls.length, "sitemap URL", "sitemap URLs")} were read (the newest files first): pages past them were not checked.`,
      );
    }
    if (read.failed) warnings.push(`${plural(read.failed, "sitemap file", "sitemap files")} could not be read.`);
    if (read.offHost) warnings.push(`${plural(read.offHost, "child sitemap", "child sitemaps")} on another host ${read.offHost === 1 ? "was" : "were"} skipped.`);
  }
  if (!urls.length) return null;

  // First sightings of the site's URLs. The first pass from a source is a baseline (it cannot
  // tell new from old); switching from the audit's list to a sitemap starts a baseline of its own,
  // so a sitemap appearing one day does not make every page look new. A later pass that meets a
  // burst of unseen URLs is a baseline for those URLs too (isSightingBurst): the list was read
  // more fully than last time, which says nothing about when those pages were published.
  const today = ymd(o.now);
  const baseline = !(await hasSeen(o.siteUrl, "url", source));
  const before = await readSeen(o.siteUrl, "url", urls.map((u) => u.url));
  const unseen = urls.filter((u) => !before.has(u.url)).length;
  const burst = !baseline && isSightingBurst(unseen, urls.length);
  if (burst) warnings.push(`${unseen} pages appeared in the page list at once, so they were recorded without being called new.`);
  const tag = baseline || burst ? `${source}-baseline` : source;
  await upsertSeen(
    o.siteUrl,
    "url",
    urls.map((u) => ({ key: u.url, firstSeen: today, lastSeen: today, source: tag })),
  );
  // What upsertSeen just stored, without reading it back: an earlier sighting keeps its day and
  // source (first_seen only ever moves earlier); an unseen URL is today's, under this pass's tag.
  const universe: UniverseUrl[] = urls.map((u) => {
    const prior = before.get(u.url);
    const s = prior && prior.firstSeen <= today ? prior : { firstSeen: today, source: tag };
    return { url: u.url, lastmod: u.lastmod, firstSeen: s.firstSeen, trusted: !isBaselineSource(s.source) };
  });

  // A list whose <lastmod> dates are stamps (every URL "modified" today, or at build time) cannot
  // say which pages are new: only our own first sightings can (lastmodTrust).
  const trust = lastmodTrust(urls.map((u) => u.lastmod), o.now);
  if (!trust.trusted) {
    const of = (n: number) => `${n.toLocaleString("en-US")} of ${plural(trust.total, "page", "pages")}`;
    warnings.push(
      trust.reason === "stamped"
        ? `${of(trust.stamped ?? 0)} carry one fresh <lastmod> stamp (the time the sitemap was served or built), so <lastmod> was not used to tell new pages.`
        : `${of(trust.recent)} carry a <lastmod> from the last 14 days, most of them from one day, so <lastmod> was not used to tell new pages.`,
    );
  }
  const fresh = newZeroImpressionUrls(universe, (url) => o.impressionsByKey.get(urlMatchKey(url)) ?? 0, o.now, { lastmod: trust.trusted });
  const entries = fresh.map((f): NotIndexedEntry => ({ ...f, status: "pending" }));
  // An audit's pages are outside the Indexation report, so inspectUrls cannot reach them and a
  // rebuild would not change that.
  const step = await inspectStep({ siteUrl: o.siteUrl, entries, tally: o.tally, now: o.now, warnings, allowRebuild: source === "sitemap" });
  // Counted over the whole list; only what the card and a top-up need is kept with the row.
  const kept = keepForTopUp(step.entries, o.now, MAX_KEPT_ENTRIES);
  const keptCandidates = inspectCandidates(kept, o.now).length;
  return {
    source,
    universe: universe.length,
    entries: kept,
    counts: countEntries(step.entries),
    partial,
    inspected: step.inspected,
    inspectableLeft: Math.min(step.inspectableLeft, keptCandidates),
    tally: step.tally,
    warnings,
  };
}
