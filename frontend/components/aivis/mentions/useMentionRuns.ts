"use client";

import { useCallback, useEffect, useState } from "react";
import { useProperty } from "@/components/providers/PropertyProvider";
import type { MentionExtras, MentionRunInfo } from "@/lib/geo/mentions/types";

const NONE: MentionExtras = { brands: null, history: [] };

/** The last "Get every mention" run of a domain, its brands and its months. Free: it only reads. */
export function useMentionRuns(domain: string) {
  const { selected } = useProperty();
  const property = selected?.siteUrl ?? "";
  const [state, setState] = useState<{ last: MentionRunInfo | null; extras: MentionExtras; dfs: boolean; loaded: boolean }>({ last: null, extras: NONE, dfs: true, loaded: false });
  const load = useCallback(async () => {
    if (!domain) return;
    const sp = new URLSearchParams({ target: domain });
    if (property) sp.set("property", property);
    try {
      const res = await fetch(`/api/geo/ai-visibility/mentions?${sp}`, { cache: "no-store" });
      const json = await res.json();
      if (res.ok) setState({ last: json.last ?? null, extras: json.extras ?? NONE, dfs: !!json.dfs, loaded: true });
      else setState((s) => ({ ...s, loaded: true }));
    } catch {
      setState((s) => ({ ...s, loaded: true }));
    }
  }, [domain, property]);
  useEffect(() => {
    setState({ last: null, extras: NONE, dfs: true, loaded: false });
    void load();
  }, [load]);
  return { ...state, reload: load, property };
}

export type MentionRuns = ReturnType<typeof useMentionRuns>;
