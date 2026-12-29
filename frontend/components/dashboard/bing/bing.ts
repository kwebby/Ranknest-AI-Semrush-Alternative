/**
 * The Bing page's sums, kept away from the pixels so they are tested on their own
 * (components/dashboard/__tests__/bing.test.ts). Everything here works on what the data layer already
 * answered (GET /api/bing/metrics and GET /api/search/metrics?engine=both):
 * nothing asks Bing for more.
 *
 *   window     Bing's days cut to the page's 28 days
 *   shares     Bing's share of every search click, each day's split between the engines
 *   compare    the dumbbell's rows and the quadrant's points: one query on Google and on Bing
 *   crawl      errors by type, the latest day, the last 28 days
 *   submit     suggested URLs, a pasted list checked, what the quota is after a batch
 *   ai         citations by intent, cited pages' shares
 *   csv        each table as rows
 *
 * Pure: client-safe.
 */

import { shortDate as chartDate } from "@/components/charts/engines/math";
import { oneDecimal } from "@/lib/bing/core";
import { pageKey, queryKey } from "@/lib/search/keys";
import type { AiPerformance, BingCrawlDay, BingDay, BingMetricsResponse, BingQuota, BingStateAnswer } from "@/lib/bing/types";
import { MAX_SUBMIT_URLS } from "@/lib/bing/types";
import type { DateWindow } from "@/lib/gsc/types";
import type { EngineDay, MergedPageRow, MergedQueryRow, SearchMetricsResponse } from "@/lib/search/types";

/* ── views ───────────────────────────────────────────────────────────────── */

export type BingLayout = "overview" | "queries" | "crawl" | "ai";
export const BING_LAYOUTS: readonly BingLayout[] = ["overview", "queries", "crawl", "ai"];

/** The query, page or day in the details panel. */
export type BingPicked = { kind: "query" | "page" | "day"; key: string };

/* ── numbers as words ────────────────────────────────────────────────────── */

export const whole = (n: number): string => Math.round(n).toLocaleString("en-US");
export const percent = (ratio: number | null | undefined, digits = 2): string =>
  ratio === null || ratio === undefined || !Number.isFinite(ratio) ? "—" : `${(ratio * 100).toFixed(digits)}%`;
/** A Bing position: at most one decimal, "—" for none. */
export const position = (n: number | null | undefined): string => (n === null || n === undefined || !Number.isFinite(n) ? "—" : String(oneDecimal(n)));
/** A Search Console (or merged) position: one decimal. */
export const position1 = (n: number | null | undefined): string => (n === null || n === undefined || !Number.isFinite(n) ? "—" : n.toFixed(1));
export const ctrOf = (clicks: number, impressions: number): number | null => (impressions > 0 ? clicks / impressions : null);

/** "1.2 KB", "20.7 KB", "1.4 MB". */
export function fileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * A change against the previous window, as words and a direction: "+12 (+9.1%)", "−3 (−20.0%)", "New"
 * (nothing before), "No change". Never colour alone: the page prints the word and an arrow.
 */
export function change(current: number, previous: number): { text: string; dir: "up" | "down" | "flat" | "new"; percent: number | null } {
  if (previous <= 0 && current > 0) return { text: "New", dir: "new", percent: null };
  const diff = current - previous;
  if (diff === 0) return { text: "No change", dir: "flat", percent: 0 };
  const pct = previous > 0 ? (diff / previous) * 100 : null;
  const sign = diff > 0 ? "+" : "−";
  return { text: `${sign}${whole(Math.abs(diff))}${pct === null ? "" : ` (${sign}${Math.abs(pct).toFixed(1)}%)`}`, dir: diff > 0 ? "up" : "down", percent: pct };
}

/* ── the window ──────────────────────────────────────────────────────────── */

/** Bing's days inside a window, oldest first (the metrics carry every day Bing has, 16 months). */
export function daysIn(daily: readonly BingDay[], w: DateWindow): BingDay[] {
  return daily.filter((d) => d.date >= w.startDate && d.date <= w.endDate).sort((a, b) => (a.date < b.date ? -1 : 1));
}

/** "5 Nov to 2 Dec". */
export function windowWords(w: DateWindow): string {
  const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  return `${day(w.startDate)} to ${day(w.endDate)}`;
}

/* ── shares between the engines ──────────────────────────────────────────── */

export interface EngineClicks {
  google: number | null;
  bing: number | null;
}

/** The window's clicks per engine, from the merged answer (null: that engine isn't in it). */
export function engineClicks(both: SearchMetricsResponse | null): EngineClicks {
  return { google: both?.parts.google?.totals.clicks ?? null, bing: both?.parts.bing?.totals.clicks ?? null };
}

/** Bing's part of every search click (0–1), or null when either engine is missing or there were none. */
export function bingShare(clicks: EngineClicks): number | null {
  if (clicks.google === null || clicks.bing === null) return null;
  const sum = clicks.google + clicks.bing;
  return sum > 0 ? clicks.bing / sum : null;
}

/** One point per day for the share chart: each engine's clicks (null when it has no number that day). */
export function shareDays(daily: readonly EngineDay[], measure: "clicks" | "impressions" = "clicks"): { date: string; google: number | null; bing: number | null }[] {
  return daily.map((d) => ({ date: d.date, google: d.google ? d.google[measure] : null, bing: d.bing ? d.bing[measure] : null }));
}

/* ── one query on both engines ───────────────────────────────────────────── */

export interface PositionRow {
  /** The dumbbell's row: the query, its key, each engine's position (null: not in that engine's top). */
  label: string;
  id: string;
  google: number | null;
  bing: number | null;
  clicks: number;
  impressions: number;
}

/** The merged top queries with each engine's position, most clicks first. */
export function positionRows(queries: readonly MergedQueryRow[], limit = 25): PositionRow[] {
  return [...queries]
    .sort((a, b) => b.clicks - a.clicks || (a.query < b.query ? -1 : 1))
    .slice(0, limit)
    .map((q) => ({
      label: q.query,
      id: q.key,
      google: q.parts.google?.position ?? null,
      bing: q.parts.bing?.position ?? null,
      clicks: q.clicks,
      impressions: q.impressions,
    }));
}

export interface QuadrantQuery {
  label: string;
  id: string;
  /** Google's position across, Bing's up. */
  x: number;
  y: number;
  /** Both engines' impressions. */
  size: number;
}

/**
 * Points for the shared AreaChart (components/charts/Viz), with each date written "Nov 5" as the engine
 * charts write it, so the whole Bing page labels days the same way. The chart shows the date as given.
 */
export function chartDays<T extends { date: string }>(points: readonly T[]): T[] {
  return points.map((p) => ({ ...p, date: chartDate(p.date) }));
}

/**
 * What the quadrant covers, in words: the merged top queries (by clicks on Google and Bing together),
 * how many both engines rank, and how many only one does. Never compared with the Google vs Bing
 * report's counts over every Google query.
 */
export function quadrantScope(q: { points: readonly unknown[]; onlyGoogle: number; onlyBing: number }, total: number): string {
  return `Among the top ${whole(total)} ${total === 1 ? "query" : "queries"} by clicks on Google and Bing together: ${whole(q.points.length)} on both engines, ${whole(q.onlyGoogle)} only on Google, ${whole(q.onlyBing)} only on Bing.`;
}

/** Queries both engines rank, as quadrant points; and how many only one of them has. */
export function quadrantQueries(queries: readonly MergedQueryRow[]): { points: QuadrantQuery[]; onlyGoogle: number; onlyBing: number } {
  const points: QuadrantQuery[] = [];
  let onlyGoogle = 0;
  let onlyBing = 0;
  for (const q of queries) {
    const g = q.parts.google?.position ?? null;
    const b = q.parts.bing?.position ?? null;
    if (g !== null && b !== null && g > 0 && b > 0) points.push({ label: q.query, id: q.key, x: g, y: b, size: q.impressions });
    else if (g !== null) onlyGoogle++;
    else if (b !== null) onlyBing++;
  }
  return { points, onlyGoogle, onlyBing };
}

/** Page one on both engines is position 10: the quadrants split there. */
export const QUADRANT_SPLIT = 10;
/** Corner names: Google's position runs across (lower to the right), Bing's up (lower at the top). */
export const QUADRANT_NAMES = {
  topRight: "Strong on both",
  topLeft: "Better on Bing",
  bottomRight: "Better on Google",
  bottomLeft: "Weak on both",
} as const;

/** The merged row for a Bing query or page, to show its Google side. */
export const mergedQuery = (both: SearchMetricsResponse | null, query: string): MergedQueryRow | null =>
  both?.queries.find((q) => q.key === queryKey(query)) ?? null;
export const mergedPage = (both: SearchMetricsResponse | null, page: string): MergedPageRow | null =>
  both?.pages.find((p) => p.key === pageKey(page)) ?? null;

/* ── crawl ───────────────────────────────────────────────────────────────── */

/** The error types drawn on one scale, in this order (var(--s1) to var(--s5)). */
export const ERROR_TYPES = [
  { key: "code4xx", label: "Not found or refused (4xx)" },
  { key: "code5xx", label: "Server errors (5xx)" },
  { key: "blockedByRobots", label: "Blocked by robots.txt" },
  { key: "dnsFailures", label: "DNS failures" },
  { key: "timeouts", label: "Timed out" },
] as const satisfies readonly { key: keyof BingCrawlDay; label: string }[];

export type ErrorKey = (typeof ERROR_TYPES)[number]["key"];

/** Each day's errors by type, for the stacked chart. */
export const errorDays = (days: readonly BingCrawlDay[]): ({ date: string } & Record<ErrorKey, number>)[] =>
  days.map((d) => ({ date: d.date, code4xx: d.code4xx, code5xx: d.code5xx, blockedByRobots: d.blockedByRobots, dnsFailures: d.dnsFailures, timeouts: d.timeouts }));

export interface CrawlSummary {
  latest: BingCrawlDay | null;
  /** The last 28 days Bing has crawl numbers for. */
  recent: { days: number; crawled: number; errors: number; blockedByRobots: number };
  /** Pages in the index on the first and last day of the six months. */
  indexFrom: number | null;
  indexTo: number | null;
}

export function crawlSummary(days: readonly BingCrawlDay[]): CrawlSummary {
  const sorted = [...days].sort((a, b) => (a.date < b.date ? -1 : 1));
  const recent = sorted.slice(-28);
  return {
    latest: sorted[sorted.length - 1] ?? null,
    recent: {
      days: recent.length,
      crawled: recent.reduce((s, d) => s + d.crawled, 0),
      errors: recent.reduce((s, d) => s + d.errors, 0),
      blockedByRobots: recent.reduce((s, d) => s + d.blockedByRobots, 0),
    },
    indexFrom: sorted[0]?.inIndex ?? null,
    indexTo: sorted[sorted.length - 1]?.inIndex ?? null,
  };
}

/* ── submit to Bing ──────────────────────────────────────────────────────── */

const hostOf = (url: string): string | null => {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.hostname.toLowerCase().replace(/^www\./, "") : null;
  } catch {
    return null;
  }
};

export type SuggestionWhy = "not_on_bing" | "weak_on_bing" | "linked";

export interface Suggestion {
  url: string;
  /** Google's impressions for it in the window (0 for a page found through Bing's links). */
  impressions: number;
  clicks: number;
  why: SuggestionWhy;
  /** Why it's suggested, in words: "Not in Bing's results", "Bing shows it 46× less than Google" … */
  reason: string;
}

/**
 * Pages worth sending to Bing, from what's already loaded, on the Bing site's host only, each once:
 *
 *   1. Google shows them, Bing doesn't (no Bing impressions, not among Bing's top pages), most Google
 *      impressions first;
 *   2. Bing shows them far less than Google does: Bing's part of the page's impressions is under half
 *      its part across the whole site;
 *   3. Bing knows pages link to them (its link counts) but they aren't among its top pages, most links first.
 */
export function suggestUrls(both: SearchMetricsResponse | null, bing: Pick<BingMetricsResponse, "topPages" | "bingSite"> & { links?: BingMetricsResponse["links"] }, limit = 20): Suggestion[] {
  const host = hostOf(bing.bingSite);
  if (!host) return [];
  const onBing = new Set(bing.topPages.map((p) => pageKey(p.page)));
  const seen = new Set<string>();
  const out: Suggestion[] = [];
  const add = (s: Suggestion) => {
    const key = pageKey(s.url);
    if (seen.has(key) || out.length >= limit || hostOf(s.url) !== host) return;
    seen.add(key);
    out.push(s);
  };
  const pages = [...(both?.pages ?? [])].sort((a, b) => (b.parts.google?.impressions ?? 0) - (a.parts.google?.impressions ?? 0));
  for (const p of pages) {
    const g = p.parts.google;
    if (!g || g.impressions <= 0 || (p.parts.bing?.impressions ?? 0) > 0 || onBing.has(p.key)) continue;
    add({ url: p.page, impressions: g.impressions, clicks: g.clicks, why: "not_on_bing", reason: "Not in Bing's results" });
  }
  const gi = both?.parts.google?.totals.impressions ?? 0;
  const bi = both?.parts.bing?.totals.impressions ?? 0;
  const siteShare = gi + bi > 0 ? bi / (gi + bi) : 0;
  if (siteShare > 0) {
    for (const p of pages) {
      const g = p.parts.google;
      const b = p.parts.bing;
      if (!g || !b || g.impressions <= 0 || b.impressions <= 0) continue;
      const share = b.impressions / (g.impressions + b.impressions);
      if (share >= siteShare / 2) continue;
      const times = Math.round(siteShare / share);
      add({ url: p.page, impressions: g.impressions, clicks: g.clicks, why: "weak_on_bing", reason: `Bing shows it ${times}× less than the rest of the site` });
    }
  }
  for (const l of [...(bing.links?.pages ?? [])].sort((a, b) => b.count - a.count)) {
    if (onBing.has(pageKey(l.url))) continue;
    add({ url: l.url, impressions: 0, clicks: 0, why: "linked", reason: `${plural(l.count, "link")} in, not in Bing's top pages` });
  }
  return out;
}

/**
 * A pasted list: one URL per line (commas and spaces split too), each once. `invalid` are the ones that
 * aren't web addresses on the Bing site; the server checks again before anything is sent.
 */
export function readUrlList(text: string, bingSite: string): { urls: string[]; invalid: string[] } {
  const host = hostOf(bingSite);
  const urls: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const raw of text.split(/[\s,]+/)) {
    const item = raw.trim();
    if (!item) continue;
    const key = pageKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    if (host && hostOf(item) === host) urls.push(item);
    else invalid.push(item);
  }
  return { urls, invalid };
}

/** Everything chosen, each once: the ticked suggestions, then the pasted ones. */
export function chosenUrls(ticked: readonly string[], pasted: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const url of [...ticked, ...pasted]) {
    const key = pageKey(url);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(url);
  }
  return out;
}

export type SubmitBlock = "none" | "empty" | "invalid" | "too_many" | "over_quota" | "no_quota";

/** Whether a batch may be sent, and if not, why (the button stays off and the page says so). */
export function submitBlock(count: number, invalid: number, quota: BingQuota | null): SubmitBlock {
  if (invalid > 0) return "invalid";
  if (count === 0) return "empty";
  if (count > MAX_SUBMIT_URLS) return "too_many";
  if (quota) {
    const left = Math.min(quota.daily, quota.monthly);
    if (left <= 0) return "no_quota";
    if (count > left) return "over_quota";
  }
  return "none";
}

/** The quota once `count` more are sent. */
export const quotaAfter = (quota: BingQuota, count: number): BingQuota => ({ daily: Math.max(0, quota.daily - count), monthly: Math.max(0, quota.monthly - count) });

export const plural = (n: number, one: string, many = `${one}s`): string => `${whole(n)} ${n === 1 ? one : many}`;

/** The confirmation's words: how many, where, and what's left after. */
export function submitConfirmText(count: number, site: string, quota: BingQuota | null): { title: string; detail: string; confirm: string } {
  const name = site.replace(/^[a-z]+:\/\//i, "").replace(/\/+$/, "");
  const left = quota ? quotaAfter(quota, count) : null;
  return {
    title: `Submit ${plural(count, "URL")} to Bing?`,
    detail:
      `Bing will be asked to crawl ${count === 1 ? "this page" : `these ${whole(count)} pages`} of ${name}. ` +
      (left
        ? `It uses ${whole(count)} of today's ${whole(quota!.daily)} submissions, leaving ${whole(left.daily)} today and ${whole(left.monthly)} this month. `
        : "Bing's quota couldn't be read, so Bing will refuse the batch if it's over. ") +
      "A submission can't be taken back.",
    confirm: `Submit ${plural(count, "URL")}`,
  };
}

/* ── AI Performance ──────────────────────────────────────────────────────── */

/** Citations by intent for the waffle: the biggest five keep their own colour, the rest are "Other". */
export function intentItems(ai: AiPerformance | null): { label: string; value: number }[] {
  return (ai?.summary.intents ?? []).filter((i) => i.citations > 0).map((i) => ({ label: i.name || "No intent", value: i.citations }));
}

/** The cited pages, most citations first, with each one's share of all of them (0–1). */
export function citedPages(ai: AiPerformance | null): { page: string; citations: number; share: number }[] {
  const rows = [...(ai?.pages?.rows ?? [])].sort((a, b) => b.citations - a.citations);
  const total = rows.reduce((s, r) => s + r.citations, 0);
  return rows.map((r) => ({ page: r.page, citations: r.citations, share: total > 0 ? r.citations / total : 0 }));
}

/** "5 Sep to 3 Dec", or "dates not given" for a file that carries none. */
export const rangeWords = (range: DateWindow | null): string => (range ? windowWords(range) : "dates not given");

/* ── states ──────────────────────────────────────────────────────────────── */

const BING_STATES = new Set(["not_connected", "bad_key", "no_site", "no_permission", "throttled", "failed"]);

/**
 * What a Bing route's answer is: its data, a Bing state the page explains (not connected, no site …), or
 * a problem (Google failed, no answer). Bing's states carry `state`; Search Console's errors don't.
 */
export function readAnswer<T>(ok: boolean, json: unknown): { data: T } | { state: BingStateAnswer } | { problem: { code: string | null; message: string | null } } {
  const body = (json && typeof json === "object" && !Array.isArray(json) ? json : null) as Record<string, unknown> | null;
  if (body && typeof body.state === "string" && BING_STATES.has(body.state)) {
    const state = body.state as BingStateAnswer["state"];
    return { state: { ...(body as unknown as BingStateAnswer), state, error: state, message: typeof body.message === "string" ? body.message : "" } };
  }
  if (ok && body && !body.error) return { data: body as T };
  return { problem: { code: typeof body?.error === "string" ? body.error : null, message: typeof body?.message === "string" ? body.message : null } };
}

/* ── CSV ─────────────────────────────────────────────────────────────────── */

type Cell = string | number;

export function queriesCsv(bing: BingMetricsResponse, both: SearchMetricsResponse | null): { headers: string[]; rows: Cell[][] } {
  return {
    headers: ["Query", "Bing clicks", "Bing impressions", "Bing CTR", "Bing position", "Bing click position", "Previous Bing clicks", "Google clicks", "Google position"],
    rows: bing.topQueries.map((q) => {
      const g = mergedQuery(both, q.query)?.parts.google ?? null;
      return [q.query, q.clicks, q.impressions, percent(q.ctr), position(q.position), position(q.clickPosition), q.previous.clicks, g ? g.clicks : "", g?.position != null ? Number(g.position.toFixed(1)) : ""];
    }),
  };
}

export function pagesCsv(bing: BingMetricsResponse): { headers: string[]; rows: Cell[][] } {
  return {
    headers: ["Page", "Clicks", "Impressions", "CTR", "Position", "Click position", "Previous clicks"],
    rows: bing.topPages.map((p) => [p.page, p.clicks, p.impressions, percent(p.ctr), position(p.position), position(p.clickPosition), p.previous.clicks]),
  };
}

export function issuesCsv(bing: BingMetricsResponse): { headers: string[]; rows: Cell[][] } {
  return {
    headers: ["URL", "HTTP code", "Issues", "Inbound links"],
    rows: bing.crawlIssues.map((i) => [i.url, i.httpCode, i.issues.join("; "), i.inLinks]),
  };
}

export function citationsCsv(ai: AiPerformance): { headers: string[]; rows: Cell[][] } {
  return {
    headers: ["Grounding query", "Intent", "Topic", "Citations", "Citation share"],
    rows: (ai.queries?.rows ?? []).map((q) => [q.query, q.intent, q.topic, q.citations, q.share === null ? "" : percent(q.share, 1)]),
  };
}
