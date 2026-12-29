"use client";

import type { CSSProperties, ReactNode } from "react";
import { NodeResizer, type Node, type NodeProps } from "@xyflow/react";
import { Lock } from "lucide-react";
import { BRAND_BY_KEY, BrandLogo } from "@/components/icons/brands";
import type { PlannerLogoData, PlannerStickerData } from "@/lib/planner/types";
import { usePlanner } from "./context";
import { SideHandles } from "./SideHandles";
import {
  EMOJI_FONT,
  EMOJI_SIZE,
  LOGO_SIZE,
  STAMP_FONT,
  STAMP_HEIGHT,
  STAMP_PAD,
  STAMP_ROTATION,
  STAMP_TRACKING,
  stampBox,
  stampInk,
  stampSize,
  stampTextWidth,
  stickerForEmoji,
} from "./stickers";

/**
 * The planner's sticker nodes: an emoji, a rubber stamp ("DONE", "URGENT") and a brand logo.
 *
 * Like AI Flow's whiteboard nodes they have no chrome — the node is the drawing — so selection is
 * a ring and the resize handles, and each side is a connector strip that lights up on hover
 * (SideHandles). All three keep their aspect ratio when resized: a stretched emoji or logo is
 * never what anyone wants.
 *
 * Turning a sticker (data.rotation, from the style bar) never changes its size: the node's box is
 * the stamp at its default tilt, or the emoji's square, and other angles draw past the box the way
 * any turned object would, instead of shrinking the ink to fit.
 */

type StickerNodeType = Node<PlannerStickerData, "sticker">;
type LogoNodeType = Node<PlannerLogoData, "logo">;

/** The shared frame: size, selection ring, resizer, connector strips and the lock badge. */
function StickerFrame({
  id,
  selected,
  locked,
  w,
  h,
  minW,
  minH,
  label,
  children,
}: {
  id: string;
  selected?: boolean;
  locked?: boolean;
  w: number;
  h: number;
  minW: number;
  minH: number;
  label: string;
  children: ReactNode;
}) {
  const planner = usePlanner();
  return (
    <div
      style={{ width: w, height: h }}
      role="group"
      aria-label={locked ? `${label} (locked)` : label}
      className={`group relative rounded-[10px] ${selected ? "ring-2 ring-acc" : ""}`}
    >
      <NodeResizer
        minWidth={minW}
        minHeight={minH}
        keepAspectRatio
        isVisible={!!selected && !locked}
        onResize={(_, p) => planner.resize(id, p.width, p.height)}
        lineClassName="!border-acc/60"
        handleClassName="!h-2.5 !w-2.5 !rounded-sm !border-2 !border-acc !bg-panel"
      />
      <SideHandles />
      {children}
      {locked && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            planner.unlock(id);
          }}
          title="Locked. Click to unlock"
          aria-label={`Unlock ${label}`}
          className={`nodrag nopan absolute -right-2 -top-2 z-10 flex h-5 w-5 items-center justify-center rounded-full border border-line2 bg-panel text-ink2 transition-opacity hover:text-ink focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-acc motion-reduce:transition-none ${
            selected ? "opacity-100" : "opacity-0 group-hover:opacity-100"
          }`}
        >
          <Lock className="h-3 w-3" />
        </button>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ stamp art */

/**
 * A rubber stamp: a rounded frame with a thin inner rule and the label in heavy capitals, in
 * slightly translucent ink. Drawn in its own units — STAMP_HEIGHT tall, as wide as the label needs —
 * and scaled so that the stamp at its default tilt fills the node (the box stickerSize gives it), so
 * frame and lettering keep their proportions at any size and any angle. The label is held to its
 * measured width with textLength, so it cannot overflow the frame even before the heading font has
 * loaded.
 *
 * No worn-ink texture: an SVG filter is rasterised before the board's zoom transform, so it turns
 * to pixelated noise when zoomed in, and it costs a filter pass per stamp on every pan.
 */
function StampArt({ label, color, rotation }: { label: string; color: string; rotation: number }) {
  const text = label.toUpperCase();
  const { w, h } = stampSize(text, STAMP_HEIGHT);
  const box = stampBox(text, STAMP_ROTATION);

  const frame = h * 0.06;
  const gap = h * 0.075;
  const rule = h * 0.025;
  const radius = h * 0.16;
  const inset = frame + gap + rule / 2;
  const font = h * STAMP_FONT;
  const room = w - 2 * h * STAMP_PAD;
  const ink = stampInk(color);

  return (
    <svg
      viewBox={`${-box.w / 2} ${-box.h / 2} ${box.w} ${box.h}`}
      width="100%"
      height="100%"
      preserveAspectRatio="xMidYMid meet"
      aria-hidden
      focusable="false"
      className="block overflow-visible [color:var(--stamp-ink)] dark:[color:var(--stamp-ink-dark)]"
      style={{ "--stamp-ink": ink.light, "--stamp-ink-dark": ink.dark } as CSSProperties}
    >
      <g transform={`rotate(${rotation})`} opacity={0.9}>
        <rect
          x={-w / 2 + frame / 2}
          y={-h / 2 + frame / 2}
          width={w - frame}
          height={h - frame}
          rx={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth={frame}
        />
        <rect
          x={-w / 2 + inset}
          y={-h / 2 + inset}
          width={w - 2 * inset}
          height={h - 2 * inset}
          rx={Math.max(1, radius - inset * 0.8)}
          fill="none"
          stroke="currentColor"
          strokeWidth={rule}
        />
        <text
          x={0}
          // Baseline half a cap height below the centre: capitals sit dead centre in the frame.
          y={font * 0.357}
          textAnchor="middle"
          fontSize={font}
          fontWeight={800}
          letterSpacing={font * STAMP_TRACKING}
          textLength={Math.min(stampTextWidth(text, font), room)}
          lengthAdjust="spacingAndGlyphs"
          fill="currentColor"
          style={{ fontFamily: "var(--font-heading)" }}
        >
          {text}
        </text>
      </g>
    </svg>
  );
}

/* ------------------------------------------------------------------ nodes */

/** An emoji sticker or a rubber stamp (PlannerStickerData). */
export function StickerNode({ id, data, selected }: NodeProps<StickerNodeType>) {
  const stamp = data.stamp && typeof data.stamp.label === "string" && data.stamp.label.trim() ? data.stamp : null;

  if (stamp) {
    const rotation = typeof data.rotation === "number" ? data.rotation : STAMP_ROTATION;
    // Created without a size: the box stickerSize would have given it.
    const box = stampBox(stamp.label, STAMP_ROTATION);
    const w = data.w ?? Math.round(box.w);
    const h = data.h ?? Math.round((w * box.h) / box.w);
    const name = `${stamp.label.trim()} stamp`;
    return (
      <StickerFrame id={id} selected={selected} locked={!!data.locked} w={w} h={h} minW={Math.round((24 * w) / h)} minH={24} label={name}>
        <StampArt label={stamp.label.trim()} color={stamp.color || "#ef4444"} rotation={rotation} />
      </StickerFrame>
    );
  }

  const w = data.w ?? EMOJI_SIZE;
  const h = data.h ?? w;
  const emoji = typeof data.emoji === "string" ? data.emoji : "";
  const rotation = typeof data.rotation === "number" ? data.rotation : 0;
  const side = Math.min(w, h);
  const name = (emoji && stickerForEmoji(emoji)?.name) || (emoji ? "Emoji sticker" : "Empty sticker");

  return (
    <StickerFrame id={id} selected={selected} locked={!!data.locked} w={w} h={h} minW={24} minH={24} label={name}>
      {emoji ? (
        <div className="pointer-events-none flex h-full w-full select-none items-center justify-center" aria-hidden>
          <span
            style={{
              fontFamily: EMOJI_FONT,
              // 80% of the box leaves the glyph's own side bearings inside it.
              fontSize: Math.max(8, side * 0.8),
              lineHeight: 1,
              display: "block",
              transform: rotation ? `rotate(${rotation}deg)` : undefined,
              filter: "drop-shadow(0 1px 1px rgb(0 0 0 / 0.14)) drop-shadow(0 3px 6px rgb(0 0 0 / 0.12))",
            }}
          >
            {emoji}
          </span>
        </div>
      ) : (
        <div className="flex h-full w-full items-center justify-center rounded-[10px] border-2 border-dashed border-line2 text-[11px] font-semibold text-ink2">
          ?
        </div>
      )}
    </StickerFrame>
  );
}

/** A social, AI or tool brand mark (PlannerLogoData), bare or on a rounded tile. */
export function LogoNode({ id, data, selected }: NodeProps<LogoNodeType>) {
  const w = data.w ?? LOGO_SIZE;
  const h = data.h ?? w;
  const brand = typeof data.brand === "string" ? data.brand : "";
  const name = BRAND_BY_KEY[brand] ? `${BRAND_BY_KEY[brand].name} logo` : "Logo";

  return (
    <StickerFrame id={id} selected={selected} locked={!!data.locked} w={w} h={h} minW={24} minH={24} label={name}>
      {data.tile ? (
        // The tile follows the theme: brand marks carry a dark-theme ink (a white X, a white GitHub cat)
        // that would vanish on a white plate in dark mode.
        <div className="pointer-events-none flex h-full w-full items-center justify-center rounded-[22%] bg-white shadow-[0_1px_3px_rgb(0_0_0/0.18)] ring-1 ring-line2 dark:bg-raise">
          <BrandLogo brand={brand} size="100%" className="h-[62%] w-[62%]" />
        </div>
      ) : (
        <div className="pointer-events-none h-full w-full">
          <BrandLogo brand={brand} size="100%" className="block h-full w-full" />
        </div>
      )}
    </StickerFrame>
  );
}
