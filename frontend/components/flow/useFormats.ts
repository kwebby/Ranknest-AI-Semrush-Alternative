"use client";

import { useCallback, useEffect, useState } from "react";
import { ask } from "./ask";
import type { BrandFormat } from "./types";

interface Loaded {
  property: string | null;
  formats: BrandFormat[];
  problem: string | null;
}

/**
 * The property's content formats (its Brand Voice), or why they couldn't be loaded. A problem is never
 * the same as having none, and one property's formats never show for another.
 */
export function useFormats(property: string | null): { formats: BrandFormat[]; problem: string | null; reload: () => void } {
  const [loaded, setLoaded] = useState<Loaded>({ property: null, formats: [], problem: null });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!property) return;
    let cancelled = false;
    void ask<{ formats?: BrandFormat[] }>(`/api/brand/formats?property=${encodeURIComponent(property)}`, "Try again.").then(({ data, problem }) => {
      if (!cancelled) setLoaded({ property, formats: data?.formats ?? [], problem: problem === undefined ? null : `The content formats couldn’t be loaded. ${problem}` });
    });
    return () => {
      cancelled = true;
    };
  }, [property, attempt]);
  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  return property && loaded.property === property ? { formats: loaded.formats, problem: loaded.problem, reload } : { formats: [], problem: null, reload };
}
