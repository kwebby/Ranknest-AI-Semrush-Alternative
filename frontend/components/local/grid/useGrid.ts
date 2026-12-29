"use client";

/**
 * Loading grid scans for the Local pages. Finished scans never change, so they're kept for the session;
 * a running one is polled until it ends.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { GridRunData } from "@/lib/local/grid/types";
import type { LocalRun, LocalRunSummary } from "@/lib/local/types";

type GridRun = LocalRun<GridRunData>;

const finished = new Map<string, GridRun>();

export async function fetchGridRun(id: string): Promise<GridRun | null> {
  const kept = finished.get(id);
  if (kept) return kept;
  const res = await fetch(`/api/local/grid/${encodeURIComponent(id)}`, { cache: "no-store" });
  if (!res.ok) return null;
  const { run } = (await res.json()) as { run?: GridRun };
  if (!run || !run.data || !Array.isArray(run.data.points)) return null;
  if (run.status !== "running") finished.set(id, run);
  return run;
}

/** The business's grid scans, newest first (the server settles any a restart left first). */
export function useGridRuns(businessId: string) {
  const [runs, setRuns] = useState<LocalRunSummary[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      const res = await fetch(`/api/local/grid?business=${encodeURIComponent(businessId)}`, { cache: "no-store" });
      const json = (await res.json()) as { runs?: LocalRunSummary[]; error?: string };
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      setRuns(json.runs ?? []);
      setProblem(null);
    } catch (err) {
      setProblem((err as Error).message);
      setRuns((r) => r ?? []);
    }
  }, [businessId]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { runs, problem, reload };
}

/** One scan with its points; polled while it runs. `onEnd` is called once when a polled scan finishes. */
export function useGridRun(id: string | null, onEnd?: () => void) {
  const [run, setRun] = useState<GridRun | null>(() => (id ? (finished.get(id) ?? null) : null));
  const [loading, setLoading] = useState(false);
  const end = useRef(onEnd);
  end.current = onEnd;
  useEffect(() => {
    if (!id) {
      setRun(null);
      return;
    }
    let live = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let wasRunning = false;
    setRun((r) => (r && r.id === id ? r : (finished.get(id) ?? null)));
    const load = async () => {
      setLoading(true);
      const got = await fetchGridRun(id).catch(() => null);
      if (!live) return;
      setLoading(false);
      if (got) setRun(got);
      if (got?.status === "running") {
        wasRunning = true;
        timer = setTimeout(load, got.data.queue === "live" ? 1200 : 2500);
      } else if (wasRunning) end.current?.();
    };
    void load();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [id]);
  return { run: run && run.id === id ? run : null, loading };
}

/** Several finished scans (for history thumbnails and comparing), loaded as they're asked for. */
export function useGridRunsData(ids: string[]): Record<string, GridRun> {
  const [got, setGot] = useState<Record<string, GridRun>>(() => Object.fromEntries(ids.flatMap((i) => (finished.has(i) ? [[i, finished.get(i)!]] : []))));
  const key = ids.join(",");
  useEffect(() => {
    let live = true;
    for (const id of key ? key.split(",") : []) {
      if (got[id]) continue;
      void fetchGridRun(id).then((run) => {
        if (live && run) setGot((g) => ({ ...g, [id]: run }));
      });
    }
    return () => {
      live = false;
    };
    // `got` is read only to skip what's loaded already.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return got;
}

/** The business's latest spot checks, with their results. */
export function useSpots(businessId: string) {
  const [spots, setSpots] = useState<GridRun[]>([]);
  const reload = useCallback(async () => {
    try {
      const res = await fetch(`/api/local/spot?business=${encodeURIComponent(businessId)}`, { cache: "no-store" });
      const json = (await res.json()) as { runs?: GridRun[] };
      if (res.ok) setSpots(json.runs ?? []);
    } catch {
      /* the map still works without them */
    }
  }, [businessId]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { spots, reloadSpots: reload };
}
