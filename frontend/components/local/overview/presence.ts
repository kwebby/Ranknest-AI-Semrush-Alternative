/**
 * "Your local presence over time": what the Overview's timeline steps through, and what was true at each
 * step. Pure and client-safe: the page fetches (free GETs only) and passes the data in; the tests call
 * these directly.
 *
 * Steps are the finished map grid scans, review pulls and AI checks (work done within half an hour is one
 * step). At a step:
 *  - the map and the map numbers are the chosen keyword's newest scan finished by then;
 *  - "Named by AI" is the newest AI check finished by then;
 *  - the rating and review count are rebuilt from the reviews' own dates (a review posted after the step
 *    didn't exist yet), anchored to Google's figures from the newest pull. That works for any date the
 *    pulls cover without a hole; before that it's unknown, not guessed.
 */

import type { QuestionHistory } from "@/lib/local/ai/history";
import { ENGINE_LABEL, type AiEngine } from "@/lib/local/ai/types";
import { rankAt } from "@/lib/local/grid/metrics";
import type { ScanPoint, Tracking, TrackedKeyword } from "@/lib/local/grid/tracking";
import type { GridPointData } from "@/lib/local/grid/types";
import type { Coverage } from "@/lib/local/reviews/types";
import type { LocalRunKind, LocalRunSummary } from "@/lib/local/types";
import { asOf, countWords, stepsOf, type TimelineStep } from "../timeline/timeline";

/** The work the timeline steps through. */
export const STEP_KINDS: readonly LocalRunKind[] = ["grid", "reviews", "ai"];
export const STEP_WORDS: Record<string, [string, string]> = { grid: ["scan", "scans"], reviews: ["review pull", "review pulls"], ai: ["AI check", "AI checks"] };

export interface PresenceEvent {
  at: string;
  kind: LocalRunKind;
  runId: string;
  label: string;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The finished runs the timeline shows, each at the time it finished. */
export function eventsOf(runs: readonly LocalRunSummary[]): PresenceEvent[] {
  return runs
    .filter((r) => r.status === "done" && STEP_KINDS.includes(r.kind))
    .map((r) => ({ at: r.finishedAt ?? r.createdAt, kind: r.kind, runId: r.id, label: r.label }));
}

export function presenceSteps(runs: readonly LocalRunSummary[]): TimelineStep<PresenceEvent>[] {
  return stepsOf(eventsOf(runs));
}

/** "2 scans, 1 review pull" for a step. */
export const stepWords = (step: TimelineStep<PresenceEvent>): string => countWords(step.items.map((i) => i.kind), STEP_WORDS);

/** The keyword's newest finished scan at or before `at`. */
export function scanAsOf(keyword: TrackedKeyword | null | undefined, at: string | number): ScanPoint | null {
  return keyword ? asOf(keyword.scans, at) : null;
}

export const keywordOf = (tracking: Tracking | null, keyword: string | null): TrackedKeyword | null =>
  (tracking && keyword ? tracking.keywords.find((k) => same(k.keyword, keyword)) : null) ?? null;

/** The keyword the panel starts on: the one with the most history (most scans), then the one scanned last. */
export function defaultKeyword(tracking: Tracking | null): string | null {
  const scanned = (tracking?.keywords ?? []).filter((k) => k.scans.length);
  if (!scanned.length) return null;
  return [...scanned].sort((a, b) => b.scans.length - a.scans.length || Date.parse(b.scans[0].at) - Date.parse(a.scans[0].at))[0].keyword;
}

/** Every scan the timeline can show (each keyword's newest as of each step), newest first, at most `max`. */
export function scansNeeded(tracking: Tracking | null, steps: readonly Pick<TimelineStep, "at">[], max = 60): string[] {
  const out: string[] = [];
  for (const k of tracking?.keywords ?? []) {
    const ids = new Set<string>();
    if (k.scans[0]) ids.add(k.scans[0].runId);
    for (const s of steps) {
      const scan = asOf(k.scans, s.at);
      if (scan) ids.add(scan.runId);
    }
    out.push(...ids);
  }
  return out.slice(0, max);
}

/* ───────────────────────────── AI ───────────────────────────── */

export interface AiState {
  runId: string;
  at: string;
  share: number | null;
  mentioned: number | null;
  answers: number | null;
}

/** The newest finished AI check at or before `at`, from its run summary. */
export function aiAsOf(runs: readonly LocalRunSummary[], at: string | number): AiState | null {
  const checks = runs.filter((r) => r.kind === "ai" && r.status === "done");
  const r = asOf(checks, at, (c) => c.finishedAt ?? c.createdAt);
  if (!r) return null;
  const s = r.summary ?? {};
  return { runId: r.id, at: r.finishedAt ?? r.createdAt, share: num(s.share), mentioned: num(s.mentioned), answers: num(s.answers) };
}

export interface EngineShare {
  checkId: string;
  at: string;
  engine: AiEngine;
  named: number;
  answered: number;
  /** named ÷ answered, or null when the engine didn't answer. */
  share: number | null;
}

/** Each check's share of answers naming the business, per engine, from the question history. */
export function engineShares(history: QuestionHistory | null): EngineShare[] {
  if (!history) return [];
  const out: EngineShare[] = [];
  history.checks.forEach((check, c) => {
    for (const engine of check.engines) {
      let named = 0, answered = 0;
      for (const row of history.rows) {
        const e = row.cells[c]?.engines.find((x) => x.engine === engine);
        if (!e) continue;
        if (e.state === "named" || e.state === "not named") answered++;
        if (e.state === "named") named++;
      }
      out.push({ checkId: check.id, at: check.at, engine, named, answered, share: answered ? named / answered : null });
    }
  });
  return out;
}

export const engineLabel = (e: AiEngine): string => ENGINE_LABEL[e] ?? e;

/* ───────────────────────────── reviews ───────────────────────────── */

export interface ReviewsBase {
  /** Google's figures at the newest pull. */
  rating: number | null;
  reviewsCount: number | null;
  reviews: readonly { at: string | null; rating: number | null }[];
  coverage: Coverage;
}

export interface ReviewsState {
  /** Reviews Google showed by then. */
  count: number | null;
  /** The rating then, to two decimals (Google shows one). */
  rating: number | null;
}

const mean = (xs: number[]): number | null => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);

/**
 * The review count and rating as of `at`, rebuilt from the reviews pulled. Null parts when the pulls
 * don't reach back that far without a hole (there may be reviews between then and what was pulled).
 */
export function reviewsAsOf(base: ReviewsBase | null, at: string | number): ReviewsState {
  if (!base) return { count: null, rating: null };
  const when = typeof at === "number" ? at : Date.parse(at);
  const covered = base.coverage.complete || (base.coverage.since !== null && Date.parse(base.coverage.since) <= when);
  if (!covered) return { count: null, rating: null };
  const timed = base.reviews.filter((r) => r.at && Number.isFinite(Date.parse(r.at)));
  const after = timed.filter((r) => Date.parse(r.at!) > when);
  const before = timed.filter((r) => Date.parse(r.at!) <= when);
  const total = base.reviewsCount ?? base.reviews.length;
  const count = Math.max(0, total - after.length);
  if (!count) return { count: 0, rating: null };
  const ratings = (list: typeof timed) => list.map((r) => r.rating).filter((v): v is number => v !== null);
  const all = mean(ratings(timed)), then = mean(ratings(before));
  // Google's rating now, moved by how much the reviews up to then differ from all of them.
  const anchor = base.rating ?? all;
  const rating = anchor === null ? null : then === null || all === null ? anchor : Math.max(1, Math.min(5, anchor + (then - all)));
  return { count, rating: rating === null ? null : Math.round(rating * 100) / 100 };
}

/* ───────────────────────────── where you win ───────────────────────────── */

export interface WinBands {
  points: number;
  first: number;
  /** 2nd or 3rd. */
  top3: number;
  mid: number;
  low: number;
  none: number;
}

export const WIN_BANDS = [
  { key: "first", word: "#1" },
  { key: "top3", word: "2–3" },
  { key: "mid", word: "4–10" },
  { key: "low", word: "11–20" },
  { key: "none", word: "Not in the top 20" },
] as const;

/** How many of a scan's points put the business at #1, 2–3, 4–10, 11–20 or nowhere. Points without a result count for none. */
export function winBands(points: readonly Pick<GridPointData, "cids">[], cid: string): WinBands {
  const b: WinBands = { points: 0, first: 0, top3: 0, mid: 0, low: 0, none: 0 };
  for (const p of points) {
    const r = rankAt(p, cid);
    if (r === undefined) continue;
    b.points++;
    if (r === null) b.none++;
    else if (r === 1) b.first++;
    else if (r <= 3) b.top3++;
    else if (r <= 10) b.mid++;
    else b.low++;
  }
  return b;
}
