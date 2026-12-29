"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useProperty } from "@/components/providers/PropertyProvider";
import { NO_ANSWER, problemFrom, type Problem } from "@/lib/gsc/ask";
import { noteSiteError } from "@/lib/siteData";
import type { BingStateAnswer } from "@/lib/bing/types";
import { readAnswer } from "./bing";

/**
 * Loads one of the engine-aware routes for the selected site (GET /api/bing/metrics, GET
 * /api/search/metrics?engine=…), like lib/hooks/useSiteQuery, with one difference: a Bing state
 * (not connected, no Bing site for this property, a bad key, throttled …) comes back as `state`, with
 * the route's own answer, so the page can say what to do. Anything else that fails is a `problem`.
 *
 *   - What it returns is always the selected site's, and only the newest request's answer counts.
 *   - When a refresh fails for a reason that could pass, this site's last data stays, with `problem`
 *     or `state` beside it.
 *   - `refresh()` asks with force=1 (fetch from Bing again), `reload()` asks again as it is (to pick up
 *     pages that arrived in the background), `retry()` starts over.
 *
 * `urlFor` null: nothing is asked (yet).
 */

interface Held<T> {
  site: string;
  url: string;
  data: T | null;
  state: BingStateAnswer | null;
  problem: Problem | null;
}

export interface BingRoute<T> {
  data: T | null;
  state: BingStateAnswer | null;
  problem: Problem | null;
  /** Nothing has answered for this site and request yet. */
  loading: boolean;
  refreshing: boolean;
  refresh: () => void;
  reload: () => void;
  retry: () => void;
}

/** What a site's request answered, as data, a Bing state or a problem. */
export async function askBing<T>(url: string, otherwise: string): Promise<Omit<Held<T>, "site" | "url">> {
  let res: Response;
  try {
    res = await fetch(url, { cache: "no-store" });
  } catch {
    return { data: null, state: null, problem: { text: NO_ANSWER, code: null, again: true } };
  }
  const json = (await res.json().catch(() => null)) as unknown;
  const answer = readAnswer<T>(res.ok, json);
  if ("data" in answer) return { data: answer.data, state: null, problem: null };
  if ("state" in answer) return { data: null, state: answer.state, problem: null };
  return { data: null, state: null, problem: problemFrom(json, otherwise) };
}

export function useBingRoute<T extends object>(urlFor: ((site: string) => string) | null, otherwise: string): BingRoute<T> {
  const { selected, loading: propertyLoading } = useProperty();
  const site = selected?.siteUrl ?? null;
  const url = site && urlFor ? urlFor(site) : null;
  const [held, setHeld] = useState<Held<T> | null>(null);
  const [forcing, setForcing] = useState<string | null>(null);
  const latest = useRef(0);

  const load = useCallback(
    async (force: boolean) => {
      if (!site || !url) return;
      const mine = ++latest.current;
      if (force) setForcing(url);
      const answer = await askBing<T>(force ? `${url}&force=1` : url, otherwise);
      if (latest.current !== mine) return;
      noteSiteError(answer.problem?.code, site);
      setHeld((was) => {
        if (answer.data) return { site, url, ...answer };
        // A refresh that hit something passing (throttled, Bing down, no answer) keeps what was shown.
        const passing = answer.problem ? answer.problem.again : answer.state?.state === "throttled" || answer.state?.state === "failed";
        const keep = passing && was?.site === site && was.url === url ? was.data : null;
        return { site, url, ...answer, data: keep };
      });
      setForcing(null);
    },
    [site, url, otherwise],
  );

  useEffect(() => {
    void load(false);
    return () => {
      latest.current += 1;
    };
  }, [load]);

  const answered = !!held && held.url === url;
  return {
    data: answered ? held.data : null,
    state: answered ? held.state : null,
    problem: answered ? held.problem : null,
    loading: url ? !answered : propertyLoading,
    refreshing: !!forcing && forcing === url,
    refresh: () => void load(true),
    reload: () => void load(false),
    retry: () => {
      setHeld(null);
      void load(false);
    },
  };
}
