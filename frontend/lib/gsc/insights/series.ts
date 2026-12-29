/**
 * Daily series for a handful of keywords or pages — the sparklines under the dashboard's insight
 * cards — in as few Search Console calls as possible.
 *
 * Grouping by query or page is the expensive kind of request in Google's load limits, so the
 * featured items share ONE call per dimension: ["query","date"] (or ["page","date"]) filtered by
 * an RE2 expression `^(term1|term2|…)$`, about 20 terms to a call. Google does not document a
 * maximum expression length, so a batch also stops short of 3,500 characters. If Google rejects
 * an expression (400), that batch falls back to one `equals` call per term. A day Google returns
 * nothing for means nobody saw the result that day: it is filled with zero, not left out.
 *
 * The fetcher is passed in, so tests drive the batching and the fallback without Google.
 */

import type { SeriesRequest } from "@/lib/gsc/google";
import type { SearchAnalyticsRow } from "@/lib/gsc/types";
import { addDays } from "./compute";

export type SeriesFetcher = (req: SeriesRequest) => Promise<SearchAnalyticsRow[]>;

export const MAX_TERMS_PER_CALL = 20;
export const MAX_REGEX_CHARS = 3500;
/** Per-term fallback calls in flight at once. */
const FALLBACK_CONCURRENCY = 3;

export interface DailySeries {
  dates: string[];
  clicks: number[];
  impressions: number[];
  /** null on a day with no impressions: there is no position to report. */
  position: (number | null)[];
}

/** RE2's metacharacters, escaped so a keyword like "c++ (2026)?" matches itself and nothing else. */
export function re2Escape(term: string): string {
  return term.replace(/[\\.+*?()|[\]{}^$]/g, "\\$&");
}

/** One anchored alternation: an exact match on any of the terms. */
export function anchoredAlternation(terms: string[]): string {
  return `^(${terms.map(re2Escape).join("|")})$`;
}

/**
 * Terms split into regex batches: at most `maxTerms` each, and short enough that the anchored
 * expression stays under `maxChars`. A term too long to fit even alone gets a batch of its own
 * (it will be asked for with `equals`).
 */
export function batchTerms(terms: string[], maxTerms = MAX_TERMS_PER_CALL, maxChars = MAX_REGEX_CHARS): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  let length = 4; // "^(" + ")$"
  for (const term of terms) {
    const cost = re2Escape(term).length + (current.length ? 1 : 0);
    if (current.length && (current.length >= maxTerms || length + cost > maxChars)) {
      batches.push(current);
      current = [];
      length = 4;
    }
    current.push(term);
    length += re2Escape(term).length + (current.length > 1 ? 1 : 0);
  }
  if (current.length) batches.push(current);
  return batches;
}

/** Every day from `start` to `end`, inclusive. */
export function dayRange(start: string, end: string): string[] {
  const out: string[] = [];
  for (let day = start; day <= end && out.length < 1000; day = addDays(day, 1)) out.push(day);
  return out;
}

/** [term, date] rows into one zero-filled series per term, over `dates`. */
export function zeroFill(rows: SearchAnalyticsRow[], terms: string[], dates: string[]): Map<string, DailySeries> {
  const index = new Map(dates.map((d, i) => [d, i]));
  const out = new Map<string, DailySeries>();
  for (const term of terms) {
    out.set(term, {
      dates,
      clicks: dates.map(() => 0),
      impressions: dates.map(() => 0),
      position: dates.map(() => null),
    });
  }
  for (const row of rows) {
    const [term = "", date = ""] = row.keys ?? [];
    const series = out.get(term);
    const i = index.get(date);
    if (!series || i === undefined) continue;
    series.clicks[i] += row.clicks ?? 0;
    series.impressions[i] += row.impressions ?? 0;
    series.position[i] = (row.impressions ?? 0) > 0 ? (row.position ?? null) : series.position[i];
  }
  return out;
}

/** True for Google refusing the request itself (a 400) — the only failure a smaller request can fix. */
function isRejected(err: unknown): boolean {
  const status = (err as { status?: unknown } | null)?.status;
  if (typeof status === "number") return status === 400;
  return /failed: 400\b/.test(err instanceof Error ? err.message : String(err));
}

export interface SeriesResult {
  series: Map<string, DailySeries>;
  /** Google calls made. */
  calls: number;
  /** Terms asked for one by one because a regex was rejected or too long. */
  fallbackTerms: number;
  /** Terms with no series: their call failed for a reason other than a rejected expression. */
  failed: string[];
}

/**
 * Daily series for `terms` over `window`, zero-filled. A batch that fails for any reason other
 * than a rejected expression is reported in `failed` and left out — retrying it as 20 single
 * calls would only add load to a property Google is already refusing.
 */
export async function fetchDailySeries(
  fetcher: SeriesFetcher,
  dimension: "query" | "page",
  terms: string[],
  window: { startDate: string; endDate: string },
  opts: { maxTerms?: number; maxChars?: number } = {},
): Promise<SeriesResult> {
  const unique = [...new Set(terms.filter((t) => typeof t === "string" && t.length > 0))];
  const dates = dayRange(window.startDate, window.endDate);
  const rows: SearchAnalyticsRow[] = [];
  const failed: string[] = [];
  const ok = new Set<string>();
  let calls = 0;
  let fallbackTerms = 0;
  const maxChars = opts.maxChars ?? MAX_REGEX_CHARS;

  const one = async (term: string): Promise<void> => {
    calls++;
    try {
      rows.push(...(await fetcher({ dimension, operator: "equals", expression: term, ...window })));
      ok.add(term);
    } catch {
      failed.push(term);
    }
  };
  const fallback = async (batch: string[]): Promise<void> => {
    fallbackTerms += batch.length;
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < batch.length) await one(batch[cursor++]);
    };
    await Promise.all(Array.from({ length: Math.min(FALLBACK_CONCURRENCY, batch.length) }, worker));
  };

  for (const batch of batchTerms(unique, opts.maxTerms ?? MAX_TERMS_PER_CALL, maxChars)) {
    const expression = anchoredAlternation(batch);
    if (expression.length > maxChars) {
      await fallback(batch);
      continue;
    }
    calls++;
    try {
      rows.push(...(await fetcher({ dimension, operator: "includingRegex", expression, ...window })));
      for (const t of batch) ok.add(t);
    } catch (err) {
      if (isRejected(err)) await fallback(batch);
      else failed.push(...batch);
    }
  }

  const series = zeroFill(rows, [...ok], dates);
  return { series, calls, fallbackTerms, failed };
}
