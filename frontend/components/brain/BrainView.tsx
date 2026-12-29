"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GitCommitVertical, List, RefreshCw, Waypoints, WifiOff } from "lucide-react";
import { useViewParam } from "@/components/dashboard/useViewParam";
import { useNarrow } from "@/components/dashboard/useNarrow";
import { ForceGraph } from "@/components/graph/ForceGraph";
import { DRAWER_INSET } from "@/components/graph/GraphDrawer";
import { LEGEND_CLOSED, LEGEND_INSET } from "@/components/graph/GraphLegend";
import type { ForceGraphHandle, GraphLink, GraphNode } from "@/components/graph/types";
import type { BrainEdge, BrainNode, BrainNodeKind, BrainSearchHit } from "@/lib/brain/types";
import { timeAgo } from "@/lib/hooks/useReports";
import { BrainPanel } from "@/components/brain/BrainPanel";
import { MeaningSearch } from "@/components/brain/MeaningSearch";
import { useRouter, useSearchParams } from "next/navigation";
import { useProperty } from "@/components/providers/PropertyProvider";
import { brainScopeOf, scopeLabel } from "@/lib/brain/scope";
import { BrainToolbar, useBrainSearch } from "@/components/brain/BrainToolbar";
import {
  ActivityTicker,
  BackfillBanner,
  BackfillCta,
  EmptyInvite,
  GraphSkeleton,
  Legend,
  LoadFailed,
  MiddleCard,
  useNow,
} from "@/components/brain/BrainOverlays";
import { BrainList, BrainTimeline } from "@/components/brain/BrainViews";
import { ACTIVITY_KINDS, EDGE_WORDS, GRAPH_COLORS, GRAPH_LABELS, MEMORY_KINDS, kindLabel, kindMeta } from "@/components/brain/palette";
import { nodeSite, versionOf } from "@/components/brain/rows";
import { useCorner } from "@/components/brain/useCorner";
import { GRAPH_LIMIT, useBrainBackfill, useBrainGraph, type LiveBrainNode, fetchJson } from "@/components/brain/useBrainGraph";
import { hiddenByKinds } from "@/components/brain/hide";
import { Frame } from "@/components/v2/Frame";
import { PageTools } from "@/components/v2/PageTools";
import { Segmented, type SegmentedOption } from "@/components/v2/Segmented";
import { SiteIcon } from "@/components/v2/SiteIcon";

/**
 * /brain — the user's living map of everything they have done in RanknestAI.
 *
 * The brief was "like Obsidian's graph, but alive": runs and the things they were about,
 * drifting, firing signals along connections, leaning away from the pointer, and growing in
 * place while the user works elsewhere in the app. The engine (components/graph) owns all
 * canvas motion; this view owns the data, the chrome, and the states around it.
 *
 * Decisions worth knowing before changing this file:
 *
 *   - The graph is never replaced by a poll, only merged (see useBrainGraph). Replacing
 *     would re-layout the whole map every four seconds.
 *   - Node size is normalised against the MEDIAN weight, not the max, so a single giant hub
 *     cannot shrink every other node to a dot. Typical nodes sit at 1, the heaviest near 4.
 *   - "similar" edges are muted. They come from embeddings and are numerous; drawn at full
 *     strength they would hide the structural links (run → what it was about) that explain
 *     WHY two things are connected.
 *   - The drawer and every overlay float over the canvas. Nothing resizes it after mount,
 *     because a resize moves everything and reads as the brain flinching. Framing and jumps stay
 *     clear of them instead (`insets`).
 *   - The graph's own controls (play and pause, speed, the growth timeline, the effects) come with
 *     the graph. This view only gives each node its date and its name.
 *   - Graph is the usual view. Timeline and List show the same nodes in words, and work from the
 *     keyboard and with a screen reader. The graph stays mounted but hidden behind them, so it
 *     keeps its layout; hidden, it stops moving.
 *   - Kind-chip counts are remembered from the last unfiltered load, so filtering down to one
 *     kind does not make the other chips vanish (the server may count only what it returned).
 */

type BrainLayout = "graph" | "timeline" | "list";
const LAYOUTS: readonly BrainLayout[] = ["graph", "timeline", "list"];
const VIEWS: SegmentedOption<BrainLayout>[] = [
  { value: "graph", label: "Graph", icon: Waypoints },
  { value: "timeline", label: "Timeline", icon: GitCommitVertical },
  { value: "list", label: "List", icon: List },
];

const DISMISS_KEY = "ranknest.brain.backfillDismissedAt";

const readDismissed = (): number => {
  try {
    return Number(window.localStorage.getItem(DISMISS_KEY)) || 0;
  } catch {
    return 0;
  }
};

const HIDDEN_KEY = "ranknest.brain.hiddenKinds";

/** Kinds switched off with the legend's eye, as saved. Unknown kinds are dropped on read. */
const readHidden = (): ReadonlySet<BrainNodeKind> => {
  try {
    const raw = JSON.parse(window.localStorage.getItem(HIDDEN_KEY) ?? "[]");
    return new Set(Array.isArray(raw) ? raw.filter((k): k is BrainNodeKind => (KIND_ORDER as readonly string[]).includes(k)) : []);
  } catch {
    return new Set();
  }
};

const writeHidden = (kinds: ReadonlySet<BrainNodeKind>) => {
  try {
    window.localStorage.setItem(HIDDEN_KEY, JSON.stringify([...kinds]));
  } catch {
    /* storage can be unavailable; hiding still works for this visit */
  }
};

const NO_EDGES: readonly BrainEdge[] = [];

const truncate = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

const KIND_ORDER: readonly BrainNodeKind[] = [...ACTIVITY_KINDS, ...MEMORY_KINDS];

function useOnline(): boolean {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    sync();
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, []);
  return online;
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex h-7 items-center gap-1.5 rounded-md border border-line bg-panel px-2.5 text-xs">
      <dd className="order-1 font-semibold text-ink">{value}</dd>
      <dt className="order-2 text-[11px] text-ink2">{label}</dt>
    </div>
  );
}

export function BrainView() {
  const online = useOnline();
  const narrow = useNarrow();
  const [view, setView] = useViewParam(LAYOUTS, "graph");
  useNow(30000); // keeps "last activity" fresh

  // Which Brain: the one of the property selected in the sidebar — the app has ONE property
  // picker, and the Brain follows it. A link can open another Brain with ?scope= (an X Master
  // profile's, which is not a Search Console property).
  const { selected, loading: propertiesLoading } = useProperty();
  const router = useRouter();
  const selectedScope = brainScopeOf(selected?.siteUrl ?? null);
  const urlScope = useSearchParams().get("scope");
  const scope = urlScope !== null ? brainScopeOf(urlScope) : selectedScope;
  const overridden = urlScope !== null && scope !== selectedScope;

  const [kinds, setKinds] = useState<BrainNodeKind[]>([]);
  const [hidden, setHidden] = useState<ReadonlySet<BrainNodeKind>>(() => new Set());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [dismissedAt, setDismissedAt] = useState(0);
  const handle = useRef<ForceGraphHandle>(null);
  const pendingFocus = useRef<string | null>(null);
  // Counts the jumps asked for, so each one is made after the panel it opens is in place.
  const [jumps, setJumps] = useState(0);
  const refit = useRef(false);
  // Where the user started the backfill decides where its progress lives while it runs.
  const [backfillFrom, setBackfillFrom] = useState<"cta" | "banner" | null>(null);

  // The backfill and the graph hook need each other (fast polling ↔ refresh when done).
  const afterBackfill = useRef<() => void>(() => {});
  const { backfill, startBackfill } = useBrainBackfill(() => afterBackfill.current(), scope);
  const { graph, stats, loading, error, stale, lastGrowth, clearGrowth, refresh, refreshStats, pollNow, ensureNode, removeNodes } =
    useBrainGraph({
      kinds,
      fast: backfill.running,
      // Until the sidebar's property list has loaded, which Brain is not known — wait, rather than
      // draw General first and then jump.
      scope: propertiesLoading && urlScope === null ? null : scope,
    });
  // Nothing selected, searched, filtered or panelled in one Brain carries over to another.
  useEffect(() => {
    setSelectedId(null);
    setQuery("");
    setKinds([]);
    setKindCounts({});
  }, [scope]);

  afterBackfill.current = () => {
    pollNow();
    void refreshStats();
  };

  const search = useBrainSearch(query, scope);

  useEffect(() => setDismissedAt(readDismissed()), []);

  const [kindCounts, setKindCounts] = useState<Partial<Record<BrainNodeKind, number>>>({});
  useEffect(() => {
    if (!stats) return;
    setKindCounts((prev) => (kinds.length === 0 ? stats.byKind : { ...prev, ...stats.byKind }));
  }, [stats, kinds.length]);

  // Kinds the user switched off in the legend. Kept per machine, like the legend's own state.
  useEffect(() => setHidden(readHidden()), []);
  const toggleHidden = useCallback((kind: BrainNodeKind) => {
    setHidden((cur) => {
      const next = new Set(cur);
      if (next.has(kind)) next.delete(kind);
      else next.add(kind);
      writeHidden(next);
      return next;
    });
  }, []);
  const showAllKinds = useCallback(() => {
    setHidden((cur) => {
      if (!cur.size) return cur;
      writeHidden(new Set());
      return new Set();
    });
  }, []);

  const { shown, gNodes, gLinks, present, top, hiddenCount, gone } = useMemo(() => {
    const all: LiveBrainNode[] = graph?.nodes ?? [];
    const allEdges = graph?.edges ?? [];
    // Hiding a kind hides everything related to it: the pages an llms.txt run listed, the
    // keywords a keyword report returned — but never another tool's runs, and never what a
    // visible run is about (see hide.ts for the rules and why).
    const gone = hiddenByKinds(all, allEdges, hidden);
    const nodes = gone.size ? all.filter((n) => !gone.has(n.id)) : all;
    const weights = nodes.map((n) => n.weight).sort((a, b) => a - b);
    const median = weights[Math.floor(weights.length / 2)] ?? 0;
    const max = weights[weights.length - 1] ?? 0;
    const spread = max > median && median > 0 ? Math.log(max / median) : 0;
    const size = (w: number): number => {
      if (max <= 0) return 1;
      if (median <= 0) return 0.6 + 3.4 * (w / max);
      if (w <= median) return 0.6 + 0.4 * (w / median);
      return spread > 0 ? 1 + 3 * (Math.log(w / median) / spread) : 1;
    };

    const ids = new Set<string>();
    // Counted over everything, hidden or not, so a hidden kind keeps its row in the legend.
    const present = new Map<BrainNodeKind, number>();
    for (const n of all) present.set(n.kind, (present.get(n.kind) ?? 0) + 1);
    const gNodes: GraphNode[] = nodes.map((n) => {
      ids.add(n.id);
      return {
        id: n.id,
        label: truncate(n.label, 48),
        group: n.kind,
        shape: kindMeta(n.kind).shape,
        size: size(n.weight),
        subtitle: `${kindLabel(n.kind)}, seen ${n.hits.toLocaleString()}×`,
        // When it joined the Brain, for the growth timeline and Replay.
        at: Date.parse(n.createdAt),
        ...(n.bornAt ? { bornAt: n.bornAt } : {}),
      };
    });

    const edges = allEdges;
    const maxEdge = edges.reduce((m, e) => Math.max(m, e.weight), 0) || 1;
    const gLinks: GraphLink[] = [];
    for (const e of edges) {
      // An edge whose other end was capped out of the payload has nothing to attach to.
      if (!ids.has(e.source) || !ids.has(e.target)) continue;
      gLinks.push({
        source: e.source,
        target: e.target,
        kind: e.kind,
        weight: 0.25 + 0.75 * Math.min(1, e.weight / maxEdge),
        muted: e.kind === "similar",
        directed: e.kind === "derived" || e.kind === "follows",
      });
    }

    const top = [...nodes].sort((a, b) => b.weight - a.weight).slice(0, 30);
    return { shown: nodes, gNodes, gLinks, present, top, hiddenCount: gone.size, gone };
  }, [graph, hidden]);

  // A hidden node cannot stay selected: its panel would describe something not on the map.
  useEffect(() => {
    if (selectedId && graph?.nodes.some((n) => n.id === selectedId) && !gNodes.some((n) => n.id === selectedId)) {
      setSelectedId(null);
    }
  }, [gNodes, graph, selectedId]);

  const byId = useMemo(() => new Map(shown.map((n) => [n.id, n])), [shown]);
  const nodeIcon = useCallback(
    (g: GraphNode) => {
      const n = byId.get(g.id);
      return n ? <SiteIcon site={nodeSite(n)} size={14} untrusted /> : null;
    },
    [byId],
  );

  const highlight = useMemo<ReadonlySet<string> | null>(
    // An empty set dims the whole map; only do that once a search has actually come back empty,
    // not for the debounce gap before the first answer.
    // A failed search is not "nothing matches" either, so it leaves the map lit.
    // Matches hidden by the legend are not drawn, so they are not highlighted either.
    () =>
      query.trim() && !search.failed && !(search.searching && !search.hits.length)
        ? new Set(search.hits.map((h) => h.node.id).filter((id) => !gone.has(id)))
        : null,
    [query, search.hits, search.searching, search.failed, gone],
  );

  const nodeCount = gNodes.length;

  /** Select a node and fly to it, pulling it into the drawing first if it is not there. */
  const focus = useCallback(
    (node: BrainNode) => {
      // Asked for by name (a search hit, a neighbour in the panel) while the legend hides it:
      // show everything again rather than open nothing and close the panel.
      if (gone.has(node.id)) showAllKinds();
      setSelectedId(node.id);
      ensureNode(node);
      pendingFocus.current = node.id;
      setJumps((n) => n + 1);
    },
    [ensureNode, gone, showAllKinds],
  );

  // A node pulled in by `focus` only has a position after the engine has seen it, and the jump
  // has to know about the panel it opened, or the node would land behind it.
  useEffect(() => {
    const id = pendingFocus.current;
    if (!id || !gNodes.some((n) => n.id === id)) return;
    const t = setTimeout(() => {
      pendingFocus.current = null;
      handle.current?.focusNode(id, 1.6);
    }, 120);
    return () => clearTimeout(t);
  }, [gNodes, jumps]);

  const onPick = useCallback((hit: BrainSearchHit) => focus(hit.node), [focus]);
  const closePanel = useCallback(() => setSelectedId(null), []);

  // The user's controls over what the Brain keeps.
  const [paused, setPaused] = useState<boolean | null>(null);
  useEffect(() => {
    const ctl = new AbortController();
    fetchJson<{ paused: boolean }>("/api/brain/prefs", { signal: ctl.signal })
      .then((r) => setPaused(r.paused === true))
      .catch(() => setPaused(false));
    return () => ctl.abort();
  }, []);
  const togglePause = useCallback(async () => {
    if (paused === null) return;
    const next = !paused;
    setPaused(next);
    try {
      const res = await fetch("/api/brain/prefs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paused: next }),
      });
      if (!res.ok) throw new Error(String(res.status));
    } catch {
      setPaused(!next); // the switch must not claim a state the server did not take
    }
  }, [paused]);
  const forgetAll = useCallback(async (): Promise<boolean> => {
    try {
      const res = await fetch(`/api/brain?${new URLSearchParams({ scope })}`, { method: "DELETE" });
      if (!res.ok) return false;
      setSelectedId(null);
      clearGrowth();
      await refresh();
      void refreshStats();
      return true;
    } catch {
      return false;
    }
  }, [refresh, refreshStats, scope, clearGrowth]);
  const onForgotten = useCallback(
    (id: string) => {
      setSelectedId(null);
      removeNodes([id]);
      // The server may have pruned entities that only this node held; the next poll's
      // tombstones remove those, so ask for it now rather than in four seconds.
      pollNow();
      void refreshStats();
    },
    [removeNodes, pollNow, refreshStats],
  );

  const toggleKind = useCallback((k: BrainNodeKind) => {
    setKinds((cur) => {
      const next = cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k];
      // Stable order so the same selection is the same request key.
      return KIND_ORDER.filter((x) => next.includes(x));
    });
    refit.current = true;
  }, []);
  const resetKinds = useCallback(() => {
    setKinds((cur) => (cur.length ? [] : cur));
    refit.current = true;
  }, []);

  // A filter change replaces the graph; let the engine frame the new set once it has spread.
  // (A fixed-delay fit framed the layout mid-bloom, and then it grew past the edges.)
  useEffect(() => {
    if (!refit.current || !graph) return;
    refit.current = false;
    handle.current?.fitWhenSettled();
  }, [graph]);

  const pending = stats?.pendingBackfill ?? 0;
  const startFrom = useCallback(
    (from: "cta" | "banner") => {
      setBackfillFrom(from);
      void startBackfill(pending);
    },
    [startBackfill, pending],
  );
  const dismissBanner = useCallback(() => {
    setDismissedAt(pending);
    try {
      window.localStorage.setItem(DISMISS_KEY, String(pending));
    } catch {
      /* dismissal just will not persist */
    }
  }, [pending]);

  // While a first backfill grows the map from nothing, keep the growth in frame. Throttled,
  // because re-fitting on every poll would make the camera swim.
  const lastFit = useRef(0);
  const [settling, setSettling] = useState(false);
  useEffect(() => {
    if (!backfill.finished) return;
    // The last batch's nodes arrive with the next poll; give them a few seconds to be framed.
    setSettling(true);
    const t = setTimeout(() => setSettling(false), 8000);
    return () => clearTimeout(t);
  }, [backfill.finished]);
  const growingFromEmpty = backfillFrom === "cta" && (backfill.running || settling);
  // The moment the user wheels, drags or taps inside the map, the camera is theirs: framing
  // the growth after that would keep yanking the view out from under them.
  const cameraTaken = useRef(false);
  const takeCamera = useCallback(() => {
    cameraTaken.current = true;
  }, []);
  useEffect(() => {
    if (!growingFromEmpty || !graph?.nodes.length || selectedId || cameraTaken.current) return;
    const wait = Math.max(0, lastFit.current + 2500 - Date.now());
    const t = setTimeout(() => {
      if (cameraTaken.current) return;
      lastFit.current = Date.now();
      handle.current?.fitWhenSettled();
    }, wait + 400);
    return () => clearTimeout(t);
  }, [graph, growingFromEmpty, selectedId]);

  const selectedVersion = useMemo(() => (selectedId && graph ? versionOf(selectedId, graph.nodes, graph.edges) : ""), [graph, selectedId]);
  const selectedNode = useMemo(
    () => (selectedId ? (graph?.nodes.find((n) => n.id === selectedId) ?? null) : null),
    [graph, selectedId],
  );

  const rawCount = graph?.nodes.length ?? 0;
  const empty = !!graph && rawCount === 0;
  const allHidden = rawCount > 0 && nodeCount === 0;
  const filtered = kinds.length > 0;
  // Keep the invitation up through the last batch, so it does not flash "nothing here" before
  // the final poll lands the nodes.
  const showCta = empty && !filtered && (pending > 0 || backfill.running || (backfill.finished && (stats?.nodes ?? 0) > 0));
  const showInvite = empty && !filtered && !showCta && (stats?.nodes ?? 0) === 0;
  // Re-offer only when more history has piled up than when the user last said no.
  const showBanner =
    !empty &&
    !filtered &&
    // A backfill started from the big invitation keeps its progress on the canvas, not up here.
    !(backfillFrom === "cta" && (backfill.running || backfill.finished)) &&
    (backfill.running || (pending > 0 && (!!backfill.error || pending > dismissedAt)));
  const showPill = !showCta && backfill.running && backfillFrom === "cta";

  const live = online && !stale;
  const word = live ? "Live" : online ? "Reconnecting" : "Offline";
  const known = !(propertiesLoading && urlScope === null);

  const onGraph = view === "graph";
  const panelOpen = selectedId !== null;
  // The animation bar's height, and the room that what floats above it leaves.
  const [bar, setBar] = useState(0);
  const aboveBar = bar ? bar + 20 : 10;
  const [legendOpen, setLegendOpen] = useState(false);
  // In a small window the legend and the panel would leave no map between them.
  const showLegend = rawCount > 0 && !(narrow && panelOpen);
  const corner = useCorner();
  const insets = useMemo(
    () => ({ left: showLegend && legendOpen ? LEGEND_INSET : 0, right: panelOpen ? DRAWER_INSET : 0, corner, top: showLegend ? LEGEND_CLOSED : 0 }),
    [showLegend, legendOpen, panelOpen, corner],
  );
  // While a search is on, the timeline and the list show its matches.
  const matches = useMemo(() => (highlight ? shown.filter((n) => highlight.has(n.id)) : shown), [shown, highlight]);
  const edges = graph?.edges ?? NO_EDGES;

  return (
    <>
      {/* The graph has its own bar along the bottom, so the toolbar becomes two small buttons. */}
      <PageTools bar={false} />
      <Frame flush>
        <div className="relative z-30 flex shrink-0! flex-col gap-2.5 px-4 pb-2.5 pt-3">
          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1.5">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
                <h1 className="text-[15px] font-semibold leading-5 text-ink">Brain</h1>
                <span role="status" className="inline-flex items-center gap-[7px] text-[11px] text-ink2">
                  <span aria-hidden className={`size-2 shrink-0 rounded-full ring-3 ${live ? "bg-acc ring-tint" : "bg-mid ring-raise"}`} />
                  {word}
                  {paused ? ", recording paused" : ""}
                </span>
                {known && (
                  <span className="rn-tag">
                    {/* A link can name any Brain, so only the user's own selected property may be looked up. */}
                    <SiteIcon site={scope} size={14} untrusted={overridden} />
                    {scopeLabel(scope)}
                  </span>
                )}
                {overridden && (
                  <button
                    type="button"
                    onClick={() => router.replace(view === "graph" ? "/brain" : `/brain?view=${view}`)}
                    className="cursor-pointer rounded-sm text-xs font-medium text-acc-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc"
                  >
                    Back to {scopeLabel(selectedScope)}
                  </button>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {!online ? (
                  <span className="rn-tag h-7">
                    <WifiOff aria-hidden className="size-3.5" /> Offline, showing what is loaded
                  </span>
                ) : stale ? (
                  <span className="rn-tag h-7">
                    <RefreshCw aria-hidden className="size-3.5 animate-spin [animation-duration:2s] motion-reduce:animate-none" /> Reconnecting
                  </span>
                ) : null}
                {stats ? (
                  <dl className="flex flex-wrap gap-1.5">
                    <Stat label="nodes" value={stats.nodes.toLocaleString()} />
                    <Stat label="connections" value={stats.edges.toLocaleString()} />
                    <Stat label="grown today" value={`+${stats.addedToday.toLocaleString()}`} />
                    <Stat label="last activity" value={timeAgo(stats.lastActivity)} />
                  </dl>
                ) : loading ? (
                  [0, 1, 2, 3].map((i) => <div key={i} className="h-7 w-28 animate-pulse rounded-md bg-raise motion-reduce:animate-none" />)
                ) : null}
              </div>
            </div>
            <p className="text-xs text-ink2">
              {scope
                ? `Everything you do for ${scopeLabel(scope)}, connected. Each property has its own Brain: switch property at the top left to see another.`
                : "Everything you do with no property selected, connected. Each property has its own Brain: pick one at the top left to see it."}
            </p>
            {stats && <MeaningSearch stats={stats} scope={scope} onDone={() => void refreshStats()} />}
          </div>

          {showBanner && (
            <BackfillBanner pending={pending} backfill={backfill} onStart={() => startFrom("banner")} onDismiss={dismissBanner} />
          )}

          <BrainToolbar
            query={query}
            setQuery={setQuery}
            search={search}
            selectedKinds={kinds}
            onToggleKind={toggleKind}
            onResetKinds={resetKinds}
            stats={stats ? { ...stats, byKind: kindCounts } : null}
            onPick={onPick}
            onZoomToFit={() => {
              // It's there to find your way back to the whole map, from any view.
              setView("graph");
              requestAnimationFrame(() => handle.current?.zoomToFit(600));
            }}
            paused={paused}
            onTogglePause={() => void togglePause()}
            onForgetAll={forgetAll}
            brainLabel={scopeLabel(scope)}
            views={<Segmented label="View" options={VIEWS} value={view} onChange={setView} />}
          />
        </div>

        <section
          aria-label={`Brain, ${nodeCount.toLocaleString()} node${nodeCount === 1 ? "" : "s"} and ${gLinks.length.toLocaleString()} connection${gLinks.length === 1 ? "" : "s"}`}
          className={`relative mx-4 min-h-0 flex-1 overflow-hidden rounded-lg border border-line bg-bg ${onGraph ? "mb-3.5" : "mb-(--tools-room)"}`}
        >
          <div className={onGraph ? "absolute inset-0" : "hidden"}>
            {graph && (
              <div className="absolute inset-0" onWheelCapture={takeCamera} onPointerDownCapture={takeCamera}>
                <ForceGraph
                  ref={handle}
                  nodes={gNodes}
                  links={gLinks}
                  colors={GRAPH_COLORS}
                  groupLabels={GRAPH_LABELS}
                  nodeIcon={nodeIcon}
                  selectedId={selectedId}
                  onSelect={setSelectedId}
                  highlight={highlight}
                  height="100%"
                  live
                  pulses
                  sensors
                  cloud
                  hoverNeighbors
                  linkLabels={EDGE_WORDS}
                  labels="auto"
                  arrows
                  linkDistance={54}
                  charge={-95}
                  controls="on"
                  motionKey="ranknest.brain.motion"
                  insets={insets}
                  onBar={setBar}
                  label="Brain graph. The List view has the same memories"
                  canvasId="brain-canvas"
                  // No fit here: onReady fires after the first frame, when the layout has barely
                  // begun to spread. The engine frames it itself once it settles.
                />
              </div>
            )}

            {showLegend && (
              <Legend
                present={present}
                hidden={hidden}
                hiddenCount={hiddenCount}
                onToggle={toggleHidden}
                onShowAll={showAllKinds}
                maxHeight={`min(380px, calc(100% - ${aboveBar + 10}px))`}
                onOpen={setLegendOpen}
              />
            )}
            <ActivityTicker items={lastGrowth} bottom={aboveBar} />

            {graph?.truncated && stats && (
              <p
                className="pointer-events-none absolute z-[5] rounded-md bg-panel px-2 py-[3px] text-[11px] text-ink2"
                style={{ bottom: aboveBar, right: 10 + insets.right }}
              >
                Showing the {GRAPH_LIMIT.toLocaleString()} strongest of {stats.nodes.toLocaleString()}
              </p>
            )}
            {showPill && <BackfillCta pending={pending} backfill={backfill} onStart={() => startFrom("cta")} compact />}
          </div>

          {!onGraph && nodeCount > 0 && (
            <div
              role="region"
              aria-label={view === "timeline" ? "What happened" : "Memories in your brain"}
              className="absolute inset-y-0 left-0 overflow-y-auto bg-panel"
              style={{ right: panelOpen ? "min(341px, 46%)" : 0 }}
            >
              {view === "timeline" ? (
                <BrainTimeline nodes={matches} all={shown} edges={edges} selectedId={selectedId} onPick={focus} />
              ) : (
                <BrainList nodes={matches} edges={edges} selectedId={selectedId} onPick={focus} />
              )}
            </div>
          )}

          {!graph && loading && <GraphSkeleton />}
          {!graph && !loading && error && <LoadFailed error={error} onRetry={() => void refresh()} />}
          {showCta && <BackfillCta pending={pending} backfill={backfill} onStart={() => startFrom("cta")} compact={false} />}
          {showInvite && <EmptyInvite />}
          {empty && filtered && (
            <MiddleCard
              actions={
                <button type="button" onClick={resetKinds} className="rn-btn rn-btn-pri">
                  Show everything
                </button>
              }
            >
              <p>Nothing of those kinds in your brain yet.</p>
            </MiddleCard>
          )}
          {allHidden && (
            <MiddleCard
              actions={
                <button type="button" onClick={showAllKinds} className="rn-btn rn-btn-pri">
                  Show all
                </button>
              }
            >
              <p>Everything is hidden.</p>
            </MiddleCard>
          )}

          <BrainPanel
            nodeId={selectedId}
            version={selectedVersion}
            fallback={selectedNode}
            bottom={aboveBar}
            docked={!onGraph}
            onClose={closePanel}
            onNavigate={focus}
            onForgotten={onForgotten}
          />
        </section>

        {/* The canvas is not readable by assistive tech; this is the same map in words. The List view has it all. */}
        {onGraph && top.length > 0 && (
          <div className="sr-only">
            <h2>Strongest memories in your brain</h2>
            <ul>
              {top.map((n) => (
                <li key={n.id}>
                  {n.label}, {kindLabel(n.kind)}, seen {n.hits} times, {n.degree} connections
                </li>
              ))}
            </ul>
          </div>
        )}
      </Frame>
    </>
  );
}
