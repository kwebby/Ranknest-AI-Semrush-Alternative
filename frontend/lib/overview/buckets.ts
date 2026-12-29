/**
 * Fold GA4's default channel groups into the eight buckets the dashboard's Traffic Overview reads.
 *
 * Channels are matched by their exact GA4 names (lower-cased), never by substring: the old
 * `includes("ai")` test ran before the paid one and filed "Paid Search", "Paid Shopping" and
 * "Affiliates" under AI, because those names contain the letters "ai". So total, organic, direct,
 * referral, social and paid are GA4's own channel numbers — the tiles match GA4 and the Referrals
 * report — and an unknown or new channel goes to `other`.
 *
 * `ai` is what the rest of the app calls AI traffic (lib/ga/report, the AI Traffic report): GA4's
 * own "AI Assistant" channel, or — when larger — the AI Traffic report's count, which adds the AI
 * sources lib/ga/sources recognises that GA4 did not label (none were before 2026-05-13, and
 * Perplexity, you.com, poe.com and others still aren't). GA4 files those under Referral, so `ai`
 * can overlap `referral`, exactly as the AI Traffic page says its totals do; every other bucket
 * adds up to `total` with GA4's AI Assistant channel.
 *
 * Pure, so the tests can check it without Google.
 */

import type { GaBrandedSourceRow, GaChannelRow } from "@/lib/ga/report";

export type TrafficBuckets = {
  total: number;
  organic: number;
  direct: number;
  referral: number;
  social: number;
  ai: number;
  paid: number;
  other: number;
};

/** GA4's default channel group names (lower-cased) for each bucket; anything else is "other". */
const CHANNEL_BUCKET: Record<string, Exclude<keyof TrafficBuckets, "total">> = {
  direct: "direct",
  "organic search": "organic",
  referral: "referral",
  "organic social": "social",
  "ai assistant": "ai",
  "paid search": "paid",
  "paid social": "paid",
  "paid shopping": "paid",
  "paid video": "paid",
  "paid other": "paid",
  display: "paid",
  "cross-network": "paid",
};

/**
 * `ai` is the AI Traffic report's own source list (GaReport.ai: GA4's label and our pattern,
 * each source's full sessions). Absent (an older cached report) leaves AI as GA4's
 * AI Assistant channel alone.
 */
export function bucketChannels(channels: readonly GaChannelRow[], ai: readonly Pick<GaBrandedSourceRow, "sessions">[] = []): TrafficBuckets {
  const buckets: TrafficBuckets = { total: 0, organic: 0, direct: 0, referral: 0, social: 0, ai: 0, paid: 0, other: 0 };
  for (const row of channels) {
    const sessions = Number(row.sessions) || 0;
    buckets.total += sessions;
    buckets[CHANNEL_BUCKET[row.channel.trim().toLowerCase()] ?? "other"] += sessions;
  }
  const detected = ai.reduce((sum, row) => sum + (Number(row.sessions) || 0), 0);
  buckets.ai = Math.max(buckets.ai, detected);
  return buckets;
}
