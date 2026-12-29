"use client";

import { useCallback, useMemo } from "react";
import dynamic from "next/dynamic";
import { NodeResizer, useStore, type ReactFlowState } from "@xyflow/react";
import { Star } from "lucide-react";
import { LucideGlyph, lucideIconSync, useLucideIcons } from "@/components/icons/lucideCatalog";
import { smoothPath } from "@/components/planner/freehand";
import { CardHandle } from "./CardHandle";
import { CONTENT_NODE_TYPES } from "./nodes";
import { flowPicture } from "./pictures";
import { renderShape } from "./shapes";
import { useFlow } from "./context";
import { useDark } from "./useDark";
import type { FlowNodeData, FlowNodeProps } from "./types";

/**
 * The whiteboard node types — shapes, text boxes, sticky notes, stickers,
 * freehand strokes and images.
 *
 * They intentionally have no chrome: the node *is* the drawing, so selection is
 * shown with a ring and everything else lives in the floating style bar.
 */

/** The colour new text and pen strokes are saved with: nearly black, which can't be seen on a dark canvas. */
export const DEFAULT_INK = "#111827";

/** Objects that cover the canvas, so dark ink on them can be read in either theme. */
const COVERS = new Set(["shape", "sticky", "image"]);

/**
 * The colour to DRAW a text box or a stroke in. Ink in the default colour follows the theme, unless it's
 * over something that covers the canvas (a note, a filled shape, a picture). Any other colour is drawn as
 * it is, and what's saved never changes. Only AI Flow's canvas does this: Planner handles its own ink.
 */
function useInk(id: string, color: string): string {
  const { themedInk } = useFlow();
  const dark = useDark();
  const check = !!themedInk && dark && color.toLowerCase() === DEFAULT_INK;
  const covered = useStore(
    useCallback(
      (s: ReactFlowState) => {
        const me = check ? s.nodeLookup.get(id) : undefined;
        if (!me) return false;
        const { x, y } = me.internals.positionAbsolute;
        const cx = x + (me.measured.width ?? 0) / 2;
        const cy = y + (me.measured.height ?? 0) / 2;
        for (const other of s.nodeLookup.values()) {
          const data = other.data as FlowNodeData;
          if (other.id === id || !COVERS.has(data.kind) || data.fill === "transparent") continue;
          const at = other.internals.positionAbsolute;
          if (cx >= at.x && cx <= at.x + (other.measured.width ?? 0) && cy >= at.y && cy <= at.y + (other.measured.height ?? 0)) return true;
        }
        return false;
      },
      [check, id],
    ),
  );
  return check && !covered ? "var(--ink)" : color;
}

function Resizer({
  id,
  selected,
  minW = 40,
  minH = 40,
  ratio,
}: {
  id: string;
  selected?: boolean;
  minW?: number;
  minH?: number;
  ratio?: boolean;
}) {
  const flow = useFlow();
  return (
    <NodeResizer
      minWidth={minW}
      minHeight={minH}
      keepAspectRatio={ratio}
      isVisible={!!selected}
      onResize={(_, params) => flow.resize(id, params.width, params.height)}
      lineClassName="!border-acc/60"
      handleClassName="!h-2.5 !w-2.5 !rounded-sm !border-2 !border-bg !bg-acc"
    />
  );
}

function NodeHandles({ name }: { name: string }) {
  return (
    <>
      <CardHandle side="in" name={name} small />
      <CardHandle side="out" name={name} small />
    </>
  );
}

/** An object's own words, for its connection points: the start of its text, or what kind of thing it is. */
const objectName = (data: FlowNodeData, kind: string): string => {
  const words = data.text?.trim().replace(/\s+/g, " ");
  return words ? `“${words.length > 40 ? `${words.slice(0, 40)}…` : words}”` : kind;
};

function ShapeNode({ id, data, selected }: FlowNodeProps) {
  const shapeType = data.shapeType ?? "rect";
  const fill = data.fill ?? "#c7d2fe";
  const stroke = data.stroke ?? "transparent";
  return (
    <div style={{ width: data.w ?? 150, height: data.h ?? 120 }} className={selected ? "rounded ring-2 ring-acc/70" : ""}>
      <Resizer id={id} selected={selected} />
      <NodeHandles name="shape" />
      <svg
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        width="100%"
        height="100%"
        style={{ display: "block", overflow: "visible" }}
      >
        {renderShape(shapeType, fill, stroke, data.strokeWidth ?? 2)}
      </svg>
    </div>
  );
}

function TextNode({ id, data, selected }: FlowNodeProps) {
  const flow = useFlow();
  const color = useInk(id, data.color ?? DEFAULT_INK);
  return (
    <div style={{ width: data.w ?? 220, height: data.h }} className={`rounded-md p-1 ${selected ? "ring-2 ring-acc/70" : ""}`}>
      <Resizer id={id} selected={selected} minW={80} minH={28} />
      <NodeHandles name={objectName(data, "text")} />
      <textarea
        value={data.text ?? ""}
        onChange={(e) => flow.setNodeData(id, { text: e.target.value })}
        placeholder="Text"
        aria-label="Text"
        className="nodrag nowheel h-full w-full resize-none bg-transparent outline-none placeholder:text-current/60"
        style={{
          color,
          fontSize: data.fontSize ?? 18,
          fontWeight: data.bold ? 700 : 400,
          textAlign: data.align ?? "left",
          lineHeight: 1.25,
        }}
      />
    </div>
  );
}

function StickyNode({ id, data, selected }: FlowNodeProps) {
  const flow = useFlow();
  const fill = data.fill ?? "#fef08a";
  return (
    <div
      style={{ width: data.w ?? 180, height: data.h ?? 180, background: fill }}
      className={`flex flex-col rounded p-3 shadow-md ${selected ? "ring-2 ring-acc" : ""}`}
    >
      <Resizer id={id} selected={selected} minW={90} minH={90} />
      <NodeHandles name={objectName(data, "sticky note")} />
      <textarea
        value={data.text ?? ""}
        onChange={(e) => flow.setNodeData(id, { text: e.target.value })}
        placeholder="Note…"
        aria-label="Sticky note"
        className="nodrag nowheel min-h-0 flex-1 resize-none bg-transparent text-[13px] leading-snug outline-none placeholder:text-black/60"
        style={{ color: data.color ?? "#1f2937", fontSize: data.fontSize ?? 13 }}
      />
    </div>
  );
}

// Brand logos (~100 KB of path data) load the first time a board draws one, not with AI Flow.
const BrandLogo = dynamic(() => import("@/components/icons/brands").then((m) => m.BrandLogo), { ssr: false });

/**
 * A sticker: an emoji, a brand logo (`brand`) or a Lucide icon (`icon`, by component name).
 *
 * Any Lucide name draws: the built-in handful at once, the rest after the full set loads (the
 * space stays empty meanwhile, rather than flashing a wrong glyph). A name this Lucide does not have
 * falls back to the star, as unknown icons always have.
 *
 * A logo keeps its brand colours until the style bar gives it a `color`; then it is drawn in that
 * one colour (BrandLogo's mono drawing), like the line icons.
 */
function IconNode({ id, data, selected }: FlowNodeProps) {
  const size = Math.min(data.w ?? 64, data.h ?? 64);
  const brand = typeof data.brand === "string" && data.brand ? data.brand : null;
  const icon = !brand && !data.emoji && data.icon ? data.icon : null;
  const { icons, error } = useLucideIcons(!!icon && !lucideIconSync(icon));
  // Unknown to this Lucide — or the icon set could not load: the star, never an invisible node.
  const unknown = icon ? !lucideIconSync(icon) && (error || (!!icons && !icons[icon])) : !brand && !data.emoji;
  const glyph = { width: "82%", height: "82%", color: data.color ?? "#4f46e5" };
  return (
    <div
      style={{ width: data.w ?? 64, height: data.h ?? 64 }}
      className={`flex items-center justify-center ${selected ? "rounded ring-2 ring-acc/70" : ""}`}
    >
      <Resizer id={id} selected={selected} ratio minW={28} minH={28} />
      <NodeHandles name="icon" />
      {data.emoji ? (
        <span style={{ fontSize: 0.82 * size, lineHeight: 1 }}>{data.emoji}</span>
      ) : brand ? (
        <span className="flex h-[82%] w-[82%]" style={data.color ? { color: data.color } : undefined}>
          <BrandLogo brand={brand} mono={!!data.color} size="100%" />
        </span>
      ) : icon && !unknown ? (
        <LucideGlyph name={icon} style={glyph} strokeWidth={2} />
      ) : (
        <Star style={glyph} />
      )}
    </div>
  );
}

/**
 * A freehand stroke. Drawn as quadratic curves through the midpoints of the stored points
 * (smoothPath), so a simplified stroke still reads as ink rather than a polyline.
 *
 * Marker strokes are translucent (half opacity in light, a touch more in dark) with round caps.
 * The multiply / screen blend that makes a highlighter read as ink on paper has to sit on the
 * node's WRAPPER — the wrapper's transform makes it an isolated compositing group, so a blend
 * set in here would only ever blend with the node's own empty box. The Planner puts it there
 * (className "planner-marker"); AI Flow keeps the translucency alone, as before.
 *
 * The wide transparent path is the stroke's hit area: the Planner turns pointer events off on
 * the wrapper so only the ink is clickable. In AI Flow the wrapper still takes clicks, as it did.
 *
 * `color` may be a CSS variable (the Planner's theme-following ink), so it is applied as a style,
 * where var() works, rather than as an SVG presentation attribute, where it does not.
 */
function DrawNode({ id, data, selected }: FlowNodeProps) {
  const points = data.points;
  const d = useMemo(() => smoothPath(points), [points]);
  const color = useInk(id, data.color ?? DEFAULT_INK);
  if (!points?.length) return <div style={{ width: data.w ?? 1, height: data.h ?? 1 }} />;

  const width = data.strokeWidth ?? 3;
  const marker = data.fill === "marker";
  return (
    <div style={{ width: data.w ?? 1, height: data.h ?? 1 }} className={selected ? "rounded ring-2 ring-acc/70" : ""}>
      <svg
        width="100%"
        height="100%"
        viewBox={`0 0 ${data.w ?? 1} ${data.h ?? 1}`}
        className={marker ? "opacity-50 dark:opacity-55" : undefined}
        style={{ overflow: "visible", pointerEvents: "none" }}
      >
        <path
          d={d}
          fill="none"
          stroke="transparent"
          strokeWidth={Math.max(width, 14)}
          strokeLinecap="round"
          strokeLinejoin="round"
          style={{ pointerEvents: "stroke" }}
        />
        <path
          d={d}
          fill="none"
          strokeWidth={width}
          strokeLinecap="round"
          strokeLinejoin="round"
          style={{ stroke: color }}
        />
      </svg>
    </div>
  );
}

function ImageNode({ id, data, selected }: FlowNodeProps) {
  const src = flowPicture(data.url);
  return (
    <div
      style={{ width: data.w ?? 280, height: data.h ?? 200 }}
      className={`rounded-md ${selected ? "ring-2 ring-acc" : ""}`}
    >
      <Resizer id={id} selected={selected} minW={60} minH={40} />
      <NodeHandles name="image" />
      {src ? (
        <img src={src} alt="" draggable={false} className="h-full w-full select-none rounded-md object-cover" />
      ) : (
        <div className="flex h-full w-full items-center justify-center rounded-md border border-dashed border-line2 bg-raise text-[11px] text-ink2">
          image
        </div>
      )}
    </div>
  );
}

export const NODE_TYPES = {
  ...CONTENT_NODE_TYPES,
  shape: ShapeNode,
  text: TextNode,
  sticky: StickyNode,
  icon: IconNode,
  draw: DrawNode,
  image: ImageNode,
};
