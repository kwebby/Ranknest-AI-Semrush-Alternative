"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ReviewsProgress, ReviewsReply } from "@/lib/local/reviews/types";

/**
 * A business's pulled reviews (merged), its competitors to pull, and pulls being collected.
 *
 * While a pull is out it asks how it's going: every 3 seconds for the first minute (Priority and the sample come
 * back fast), then every 15. That ask is small (`&progress=1`: statuses only, no reviews), and the reviews are
 * loaded again only when a pull finishes. Asking is free; the server only collects what was already paid for.
 */
export function useReviews(businessId: string) {
  const [reply, setReply] = useState<ReviewsReply | null>(null);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  /** When the reviews were loaded, so every number on the page is worked out for the same moment. */
  const [at, setAt] = useState(() => Date.now());
  const since = useRef<number | null>(null);
  /** The reply on the page now, for comparing a progress answer with. */
  const current = useRef<ReviewsReply | null>(null);
  useEffect(() => {
    current.current = reply;
  }, [reply]);
  const url = `/api/local/reviews?business=${encodeURIComponent(businessId)}`;

  const load = useCallback(async () => {
    try {
      const res = await fetch(url, { cache: "no-store" });
      const json = (await res.json().catch(() => ({}))) as Partial<ReviewsReply> & { error?: string; message?: string };
      if (!res.ok || !Array.isArray(json.sets)) throw new Error(json.message ?? json.error ?? `HTTP ${res.status}`);
      setReply(json as ReviewsReply);
      setAt(Date.now());
      setProblem(null);
    } catch (err) {
      setProblem(`Couldn't load the reviews: ${(err as Error).message}`);
    } finally {
      setLoading(false);
    }
  }, [url]);

  /** The small ask: new statuses go on the page; a finished pull loads the reviews again. */
  const check = useCallback(async () => {
    try {
      const res = await fetch(`${url}&progress=1`, { cache: "no-store" });
      const json = (await res.json().catch(() => ({}))) as Partial<ReviewsProgress>;
      if (!res.ok || !Array.isArray(json.active)) throw new Error(`HTTP ${res.status}`);
      const progress = json as ReviewsProgress;
      const was = current.current;
      if (!was) return;
      const still = new Set(progress.active.map((a) => a.id));
      const finished = was.active.some((a) => !still.has(a.id)) || (progress.lastId !== null && progress.lastId !== was.last?.id);
      if (finished) await load();
      else setReply((r) => (r ? { ...r, active: progress.active } : r));
    } catch {
      // A missed ask is tried again at the next one.
    }
  }, [url, load]);

  useEffect(() => {
    void load();
  }, [load]);

  const running = (reply?.active.length ?? 0) > 0;
  useEffect(() => {
    if (!running) {
      since.current = null;
      return;
    }
    since.current ??= Date.now();
    const wait = Date.now() - since.current < 60_000 ? 3_000 : 15_000;
    const t = setTimeout(() => void check(), wait);
    return () => clearTimeout(t);
  }, [running, reply, check]);

  return { reply, loading, problem, at, reload: load };
}
