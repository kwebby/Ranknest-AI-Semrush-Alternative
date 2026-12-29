/**
 * Types for the X virality scorer.
 *
 * Two readouts, never one. Every rule in the corpus inverts by metric — `single_line` is
 * +169.5% reach but -32.4% saves; `ext_link` is -22.8% reach but positive on bookmarks — so a
 * single blended number would hide the trade-off the user is actually making. The UI picks a
 * lane and scores for that lane.
 *
 * Client-safe: pure data + pure functions, no I/O.
 */

/** Which fitted population applies. Chosen by the owner's follower count, never guessed. */
export type XPopulation = "sub25k" | "analysis";

/** What the user is optimising for. Drives which lift column is read. */
export type XLane = "reach" | "saves";

export type XBand = "Strong" | "Average" | "Weak" | "Poor";

/** One fitted feature, already gated at build time. Percentages, not ratios. */
export interface XFeature {
  key: string;
  label: string;
  reachLift: number;
  savesLift: number | null;
  n: number;
  prevalencePct: number;
  /** Bootstrap CI on the LIKES lift. There is no bookmarks CI in the corpus. */
  ciLow: number;
  ciHigh: number;
  /** BH-adjusted p for the bookmarks effect, which is all the corpus offers for saves. */
  savesP: number | null;
  tiersUsed: number | null;
  /** How many follower tiers the effect held in — the strongest reproducibility signal here. */
  tiersPositive: number;
  tiersTotal: number;
}

export interface XPopulationModel {
  population: string;
  nPopulation: number;
  baselineMedianLikes: number;
  baselineMedianBookmarks: number;
  features: XFeature[];
}

export interface XModel {
  modelVersion: string;
  corpusN: number | null;
  corpusCreators: number | null;
  corpusDateRange: string | null;
  /** Ships verbatim wherever a number from this model is rendered. Not optional. */
  limitation: string;
  populations: Record<string, XPopulationModel>;
  hourCurveUtc: { hour: number; medianLikes: number | null; liftPct: number | null; n: number | null }[];
  /**
   * Percentile cut-points of the scorer's own index, measured across the real corpus per
   * population and lane. Bands are relative to posts that ALREADY went viral, so a low band
   * means "weak among winners", not "will fail".
   */
  calibration: Record<string, Record<string, { n: number; p25: number; p50: number; p75: number; p90: number }>>;
}

/**
 * Where a factor came from. Corpus and the user's own posts have DIFFERENT baselines — the
 * corpus is winners-only, the user's timeline has no floor — so they are never pooled into one
 * number, only listed side by side.
 */
export type FactorOrigin = "corpus" | "your-posts" | "house-rule";

export interface XFactor {
  key: string;
  label: string;
  /** Percentage lift for the lane being scored. */
  lift: number;
  applied: boolean;
  /** False when a stronger member of the same family won, so the UI can explain the omission. */
  supersededBy?: string;
  n: number;
  /** Only meaningful in the reach lane — the CI was fitted on likes. */
  ciLow: number;
  ciHigh: number;
  /** Populated in the saves lane instead of a CI. */
  savesP: number | null;
  tiersPositive: number;
  tiersTotal: number;
  origin: FactorOrigin;
}

/** A rule with no measured backing. Shown in a visually separate lane, always labelled. */
export interface XFlag {
  key: string;
  label: string;
  detail: string;
  severity: "info" | "warn";
  origin: FactorOrigin;
}

export interface XScore {
  lane: XLane;
  index: number;
  band: XBand;
  factors: XFactor[];
  flags: XFlag[];
  population: XPopulation;
  modelVersion: string;
  /** Rendered by the UI. Never optional, never truncated. */
  limitation: string;
}

/** What the detectors see. Media and thread state cannot be read from text alone. */
export interface XDraftInput {
  text: string;
  /** Native attachments. An external link is NOT media. */
  mediaCount?: number;
  /** True when this is the opener of a multi-post thread. */
  isThread?: boolean;
  /** Expanded outbound URLs with X's own t.co self-links already removed. */
  externalUrls?: string[];
}
