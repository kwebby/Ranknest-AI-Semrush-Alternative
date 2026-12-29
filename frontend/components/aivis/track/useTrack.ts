"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useProperty } from "@/components/providers/PropertyProvider";
import type { RunSummary, TrendPoint, VisPlatform, VisRun, VisSet } from "@/lib/geo/visibility/types";

/**
 * The AI Visibility tracking state every tab reads: the header property (the only property
 * selector), the analysis target (the property's own site, or a competitor typed into the shell —
 * `?target=` keeps it linkable), the keyword set, the newest run and its live summary.
 *
 * While a run is sending or collecting, it polls every few seconds so the progress line and the
 * report fill in as answers arrive; it stops polling once the run is finished, stopped or paused.
 *
 * The report is the whole set by default (the latest result of every keyword × platform across its
 * runs); `?run=<id>` looks at one run instead, and travels with every report call and tab link.
 */

export interface TrackOverview {
  property: string | null;
  scope: string;
  ownTarget: string;
  target: string;
  own: boolean;
  gsc: boolean;
  dfs: boolean;
  set: VisSet | null;
  sets: { id: string; target: string; own: boolean; count: number; updatedAt: string }[];
  /** `results`: answers the run still holds (0 = all replaced by later checks). */
  runs: (VisRun & { cited: number | null; share: number | null; results?: number })[];
  latest: (VisRun & { phase: string | null; counts: Record<string, number>; remaining?: { checks: number; total: number; byPlatform: Partial<Record<string, number>> } }) | null;
  summary: RunSummary | null;
  trend: TrendPoint[];
  /** What the report shows: the whole set (and what it covers), or one picked run. */
  view?:
    | {
        mode: "set";
        coverage: { keywords: number; runs: number; firstAt: string | null; latestAt: string | null } | null;
        platforms: VisPlatform[];
        /** Keywords counted as checked whose results an older version cleared (nothing to show). */
        noResult?: number;
      }
    | { mode: "run"; runId: string };
  /** Mentions your checks found (cited or named); `fresh` = not in the saved AI mentions database report. */
  mentions?: { total: number; fresh: number; own?: number; database: boolean } | null;
  /** Earlier checks are still being brought in (the first read after an update). */
  catchingUp?: boolean;
}

export const ACTIVE = new Set(["posting", "running", "stopping"]);

export function useTrack() {
  const { selected, loading: propertyLoading } = useProperty();
  const params = useSearchParams();
  const target = (params.get("target") ?? "").trim();
  // One run picked on the report ("This run only"); none = the whole set.
  const run = (params.get("run") ?? "").trim();
  const property = selected?.siteUrl ?? "";
  const [data, setData] = useState<TrackOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  /** "property=…&target=…" plus extras, for every track API call. */
  const qs = useCallback(
    (extra: Record<string, string | number | undefined | null> = {}) => {
      const sp = new URLSearchParams();
      if (property) sp.set("property", property);
      if (target) sp.set("target", target);
      if (run) sp.set("run", run);
      for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== null && v !== "") sp.set(k, String(v));
      return sp.toString();
    },
    [property, target, run],
  );

  const reload = useCallback(async () => {
    const id = ++seq.current;
    try {
      const res = await fetch(`/api/geo/ai-visibility/track?${qs()}`, { cache: "no-store" });
      const json = await res.json();
      if (id !== seq.current) return;
      if (!res.ok) {
        setError(json?.message ?? "Could not load AI Visibility.");
      } else {
        setError(null);
        setData(json as TrackOverview);
      }
    } catch {
      if (id === seq.current) setError("Could not reach the app's server.");
    } finally {
      if (id === seq.current) setLoading(false);
    }
  }, [qs]);

  useEffect(() => {
    if (propertyLoading) return;
    setLoading(true);
    void reload();
  }, [propertyLoading, reload]);

  const active = !!data?.latest && ACTIVE.has(data.latest.status);
  // Also while earlier checks are being brought in, so the report fills in as they arrive.
  const catchingUp = !!data?.catchingUp;
  useEffect(() => {
    if (!active && !catchingUp) return;
    const timer = setInterval(() => void reload(), catchingUp ? 2500 : 4000);
    return () => clearInterval(timer);
  }, [active, catchingUp, reload]);

  /** Links between tabs keep the target and the picked run; `extra` adds to the query ("" drops a key). */
  const href = useCallback(
    (path: string, extra: Record<string, string> = {}) => {
      const sp = new URLSearchParams();
      if (target) sp.set("target", target);
      if (run) sp.set("run", run);
      for (const [k, v] of Object.entries(extra)) {
        if (v) sp.set(k, v);
        else sp.delete(k);
      }
      const q = sp.toString();
      return q ? `${path}?${q}` : path;
    },
    [target, run],
  );

  return useMemo(
    () => ({ property, target, run, data, loading: loading || propertyLoading, error, reload, qs, href, active }),
    [property, target, run, data, loading, propertyLoading, error, reload, qs, href, active],
  );
}

export type Track = ReturnType<typeof useTrack>;

/** Fetch a track API path with the property/target query; throws the server's message. */
export async function trackFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string; message?: string };
  if (!res.ok) {
    const err = new Error(json?.message || json?.error || `HTTP ${res.status}`) as Error & { code?: string; detail?: unknown };
    err.code = json?.error;
    err.detail = json;
    throw err;
  }
  return json;
}
