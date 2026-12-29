"use client";

/**
 * The Overview's timeline and what it shows at each step, shared by its tabs: Summary (the map and the
 * moving tiles) and Trends (the charts' cursor) step together. All read from free GETs (./useOverviewData);
 * the map's scans are fetched once each.
 */

import { useEffect, useMemo, useState } from "react";
import type { LocalBusiness, LocalRunSummary } from "@/lib/local/types";
import { stepLabels } from "../timeline/timeline";
import { useTimeline } from "../timeline/useTimeline";
import type { PresenceAt } from "./PresencePanel";
import { aiAsOf, defaultKeyword, keywordOf, presenceSteps, reviewsAsOf, scanAsOf, scansNeeded, stepWords } from "./presence";
import { useOverviewData } from "./useOverviewData";

export function usePresence(business: LocalBusiness, runs: LocalRunSummary[]) {
  const steps = useMemo(() => presenceSteps(runs), [runs]);
  const version = steps.length ? steps[steps.length - 1].at : "";
  const data = useOverviewData(business.id, version);
  const tl = useTimeline(steps.length);
  const [chosen, setKeyword] = useState<string | null>(null);
  const keyword = chosen ?? defaultKeyword(data.tracking);
  const tracked = keywordOf(data.tracking, keyword);
  const labels = useMemo(() => stepLabels(steps), [steps]);
  const details = useMemo(() => steps.map(stepWords), [steps]);
  // Months and "now" are counted up to the moment the page opened.
  const [today] = useState(() => Date.now());
  const base = useMemo(() => (data.reviews ? { rating: data.reviews.rating, reviewsCount: data.reviews.reviewsCount, reviews: data.reviews.reviews, coverage: data.reviews.coverage } : null), [data.reviews]);

  const { need } = data;
  useEffect(() => {
    need(scansNeeded(data.tracking, steps));
  }, [data.tracking, steps, need]);

  // Every step's state, oldest first (the tiles' small lines read them all); with no steps, where things stand now.
  const series: PresenceAt[] = useMemo(() => {
    if (!steps.length) return [{ at: null, label: "Now", scan: tracked?.scans[0] ?? null, ai: aiAsOf(runs, today), reviews: reviewsAsOf(base, today) }];
    return steps.map((s, i) => ({ at: s.at, label: labels[i], scan: scanAsOf(tracked, s.at), ai: aiAsOf(runs, s.at), reviews: reviewsAsOf(base, s.at) }));
  }, [steps, labels, tracked, runs, base, today]);

  const index = Math.min(tl.index, series.length - 1);
  const now = series[index];
  const before = index > 0 ? series[index - 1] : null;
  const shownFrom = tl.previous !== null && tl.previous !== index ? (series[tl.previous] ?? null) : null;
  const mapData = now.scan ? (data.scans[now.scan.runId] ?? null) : null;
  const fromData = shownFrom?.scan && shownFrom.scan.runId !== now.scan?.runId ? (data.scans[shownFrom.scan.runId] ?? null) : null;
  const keywords = (data.tracking?.keywords ?? []).filter((k) => k.scans.length).map((k) => k.keyword);
  const domain: [string, string] | null = steps.length ? [steps[0].at, steps[steps.length - 1].at] : null;

  return { steps, tl, labels, details, data, today, keyword, keywords, setKeyword, series, index, now, before, mapData, fromData, loadingScan: !!now.scan && !mapData, cursor: now.at, domain };
}

export type Presence = ReturnType<typeof usePresence>;
