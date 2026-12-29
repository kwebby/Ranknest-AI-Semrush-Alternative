"use client";

import { useCallback, useEffect, useMemo, useRef } from "react";
import { Network } from "lucide-react";
import { ForceGraph } from "@/components/graph/ForceGraph";
import type { ForceGraphHandle, GraphLink, GraphNode } from "@/components/graph/types";
import { LINK_KIND_META, LINK_LABELS, LINK_MAP_COLORS, LINK_MAP_LABELS } from "@/components/internal-links/linkmap/palette";
import { findHome, pageKind } from "@/lib/internal-links/linkmap";
import type { IlBuiltPage } from "@/lib/internal-links/build";
import type { IlEdge, IlPage } from "@/lib/internal-links/types";

/**
 * The per-page mini-map in the details panel (and, without `focusUrl`, a plain full
 * map), drawn by the shared live graph engine. The Link Map tab itself is linkmap/LinkMapView.
 *
 * It used to be its own O(n²) SVG layout capped at 120 pages, with no zoom or pan — fine
 * for a demo site, useless for a real one, and frozen. Now it is a thin adapter: pages
 * become nodes, links become directed edges, and ForceGraph does the physics, the canvas
 * and the interaction. The props are unchanged so InternalLinksView didn't have to move.
 *
 * Choices that are specific to link analysis:
 *  - colours are the Link Map tab's page kinds (lib/internal-links/linkmap), so a page is the
 *    same colour in the mini-map as on the map;
 *  - nav/footer links are muted and weak — they exist on every page and would otherwise
 *    pull the whole site into one hairball;
 *  - signals stay on: one travelling source → target reads as link equity flowing,
 *    which is exactly what this map is about. Pausing the Link Map pauses this one too;
 *  - the full map keeps the 1,500 most authoritative pages — past that the picture stops
 *    carrying information and the physics starts costing more than it tells you.
 */

const NODE_CAP = 1500;

const slug = (url: string) => {
  try {
    const p = new URL(url).pathname.replace(/\/$/, "");
    return p === "" ? "/" : p.length > 22 ? "…" + p.slice(-21) : p;
  } catch {
    return url;
  }
};

const toNode = (p: IlPage, home: string | null): GraphNode => {
  const kind = pageKind(p as IlBuiltPage, home);
  return {
    id: p.url,
    label: slug(p.url),
    group: kind,
    size: 0.6 + Math.max(0, p.authority) / 40,
    subtitle: `${LINK_KIND_META[kind].label} · ${p.inlinksContextual} in / ${p.outlinks} out · authority ${p.authority}`,
  };
};

export function LinkGraph({
  pages,
  edges,
  selected,
  onSelect,
  search = "",
  focusUrl = null,
  compact = false,
}: {
  pages: IlPage[];
  edges: IlEdge[];
  selected: string | null;
  onSelect: (url: string | null) => void;
  search?: string;
  /** When set, render only this page + its direct neighbours (the per-page mini-map). */
  focusUrl?: string | null;
  compact?: boolean;
}) {
  const graphRef = useRef<ForceGraphHandle>(null);
  const q = search.trim().toLowerCase();

  // Focus mode (mini-map): the page + direct neighbours; else the most authoritative pages.
  const shownPages = useMemo(() => {
    if (focusUrl) {
      const keep = new Set<string>([focusUrl]);
      for (const e of edges) {
        if (e.source === focusUrl) keep.add(e.target);
        if (e.target === focusUrl) keep.add(e.source);
      }
      return pages.filter((p) => keep.has(p.url));
    }
    return pages.length > NODE_CAP ? [...pages].sort((a, b) => b.authority - a.authority).slice(0, NODE_CAP) : pages;
  }, [pages, edges, focusUrl]);

  const home = useMemo(() => findHome(pages as IlBuiltPage[]), [pages]);
  const nodes = useMemo(() => shownPages.map((p) => toNode(p, home)), [shownPages, home]);

  const links = useMemo(() => {
    const shown = new Set(shownPages.map((p) => p.url));
    const out: GraphLink[] = [];
    for (const e of edges) {
      if (!shown.has(e.source) || !shown.has(e.target)) continue;
      const boiler = e.placement === "boilerplate";
      out.push({ source: e.source, target: e.target, kind: e.placement, muted: boiler, directed: true, weight: boiler ? 0.35 : 1 });
    }
    return out;
  }, [edges, shownPages]);

  const highlight = useMemo(
    () => (q ? new Set(shownPages.filter((p) => p.url.toLowerCase().includes(q)).map((p) => p.url)) : null),
    [shownPages, q],
  );

  // The mini-map shows a handful of pages; frame them whenever the focused page changes.
  // Wait until the bloom has mostly spread (alpha falls below ~0.3 after ~0.9 s): an explicit
  // fit cancels the engine's own settle-fit, so fitting earlier frames a half-grown layout
  // and leaves the outer neighbours clipped by the 190px panel.
  useEffect(() => {
    if (!focusUrl) return;
    const t = window.setTimeout(() => graphRef.current?.zoomToFit(450), 1100);
    return () => window.clearTimeout(t);
  }, [focusUrl]);

  const handleSelect = useCallback(
    (id: string | null) => {
      // In the side panel's mini-map an empty-space click would close the panel it lives in.
      if (id == null && focusUrl) return;
      onSelect(id);
    },
    [onSelect, focusUrl],
  );

  return (
    <ForceGraph
      scrollZoom="modifier"
      ref={graphRef}
      nodes={nodes}
      links={links}
      colors={LINK_MAP_COLORS}
      groupLabels={LINK_MAP_LABELS}
      linkLabels={LINK_LABELS}
      grid={!compact}
      motionKey="ranknest.linkmap.motion"
      label="Links to and from this page. The lists below have the same pages"
      selectedId={selected ?? focusUrl}
      onSelect={handleSelect}
      highlight={highlight}
      height="100%"
      live
      pulses
      sensors
      arrows
      labels={compact || focusUrl ? "always" : "auto"}
      linkDistance={compact ? 55 : 85}
      charge={compact ? -110 : -190}
      canvasId={focusUrl ? undefined : "il-link-graph"}
      empty={
        <div className="flex flex-col items-center gap-2 text-xs text-ink2">
          <Network aria-hidden className="size-4" />
          <p>{pages.length ? "No pages match this view." : "No pages to map yet."}</p>
        </div>
      }
    />
  );
}
