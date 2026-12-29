"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { LocalRun } from "@/lib/local/types";

/**
 * A paid check's page data (keyword gaps, AI visibility): loads `GET <url>&run=<id>`, and while the
 * check on screen is running, follows it through GET /api/local/runs/<id> (free) until it finishes,
 * then loads the page data again so the lists and totals catch up.
 */
export function useCheck<R extends { run: LocalRun<unknown> | null }>(url: string) {
  const [reply, setReply] = useState<R | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  const asked = useRef(0);

  const load = useCallback(
    async (id: string | null, extra = "") => {
      const n = ++asked.current;
      try {
        const res = await fetch(`${url}${id ? `&run=${encodeURIComponent(id)}` : ""}${extra}`, { cache: "no-store" });
        const json = (await res.json().catch(() => ({}))) as R & { error?: string; message?: string };
        if (!res.ok) throw new Error(json.message ?? json.error ?? `HTTP ${res.status}`);
        if (n !== asked.current) return;
        setReply(json);
        setProblem(null);
      } catch (err) {
        if (n === asked.current) setProblem((err as Error).message);
      } finally {
        if (n === asked.current) setLoading(false);
      }
    },
    [url],
  );

  useEffect(() => {
    void load(runId);
  }, [load, runId]);

  const running = reply?.run?.status === "running" ? reply.run.id : null;
  useEffect(() => {
    if (!running) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    // Quick at first (Live answers and Labs lists come in seconds), then every 5 s for a queue that takes minutes.
    let wait = 1500;
    const tick = async () => {
      try {
        const res = await fetch(`/api/local/runs/${encodeURIComponent(running)}`, { cache: "no-store" });
        const json = (await res.json().catch(() => ({}))) as { run?: LocalRun<unknown> };
        if (stop) return;
        if (json.run) {
          const fresh = json.run;
          setReply((r) => (r && r.run?.id === fresh.id ? { ...r, run: fresh } : r));
          if (fresh.status !== "running") {
            void load(fresh.id);
            return;
          }
        }
      } catch {
        // The next tick tries again.
      }
      wait = Math.min(5000, wait + 500);
      if (!stop) timer = setTimeout(tick, wait);
    };
    timer = setTimeout(tick, wait);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [running, load]);

  /** Show another check (null: the newest). */
  const show = useCallback((id: string | null) => {
    setLoading(true);
    setRunId(id);
  }, []);

  return { reply, loading, problem, show, reload: (extra = "") => load(runId ?? reply?.run?.id ?? null, extra), setProblem };
}
