"use client";

/**
 * <ForceGraph> — the shared live graph: an Obsidian-style force layout on a canvas that keeps
 * breathing, grows new nodes out of their neighbours, sends signals along its links and leans away
 * from the pointer, drawn on an instrument grid. Used by the internal-links map and the Brain.
 *
 * This file is deliberately thin. Everything that happens per frame lives in ./engine.ts,
 * which is framework-free; this component only owns the DOM (canvas, hover card, controls,
 * empty state) and the person's animation choices, creates the engine once, and forwards
 * changes to it:
 *
 *  - props and choices are mirrored into refs on every render, and the engine reads those each
 *    frame, so selection and search never need an effect and never go stale;
 *  - only the node and link arrays trigger a `sync`, and sync is keyed by id, so a caller
 *    that re-renders with fresh-but-identical arrays (the Brain polls) costs a map walk,
 *    not a layout reset;
 *  - the engine is created in an effect, never during render, so nothing touches `window`
 *    on the server.
 *
 * Hover state is the one thing that crosses back into React, and only when the hovered node
 * changes: the card's position is written straight to its style by the engine. The readings go
 * through a small store that only the controls read (./motion.ts).
 *
 * The controls, the panels around it and the canvas work from the keyboard, but nodes can't be
 * reached one by one. Whoever uses this must show the same data as a list or table too.
 */

import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { createEngine, type Engine } from "./engine";
import { GraphBar, GraphReadings, GraphZoom } from "./GraphControls";
import { createReadings, useGraphMotion } from "./motion";
import type { ForceGraphHandle, ForceGraphProps, GraphHover, GraphNode } from "./types";

/** How far the controls sit from the edges. */
const EDGE = 10;

export const ForceGraph = forwardRef<ForceGraphHandle, ForceGraphProps>(function ForceGraph(props, ref) {
  const { nodes, links, height, className, canvasId, empty, linkDistance, charge, insets, controls = "zoom" } = props;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLSpanElement>(null);
  const engineRef = useRef<Engine | null>(null);
  const propsRef = useRef<ForceGraphProps>(props);
  const [hover, setHover] = useState<GraphHover | null>(null);
  const [readings] = useState(createReadings);
  const [motion, changeMotion] = useGraphMotion(
    props.motionKey,
    { play: true, speed: 1, signals: !!props.pulses, lean: !!props.sensors, labels: true, cloud: !!props.cloud },
    controls === "on",
  );
  const motionRef = useRef(motion);

  // Every render: hand the engine the latest props, and let it redraw for selection/search changes.
  useLayoutEffect(() => {
    propsRef.current = props;
    motionRef.current = motion;
    engineRef.current?.invalidate();
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let engine: Engine | null = null;
    try {
      engine = createEngine({
        canvas,
        tooltip: tipRef.current,
        props: propsRef,
        motion: motionRef,
        readings,
        bar: () => barRef.current,
        head: () => headRef.current,
        onHoverChange: setHover,
      });
    } catch (err) {
      // A graph is decoration on top of real data; never take the page down with it.
      console.warn("[ForceGraph] engine failed to start", err);
      return;
    }
    engineRef.current = engine;
    return () => {
      engine?.destroy();
      if (engineRef.current === engine) engineRef.current = null;
      setHover(null);
    };
  }, [readings]);

  useEffect(() => {
    engineRef.current?.sync(nodes ?? [], links ?? []);
  }, [nodes, links]);

  useEffect(() => {
    engineRef.current?.motionChanged();
  }, [motion]);

  const firstForce = useRef(true);
  useEffect(() => {
    if (firstForce.current) {
      firstForce.current = false;
      return;
    }
    engineRef.current?.reforce();
  }, [linkDistance, charge]);

  useImperativeHandle(
    ref,
    () => ({
      zoomToFit: (durationMs?: number) => engineRef.current?.zoomToFit(durationMs),
      fitWhenSettled: () => engineRef.current?.fitWhenSettled(),
      focusNode: (id: string, zoom?: number) => engineRef.current?.focusNode(id, zoom),
      toPNG: () => engineRef.current?.toPNG() ?? null,
      reheat: (alpha?: number) => engineRef.current?.reheat(alpha),
    }),
    [],
  );

  const hasNodes = (nodes?.length ?? 0) > 0;
  const hasBar = hasNodes && controls === "on";

  // The bar wraps in a narrow graph. Whatever the page floats above it needs its height.
  useEffect(() => {
    const el = barRef.current;
    if (!el || !hasBar) {
      propsRef.current.onBar?.(0);
      return;
    }
    let told = -1;
    const sizes = new ResizeObserver(() => {
      if (el.offsetHeight === told) return;
      told = el.offsetHeight;
      propsRef.current.onBar?.(told);
    });
    sizes.observe(el);
    return () => sizes.disconnect();
  }, [hasBar]);

  const replay = () => {
    changeMotion({ play: true });
    engineRef.current?.replay();
  };

  const corner = insets?.corner ?? 0;
  const zooming = props.scrollZoom === "modifier" ? "pinch" : "scroll";
  const label = props.label ?? "Interactive graph";
  return (
    <div className={`relative w-full overflow-hidden ${className ?? ""}`} style={{ height: height ?? "100%" }}>
      <canvas
        ref={canvasRef}
        id={canvasId}
        tabIndex={0}
        role="img"
        aria-label={
          hasNodes
            ? `${label}: ${nodes.length.toLocaleString()} nodes and ${links.length.toLocaleString()} links. Drag or use the arrow keys to move around, ${zooming} or press + and - to zoom, and press F to fit.`
            : "Empty graph"
        }
        // The keys work once it has focus, so a keyboard user has to be able to see that it does.
        className="block h-full w-full touch-none select-none outline-none focus-visible:outline-2 focus-visible:-outline-offset-3 focus-visible:outline-acc"
      />

      <div
        ref={tipRef}
        aria-hidden
        className={`pointer-events-none absolute left-0 top-0 z-30 rounded-lg border border-line2 bg-panel px-2.5 py-2 text-xs text-ink opacity-0 transition-opacity duration-150 motion-reduce:transition-none ${
          props.hoverNeighbors ? "w-[250px]" : "max-w-[250px]"
        }`}
        // Above the page's own overlays (a legend, a ticker), which sit over the canvas.
        style={{ willChange: "transform", boxShadow: "var(--shadow)" }}
      >
        {hover && <HoverCard hover={hover} graph={props} />}
      </div>

      {!hasNodes && empty != null && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6 text-center">
          <div className="pointer-events-auto">{empty}</div>
        </div>
      )}

      {hasNodes && controls !== "off" && (
        <div
          className="pointer-events-none absolute z-10 flex flex-wrap items-start justify-end gap-1.5 transition-[right] duration-250 motion-reduce:transition-none *:pointer-events-auto"
          style={{ top: EDGE, left: EDGE + Math.max(insets?.left ?? 0, insets?.top ?? 0), right: EDGE + (insets?.right ?? 0) }}
        >
          {hasBar && <GraphReadings readings={readings} />}
          <GraphZoom readings={readings} onZoom={(factor) => engineRef.current?.zoomBy(factor)} onFit={() => engineRef.current?.zoomToFit(500)} />
        </div>
      )}

      {hasBar && (
        <div className="pointer-events-none absolute z-10 flex" style={{ left: EDGE, right: EDGE + corner, bottom: EDGE }}>
          <div className="pointer-events-auto min-w-0 max-w-full has-[input]:flex-1">
            <GraphBar
              ref={barRef}
              readings={readings}
              motion={motion}
              onMotion={changeMotion}
              onReplay={replay}
              onDay={(day) => engineRef.current?.setDay(day)}
              headRef={headRef}
            />
          </div>
        </div>
      )}
    </div>
  );
});

/** A node's colour and shape, as the canvas draws them. */
function Swatch({ node, colors }: { node: GraphNode; colors: Record<string, string> }) {
  return (
    <span
      className={`size-[7px] shrink-0 ${node.shape === "square" ? "rounded-[1px]" : "rounded-full"}`}
      style={{ background: node.color || colors[node.group] || "var(--ink3)" }}
    />
  );
}

/** What a node is and what it's joined to, real links first. */
function HoverCard({ hover, graph }: { hover: GraphHover; graph: ForceGraphProps }) {
  const { node, neighbors, total } = hover;
  return (
    <>
      <div className="flex min-w-0 items-center gap-1.5 font-medium">
        {graph.nodeIcon?.(node)}
        <span className="truncate">{node.label}</span>
      </div>
      {node.subtitle && <div className="mt-px line-clamp-2 text-[11px] leading-4 text-ink2">{node.subtitle}</div>}
      {graph.hoverNeighbors && (
        <div className="mt-1.5 flex flex-col gap-[3px] border-t border-line pt-1.5 text-[11px] leading-4">
          <div className="text-ink2">{total === 0 ? (graph.noNeighborsText ?? "No connections yet") : `${total.toLocaleString()} connection${total === 1 ? "" : "s"}`}</div>
          {neighbors.map((near) => {
            // "derived:in" beats "derived": a directed kind can read differently from each end.
            const worded = near.kind ? graph.linkLabels?.[`${near.kind}:${near.direction}`] : undefined;
            const word = near.kind ? (worded ?? graph.linkLabels?.[near.kind] ?? near.kind) : null;
            return (
              <div key={near.node.id} className="flex min-w-0 items-center gap-1.5">
                <Swatch node={near.node} colors={graph.colors} />
                <span className="min-w-0 flex-1 truncate">{near.node.label}</span>
                {word && (
                  <span className="flex shrink-0 items-center gap-0.5 text-ink3">
                    {!worded && near.direction === "in" && <ArrowLeft className="size-2.5" />}
                    {!worded && near.direction === "out" && <ArrowRight className="size-2.5" />}
                    {word}
                  </span>
                )}
              </div>
            );
          })}
          {total > neighbors.length && <div className="text-ink3">+{(total - neighbors.length).toLocaleString()} more. Click to see them all.</div>}
        </div>
      )}
    </>
  );
}
