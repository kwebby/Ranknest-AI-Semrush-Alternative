"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TrendItem } from "./types";
import type { CacheTab } from "./run-cache";

/**
 * "Show me what I last looked at, and don't spend money redrawing it."
 *
 * Every Trends tab talks to a paid upstream, so a panel must NOT fetch on mount. It reads
 * the cached run instead and sits there until the user actually asks for something new.
 * `hydrating` covers only the local database read, which is why panels can show a cached
 * list almost immediately while a live search would take seconds.
 *
 * Panels call save() after a successful live fetch. Failures are never cached — reopening
 * a tab to a stored error with no way to retry is worse than an empty panel.
 */
export interface CachedState {
  items: TrendItem[];
  query: string;
  params: Record<string, unknown>;
  meta: Record<string, unknown>;
  /** When the cached run was captured; null when nothing is cached yet. */
  cachedAt: string | null;
}

const EMPTY: CachedState = { items: [], query: "", params: {}, meta: {}, cachedAt: null };

export function useCachedRun(tab: CacheTab) {
  const [state, setState] = useState<CachedState>(EMPTY);
  const [hydrating, setHydrating] = useState(true);
  // Guards the first live search from racing the cache read and being overwritten by it.
  const hydrated = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const json = await fetch(`/api/trends/cache?tab=${tab}`, { cache: "no-store" }).then((r) => r.json());
        if (cancelled || hydrated.current) return;
        const run = json?.run;
        if (run) {
          setState({
            items: Array.isArray(run.items) ? run.items : [],
            query: run.query ?? "",
            params: run.params ?? {},
            meta: run.meta ?? {},
            cachedAt: run.createdAt ?? null,
          });
        }
      } catch {
        /* no cache is a normal state, not an error worth surfacing */
      } finally {
        if (!cancelled) {
          hydrated.current = true;
          setHydrating(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tab]);

  /** Replace the cached run, both on screen and in the database. */
  const save = useCallback(
    (next: { items: TrendItem[]; query?: string; params?: Record<string, unknown>; meta?: Record<string, unknown> }) => {
      hydrated.current = true;
      const now = new Date().toISOString();
      setState({
        items: next.items,
        query: next.query ?? "",
        params: next.params ?? {},
        meta: next.meta ?? {},
        cachedAt: now,
      });
      void fetch("/api/trends/cache", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tab, ...next }),
      }).catch(() => {
        /* the list is already on screen; a failed cache write costs only the next reload */
      });
    },
    [tab],
  );

  /**
   * Append to the current run.
   *
   * `patch` is not optional in practice: paging position (X's cursor, YouTube's pageToken,
   * News's depth) advances with every Load more, and persisting the items WITHOUT it left
   * the stored cursor pointing at page 1. After a reload the next Load more then re-bought
   * a page it already had — duplicate rows on screen and a wasted billed call.
   */
  const extend = useCallback(
    (
      items: TrendItem[],
      patch?: { params?: Record<string, unknown>; meta?: Record<string, unknown> },
    ) => {
      setState((current) => {
        const merged: CachedState = {
          ...current,
          items,
          params: patch?.params ?? current.params,
          meta: patch?.meta ?? current.meta,
          cachedAt: new Date().toISOString(),
        };
        void fetch("/api/trends/cache", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            tab,
            query: merged.query,
            params: merged.params,
            items,
            meta: merged.meta,
          }),
        }).catch(() => {});
        return merged;
      });
    },
    [tab],
  );

  // MUST be memoised. A fresh object here changes the identity of every consumer's
  // useCallback that depends on it, so any effect listing such a callback re-runs on every
  // render. That produced a genuine render loop in the RSS panel — measured at 6,254
  // requests in 10 seconds, each one also hitting the single-connection PGlite.
  return useMemo(
    () => ({ ...state, hydrating, save, extend }),
    [state, hydrating, save, extend],
  );
}
