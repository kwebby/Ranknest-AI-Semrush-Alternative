"use client";

/**
 * What the Overview's charts read, all free: the tracked keywords' scan history, the merged reviews, the AI
 * checks' question history, and the grid scans the map steps through (each fetched once, a few at a time).
 * Read when the page opens and again when a finished run appears; nothing is asked on a timer.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { QuestionHistory } from "@/lib/local/ai/history";
import type { Tracking } from "@/lib/local/grid/tracking";
import type { GridRunData } from "@/lib/local/grid/types";
import type { ReviewSet, ReviewsReply } from "@/lib/local/reviews/types";

async function json<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: "no-store" });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string; message?: string };
  if (!res.ok) throw new Error(body.message ?? body.error ?? `HTTP ${res.status}`);
  return body;
}

export interface OverviewData {
  tracking: Tracking | null;
  /** The business's own merged reviews; null when none were pulled, undefined while loading. */
  reviews: ReviewSet | null | undefined;
  history: QuestionHistory | null;
  /** Grid scans with their points, by run id. */
  scans: Record<string, GridRunData>;
  loading: boolean;
  problem: string | null;
  /** Fetches these scans (the ones not fetched or asked for yet). */
  need: (ids: readonly string[]) => void;
}

/** At most this many scans are fetched at once. */
const AT_ONCE = 3;

export function useOverviewData(businessId: string, version: string): OverviewData {
  const [tracking, setTracking] = useState<Tracking | null>(null);
  const [reviews, setReviews] = useState<ReviewSet | null | undefined>(undefined);
  const [history, setHistory] = useState<QuestionHistory | null>(null);
  const [scans, setScans] = useState<Record<string, GridRunData>>({});
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  const asked = useRef(new Set<string>());
  const queue = useRef<string[]>([]);
  const active = useRef(0);
  const live = useRef(true);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  useEffect(() => {
    let on = true;
    const b = encodeURIComponent(businessId);
    setLoading(true);
    Promise.allSettled([
      json<Tracking>(`/api/local/tracking?business=${b}`),
      json<ReviewsReply>(`/api/local/reviews?business=${b}`),
      json<{ history?: QuestionHistory }>(`/api/local/ai?business=${b}`),
    ]).then(([t, r, a]) => {
      if (!on) return;
      if (t.status === "fulfilled") setTracking(t.value);
      if (r.status === "fulfilled") setReviews(r.value.sets?.find((s) => s.own) ?? null);
      else setReviews(null);
      if (a.status === "fulfilled") setHistory(a.value.history ?? null);
      const failed = [t, r, a].filter((x): x is PromiseRejectedResult => x.status === "rejected");
      setProblem(failed.length ? `Some history couldn't be read: ${String(failed[0].reason?.message ?? failed[0].reason)}` : null);
      setLoading(false);
    });
    return () => {
      on = false;
    };
  }, [businessId, version]);

  const pump = useCallback(() => {
    while (active.current < AT_ONCE && queue.current.length) {
      const id = queue.current.shift()!;
      active.current++;
      json<{ run?: { data?: GridRunData } }>(`/api/local/grid/${encodeURIComponent(id)}`)
        .then((j) => {
          const data = j.run?.data;
          if (live.current && data && Array.isArray(data.points)) setScans((s) => ({ ...s, [id]: data }));
        })
        .catch(() => undefined)
        .finally(() => {
          active.current--;
          if (live.current) pump();
        });
    }
  }, []);

  const need = useCallback(
    (ids: readonly string[]) => {
      let added = false;
      for (const id of ids) {
        if (asked.current.has(id)) continue;
        asked.current.add(id);
        queue.current.push(id);
        added = true;
      }
      if (added) pump();
    },
    [pump],
  );

  return { tracking, reviews, history, scans, loading, problem, need };
}
