/**
 * The Bing Webmaster Tools service: everything app/api/bing/** calls.
 *
 *   bingStatus        is a key saved, does Bing accept it, which sites it has, and which matches the property
 *   ensureSnapshot    the property's daily snapshot: fetched once a day (or with force), one call at a
 *                     time. The top 25 queries' pages come after the rest, in the background, so a first
 *                     visit waits for 9 calls, not 34.
 *   getBingMetrics    the Bing page's numbers (lib/bing/metrics)
 *   submitUrls        SubmitUrlBatch, only within today's quota
 *   AI Performance    importing, reading and removing the user's CSV exports
 *
 * Failures are BingStateError (an answer the page shows: not connected, no site, bad key …) or
 * BingError (from the client); lib/bing/respond turns both into a route answer. The key never leaves
 * this process: not in an answer, an error or a log line.
 *
 * Server-only.
 */

import { createHash } from "node:crypto";
import type { DateWindow } from "@/lib/gsc/types";
import { SHARE_UNIT_WORDS, parseAiFile, toImport } from "./aiPerformance";
import { getCrawlIssues, getCrawlStats, getFeeds, getLinkCounts, getPageStats, getQueryPageStats, getQueryStats, getQuota, getTraffic, getUserSites, submitUrlBatch } from "./api";
import { BING_MESSAGES, BingError, bingKey, bingThrottledUntil } from "./client";
import { queryKey } from "@/lib/search/keys";
import { readBing, saveBing } from "@/lib/gsc/store";
import { matchBingSite, pathCovers } from "./core";
import { buildBingMetrics, topQueriesForPages } from "./metrics";
import { readAiPerformance, readSnapshot, removeAiImport, saveAiImport, saveSnapshot, snapshotStale } from "./store";
import {
  AI_KIND_LABEL,
  MAX_SUBMIT_URLS,
  type AiFileResult,
  type AiKind,
  type AiPerformance,
  type BingMetricsResponse,
  type BingQueryPages,
  type BingQuota,
  type QueryPagesState,
  type BingSiteInfo,
  type BingSnapshot,
  type BingStateAnswer,
  type BingStatus,
  type BingSubmitResult,
} from "./types";

/* ── states the page shows ───────────────────────────────────────────────── */

export class BingStateError extends Error {
  constructor(
    readonly answer: BingStateAnswer,
    readonly status: number,
  ) {
    super(answer.message);
    this.name = "BingStateError";
  }
}

/** HTTP status for each state: a missing key is 409 like Search Console's not_connected. */
export const STATE_STATUS: Record<BingStateAnswer["state"], number> = {
  not_connected: 409,
  no_site: 200,
  bad_key: 403,
  no_permission: 403,
  throttled: 429,
  failed: 502,
};

export function stateAnswer(state: BingStateAnswer["state"], message?: string, more: Partial<BingStateAnswer> = {}): BingStateAnswer {
  const words = message ?? (state === "no_site" ? "No Bing site matches this property." : BING_MESSAGES[state]);
  return { state, error: state, message: words, ...more };
}

/** Any failure as the answer a Bing route gives (never Bing's raw text, never the key). */
export function toStateError(err: unknown): BingStateError {
  if (err instanceof BingStateError) return err;
  if (err instanceof BingError) return new BingStateError(stateAnswer(err.kind, err.message), STATE_STATUS[err.kind]);
  console.error("[bing] failed:", String((err as Error)?.message ?? err).slice(0, 200));
  return new BingStateError(stateAnswer("failed"), 502);
}

/* ── the key's sites ─────────────────────────────────────────────────────── */

interface SitesCache {
  key: string;
  at: number;
  sites: BingSiteInfo[];
}
const SITES_KEY = "__rnBingSites";
/** A site added in Bing shows up within this long; Test key always asks Bing again. */
const SITES_TTL_MS = 30 * 60 * 1000;
const keyId = (key: string) => createHash("sha256").update(key).digest("hex");

async function sitesFor(key: string, fresh = false): Promise<BingSiteInfo[]> {
  const g = globalThis as Record<string, unknown>;
  const cached = g[SITES_KEY] as SitesCache | undefined;
  const id = keyId(key);
  if (!fresh && cached && cached.key === id && Date.now() - cached.at < SITES_TTL_MS) return cached.sites;
  const sites = await getUserSites(key);
  g[SITES_KEY] = { key: id, at: Date.now(), sites } satisfies SitesCache;
  return sites;
}

/** Forget the remembered site list (a new key was saved). */
export function forgetBingSites(): void {
  (globalThis as Record<string, unknown>)[SITES_KEY] = undefined;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/**
 * Whether Bing is connected for a property. `fresh` asks Bing for the site list now (Test key);
 * otherwise a list from the last half hour is used.
 */
export async function bingStatus(property: string | null, opts: { fresh?: boolean } = {}): Promise<BingStatus> {
  const checkedAt = new Date().toISOString();
  const key = await bingKey();
  if (!key) {
    return { configured: false, keyValid: null, state: "not_connected", message: BING_MESSAGES.not_connected, sites: [], property, match: null, checkedAt, summary: "No Bing key saved" };
  }
  let sites: BingSiteInfo[];
  try {
    sites = await sitesFor(key, opts.fresh);
  } catch (err) {
    const e = err instanceof BingError ? err : new BingError("failed");
    const summary = e.kind === "bad_key" ? "Bing didn't accept this key" : e.kind === "throttled" ? "Bing is limiting requests: try again in an hour" : "Bing couldn't be asked";
    return { configured: true, keyValid: e.kind === "bad_key" ? false : null, state: e.kind === "not_connected" ? "failed" : e.kind, message: e.message, sites: [], property, match: null, checkedAt, summary };
  }
  const match = property ? matchBingSite(property, sites) : null;
  const found = sites.length ? `${plural(sites.length, "site")} found` : "No sites in this Bing account";
  return {
    configured: true,
    keyValid: true,
    state: !property || match?.site ? "ok" : "no_site",
    message: property && !match?.site ? (match?.message ?? null) : null,
    sites,
    property,
    match,
    checkedAt,
    summary: match ? `${found} · ${match.site ? match.message : match.reason === "not_in_bing" ? "none matches the property you picked" : match.message}` : found,
  };
}

/** The key and the Bing site for a property, or the state that stops it. */
export async function bingConnection(siteUrl: string): Promise<{ key: string; site: string }> {
  const key = await bingKey();
  if (!key) throw new BingStateError(stateAnswer("not_connected"), STATE_STATUS.not_connected);
  let sites: BingSiteInfo[];
  try {
    sites = await sitesFor(key);
  } catch (err) {
    throw toStateError(err);
  }
  const match = matchBingSite(siteUrl, sites);
  if (!match.site) throw new BingStateError(stateAnswer("no_site", match.message, { sites, match }), STATE_STATUS.no_site);
  return { key, site: match.site };
}

/* ── the daily snapshot ──────────────────────────────────────────────────── */

const JOBS_KEY = "__rnBingJobs";
const jobs = (): Map<string, Promise<unknown>> => ((globalThis as Record<string, unknown>)[JOBS_KEY] ??= new Map()) as Map<string, Promise<unknown>>;
const jobId = (kind: string, siteUrl: string, site: string) => `${kind}\u0000${siteUrl}\u0000${site}`;

/**
 * One read-then-save of a snapshot at a time, per property and Bing site: a sync, the background page
 * fill and a submit's quota all change the same saved snapshot, and none may undo another's change.
 */
const LOCKS_KEY = "__rnBingLocks";
function inOrder<T>(siteUrl: string, site: string, work: () => Promise<T>): Promise<T> {
  const locks = ((globalThis as Record<string, unknown>)[LOCKS_KEY] ??= new Map()) as Map<string, Promise<unknown>>;
  const id = jobId("lock", siteUrl, site);
  const run = (locks.get(id) ?? Promise.resolve()).then(work, work);
  const tail = run.catch(() => undefined);
  locks.set(id, tail);
  void tail.then(() => {
    if (locks.get(id) === tail) locks.delete(id);
  });
  return run;
}

/** Every sync and page fetch still running (tests wait for these before they finish). */
export async function bingBackgroundWork(): Promise<void> {
  while (jobs().size) await Promise.allSettled([...jobs().values()]);
}

/** Fetches a part that the page can do without: a failure is noted, unless Bing refused the key or throttled. */
async function optional<T>(name: string, failed: string[], fetchPart: () => Promise<T>, otherwise: T): Promise<T> {
  try {
    return await fetchPart();
  } catch (err) {
    if (err instanceof BingError && (err.kind === "bad_key" || err.kind === "throttled")) throw err;
    failed.push(name);
    return otherwise;
  }
}

async function fetchSnapshot(siteUrl: string, site: string, key: string, rev: number): Promise<BingSnapshot> {
  const startedAt = new Date();
  const daily = await getTraffic(key, site);
  const queries = await getQueryStats(key, site);
  const pages = await getPageStats(key, site);
  const failed: string[] = [];
  const crawl = await optional("crawl", failed, () => getCrawlStats(key, site), []);
  const crawlIssues = await optional("crawlIssues", failed, () => getCrawlIssues(key, site), []);
  const links = await optional("links", failed, () => getLinkCounts(key, site, 0), null);
  const sitemaps = await optional("sitemaps", failed, () => getFeeds(key, site), []);
  const quota = await optional<BingQuota | null>("quota", failed, () => getQuota(key, site), null);
  return {
    version: 1,
    siteUrl,
    bingSite: site,
    rev,
    generatedAt: startedAt.toISOString(),
    daily,
    queries,
    pages,
    queryPages: null,
    queryPagesState: "loading",
    crawl,
    crawlIssues,
    links,
    sitemaps,
    quota,
    failed,
  };
}

/** How long after a failed or throttled call the missing pages are asked for again (at least Bing's throttle hour). */
export const QUERY_PAGES_RETRY_MS = 60 * 60 * 1000;

/** The missing pages of a partial or failed fetch are due again. */
const pagesRetryDue = (s: BingSnapshot, now = Date.now()): boolean =>
  (s.queryPagesState === "partial" || s.queryPagesState === "failed") && (!s.queryPagesRetryAt || !(Date.parse(s.queryPagesRetryAt) > now));

/**
 * Fetches the top 25 queries' pages after the snapshot is saved, and saves them into it. Pages already
 * read are kept: a call that fails or is throttled stops the rest, which are saved as missing (state
 * "partial", or "failed" with none read) and asked for again after QUERY_PAGES_RETRY_MS (or Bing's
 * throttle hour, if longer), on a later visit, without waiting for the snapshot to be a day old.
 */
function fillQueryPages(snapshot: BingSnapshot, key: string): void {
  const id = jobId("pages", snapshot.siteUrl, snapshot.bingSite);
  if (jobs().has(id)) return;
  const job = (async () => {
    const all = topQueriesForPages(snapshot, new Date(snapshot.generatedAt));
    const have = new Set((snapshot.queryPages ?? []).map((q) => queryKey(q.query)));
    const fetched: BingQueryPages[] = [];
    for (const query of all.filter((q) => !have.has(queryKey(q)))) {
      try {
        fetched.push({ query, rows: await getQueryPageStats(key, snapshot.bingSite, query) });
      } catch (err) {
        // The rest are asked for again later; what's read so far is kept.
        console.error("[bing] the top queries' pages couldn't all be read:", err instanceof BingError ? err.kind : "failed");
        break;
      }
    }
    // Only into the snapshot they're for: a newer sync that landed meanwhile fetches its own.
    await inOrder(snapshot.siteUrl, snapshot.bingSite, async () => {
      const latest = await readSnapshot(snapshot.siteUrl, snapshot.bingSite);
      if (!latest || latest.rev !== snapshot.rev) return;
      const byKey = new Map((latest.queryPages ?? []).map((q) => [queryKey(q.query), q] as const));
      for (const q of fetched) byKey.set(queryKey(q.query), q);
      const pages = all.filter((q) => byKey.has(queryKey(q))).map((q) => byKey.get(queryKey(q))!);
      const missing = all.filter((q) => !byKey.has(queryKey(q)));
      const state: QueryPagesState = !missing.length ? "ready" : pages.length ? "partial" : "failed";
      await saveSnapshot({
        ...latest,
        queryPages: state === "failed" ? null : pages,
        queryPagesState: state,
        queryPagesMissing: missing.length ? missing : undefined,
        queryPagesRetryAt: missing.length ? new Date(Math.max(Date.now() + QUERY_PAGES_RETRY_MS, bingThrottledUntil())).toISOString() : undefined,
      });
    });
  })()
    .catch((err) => console.error("[bing] saving the top queries' pages failed:", String((err as Error)?.message ?? err).slice(0, 200)))
    .finally(() => jobs().delete(id));
  jobs().set(id, job);
}

/** A saved snapshot served as it is; its missing pages are fetched first when they're due. */
function serveSaved(snapshot: BingSnapshot, key: string): BingSnapshot {
  // Its pages were still loading when the app last stopped, or a fetch stopped part-way an hour ago.
  if (snapshot.queryPagesState === "loading" || pagesRetryDue(snapshot)) fillQueryPages(snapshot, key);
  return snapshot;
}

/** An out-of-date snapshot served because Bing can't be reached or is throttling: it says so (never saved). */
const servedStale = (snapshot: BingSnapshot, reason: "failed" | "throttled"): BingSnapshot => ({ ...snapshot, servedStale: { reason } });

/* ── the Bing site last matched to a property ─────────────────────────────── */

/**
 * Kept beside the snapshot ("reports/<siteKey>-bing-site.json"), so a fresh snapshot is served without
 * asking Bing for the site list first, and an older one can still be found when Bing can't be reached.
 * `key` is a short fingerprint of the API key (never the key): a new key asks Bing again.
 */
interface LastSite {
  version: 1;
  key: string;
  site: string;
}
const LAST_SITE_KEY = "site";
const keyPrint = (key: string) => createHash("sha256").update(`rn-bing-site\u0000${key}`).digest("hex").slice(0, 16);

async function lastSite(siteUrl: string, key: string): Promise<string | null> {
  const saved = await readBing<LastSite>(siteUrl, LAST_SITE_KEY).catch(() => null);
  return saved && saved.version === 1 && saved.key === keyPrint(key) && typeof saved.site === "string" ? saved.site : null;
}

async function rememberSite(siteUrl: string, key: string, site: string): Promise<void> {
  await saveBing(siteUrl, LAST_SITE_KEY, { version: 1, key: keyPrint(key), site } satisfies LastSite).catch(() => undefined);
}

async function syncSnapshot(siteUrl: string, site: string, key: string): Promise<BingSnapshot> {
  const id = jobId("sync", siteUrl, site);
  const running = jobs().get(id) as Promise<BingSnapshot> | undefined;
  if (running) return running;
  const job = (async () => {
    const fetched = await fetchSnapshot(siteUrl, site, key, 0);
    // Numbered when it's saved, after whatever was saved before it.
    const snapshot = await inOrder(siteUrl, site, async () => {
      const before = await readSnapshot(siteUrl, site);
      const next = { ...fetched, rev: (before?.rev ?? 0) + 1 };
      await saveSnapshot(next);
      return next;
    });
    fillQueryPages(snapshot, key);
    return snapshot;
  })().finally(() => jobs().delete(id));
  jobs().set(id, job);
  return job;
}

/**
 * The property's snapshot: the saved one when it's under a day old, otherwise fetched again. `force`
 * always fetches. The saved snapshot of the Bing site last matched to the property is served first, so
 * a fresh one never waits on (or fails with) Bing's site list. A stale one is still served when Bing
 * can't be reached or is throttling, marked `servedStale` so the page says how old it is; a refused key
 * or a site Bing no longer matches never is.
 */
export function ensureSnapshot(siteUrl: string, opts: { force?: boolean } = {}): Promise<BingSnapshot> {
  // Visits at the same moment share one answer (and so one sync), whichever of them reads the disk first.
  const running = ensures();
  const id = `${siteUrl}\u0000${opts.force ? "force" : ""}`;
  const pending = running.get(id);
  if (pending) return pending;
  const job = ensureSnapshotNow(siteUrl, opts).finally(() => running.delete(id));
  running.set(id, job);
  return job;
}

const ENSURES_KEY = "__rnBingEnsures";
const ensures = (): Map<string, Promise<BingSnapshot>> => ((globalThis as Record<string, unknown>)[ENSURES_KEY] ??= new Map()) as Map<string, Promise<BingSnapshot>>;

async function ensureSnapshotNow(siteUrl: string, opts: { force?: boolean }): Promise<BingSnapshot> {
  const key = await bingKey();
  if (!key) throw new BingStateError(stateAnswer("not_connected"), STATE_STATUS.not_connected);
  const last = await lastSite(siteUrl, key);
  const remembered = last ? await inOrder(siteUrl, last, () => readSnapshot(siteUrl, last)) : null;
  if (remembered && !opts.force && !snapshotStale(remembered)) return serveSaved(remembered, key);

  let site: string;
  try {
    site = (await bingConnection(siteUrl)).site;
  } catch (err) {
    const e = toStateError(err);
    if (remembered && !opts.force && (e.answer.state === "failed" || e.answer.state === "throttled")) return servedStale(remembered, e.answer.state);
    throw e;
  }
  if (site !== last) await rememberSite(siteUrl, key, site);
  const stored = site === last ? remembered : await inOrder(siteUrl, site, () => readSnapshot(siteUrl, site));
  if (stored && !opts.force && !snapshotStale(stored)) return serveSaved(stored, key);
  try {
    return await syncSnapshot(siteUrl, site, key);
  } catch (err) {
    if (stored && !opts.force && err instanceof BingError && (err.kind === "failed" || err.kind === "throttled")) return servedStale(stored, err.kind);
    throw toStateError(err);
  }
}

export async function getBingMetrics(siteUrl: string, opts: { force?: boolean } = {}): Promise<BingMetricsResponse> {
  const snapshot = await ensureSnapshot(siteUrl, opts);
  return buildBingMetrics(snapshot, await readAiPerformance(siteUrl));
}

/* ── submitting URLs ─────────────────────────────────────────────────────── */

/** A submit the request itself got wrong, or one over the quota: the route answers it as is. */
export class SubmitRefused extends Error {
  constructor(
    readonly status: number,
    readonly body: Record<string, unknown>,
  ) {
    super(String(body.message ?? "refused"));
    this.name = "SubmitRefused";
  }
}

/**
 * The URLs a submit may send: each under the Bing site's URL prefix, so the same scheme and host (port
 * included) and a path under the site's own on a segment boundary (/blog/ takes /blog/x, never
 * /blogger), with no user name or password; each once.
 */
export function checkSubmitUrls(raw: unknown, bingSite: string): { urls: string[]; invalid: string[] } {
  const list = Array.isArray(raw) ? raw : [];
  let site: URL | null = null;
  try {
    site = new URL(bingSite.trim());
  } catch {
    site = null;
  }
  const base = site?.pathname || "/";
  const urls: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const text = typeof item === "string" ? item.trim() : "";
    let ok = false;
    try {
      const u = new URL(text);
      ok =
        !!site &&
        (site.protocol === "https:" || site.protocol === "http:") &&
        u.protocol === site.protocol &&
        u.host === site.host &&
        !u.username &&
        !u.password &&
        pathCovers(base, u.pathname);
    } catch {
      ok = false;
    }
    if (!ok) {
      invalid.push(String(item).slice(0, 300));
      continue;
    }
    if (!seen.has(text)) {
      seen.add(text);
      urls.push(text);
    }
  }
  return { urls, invalid };
}

export async function submitUrls(siteUrl: string, raw: unknown): Promise<BingSubmitResult> {
  if (!Array.isArray(raw) || !raw.length) throw new SubmitRefused(400, { error: "no_urls", message: "Choose at least one URL to submit." });
  if (raw.length > MAX_SUBMIT_URLS) throw new SubmitRefused(400, { error: "too_many", message: `Bing takes at most ${MAX_SUBMIT_URLS} URLs at a time.` });
  const { key, site } = await bingConnection(siteUrl);
  const { urls, invalid } = checkSubmitUrls(raw, site);
  if (invalid.length) {
    throw new SubmitRefused(400, { error: "bad_urls", message: `${plural(invalid.length, "URL isn't", "URLs aren't")} on ${site}. Nothing was sent.`, invalid: invalid.slice(0, 20) });
  }
  let quota: BingQuota;
  try {
    quota = await getQuota(key, site);
  } catch (err) {
    throw toStateError(err);
  }
  if (urls.length > quota.daily || urls.length > quota.monthly) {
    const left = Math.min(quota.daily, quota.monthly);
    throw new SubmitRefused(409, {
      error: "over_quota",
      message: left ? `Bing lets this site submit ${plural(left, "more URL")} today. Choose fewer and try again. Nothing was sent.` : "This site has no submissions left today. Nothing was sent.",
      quota,
    });
  }
  try {
    await submitUrlBatch(key, site, urls);
  } catch (err) {
    throw toStateError(err);
  }
  let after: BingQuota | null;
  try {
    after = await getQuota(key, site);
  } catch {
    after = { daily: Math.max(0, quota.daily - urls.length), monthly: Math.max(0, quota.monthly - urls.length) };
  }
  // The saved snapshot shows the quota too.
  const left = after;
  await inOrder(siteUrl, site, async () => {
    const stored = await readSnapshot(siteUrl, site);
    if (stored && left) await saveSnapshot({ ...stored, quota: left });
  }).catch(() => undefined);
  return { ok: true, bingSite: site, sent: urls, quota: after };
}

/* ── AI Performance imports ──────────────────────────────────────────────── */

export { readAiPerformance } from "./store";

export interface UploadedFile {
  name: string;
  bytes: Uint8Array;
}

/**
 * Reads each file by its header row and keeps it as its kind, replacing that kind's last import. The
 * pages and queries files carry no dates, so `range` (as the user gives it) is kept with them. Two
 * files of the same kind in one upload: the later one is kept, and the earlier one is said to be
 * replaced by it (ok: false, `replacedBy`), never "ok" for both.
 */
export async function importAiFiles(siteUrl: string, files: UploadedFile[], range: DateWindow | null = null): Promise<{ aiPerformance: AiPerformance | null; files: AiFileResult[] }> {
  const importedAt = new Date().toISOString();
  const parsed = files.map((file) => ({ file, parsed: parseAiFile(file.bytes, file.name) }));
  // The file of each kind that is kept: the last one in the upload.
  const keptAt = new Map<AiKind, number>();
  parsed.forEach((p, i) => {
    if (p.parsed.ok) keptAt.set(p.parsed.kind, i);
  });
  const results: AiFileResult[] = [];
  for (const [i, { file, parsed: p }] of parsed.entries()) {
    if (!p.ok) {
      results.push({ fileName: file.name, ok: false, message: p.message });
      continue;
    }
    const kept = keptAt.get(p.kind)!;
    if (kept !== i) {
      const later = parsed[kept].file.name;
      results.push({
        fileName: file.name,
        ok: false,
        kind: p.kind,
        replacedBy: later,
        message: `Not kept: ${later}, later in this upload, is also ${AI_KIND_LABEL[p.kind].toLowerCase()} and replaced it. Import one file of each kind at a time.`,
      });
      continue;
    }
    const imported = toImport(p, file.name, importedAt, p.kind === "overview" ? p.range : range);
    await saveAiImport(siteUrl, imported);
    const shareUnit = p.kind === "queries" ? p.shareUnit : undefined;
    results.push({
      fileName: file.name,
      ok: true,
      kind: imported.kind,
      rows: imported.rowCount,
      range: imported.range,
      ...(shareUnit !== undefined ? { shareUnit } : {}),
      ...(shareUnit ? { note: SHARE_UNIT_WORDS[shareUnit] } : {}),
    });
  }
  return { aiPerformance: await readAiPerformance(siteUrl), files: results };
}

export async function removeAiKind(siteUrl: string, kind: AiKind): Promise<AiPerformance | null> {
  await removeAiImport(siteUrl, kind);
  return readAiPerformance(siteUrl);
}
