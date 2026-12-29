"use client";

import { useCallback, useEffect, useState } from "react";
import type { BusinessPatch, LocalBusiness, LocalRunSummary } from "@/lib/local/types";

/** One business and its runs (without their data), loaded by id, with `save` for its fields. */
export function useBusiness(id: string) {
  const [business, setBusiness] = useState<LocalBusiness | null>(null);
  const [runs, setRuns] = useState<LocalRunSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const res = await fetch(`/api/local/businesses/${encodeURIComponent(id)}`, { cache: "no-store" });
      if (res.status === 404) {
        setBusiness(null);
        return;
      }
      const json = (await res.json()) as { business?: LocalBusiness; runs?: LocalRunSummary[]; error?: string };
      if (!res.ok || !json.business) throw new Error(json.error ?? `HTTP ${res.status}`);
      setBusiness(json.business);
      setRuns(json.runs ?? []);
      setProblem(null);
    } catch (err) {
      setProblem((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const save = useCallback(
    async (patch: BusinessPatch): Promise<boolean> => {
      const res = await fetch(`/api/local/businesses/${encodeURIComponent(id)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
      const json = (await res.json().catch(() => ({}))) as { business?: LocalBusiness; error?: string };
      if (!res.ok || !json.business) {
        setProblem(json.error ?? "Couldn't save it.");
        return false;
      }
      setBusiness(json.business);
      return true;
    },
    [id],
  );

  return { business, runs, loading, problem, reload, save };
}
