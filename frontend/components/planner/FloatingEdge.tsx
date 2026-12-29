"use client";

import { memo } from "react";
import {
  BaseEdge,
  EdgeLabelRenderer,
  Position,
  getBezierPath,
  useInternalNode,
  useStoreApi,
  type Edge,
  type EdgeProps,
  type InternalNode,
} from "@xyflow/react";
import { SiteText } from "@/components/v2/SiteIcon";
import type { PlannerEdgeData } from "@/lib/planner/types";

/**
 * A planner connector: attached to the two items' borders wherever they face each other, not
 * to fixed handles, so it follows a note, a sticker or a document card of any size as they
 * move (xyflow's "floating edges" technique, with node bounds from useInternalNode).
 *
 * Where it attaches:
 *  - items side by side with a real vertical overlap → the facing sides, at the middle of the
 *    overlap, so the connector runs straight across;
 *  - items stacked with a real horizontal overlap → likewise top/bottom;
 *  - anything else (diagonal, overlapping) → where the line between the two centres crosses
 *    each border.
 * The curve leaves each border square to it (a bezier), so aligned items get a straight line.
 *
 * Arrowheads: this edge draws its OWN markers, one `<marker>` per edge in its own `<defs>`, from
 * `data.arrow` ("end" by default, "both", "none") and the edge's colour. It ignores the
 * markerStart / markerEnd props xyflow passes, so the head always matches the line — its
 * colour (including theme-following defaults and the selected state) and its thickness. The
 * line stops at the arrowhead's base instead of running under it, which keeps translucent
 * colours clean.
 *
 * An item connected to itself gets a small loop off its top-right corner.
 */

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Anchor {
  x: number;
  y: number;
  side: Position;
}

/** The connector's default ink. Follows light and dark themes. */
export const DEFAULT_EDGE_COLOR = "var(--ref)";
const SELECTED_EDGE_COLOR = "var(--acc)";

/** Arrowhead length and width, in canvas units. */
export const ARROW = 11;
/** Space left between an item's border and the connector's tip. */
export const GAP = 3;
/** How wide the band along a connector that takes the pointer is, in canvas units. */
const HIT_WIDTH = 22;
/** Least facing overlap (canvas units) for the straight side-to-side attachment. */
const MIN_OVERLAP = 16;

const NORMAL: Record<Position, [number, number]> = {
  [Position.Left]: [-1, 0],
  [Position.Right]: [1, 0],
  [Position.Top]: [0, -1],
  [Position.Bottom]: [0, 1],
};

/** Where the ray from the centre of `r` towards (px, py) leaves `r`, and through which side. */
export function borderPoint(r: Box, px: number, py: number): Anchor {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const dx = px - cx;
  const dy = py - cy;
  if (dx === 0 && dy === 0) return { x: cx, y: r.y, side: Position.Top };
  const sx = dx !== 0 ? r.w / 2 / Math.abs(dx) : Infinity;
  const sy = dy !== 0 ? r.h / 2 / Math.abs(dy) : Infinity;
  if (sx <= sy) return { x: cx + dx * sx, y: cy + dy * sx, side: dx > 0 ? Position.Right : Position.Left };
  return { x: cx + dx * sy, y: cy + dy * sy, side: dy > 0 ? Position.Bottom : Position.Top };
}

/** The two border points a connector between `a` (source) and `b` (target) attaches to. */
export function floatingAnchors(a: Box, b: Box): { source: Anchor; target: Anchor } | null {
  const overlapY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  const overlapX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);

  if (overlapY >= MIN_OVERLAP && overlapX < 0) {
    const y = Math.max(a.y, b.y) + overlapY / 2;
    return b.x >= a.x + a.w
      ? { source: { x: a.x + a.w, y, side: Position.Right }, target: { x: b.x, y, side: Position.Left } }
      : { source: { x: a.x, y, side: Position.Left }, target: { x: b.x + b.w, y, side: Position.Right } };
  }
  if (overlapX >= MIN_OVERLAP && overlapY < 0) {
    const x = Math.max(a.x, b.x) + overlapX / 2;
    return b.y >= a.y + a.h
      ? { source: { x, y: a.y + a.h, side: Position.Bottom }, target: { x, y: b.y, side: Position.Top } }
      : { source: { x, y: a.y, side: Position.Top }, target: { x, y: b.y + b.h, side: Position.Bottom } };
  }

  const acx = a.x + a.w / 2;
  const acy = a.y + a.h / 2;
  const bcx = b.x + b.w / 2;
  const bcy = b.y + b.h / 2;
  if (acx === bcx && acy === bcy) return null;
  return { source: borderPoint(a, bcx, bcy), target: borderPoint(b, acx, acy) };
}

const push = (p: Anchor, d: number): Anchor => ({
  x: p.x + NORMAL[p.side][0] * d,
  y: p.y + NORMAL[p.side][1] * d,
  side: p.side,
});

export interface EdgeGeometry {
  path: string;
  /**
   * What takes the pointer: the drawn path plus the arrowheads it stops short of. On a month or
   * week page two neighbouring items are a dozen pixels apart and the arrowhead is half of what
   * shows of the connector, so a click on it has to count.
   */
  hitPath: string;
  labelX: number;
  labelY: number;
}

const segment = (a: { x: number; y: number }, b: { x: number; y: number }) => ` M ${a.x},${a.y} L ${b.x},${b.y}`;

/**
 * The connector's path: the anchors pushed off the borders by GAP, and an arrowed end pulled
 * back by the arrowhead's length (the marker's base sits on the path's end, its tip on the
 * gap). When the items nearly touch, the offsets shrink together so the path never folds back.
 */
export function floatingPath(a: Box, b: Box, arrow: "end" | "both" | "none" = "end"): EdgeGeometry | null {
  const anchors = floatingAnchors(a, b);
  if (!anchors) return null;
  const startArrow = arrow === "both" ? ARROW : 0;
  const endArrow = arrow === "none" ? 0 : ARROW;
  const room = Math.hypot(anchors.target.x - anchors.source.x, anchors.target.y - anchors.source.y);
  const wanted = 2 * GAP + startArrow + endArrow;
  const k = wanted > 0 && room < wanted + 6 ? Math.max(0, room - 6) / wanted : 1;
  const s = push(anchors.source, (GAP + startArrow) * k);
  const t = push(anchors.target, (GAP + endArrow) * k);
  const [path, labelX, labelY] = getBezierPath({
    sourceX: s.x,
    sourceY: s.y,
    sourcePosition: s.side,
    targetX: t.x,
    targetY: t.y,
    targetPosition: t.side,
  });
  // Each arrowhead runs from the path's end to the gap before the border, square to the border.
  const hitPath =
    path + (endArrow ? segment(t, push(anchors.target, GAP * k)) : "") + (startArrow ? segment(push(anchors.source, GAP * k), s) : "");
  return { path, hitPath, labelX, labelY };
}

/** A connector from an item to itself: a loop off its top-right corner, arrowing back in. */
export function loopPath(r: Box, arrow: "end" | "both" | "none" = "end"): EdgeGeometry {
  const size = Math.max(28, Math.min(56, Math.min(r.w, r.h) * 0.45));
  const sx = r.x + r.w - Math.min(r.w * 0.28, size);
  const sy = r.y - GAP - (arrow === "both" ? ARROW : 0);
  const ex = r.x + r.w + GAP + (arrow === "none" ? 0 : ARROW);
  const ey = r.y + Math.min(r.h * 0.28, size);
  const path = `M ${sx} ${sy} C ${sx} ${sy - size * 1.4}, ${ex + size * 1.4} ${ey}, ${ex} ${ey}`;
  const hitPath =
    path +
    (arrow === "none" ? "" : segment({ x: ex, y: ey }, { x: r.x + r.w + GAP, y: ey })) +
    (arrow === "both" ? segment({ x: sx, y: r.y - GAP }, { x: sx, y: sy }) : "");
  return { path, hitPath, labelX: r.x + r.w + size * 0.55, labelY: r.y - size * 0.55 };
}

function boxOf(node: InternalNode | undefined): Box | null {
  if (!node) return null;
  const w = node.measured?.width ?? node.width ?? 0;
  const h = node.measured?.height ?? node.height ?? 0;
  if (!w || !h) return null;
  const { x, y } = node.internals.positionAbsolute;
  return { x, y, w, h };
}

const markerId = (edgeId: string, end: "start" | "end") => `planner-arrow-${edgeId.replace(/[^\w-]/g, "_")}-${end}`;

/** A solid arrowhead whose base (x = 0) sits on the path's end; it points along the path. */
function ArrowMarker({ id, color }: { id: string; color: string }) {
  return (
    <marker
      id={id}
      viewBox="0 0 10 10"
      refX={0}
      refY={5}
      markerWidth={ARROW}
      markerHeight={ARROW}
      markerUnits="userSpaceOnUse"
      orient="auto-start-reverse"
    >
      <path
        d="M 0 0.6 L 10 5 L 0 9.4 Z"
        style={{ fill: color, stroke: color, strokeWidth: 0.8, strokeLinejoin: "round" }}
      />
    </marker>
  );
}

function FloatingEdgeImpl({ id, source, target, data, selected }: EdgeProps<Edge<PlannerEdgeData>>) {
  const sourceNode = useInternalNode(source);
  const targetNode = useInternalNode(target);
  const store = useStoreApi();

  const a = boxOf(sourceNode);
  const b = boxOf(targetNode);
  if (!a || !b) return null;

  const arrow = data?.arrow === "both" || data?.arrow === "none" ? data.arrow : "end";
  const geo = source === target ? loopPath(a, arrow) : floatingPath(a, b, arrow);
  if (!geo) return null;

  const own = typeof data?.color === "string" && data.color ? data.color : DEFAULT_EDGE_COLOR;
  const color = selected ? SELECTED_EDGE_COLOR : own;
  const endId = markerId(id, "end");
  const startId = markerId(id, "start");
  const label = typeof data?.label === "string" ? data.label.trim() : "";

  return (
    <>
      <defs>
        {arrow !== "none" && <ArrowMarker id={endId} color={color} />}
        {arrow === "both" && <ArrowMarker id={startId} color={color} />}
      </defs>
      <BaseEdge
        id={id}
        path={geo.path}
        markerEnd={arrow !== "none" ? `url(#${endId})` : undefined}
        markerStart={arrow === "both" ? `url(#${startId})` : undefined}
        // The pointer goes to hitPath below, arrowheads included, rather than to the drawn path.
        interactionWidth={0}
        style={{
          stroke: color,
          strokeWidth: selected ? 2.75 : 1.75,
          strokeDasharray: data?.dashed ? "7 6" : undefined,
          strokeLinecap: data?.dashed ? "round" : "butt",
          fill: "none",
        }}
      />
      <path d={geo.hitPath} fill="none" strokeOpacity={0} strokeWidth={HIT_WIDTH} className="react-flow__edge-interaction" />
      {label && (
        <EdgeLabelRenderer>
          <div
            onClick={() => store.getState().addSelectedEdges([id])}
            title={label}
            style={{
              position: "absolute",
              transform: `translate(-50%, -50%) translate(${geo.labelX}px, ${geo.labelY}px)`,
              pointerEvents: "all",
              borderColor: color,
            }}
            className={`nodrag nopan max-w-[240px] cursor-pointer rounded-[14px] border bg-panel px-2.5 py-0.5 text-center text-[11.5px] font-medium leading-snug text-ink ${
              selected ? "outline-2 outline-acc" : ""
            }`}
          >
            {/* AI chat can add connectors too, so only icons the app already has. */}
            <span className="line-clamp-2 break-words">
              <SiteText untrusted size={12}>
                {label}
              </SiteText>
            </span>
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

export const FloatingEdge = memo(FloatingEdgeImpl);

export default FloatingEdge;
