"use client";

import { useCallback, useState } from "react";
import type { BrandUsed } from "@/lib/brand/used";
import { siteRefusal } from "@/lib/gsc/refusal";
import type { AiModeLanguageCheck } from "@/lib/serp/aimode-types";
import type { SerpAnalysis as SerpAnalysisData, SerpReport, SerpRequest } from "@/lib/serp/types";

/**
 * The SERP Analyzer's requests.
 *
 * Results are memoised in a module-level Map keyed by engine|keyword|location|language
 * so flipping back to a query you already ran is instant and costs no API credits.
 * The cache deliberately outlives the component (it is not React state).
 *
 * An analysis is written in the selected property's Brand Voice, so it's also kept by property, and one
 * property's never shows for another. The property is read when an analysis starts. Changing it never
 * starts one.
 */

interface CacheEntry {
  report?: SerpReport;
  /** Each analysis, by the property whose Brand Voice it was written with. NO_BRAND's can show for any. */
  analyses?: Record<string, SerpAnalysisData>;
}
const NO_BRAND = "";

export const CACHE = new Map<string, CacheEntry>();

export const cacheKey = (engine: string, keyword: string, location: string, language: string, device?: string) =>
  `${engine}|${keyword.trim().toLowerCase()}|${location}|${language}${engine === "ai_mode" ? `|${device ?? "desktop"}` : ""}`;

/** What GET /api/serp/ai-mode answers before an AI Mode run (free). */
export interface AiModeCheck {
  configured: boolean;
  language: AiModeLanguageCheck;
  price: number;
  priceChecked: string;
  saved: { id: string; at: string } | null;
}

/** Shared fallback so a failed analysis still renders the panel with a note: the route's own words when it refused the property. */
function failedAnalysis(report: SerpReport, json?: unknown): SerpAnalysisData {
  return {
    engine: report.engine,
    keyword: report.keyword,
    intent: "",
    summary: "",
    facts: [],
    relatedKeywords: [],
    topicIdeas: [],
    social: [],
    model: "none",
    note: siteRefusal(json) ?? "Analysis failed — please retry.",
  };
}

export function useSerp() {
  const [report, setReport] = useState<SerpReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The route's own words for an error worth showing as is (an unsupported AI Mode language). */
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<SerpAnalysisData | null>(null);
  const [analyzing, setAnalyzing] = useState(false);

  const fetchSerp = useCallback(async (req: SerpRequest): Promise<SerpReport | null> => {
    const key = cacheKey(req.engine, req.keyword, req.locationName, req.languageCode, req.device);
    const hit = CACHE.get(key);
    setErrorMessage(null);
    if (hit?.report) {
      setError(null);
      setReport(hit.report);
      // analyze() shows the one kept for the property selected now.
      setAnalysis(null);
      return hit.report;
    }

    setLoading(true);
    setError(null);
    setReport(null);
    setAnalysis(null);
    try {
      const res = await fetch("/api/serp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(req),
      });
      const json = await res.json();
      if (json && !json.error) {
        setReport(json);
        CACHE.set(key, { ...(CACHE.get(key) ?? {}), report: json });
        return json;
      }
      setError(json?.error ?? "fetch_failed");
      // The route's own words: an unsupported language's explanation, or DataForSEO's reason for a failure.
      if (typeof json?.message === "string") setErrorMessage(json.message);
      return null;
    } catch {
      setError("fetch_failed");
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  /** `getProperty` gives the property selected, once the list has loaded (null: none). */
  const analyze = useCallback(async (rep: SerpReport, getProperty: () => Promise<string | null> = async () => null) => {
    const key = cacheKey(rep.engine, rep.keyword, rep.locationName, rep.languageCode, rep.device);
    // Busy before it waits for the property, so a second press can't start another.
    setAnalyzing(true);
    setAnalysis(null);
    try {
      const property = await getProperty();
      const kept = CACHE.get(key)?.analyses;
      const hit = kept?.[property ?? NO_BRAND] ?? kept?.[NO_BRAND];
      if (hit) {
        setAnalysis(hit);
        return;
      }
      const res = await fetch("/api/serp/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ report: rep, property }),
      });
      const json = await res.json();
      if (json && !json.error) {
        setAnalysis(json);
        const entry = CACHE.get(key);
        CACHE.set(key, { ...entry, analyses: { ...entry?.analyses, [property ?? NO_BRAND]: json } });
      } else {
        setAnalysis(failedAnalysis(rep, json));
      }
    } catch {
      setAnalysis(failedAnalysis(rep));
    } finally {
      setAnalyzing(false);
    }
  }, []);

  const reset = useCallback(() => {
    setReport(null);
    setAnalysis(null);
    setError(null);
  }, []);

  /**
   * A saved run shown as it was saved (its analysis too) — free, nothing is fetched again. `brand` is
   * whose Brand Voice its analysis has. An older run doesn't say (undefined), so its analysis is shown
   * but never kept for later.
   */
  const showSaved = useCallback((rep: SerpReport, saved: SerpAnalysisData | null, brand?: BrandUsed) => {
    setError(null);
    setErrorMessage(null);
    setReport(rep);
    setAnalysis(saved);
    CACHE.set(cacheKey(rep.engine, rep.keyword, rep.locationName, rep.languageCode, rep.device), { report: rep, ...(saved && brand !== undefined ? { analyses: { [brand ?? NO_BRAND]: saved } } : {}) });
  }, []);

  /** An error found before anything ran (the free AI Mode check), in its own words. */
  const fail = useCallback((code: string, message: string | null) => {
    setReport(null);
    setAnalysis(null);
    setError(code);
    setErrorMessage(message);
  }, []);

  return { report, loading, error, errorMessage, analysis, analyzing, fetchSerp, analyze, reset, showSaved, fail };
}
