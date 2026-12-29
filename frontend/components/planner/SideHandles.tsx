"use client";

import { memo, type ComponentType, type CSSProperties } from "react";
import { Handle, Position, useStore, type ReactFlowState } from "@xyflow/react";
import { SIDES, stripBox, stripMetrics, stripZoom, type Side } from "./interaction";

/**
 * The connection strips every connectable planner item carries: one source handle per side, as
 * long as the side and about 12 px thick on screen, mostly outside the border. Hovering one lights
 * a bar along that border; dragging from anywhere on it starts a connector (Loose mode, so a strip
 * also takes a connection that ends on it). The planner's connector ignores handles when it draws
 * (FloatingEdge anchors to the borders), so the strip only decides where a drag can start.
 *
 * AI Flow's whiteboard nodes (shape, text, sticky, icon, picture) bring their own two dots, shared
 * with AI Flow; the planner wraps them with these strips instead (withSideHandles) and its
 * stylesheet hides the dots, so AI Flow itself is unchanged.
 */

const POSITION: Record<Side, Position> = { t: Position.Top, r: Position.Right, b: Position.Bottom, l: Position.Left };

// Only a change of zoom step re-renders the strips (see stripZoom), not every frame of a zoom.
const zoomStep = (s: ReactFlowState) => stripZoom(s.transform[2]);

export const SideHandles = memo(function SideHandles() {
  const zoom = useStore(zoomStep);
  const metrics = stripMetrics(zoom);
  return (
    <>
      {SIDES.map((side) => (
        <Handle
          key={side}
          id={side}
          type="source"
          position={POSITION[side]}
          className="planner-side"
          style={stripBox(side, metrics) as CSSProperties}
        />
      ))}
    </>
  );
});

/** An AI Flow node type with the planner's side strips (positioned against xyflow's node box). */
export function withSideHandles<P extends object>(Node: ComponentType<P>): ComponentType<P> {
  const Wrapped = (props: P) => (
    <>
      <Node {...props} />
      <SideHandles />
    </>
  );
  Wrapped.displayName = `WithSideHandles(${Node.displayName || Node.name || "Node"})`;
  return memo(Wrapped) as unknown as ComponentType<P>;
}
