/**
 * The runtime virality scorer.
 *
 * Multiplying every lift together would contradict the study's own data, so five rules apply:
 *
 *  1. USE THE TIER. Every lift was fitted WITHIN follower tiers, and the effects are much larger
 *     under 25K followers (single_line +169.5% vs +74.4%).
 *  2. SATURATE PENALTIES. Measured marginal damage of stacking is -9.1%, then -1.6%, then -2.0%.
 *     Multiplying independent penalties contradicts that, so the largest penalty carries full
 *     weight and each subsequent one carries 0.2.
 *  3. CAP THE POSITIVE STACK. The only two measured synergy pairs gained +0.14 and +0.22 over
 *     the best solo factor, so the positive multiplier is capped at bestSingle x 1.25.
 *  4. DE-DUPLICATE OVERLAPPING DETECTORS. Only the strongest member of a family applies.
 *  5. TWO READOUTS. Rules invert by metric, so reach and saves are scored separately.
 *
 * Pure and synchronous — no I/O, no dependencies. Client-safe.
 */

import { X_MODEL } from "./model.data";
import { detectFeatures, FAMILIES } from "./features";
import type {
  XBand,
  XDraftInput,
  XFactor,
  XLane,
  XPopulation,
  XScore,
} from "./types";

const pct = (lift: number): number => 1 + lift / 100;

/** Follower count decides the population. Never guessed — an unknown count uses the small-account
 *  stratum, which is the safer default for this audience. */
export function populationFor(followers: number | null | undefined): XPopulation {
  return (followers ?? 0) >= 25_000 ? "analysis" : "sub25k";
}

/**
 * Bands are PERCENTILES of the index across the real corpus, not absolute cut-points.
 *
 * The index does not centre on 1.0 — the sub-25K reach median is 2.27, because most winning
 * posts carry several positive features at once. An earlier absolute scale put 6,476 of 6,518
 * real posts in "Strong" and none in "Weak" or "Poor", which told the user nothing.
 *
 * These compare a draft against posts that ALREADY went viral. "Poor" means weak among
 * winners; it does not predict failure, and the UI must not imply that it does.
 */
function band(index: number, population: XPopulation, lane: XLane): XBand {
  const c = X_MODEL.calibration?.[population]?.[lane];
  if (!c) return index >= 1 ? "Average" : "Weak";
  if (index >= c.p75) return "Strong";
  if (index >= c.p50) return "Average";
  if (index >= c.p25) return "Weak";
  return "Poor";
}

export function scoreDraft(
  input: XDraftInput,
  opts: { followers?: number | null; lane?: XLane } = {},
): XScore {
  const lane: XLane = opts.lane ?? "reach";
  const population = populationFor(opts.followers);
  const model = X_MODEL.populations[population];

  const present = detectFeatures(input);
  const byKey = new Map(model.features.map((f) => [f.key, f]));

  // Rule 5: read the column for the lane being scored. A feature with no measured bookmark
  // effect is simply absent from the saves lane rather than being treated as neutral-but-known.
  const liftOf = (key: string): number | null => {
    const f = byKey.get(key);
    if (!f) return null;
    const v = lane === "reach" ? f.reachLift : f.savesLift;
    return typeof v === "number" ? v : null;
  };

  // Rule 4: within a family, only the strongest measured member applies.
  const superseded = new Map<string, string>();
  for (const members of Object.values(FAMILIES)) {
    const active = members.filter((m) => present.has(m) && liftOf(m) !== null);
    if (active.length < 2) continue;
    const winner = active.reduce((a, b) =>
      Math.abs(liftOf(b)!) > Math.abs(liftOf(a)!) ? b : a,
    );
    for (const m of active) if (m !== winner) superseded.set(m, winner);
  }

  const factors: XFactor[] = [];
  const positives: number[] = [];
  const negatives: number[] = [];

  for (const key of present) {
    const f = byKey.get(key);
    const lift = liftOf(key);
    if (!f || lift === null) continue;

    const beaten = superseded.get(key);
    const applied = !beaten;
    factors.push({
      key,
      label: f.label,
      lift,
      applied,
      supersededBy: beaten,
      n: f.n,
      ciLow: f.ciLow,
      ciHigh: f.ciHigh,
      savesP: f.savesP ?? null,
      tiersPositive: f.tiersPositive,
      tiersTotal: f.tiersTotal,
      origin: "corpus",
    });
    if (!applied) continue;

    const ratio = pct(lift);
    if (ratio >= 1) positives.push(ratio);
    else negatives.push(ratio);
  }

  // Rule 3: cap the positive stack just above the best single factor.
  let positiveMultiplier = 1;
  if (positives.length) {
    const product = positives.reduce((a, b) => a * b, 1);
    const best = Math.max(...positives);
    positiveMultiplier = Math.min(product, best * 1.25);
  }

  // Rule 2: saturate penalties — full weight on the worst, 0.2 on each additional one.
  let negativeMultiplier = 1;
  if (negatives.length) {
    const logs = negatives.map((r) => Math.log(r)).sort((a, b) => a - b); // most negative first
    const weighted = logs.reduce((sum, l, i) => sum + l * (i === 0 ? 1 : 0.2), 0);
    negativeMultiplier = Math.exp(weighted);
  }

  const index = positiveMultiplier * negativeMultiplier;

  // Strongest effect first, so the panel leads with what actually moved the number.
  factors.sort((a, b) => {
    if (a.applied !== b.applied) return a.applied ? -1 : 1;
    return Math.abs(b.lift) - Math.abs(a.lift);
  });

  return {
    lane,
    index,
    band: band(index, population, lane),
    factors,
    flags: [],
    population,
    modelVersion: X_MODEL.modelVersion,
    limitation: X_MODEL.limitation,
  };
}

/** Both lanes at once — what the UI renders, since the trade-off IS the finding. */
export function scoreBothLanes(
  input: XDraftInput,
  opts: { followers?: number | null } = {},
): { reach: XScore; saves: XScore } {
  return {
    reach: scoreDraft(input, { ...opts, lane: "reach" }),
    saves: scoreDraft(input, { ...opts, lane: "saves" }),
  };
}
