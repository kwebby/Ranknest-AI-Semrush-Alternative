"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type {
  BrainBackfillResult,
  BrainEdge,
  BrainGraph,
  BrainNode,
  BrainNodeKind,
  BrainStats,
} from "@/lib/brain/types";

/**
 * The Brain's live data: one full load, then a trickle of growth.
 *
 * The page is meant to feel alive while the user works in another window, so after the
 * first load it polls `/api/brain/graph?since=<cursor>` every few seconds and MERGES what
 * comes back instead of replacing the graph. Replacing would reset the simulation and make
 * the whole map jump; merging lets the engine animate only the genuinely new nodes in
 * (they get `bornAt`), which is the "it grows as you work" moment.
 *
 * Rules that keep it a good citizen in a local-first app with one PGlite connection:
 *   - polls never overlap (setTimeout chain, not setInterval) and stop while the tab is
 *     hidden — a tab nobody looks at should cost nothing;
 *   - a failed poll never touches what is on screen, it only counts towards `stale`;
 *   - every request is aborted on unmount or when a newer load supersedes it.
 */

export const GRAPH_LIMIT = 800;
/** Hard ceiling on nodes drawn in one session; the engine stays smooth well past GRAPH_LIMIT. */
const MAX_DRAWN = 2500;
const POLL_MS = 4000;
// Backfill polls are full ranked reads (see poll), so they are spaced a little wider.
const FAST_POLL_MS = 2000;
const GROWTH_KEEP = 20;

export type LiveBrainNode = BrainNode & { bornAt?: number };

export interface LiveBrainGraph {
  nodes: LiveBrainNode[];
  edges: BrainEdge[];
  truncated: boolean;
}

export interface BrainGrowth {
  id: string;
  kind: BrainNodeKind;
  label: string;
  at: number;
}

export const edgeKey = (e: Pick<BrainEdge, "source" | "target" | "kind">): string =>
  [e.source, e.target, e.kind].join("\n");

/** Fetch JSON or throw with the server's own message — callers decide what an error means. */
export const fetchJson = async <T>(url: string, init?: RequestInit): Promise<T> => {
  const res = await fetch(url, init);
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    const err = new Error(body?.error || `Request failed (${res.status})`) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return (await res.json()) as T;
};

const isAbort = (e: unknown): boolean => (e as { name?: string } | null)?.name === "AbortError";

/** Newest of two ISO cursors; null-safe. Compared as dates, the server may vary its offset format. */
const laterCursor = (a: string | null, b: string | null): string | null => {
  if (!a) return b;
  if (!b) return a;
  return new Date(b).getTime() > new Date(a).getTime() ? b : a;
};

const graphUrl = (kinds: readonly BrainNodeKind[], since: string | null, scope: string): string => {
  const params = new URLSearchParams({ limit: String(GRAPH_LIMIT), scope });
  if (kinds.length) params.set("kinds", kinds.join(","));
  if (since) params.set("since", since);
  return `/api/brain/graph?${params.toString()}`;
};

/**
 * One Brain's graph, live. `scope` picks the Brain (lib/brain/scope; "" = General); switching
 * it drops the drawn graph and loads the other Brain from scratch — nothing carries over.
 * `null` means "not known yet" (the property list is still loading): nothing is fetched, so a
 * cold load never flashes the General Brain before the property's own.
 */
export function useBrainGraph({
  kinds,
  fast = false,
  scope,
}: {
  kinds: readonly BrainNodeKind[];
  fast?: boolean;
  scope: string | null;
}) {
  const [graph, setGraph] = useState<LiveBrainGraph | null>(null);
  const [stats, setStats] = useState<BrainStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [lastGrowth, setLastGrowth] = useState<BrainGrowth[]>([]);

  // Mirrors of state the poll loop reads without re-subscribing on every change.
  const graphRef = useRef<LiveBrainGraph | null>(null);
  const cursorRef = useRef<string | null>(null);
  const kindsKey = kinds.join(",");
  const kindsRef = useRef<readonly BrainNodeKind[]>(kinds);
  kindsRef.current = kinds;
  const fastRef = useRef(fast);
  fastRef.current = fast;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  // Set by pollNow(): the next poll that completes must be a full read (see poll).
  const wantFull = useRef(false);

  const loadCtl = useRef<AbortController | null>(null);
  const pollCtl = useRef<AbortController | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const failures = useRef(0);
  const generation = useRef(0);
  const alive = useRef(true);
  const pollRef = useRef<() => Promise<void>>(async () => {});

  const commit = useCallback((next: LiveBrainGraph) => {
    graphRef.current = next;
    setGraph(next);
  }, []);

  /**
   * Fold a delta into the current graph. Only ids we have never seen can get `bornAt`, and
   * `isNew` decides which of those are genuine growth: a `since` read also carries the OLD far
   * ends of new edges (nodes the 800 cap left out), and a node pulled in from search is not
   * growth either. Those join the drawing quietly instead of claiming a line in the ticker.
   */
  const merge = useCallback(
    (
      delta: Pick<BrainGraph, "nodes" | "edges">,
      isNew: (n: BrainNode) => boolean,
      opts: { force?: boolean; removed?: BrainGraph["removed"] } = {},
    ) => {
      const cur = graphRef.current ?? { nodes: [], edges: [], truncated: false };
      const removed = opts.removed;
      if (!delta.nodes.length && !delta.edges.length && !removed?.nodes.length && !removed?.edges.length) return;
      const now = Date.now();
      const byId = new Map(cur.nodes.map((n) => [n.id, n] as const));
      const born: BrainGrowth[] = [];
      let changed = false;
      for (const n of delta.nodes) {
        const prev = byId.get(n.id);
        if (prev) {
          const same = (["hits", "weight", "createdAt", "lastSeenAt", "label", "summary", "href"] as const).every((k) => prev[k] === n[k]);
          if (same) continue;
          // A poll payload's degree only counts edges inside the delta, so never let it shrink.
          byId.set(n.id, { ...n, degree: Math.max(prev.degree, n.degree), bornAt: prev.bornAt });
          changed = true;
        } else {
          // Live reads are not capped by importance, so a long session (or a big backfill) could
          // grow the drawing without bound. Past the cap, only genuine growth still joins.
          const grew = isNew(n);
          if (byId.size >= MAX_DRAWN && !grew && !opts.force) continue;
          // Every node that appears mid-session animates in; only real growth is announced.
          byId.set(n.id, { ...n, bornAt: now });
          if (grew) born.push({ id: n.id, kind: n.kind, label: n.label, at: now });
          changed = true;
        }
      }
      const edges = new Map(cur.edges.map((e) => [edgeKey(e), e] as const));
      for (const e of delta.edges) {
        const k = edgeKey(e);
        const prev = edges.get(k);
        if (prev && prev.weight === e.weight) continue;
        edges.set(k, e);
        changed = true;
      }
      // Deletions the server recorded after the cursor: forgotten or pruned nodes (and every
      // edge touching them), and content edges a refreshed run no longer has.
      if (removed) {
        for (const id of removed.nodes) {
          if (byId.delete(id)) changed = true;
        }
        for (const e of removed.edges) {
          if (edges.delete(edgeKey(e as BrainEdge))) changed = true;
        }
        if (removed.nodes.length) {
          for (const [k, e] of edges) {
            if (!byId.has(e.source) || !byId.has(e.target)) {
              edges.delete(k);
              changed = true;
            }
          }
        }
      }
      if (!changed) return;
      commit({ nodes: [...byId.values()], edges: [...edges.values()], truncated: cur.truncated });
      if (born.length) {
        // Newest on top; within one batch the heaviest node leads (it is the one worth reading),
        // and equal weights keep the server's order reversed, so the latest insert comes first.
        born.reverse();
        born.sort((a, b) => (byId.get(b.id)?.weight ?? 0) - (byId.get(a.id)?.weight ?? 0));
        setLastGrowth((prev) => [...born, ...prev].slice(0, GROWTH_KEEP));
      }
      // What was just forgotten must not linger in the growth ticker.
      if (removed?.nodes.length) {
        const gone = new Set(removed.nodes);
        setLastGrowth((prev) => (prev.some((g) => gone.has(g.id)) ? prev.filter((g) => !gone.has(g.id)) : prev));
      }
    },
    [commit],
  );

  const schedule = useCallback((ms: number) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (!alive.current || (typeof document !== "undefined" && document.hidden)) return;
    timer.current = setTimeout(() => void pollRef.current(), ms);
  }, []);

  const poll = useCallback(async () => {
    if (!alive.current || pollCtl.current || loadCtl.current) return;
    const gen = generation.current;
    const ctl = new AbortController();
    pollCtl.current = ctl;
    try {
      // The server's cursor follows WRITE time (touched_at), so a `since` read also returns rows
      // a backfill stamps with months-old event times. No need for heavy full reads while one
      // runs — only pollNow() asks for a full read, to resync after a change it cares about.
      const full = wantFull.current;
      const backfilling = fastRef.current;
      const since = full ? null : cursorRef.current;
      if (scopeRef.current === null) return;
      const data = await fetchJson<BrainGraph>(graphUrl(kindsRef.current, since, scopeRef.current), { signal: ctl.signal });
      // A filter change while this was in flight makes the payload belong to another graph.
      if (gen !== generation.current) return;
      failures.current = 0;
      if (full) wantFull.current = false;
      setStale(false);
      setError(null);
      const drawn = graphRef.current?.nodes.length ?? 0;
      // The route answers a dead database with zeroed stats and a 200. Taking those would
      // flip every stat chip to 0 under a map that is plainly still full.
      if (!(data.stats.nodes === 0 && drawn > 0)) setStats(data.stats);
      cursorRef.current = laterCursor(cursorRef.current, data.cursor);
      if (!graphRef.current) {
        // The first load failed and this poll is the first answer: it is a full read, not growth.
        commit({ nodes: data.nodes, edges: data.edges, truncated: data.truncated });
      } else {
        // The far ends of new edges ignore the kind filter server-side; keep the filter honest.
        const kinds = kindsRef.current;
        const nodes = kinds.length ? data.nodes.filter((n) => kinds.includes(n.kind)) : data.nodes;
        const sinceMs = since ? Date.parse(since) : Number.NEGATIVE_INFINITY;
        // During a backfill every unseen node is growth worth announcing, even though its event
        // time is old; otherwise only things that actually happened after the cursor are.
        merge(
          { nodes, edges: data.edges },
          full || backfilling ? () => true : (n) => Date.parse(n.createdAt) > sinceMs,
          { removed: data.removed },
        );
      }
    } catch (e) {
      if (isAbort(e)) return;
      failures.current += 1;
      if (failures.current >= 2) setStale(true);
    } finally {
      if (pollCtl.current === ctl) pollCtl.current = null;
      if (alive.current) {
        // Back off gently while the server is unreachable; snap back once it answers.
        const base = fastRef.current ? FAST_POLL_MS : POLL_MS;
        schedule(failures.current ? Math.min(base * 2 ** failures.current, 30000) : base);
      }
    }
  }, [commit, merge, schedule]);
  pollRef.current = poll;

  const load = useCallback(async () => {
    // Which Brain is not known yet: stay in the loading state; the load runs again once it is.
    if (scopeRef.current === null) {
      setLoading(true);
      return;
    }
    loadCtl.current?.abort();
    pollCtl.current?.abort();
    pollCtl.current = null;
    const gen = ++generation.current;
    const ctl = new AbortController();
    loadCtl.current = ctl;
    if (!graphRef.current) setLoading(true);
    setError(null);
    try {
      const data = await fetchJson<BrainGraph>(graphUrl(kindsRef.current, null, scopeRef.current ?? ""), { signal: ctl.signal });
      if (gen !== generation.current) return;
      cursorRef.current = data.cursor;
      failures.current = 0;
      setStale(false);
      setStats(data.stats);
      commit({ nodes: data.nodes, edges: data.edges, truncated: data.truncated });
    } catch (e) {
      if (isAbort(e) || gen !== generation.current) return;
      // Keep whatever is already drawn; only an empty screen turns into an error screen.
      setError((e as Error).message || "Could not load your brain");
    } finally {
      if (loadCtl.current === ctl) loadCtl.current = null;
      if (gen === generation.current) {
        setLoading(false);
        schedule(fastRef.current ? FAST_POLL_MS : POLL_MS);
      }
    }
  }, [commit, schedule]);

  // Declared first so `alive` is true before the first load schedules its poll.
  useEffect(() => {
    alive.current = true;
    const onVisibility = () => {
      if (document.hidden) {
        if (timer.current) clearTimeout(timer.current);
        timer.current = null;
        pollCtl.current?.abort();
        pollCtl.current = null;
      } else {
        void pollRef.current();
      }
    };
    const onOnline = () => void pollRef.current();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", onOnline);
    return () => {
      alive.current = false;
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", onOnline);
      if (timer.current) clearTimeout(timer.current);
      loadCtl.current?.abort();
      pollCtl.current?.abort();
    };
  }, []);

  // Another Brain is another graph: nothing drawn, cursored or tickered carries over.
  const shownScope = useRef(scope);
  if (shownScope.current !== scope) {
    shownScope.current = scope;
    graphRef.current = null;
    cursorRef.current = null;
  }
  useEffect(() => {
    setGraph(null);
    setStats(null);
    setLastGrowth([]);
  }, [scope]);

  // Full load on mount and whenever the kind filter or the Brain changes. `load` reads both
  // through refs, so the keys are the real dependencies (a new array with the same kinds must
  // not refetch).
  useEffect(() => {
    void load();
  }, [kindsKey, scope, load]);

  // Speed the heartbeat up while a backfill is feeding the graph, so growth reads as continuous.
  useEffect(() => {
    if (!loadCtl.current && !pollCtl.current) schedule(fast ? 300 : POLL_MS);
  }, [fast, schedule]);

  /** Pull a node we only know from search or a neighbour list into the drawing. */
  const ensureNode = useCallback(
    (node: BrainNode) => {
      if (graphRef.current?.nodes.some((n) => n.id === node.id)) return;
      // Strip neighbour-only fields (edgeKind, direction…) so the stored node is a plain BrainNode.
      const plain: BrainNode = {
        id: node.id,
        scope: node.scope,
        kind: node.kind,
        label: node.label,
        summary: node.summary,
        href: node.href,
        property: node.property,
        weight: node.weight,
        hits: node.hits,
        degree: node.degree,
        createdAt: node.createdAt,
        lastSeenAt: node.lastSeenAt,
      };
      // The user asked for this node by name, so it joins even past the drawing cap.
      merge({ nodes: [plain], edges: [] }, () => false, { force: true });
    },
    [merge],
  );

  /** Drop nodes the user just forgot (and every edge touching them) without a reload. */
  const removeNodes = useCallback(
    (ids: string[]) => {
      merge({ nodes: [], edges: [] }, () => false, { removed: { nodes: ids, edges: [] } });
    },
    [merge],
  );

  const refreshStats = useCallback(async () => {
    try {
      if (scopeRef.current === null) return;
      setStats(await fetchJson<BrainStats>(`/api/brain/status?${new URLSearchParams({ scope: scopeRef.current })}`));
    } catch {
      /* stats are decoration; the next poll brings them anyway */
    }
  }, []);

  /**
   * Poll right away with a full read. If a poll is already in flight it may predate the change
   * the caller cares about (the last backfill batch), so the flag carries over to the next one.
   */
  const pollNow = useCallback(() => {
    wantFull.current = true;
    void pollRef.current();
  }, []);

  const clearGrowth = useCallback(() => setLastGrowth([]), []);
  return { graph, stats, loading, error, stale, lastGrowth, clearGrowth, refresh: load, refreshStats, pollNow, ensureNode, removeNodes };
}

export interface BackfillState {
  running: boolean;
  total: number;
  processed: number;
  remaining: number;
  error: string | null;
  finished: boolean;
}

/**
 * Folds past history into the brain, 25 rows per request, until the server says done.
 *
 * Small batches on purpose: each one holds the single PGlite connection, and the poll loop
 * needs gaps between them to pick up the new nodes — that is what makes the graph visibly
 * grow behind the progress bar instead of appearing all at once at the end.
 */
/** Backfill one Brain's past runs (`scope`), batch by batch. */
export function useBrainBackfill(onDone: () => void, scope: string) {
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const [state, setState] = useState<BackfillState>({
    running: false,
    total: 0,
    processed: 0,
    remaining: 0,
    error: null,
    finished: false,
  });
  const cancelled = useRef(false);
  const busy = useRef(false);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  useEffect(() => {
    cancelled.current = false;
    return () => {
      cancelled.current = true;
    };
  }, []);

  const start = useCallback(async (pending: number) => {
    // A double click lands before the button re-renders away; two loops would race each other.
    if (busy.current) return;
    busy.current = true;
    setState({ running: true, total: Math.max(pending, 1), processed: 0, remaining: pending, error: null, finished: false });
    let processed = 0;
    let idle = 0;
    try {
      for (let i = 0; i < 2000 && !cancelled.current; i++) {
        const res = await fetchJson<BrainBackfillResult>("/api/brain/backfill", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ batch: 25, scope: scopeRef.current }),
        });
        processed += res.processed + res.skipped;
        if (cancelled.current) return;
        setState((s) => ({
          ...s,
          processed,
          remaining: res.remaining,
          // The pending count can grow while this runs (the user keeps working elsewhere).
          total: Math.max(s.total, processed + res.remaining),
        }));
        if (res.done || res.remaining <= 0) break;
        // A server that keeps saying "not done" without moving is stuck; do not spin forever.
        // "busy" is another window's batch running — wait for it instead of counting it.
        idle = res.processed + res.skipped === 0 && !res.busy ? idle + 1 : 0;
        if (idle >= 3) throw new Error("The backfill stopped making progress. Try again in a moment.");
        await new Promise((r) => setTimeout(r, res.busy ? 1500 : 250));
      }
      if (!cancelled.current) setState((s) => ({ ...s, running: false, finished: true, remaining: 0 }));
    } catch (e) {
      if (!cancelled.current) setState((s) => ({ ...s, running: false, error: (e as Error).message || "Backfill failed" }));
    } finally {
      busy.current = false;
      if (!cancelled.current) onDoneRef.current();
    }
  }, []);

  return { backfill: state, startBackfill: start };
}
