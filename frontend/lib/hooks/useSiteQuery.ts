"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useProperty } from "@/components/providers/PropertyProvider";
import { askRoute, type Problem } from "@/lib/gsc/ask";
import { noteSiteError } from "@/lib/siteData";

interface Held<T> {
  site: string;
  /** The request it answers. */
  url: string;
  data: T | null;
  problem: Problem | null;
}

/**
 * Loads something about the selected site, and loads it again when the site or the request changes.
 * Nothing is asked until PropertyProvider has settled.
 *
 *   - What it returns is always the selected site's. Another site's data or error is never shown
 *     under its name, not even for a moment, and only the newest request's answer counts.
 *   - An error is never empty data. A first load that fails has no `data` and a `problem`. When a
 *     refresh fails, this site's last data stays with the `problem` beside it: say so on the page
 *     (components/data/NotUpdated). A site the account doesn't have has nothing to show.
 *   - `refresh()` asks with force=1, and `retry()` loads again as if for the first time.
 *
 * `sameSite`: while another request for the same site loads, or if it fails, the last one's data
 * stays (a date range). Without it, each request only ever shows its own.
 */
export function useSiteQuery<T extends object>(urlFor: (site: string) => string, otherwise: string, { sameSite = false } = {}) {
  const { selected, loading: propertyLoading, connected } = useProperty();
  const site = selected?.siteUrl ?? null;
  const url = site ? urlFor(site) : null;
  const [held, setHeld] = useState<Held<T> | null>(null);
  const [forcing, setForcing] = useState<string | null>(null);
  const latest = useRef(0);

  const load = useCallback(
    async (force: boolean) => {
      if (!site || !url) return;
      const mine = ++latest.current;
      setForcing(force ? url : null);
      const { data, problem } = await askRoute<T & { error?: unknown }>(force ? `${url}&force=1` : url, otherwise, {
        cache: "no-store",
        valid: (json) => !json.error,
      });
      if (latest.current !== mine) return;
      noteSiteError(problem?.code, site);
      setHeld((was) => {
        if (!problem) return { site, url, data, problem: null };
        const last = problem.again && was?.site === site && (sameSite || was.url === url) ? was.data : null;
        return { site, url, data: last, problem };
      });
      setForcing(null);
    },
    [site, url, otherwise, sameSite],
  );

  useEffect(() => {
    void load(false);
    return () => {
      latest.current += 1;
    };
  }, [load]);

  const answered = !!held && held.url === url;
  return {
    data: held && (answered || (sameSite && held.site === site)) ? held.data : null,
    problem: answered ? held.problem : null,
    loading: url ? !answered : propertyLoading,
    refreshing: !!forcing && forcing === url,
    refresh: () => void load(true),
    retry: () => {
      setHeld(null);
      void load(false);
    },
    property: selected,
    connected,
  };
}
