"use client";

import { useCallback, useRef, useState } from "react";
import type { BacklinkMode, BacklinkOverview, BacklinkTableResult, BacklinkTableView } from "@/lib/backlinks/types";

/**
 * The Backlink Analyzer's requests.
 *
 * Two module-level caches outlive the component: PROFILE_CACHE (target|mode → overview
 * + AI verdict) and TABLE_CACHE (…|view|extraKey → one table page). Backlink calls are
 * the most expensive in the product, so returning to a tab must never re-spend credits.
 * A GET to /api/backlinks is tried first on every run so a previously saved report is
 * reused; "Re-run" forces a fresh POST.
 */

export interface BacklinkAnalysis {
  target: string;
  verdict: string;
  strengths: string[];
  risks: string[];
  opportunities: string[];
  model: string;
  note?: string;
}

export interface BacklinkCompareRow {
  domain: string;
  rank: number;
  backlinks: number | null;
  referringDomains: number | null;
  spamScore: number | null;
}

export interface BacklinkParams {
  target: string;
  mode: BacklinkMode;
  includeSubdomains: boolean;
  excludeInternal: boolean;
}

type FilterTriple = [string, string, string | number | boolean];

interface TableOpts {
  limit?: number;
  offset?: number;
  filters?: FilterTriple[];
  orderBy?: string[];
  statusType?: string;
  extraKey?: string;
}

export type LoadTable = (view: BacklinkTableView, opts?: TableOpts) => Promise<BacklinkTableResult | null>;

const PROFILE_CACHE = new Map<
  string,
  { overview?: BacklinkOverview; analysis?: BacklinkAnalysis }
>();
const TABLE_CACHE = new Map<string, BacklinkTableResult>();
/** Rows still on their way. Closing a section and opening it again waits for these, and doesn't buy them twice. */
const TABLE_PENDING = new Map<string, Promise<BacklinkTableResult | null>>();

const profileKey = (target: string, mode: string) => `${mode}|${target.trim().toLowerCase()}`;
const tableKey = (target: string, mode: string, view: string, extra = "") =>
  `${mode}|${target.trim().toLowerCase()}|${view}|${extra}`;

const cacheOverview = (key: string, overview: BacklinkOverview) =>
  PROFILE_CACHE.set(key, { ...(PROFILE_CACHE.get(key) ?? {}), overview });
const cacheAnalysis = (key: string, analysis: BacklinkAnalysis) =>
  PROFILE_CACHE.set(key, { ...(PROFILE_CACHE.get(key) ?? {}), analysis });

export const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : 0);

const failedAnalysis = (target: string): BacklinkAnalysis => ({
  target,
  verdict: "",
  strengths: [],
  risks: [],
  opportunities: [],
  model: "none",
  note: "Analysis failed — please retry.",
});

export const MODES: { key: BacklinkMode; label: string }[] = [
  { key: "domain", label: "Root domain" },
  { key: "subdomain", label: "Subdomain" },
  { key: "url", label: "Exact URL" },
];

export function useBacklinks() {
  const [overview, setOverview] = useState<BacklinkOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<BacklinkAnalysis | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const params = useRef<BacklinkParams | null>(null);

  const run = useCallback(
    async (input: BacklinkParams, opts?: { force?: boolean }) => {
      params.current = input;
      const key = profileKey(input.target, input.mode);

      if (!opts?.force) {
        const hit = PROFILE_CACHE.get(key);
        if (hit?.overview) {
          setError(null);
          setOverview(hit.overview);
          setAnalysis(hit.analysis ?? null);
          return hit.overview;
        }
      }

      setLoading(true);
      setError(null);
      setOverview(null);
      setAnalysis(null);
      setSavedAt(null);
      try {
        // Prefer a previously saved report unless the user forced a re-run.
        if (!opts?.force) {
          try {
            const saved = await fetch(
              `/api/backlinks?target=${encodeURIComponent(input.target)}&mode=${input.mode}`,
              { cache: "no-store" },
            ).then((r) => r.json());
            if (saved?.found && saved.overview) {
              const ov: BacklinkOverview = saved.overview;
              setOverview(ov);
              cacheOverview(key, ov);
              if (saved.analysis) {
                setAnalysis(saved.analysis);
                cacheAnalysis(key, saved.analysis);
              }
              setSavedAt(saved.savedAt ?? null);
              return ov;
            }
          } catch {}
        }

        const res = await fetch("/api/backlinks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        });
        const json = await res.json();
        if (json && !json.error) {
          setOverview(json);
          cacheOverview(key, json);
          setSavedAt(null);
          return json as BacklinkOverview;
        }
        setError(json?.error ?? "fetch_failed");
        return null;
      } catch {
        setError("fetch_failed");
        return null;
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  const analyze = useCallback(async (ov: BacklinkOverview) => {
    const key = profileKey(ov.target, ov.mode);
    const hit = PROFILE_CACHE.get(key);
    if (hit?.analysis) {
      setAnalysis(hit.analysis);
      return;
    }
    setAnalyzing(true);
    setAnalysis(null);
    try {
      const res = await fetch("/api/backlinks/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ overview: ov }),
      });
      const json = await res.json();
      if (json && !json.error) {
        setAnalysis(json);
        cacheAnalysis(key, json);
      } else {
        setAnalysis(failedAnalysis(ov.target));
      }
    } catch {
      setAnalysis(failedAnalysis(ov.target));
    } finally {
      setAnalyzing(false);
    }
  }, []);

  /** Rehydrates a saved run from the history drawer without touching the network. */
  const loadReport = useCallback(
    (ov: BacklinkOverview, an: BacklinkAnalysis | null, at: string | null) => {
      params.current = {
        target: ov.target,
        mode: ov.mode,
        includeSubdomains: true,
        excludeInternal: true,
      };
      const key = profileKey(ov.target, ov.mode);
      setError(null);
      setOverview(ov);
      setAnalysis(an);
      setSavedAt(at);
      cacheOverview(key, ov);
      if (an) cacheAnalysis(key, an);
    },
    [],
  );

  const loadTable = useCallback<LoadTable>(async (view, opts) => {
    const p = params.current;
    if (!p) return null;
    const key = tableKey(p.target, p.mode, view, opts?.extraKey ?? "");
    const hit = TABLE_CACHE.get(key);
    if (hit) return hit;
    const asked = TABLE_PENDING.get(key);
    if (asked) return asked;

    const request = (async () => {
      const res = await fetch("/api/backlinks/table", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...p,
          view,
          limit: opts?.limit,
          offset: opts?.offset,
          filters: opts?.filters,
          orderBy: opts?.orderBy,
          backlinksStatusType: opts?.statusType,
        }),
      });
      const json = await res.json();
      if (json && !json.error) {
        TABLE_CACHE.set(key, json);
        return json as BacklinkTableResult;
      }
      return null;
    })();
    TABLE_PENDING.set(key, request);
    try {
      return await request;
    } finally {
      TABLE_PENDING.delete(key);
    }
  }, []);

  return {
    overview,
    loading,
    error,
    analysis,
    analyzing,
    savedAt,
    run,
    analyze,
    loadReport,
    loadTable,
    params,
  };
}
