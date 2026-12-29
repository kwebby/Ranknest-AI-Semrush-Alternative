"use client";

import { useCallback, useRef, useState } from "react";
import type { DomainOverview, DomainTableResult, DomainTableView } from "@/lib/domain/types";

/**
 * Competitor Analysis' requests.
 *
 * Like the Backlink Analyzer this keeps two module-level caches (overview and per-view
 * table pages) keyed by target|location|language, and prefers a saved report from GET
 * /api/domain before spending a fresh POST. "Re-run" forces the POST.
 */

export interface DomainParams {
  target: string;
  locationName: string;
  languageCode: string;
}

type FilterTriple = [string, string, string | number | boolean];

interface TableOpts {
  limit?: number;
  offset?: number;
  filters?: FilterTriple[];
  orderBy?: string[];
  historicalSerpMode?: string;
  extraKey?: string;
}

export type LoadTable = (view: DomainTableView, opts?: TableOpts) => Promise<DomainTableResult | null>;

/** Keywords a single page ranks for — /api/domain/page-keywords. */
export interface PageKeywordRow {
  keyword: string;
  intent: string;
  position: number;
  volume: number;
  etv: number;
}

const OVERVIEW_CACHE = new Map<string, DomainOverview>();
const TABLE_CACHE = new Map<string, DomainTableResult>();
/** Rows still on their way. Closing a section and opening it again waits for these, and doesn't buy them twice. */
const TABLE_PENDING = new Map<string, Promise<DomainTableResult | null>>();

const overviewKey = (target: string, location: string, language: string) =>
  `${target.trim().toLowerCase()}|${location}|${language}`;
const tableKeyOf = (
  target: string,
  location: string,
  language: string,
  view: string,
  extra = "",
) => `${target.trim().toLowerCase()}|${location}|${language}|${view}|${extra}`;

export function useDomain() {
  const [overview, setOverview] = useState<DomainOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const params = useRef<DomainParams | null>(null);

  const run = useCallback(async (input: DomainParams, opts?: { force?: boolean }) => {
    params.current = input;
    const key = overviewKey(input.target, input.locationName, input.languageCode);

    if (!opts?.force) {
      const hit = OVERVIEW_CACHE.get(key);
      if (hit) {
        setError(null);
        setOverview(hit);
        return hit;
      }
    }

    setLoading(true);
    setError(null);
    setOverview(null);
    setSavedAt(null);
    try {
      // A saved report is preferred unless the user forced a re-run.
      if (!opts?.force) {
        try {
          const saved = await fetch(
            `/api/domain?target=${encodeURIComponent(input.target)}&location=${encodeURIComponent(input.locationName)}&language=${encodeURIComponent(input.languageCode)}`,
            { cache: "no-store" },
          ).then((r) => r.json());
          if (saved?.found && saved.overview) {
            setOverview(saved.overview);
            OVERVIEW_CACHE.set(key, saved.overview);
            setSavedAt(saved.savedAt ?? null);
            return saved.overview as DomainOverview;
          }
        } catch {}
      }

      const res = await fetch("/api/domain", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      const json = await res.json();
      if (json && !json.error) {
        setOverview(json);
        OVERVIEW_CACHE.set(key, json);
        setSavedAt(null);
        return json as DomainOverview;
      }
      setError(json?.error ?? "fetch_failed");
      return null;
    } catch {
      setError("fetch_failed");
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  /** Rehydrates a saved run from the history drawer without hitting the network. */
  const loadReport = useCallback((ov: DomainOverview, at: string | null) => {
    params.current = {
      target: ov.target,
      locationName: ov.locationName,
      languageCode: ov.languageCode,
    };
    setError(null);
    setOverview(ov);
    setSavedAt(at);
    OVERVIEW_CACHE.set(overviewKey(ov.target, ov.locationName, ov.languageCode), ov);
  }, []);

  const loadTable = useCallback<LoadTable>(async (view, opts) => {
    const p = params.current;
    if (!p) return null;
    const key = tableKeyOf(p.target, p.locationName, p.languageCode, view, opts?.extraKey ?? "");
    const hit = TABLE_CACHE.get(key);
    if (hit) return hit;
    const asked = TABLE_PENDING.get(key);
    if (asked) return asked;

    const request = (async () => {
      const res = await fetch("/api/domain/table", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...p,
          view,
          limit: opts?.limit,
          offset: opts?.offset,
          filters: opts?.filters,
          orderBy: opts?.orderBy,
          historicalSerpMode: opts?.historicalSerpMode,
        }),
      });
      const json = await res.json();
      if (json && !json.error) {
        TABLE_CACHE.set(key, json);
        return json as DomainTableResult;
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

  /**
   * Rows this session has already loaded for the report on screen, or null. It never asks for any, so
   * the toolbar's views use it: looking at one can't cost anything.
   */
  const peekTable = useCallback((view: DomainTableView, extraKey = ""): DomainTableResult | null => {
    const p = params.current;
    return p ? (TABLE_CACHE.get(tableKeyOf(p.target, p.locationName, p.languageCode, view, extraKey)) ?? null) : null;
  }, []);

  return { overview, loading, error, savedAt, run, loadReport, loadTable, peekTable, params };
}
