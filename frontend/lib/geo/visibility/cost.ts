/**
 * Cost math for AI Visibility tracking: the one cost card (exact keyword count × platforms × price,
 * and the total), the side-by-side "Top N" / "All N keywords" totals the user compares before
 * choosing, and the balance refusal.
 *
 * Client-safe: the keywords page recomputes both totals live as platforms, queue or count change;
 * the server recomputes the same numbers from the same functions before it spends.
 */

import {
  GOOGLE_AI_MODE_PRICE,
  GOOGLE_AI_OVERVIEW_CHECK_PRICE,
  LABS_PRICE,
  llmAnswerRange,
  LLM_SCRAPER_PRICE,
  labsRankedKeywordsCost,
  roundUsd,
  usd,
  type QueuePrices,
} from "@/lib/dataforseo/prices";
import { PLATFORM_LABEL, type VisPlatform, type VisQueue } from "./types";

const FLAT: Partial<Record<VisPlatform, QueuePrices>> = {
  ai_mode: GOOGLE_AI_MODE_PRICE,
  ai_overview: GOOGLE_AI_OVERVIEW_CHECK_PRICE,
  chatgpt: LLM_SCRAPER_PRICE,
  gemini: LLM_SCRAPER_PRICE,
};

/**
 * The price quoted per check: the flat queued price, or — Claude and Perplexity, one LLM Responses
 * answer each, billed at the model's own unlisted price on top of DataForSEO's fee — the HIGH end of
 * that model family's per-answer range (prices.ts llmAnswerRange), with its low end for the range a
 * card shows, flagged so the card says "estimate". No model named: the cheapest family, which is
 * the one the run picks by default (models.ts).
 */
export function unitPrice(platform: VisPlatform, queue: VisQueue, model?: string | null): { price: number; low: number; estimate: boolean; tier?: string } {
  const flat = FLAT[platform];
  if (flat) return { price: flat[queue], low: flat[queue], estimate: false };
  const r = llmAnswerRange(platform === "perplexity" ? "perplexity" : "claude", model);
  return { price: r.high, low: r.low, estimate: true, tier: r.tier };
}

export interface CostLine {
  platform: VisPlatform;
  /** Checks that will be sent (keywords minus the ones this platform skips or already has a result for). */
  checks: number;
  /** Keywords of the run not sent here: this platform already has their result (the next batch). */
  already?: number;
  unit: number;
  total: number;
  estimate: boolean;
  /** Estimates only: the low end per answer and in all, and the model asked. */
  unitLow?: number;
  totalLow?: number;
  model?: string;
}

export interface RunEstimate {
  keywords: number;
  platforms: VisPlatform[];
  queue: VisQueue;
  lines: CostLine[];
  checks: number;
  /** Labs Ranked Keywords fetched for this run (competitor sets), included in `total`. */
  labs: { keywords: number; calls: number; cost: number } | null;
  total: number;
  /** The low end when some of it is an estimate (Claude / Perplexity); `total` is the high end. */
  low: number;
  /** Some of `total` is an estimate (Claude / Perplexity). */
  estimated: boolean;
}

/**
 * Keywords × platforms × price. `skipped[platform]` is how many of those keywords that platform
 * will not be sent (a language it does not answer in): skipped checks are never charged.
 * `already[platform]`: keywords not sent there because that platform already has their result — a
 * keyword checked on three of four platforms costs one check.
 */
export function estimateRun(input: {
  keywords: number;
  platforms: VisPlatform[];
  queue: VisQueue;
  skipped?: Partial<Record<VisPlatform, number>>;
  already?: Partial<Record<VisPlatform, number>>;
  labsKeywords?: number;
  /** The model each answer platform asks (Claude / Perplexity). */
  models?: Partial<Record<VisPlatform, string>>;
}): RunEstimate {
  const keywords = Math.max(0, Math.floor(input.keywords));
  const lines: CostLine[] = input.platforms.map((platform) => {
    const model = input.models?.[platform];
    const { price, low, estimate } = unitPrice(platform, input.queue, model);
    const already = Math.max(0, input.already?.[platform] ?? 0);
    const checks = Math.max(0, keywords - Math.max(0, input.skipped?.[platform] ?? 0) - already);
    return {
      platform,
      checks,
      ...(already ? { already } : {}),
      unit: price,
      total: roundUsd(checks * price),
      estimate,
      ...(estimate ? { unitLow: low, totalLow: roundUsd(checks * low), ...(model ? { model } : {}) } : {}),
    };
  });
  const labsCount = Math.max(0, Math.floor(input.labsKeywords ?? 0));
  const labs = labsCount ? { keywords: labsCount, calls: Math.ceil(labsCount / 1000), cost: labsRankedKeywordsCost(labsCount) } : null;
  const checks = lines.reduce((s, l) => s + l.checks, 0);
  const total = roundUsd(lines.reduce((s, l) => s + l.total, 0) + (labs?.cost ?? 0));
  const low = roundUsd(lines.reduce((s, l) => s + (l.totalLow ?? l.total), 0) + (labs?.cost ?? 0));
  return { keywords, platforms: [...input.platforms], queue: input.queue, lines, checks, labs, total, low, estimated: lines.some((l) => l.estimate && l.checks > 0) };
}

/** Per keyword, all the selected platforms: "$0.0048 per keyword". */
export const perKeyword = (platforms: VisPlatform[], queue: VisQueue): number =>
  roundUsd(platforms.reduce((s, p) => s + unitPrice(p, queue).price, 0));

const queueWord = (q: VisQueue) => (q === "priority" ? "Priority" : "Standard");

/** "$0.48", or "$0.68–$10.48 (estimate)" when Claude or Perplexity is in it. */
export function totalText(est: Pick<RunEstimate, "total" | "low" | "estimated">): string {
  return est.estimated && est.low < est.total ? `${usd(est.low)}–${usd(est.total)} (estimate)` : usd(est.total);
}

/** "Top 100 keywords · 4 platforms · Standard — $0.48" — the option line both choices show. */
export function optionLine(label: string, est: RunEstimate): string {
  const n = est.platforms.length;
  return `${label} · ${n} platform${n === 1 ? "" : "s"} · ${queueWord(est.queue)} — ${totalText(est)}`;
}

/**
 * The approval card's text: exact count × platforms × price, each platform's line, the total, and
 * what is skipped. The user approves this and nothing else.
 */
export function costCardText(est: RunEstimate, opts: { target: string; skippedTotal?: number; balance?: number | null }): { title: string; lines: string[]; detail: string } {
  const n = est.platforms.length;
  // Some keywords skip a platform that already has their result: the count of checks says what is paid.
  const partly = est.lines.some((l) => l.already);
  const checks = partly ? ` (${est.checks.toLocaleString("en-US")} check${est.checks === 1 ? "" : "s"})` : "";
  const title = `Check ${est.keywords.toLocaleString("en-US")} keyword${est.keywords === 1 ? "" : "s"}${checks} for ${opts.target} on ${n} AI platform${n === 1 ? "" : "s"} · ${est.estimated ? `up to ${usd(est.total)}` : usd(est.total)}, ${queueWord(est.queue)} queue`;
  const lines = est.lines.map((l) => {
    const already = l.already ? ` (${l.already.toLocaleString("en-US")} already checked there, not sent)` : "";
    return l.estimate
      ? `${PLATFORM_LABEL[l.platform]}${l.model ? ` (${l.model})` : ""}: ${l.checks.toLocaleString("en-US")} × ${usd(l.unitLow ?? l.unit)}–${usd(l.unit)} per answer (estimate) = ${usd(l.totalLow ?? l.total)}–${usd(l.total)}${already}`
      : `${PLATFORM_LABEL[l.platform]}: ${l.checks.toLocaleString("en-US")} × ${usd(l.unit)} = ${usd(l.total)}${already}`;
  });
  if (est.labs) {
    lines.unshift(
      `Keyword list (DataForSEO Labs): ${est.labs.calls} call${est.labs.calls === 1 ? "" : "s"} × ${usd(LABS_PRICE.perTask)} + ${est.labs.keywords.toLocaleString("en-US")} × ${usd(LABS_PRICE.perItem)} = ${usd(est.labs.cost)}`,
    );
  }
  const extra = [
    opts.skippedTotal ? `${opts.skippedTotal.toLocaleString("en-US")} check${opts.skippedTotal === 1 ? "" : "s"} skipped (language not supported), not charged.` : "",
    est.estimated
      ? "Claude and Perplexity are billed at the model's own price, which DataForSEO does not list: you approve the high end, and the run pauses before it could cost more than 1.25 × that."
      : "",
    opts.balance != null ? `DataForSEO balance: ${usd(opts.balance)}.` : "",
    "The real cost DataForSEO reports is shown when the run finishes.",
  ].filter(Boolean);
  return { title, lines, detail: [...lines, `Total: ${totalText(est)}`, ...extra].join("\n") };
}

/** Refuse a run the balance cannot cover. null balance = could not be read (the caller decides). */
export function balanceCovers(balance: number | null, total: number): { ok: boolean; short: number } {
  if (balance == null) return { ok: true, short: 0 };
  const short = roundUsd(total - balance);
  return { ok: short <= 0, short: Math.max(0, short) };
}

/**
 * The run's spending ceiling: an answer that could take the run past this many times what the user
 * approved is not sent — the run pauses, and Continue asks again with the new price.
 */
export const BUDGET_SLACK = 1.25;
