"use client";

import { useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import {
  Bold,
  BringToFront,
  Highlighter,
  Image as ImageIcon,
  Loader2,
  Minus,
  MousePointer2,
  Pencil,
  Plus,
  SendToBack,
  Shapes,
  Smile,
  Sticker,
  StickyNote,
  Type,
  X,
} from "lucide-react";
import { Menu } from "./Menu";
import { EMOJI, PALETTE } from "./shapes";
import type { FlowNodeData } from "./types";

/**
 * Left tool rail + the floating style bar for the selected whiteboard object.
 *
 * Every tool returns the canvas to "select" mode — the rail sets what the *next*
 * click creates, it isn't a mode you stay in (except pen/marker, which are).
 */

/** The palette's names, for screen readers and tooltips. */
const COLOR_NAMES: Record<string, string> = {
  "#111827": "Black",
  "#ffffff": "White",
  "#ef4444": "Red",
  "#f97316": "Orange",
  "#f59e0b": "Amber",
  "#eab308": "Yellow",
  "#22c55e": "Green",
  "#10b981": "Emerald",
  "#06b6d4": "Cyan",
  "#3b82f6": "Blue",
  "#6366f1": "Indigo",
  "#8b5cf6": "Violet",
};

/** What each of EMOJI (shapes.tsx) is called, in the same order. */
const EMOJI_NAMES = [
  ...["Grinning face", "Heart eyes", "Star eyes", "Sunglasses", "Party face", "Thinking face"],
  ...["Thumbs up", "Clapping hands", "Raised hands", "Fire", "Sparkles", "Star"],
  ...["Light bulb", "Rocket", "Target", "Tick", "Cross", "Warning"],
  ...["Red heart", "100", "Rising chart", "Pin", "Trophy", "Party popper"],
];

export type CanvasTool = "select" | "pen" | "marker";

export type AddKind = "text" | "sticky" | "shape" | "icon";

type Flyout = "shapes" | "icons" | "emoji" | null;

// The shape library carries the brand-logo catalogue and is the door to the full Lucide set (itself
// a separate lazy chunk): neither is in AI Flow's first load, both arrive the first time it opens.
const ShapeLibrary = dynamic(() => import("./ShapeLibrary").then((m) => m.ShapeLibrary), {
  ssr: false,
  loading: () => (
    <div role="status" aria-label="Loading the shape library" className="rn-pop h-[480px] max-h-[calc(100dvh-24px)] w-[360px] items-center justify-center">
      <Loader2 aria-hidden className="h-5 w-5 animate-spin text-ink3 motion-reduce:animate-none" />
    </div>
  ),
});

// Only the style bar of a selected logo needs a mark (its "brand colours" swatch); same lazy chunk.
const BrandLogo = dynamic(() => import("@/components/icons/brands").then((m) => m.BrandLogo), { ssr: false });

function ToolButton({
  active,
  expanded,
  title,
  onClick,
  children,
}: {
  active?: boolean;
  /** Set on the buttons that open a flyout: whether theirs is open. */
  expanded?: boolean;
  title: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-haspopup={expanded === undefined ? undefined : "dialog"}
      aria-expanded={expanded}
      onClick={onClick}
      aria-pressed={expanded === undefined ? active : undefined}
      className={`flex h-10 w-10 items-center justify-center rounded-lg [@media(max-height:720px)]:h-8 [@media(max-height:720px)]:w-9 [&_svg]:size-5 ${
        active ? "bg-acc text-on-acc" : "text-ink2 hover:bg-raise hover:text-ink"
      }`}
    >
      {children}
    </button>
  );
}

export function CanvasToolbar({
  tool,
  setTool,
  onAdd,
  onAddImage,
  selected,
  onStyle,
  onLayer,
}: {
  tool: CanvasTool;
  setTool: (tool: CanvasTool | ((prev: CanvasTool) => CanvasTool)) => void;
  onAdd: (kind: AddKind, data?: Partial<FlowNodeData>) => void;
  onAddImage: () => void;
  selected: { id: string; data: FlowNodeData } | null;
  onStyle: (id: string, patch: Partial<FlowNodeData>) => void;
  onLayer: (id: string, direction: "front" | "back") => void;
}) {
  const [flyout, setFlyout] = useState<Flyout>(null);
  const close = () => setFlyout(null);

  return (
    <>
      <div className="absolute left-3 top-1/2 z-20 -translate-y-1/2">
        {/* data-shape-library-host: a click on the rail is the rail's to handle (switching the library
            between Shapes and Icons, or swapping it for the emoji flyout), not an outside click. */}
        <div
          data-shape-library-host
          role="toolbar"
          aria-label="Canvas tools"
          aria-orientation="vertical"
          className="rn-pop gap-1 [@media(max-height:720px)]:gap-0.5 [@media(max-height:720px)]:p-1"
        >
          <ToolButton
            title="Select / move  (V)"
            active={tool === "select" && !flyout}
            onClick={() => {
              setTool("select");
              close();
            }}
          >
            <MousePointer2 aria-hidden />
          </ToolButton>

          <ToolButton
            title="Text box  (T)"
            onClick={() => {
              setTool("select");
              close();
              onAdd("text");
            }}
          >
            <Type aria-hidden />
          </ToolButton>

          <ToolButton
            title="Shapes  (R = rectangle, O = ellipse)"
            active={flyout === "shapes"}
            expanded={flyout === "shapes"}
            onClick={() => {
              setTool("select");
              setFlyout((f) => (f === "shapes" ? null : "shapes"));
            }}
          >
            <Shapes aria-hidden />
          </ToolButton>

          <ToolButton
            title="Sticky note  (S)"
            onClick={() => {
              setTool("select");
              close();
              onAdd("sticky");
            }}
          >
            <StickyNote aria-hidden />
          </ToolButton>

          <ToolButton
            title="Image — upload  (I)"
            onClick={() => {
              setTool("select");
              close();
              onAddImage();
            }}
          >
            <ImageIcon aria-hidden />
          </ToolButton>

          <ToolButton
            title="Pen — draw  (P)"
            active={tool === "pen"}
            onClick={() => {
              close();
              setTool(tool === "pen" ? "select" : "pen");
            }}
          >
            <Pencil aria-hidden />
          </ToolButton>

          <ToolButton
            title="Marker — highlight  (M)"
            active={tool === "marker"}
            onClick={() => {
              close();
              setTool(tool === "marker" ? "select" : "marker");
            }}
          >
            <Highlighter aria-hidden />
          </ToolButton>

          <ToolButton
            title="Icons & logos"
            active={flyout === "icons"}
            expanded={flyout === "icons"}
            onClick={() => {
              setTool("select");
              setFlyout((f) => (f === "icons" ? null : "icons"));
            }}
          >
            <Sticker aria-hidden />
          </ToolButton>

          <ToolButton
            title="Emoji"
            active={flyout === "emoji"}
            expanded={flyout === "emoji"}
            onClick={() => {
              setTool("select");
              setFlyout((f) => (f === "emoji" ? null : "emoji"));
            }}
          >
            <Smile aria-hidden />
          </ToolButton>
        </div>

        {(flyout === "shapes" || flyout === "icons") && (
          // Centred on the rail (itself centred on the canvas), so the tall library has room both ways.
          <div className="absolute left-full top-1/2 ml-2 -translate-y-1/2">
            <ShapeLibrary
              initialTab={flyout}
              onShape={(shapeType) => {
                onAdd("shape", { shapeType });
                close();
              }}
              onIcon={(icon) => {
                onAdd("icon", { icon });
                close();
              }}
              // New icon nodes get an indigo `color`; a logo keeps its brand colours until the style
              // bar sets one (then it is drawn in that colour), so the default is cleared here.
              onLogo={(brand) => {
                onAdd("icon", { brand, color: undefined });
                close();
              }}
              onClose={close}
            />
          </div>
        )}

        {flyout === "emoji" && (
          <div data-menu-host className="absolute bottom-0 left-full ml-2">
            <Menu label="Emoji" role="dialog" onClose={close} className="w-[244px] !p-2.5">
              <div className="mb-1 flex items-center justify-between">
                <h2 className="text-xs font-medium text-ink2">Emoji</h2>
                <button
                  type="button"
                  onClick={close}
                  aria-label="Close emoji"
                  title="Close"
                  className="inline-flex size-7 items-center justify-center rounded-md text-ink2 hover:bg-raise hover:text-ink"
                >
                  <X aria-hidden className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="grid max-h-64 grid-cols-6 gap-0.5 overflow-y-auto">
                {EMOJI.map((emoji, i) => (
                  <button
                    key={emoji}
                    type="button"
                    title={EMOJI_NAMES[i]}
                    aria-label={EMOJI_NAMES[i]}
                    onClick={() => {
                      onAdd("icon", { emoji });
                      close();
                    }}
                    className="flex aspect-square items-center justify-center rounded-md border border-transparent text-xl hover:border-acc hover:bg-tint"
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            </Menu>
          </div>
        )}
      </div>

      {selected && ["shape", "text", "sticky", "icon", "draw", "image"].includes(selected.data.kind) && (
        <StyleBar key={selected.id} sel={selected} onStyle={onStyle} onLayer={onLayer} />
      )}
    </>
  );
}

function StyleBar({
  sel,
  onStyle,
  onLayer,
}: {
  sel: { id: string; data: FlowNodeData };
  onStyle: (id: string, patch: Partial<FlowNodeData>) => void;
  onLayer: (id: string, direction: "front" | "back") => void;
}) {
  const { id, data } = sel;
  const filled = data.kind === "shape" || data.kind === "sticky";
  const key = filled ? "fill" : "color";
  // A logo with no colour of its own is in its brand colours: no swatch is the current one then.
  const brand = data.kind === "icon" && typeof data.brand === "string" ? data.brand : null;
  const value = (data[key] as string | undefined) ?? (brand ? "" : filled ? "#c7d2fe" : "#111827");
  // Emoji stickers and images have no tintable colour.
  const colorable = !(data.kind === "icon" && data.emoji) && data.kind !== "image";

  return (
    <div
      role="toolbar"
      aria-label="Style"
      // Below the Research and Document buttons until the canvas is wide enough for both on one line.
      className="rn-pop absolute top-[52px] left-1/2 z-30 w-max max-w-[calc(100%-24px)] -translate-x-1/2 !flex-row flex-wrap items-center gap-x-2 gap-y-1.5 !px-2.5 !py-[5px] text-[11px] text-ink2 min-[1480px]:top-3"
    >
      {colorable && (
        <>
          <span>{filled ? "Fill" : "Color"}</span>
          <div className="flex flex-wrap items-center gap-[5px]">
            {brand && (
              // Back to the logo as the brand draws it, after a swatch turned it one colour.
              <button
                type="button"
                onClick={() => onStyle(id, { color: undefined })}
                title="Brand colours"
                aria-label="Brand colours"
                aria-pressed={!data.color}
                className={`${SWATCH} inline-flex items-center justify-center bg-white ${!data.color ? PICKED : ""}`}
              >
                <BrandLogo brand={brand} size={13} />
              </button>
            )}
            {PALETTE.slice(0, 12).map((swatch) => {
              const on = value.toLowerCase() === swatch.toLowerCase();
              return (
                <button
                  key={swatch}
                  type="button"
                  onClick={() => onStyle(id, { [key]: swatch })}
                  className={`${SWATCH} ${on ? PICKED : ""}`}
                  style={{ background: swatch }}
                  title={COLOR_NAMES[swatch] ?? swatch}
                  aria-label={COLOR_NAMES[swatch] ?? swatch}
                  aria-pressed={on}
                />
              );
            })}
            <label
              className={`${SWATCH} relative inline-flex cursor-pointer overflow-hidden focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-acc`}
              title="Custom color"
              style={{ background: "conic-gradient(red,orange,yellow,lime,cyan,blue,magenta,red)" }}
            >
              <input
                type="color"
                aria-label="Custom color"
                value={/^#([0-9a-f]{6})$/i.test(value) ? value : "#000000"}
                onChange={(e) => onStyle(id, { [key]: e.target.value })}
                className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
              />
            </label>
          </div>
        </>
      )}

      {data.kind === "text" && (
        <>
          {colorable && <Divider />}
          <div className="flex items-center gap-0.5">
            <BarButton label="Smaller text" onClick={() => onStyle(id, { fontSize: Math.max(10, (data.fontSize ?? 18) - 2) })}>
              <Minus aria-hidden />
            </BarButton>
            <span className="w-6 text-center text-xs font-medium tabular-nums text-ink">{data.fontSize ?? 18}</span>
            <BarButton label="Larger text" onClick={() => onStyle(id, { fontSize: Math.min(96, (data.fontSize ?? 18) + 2) })}>
              <Plus aria-hidden />
            </BarButton>
            <BarButton label="Bold" on={!!data.bold} onClick={() => onStyle(id, { bold: !data.bold })}>
              <Bold aria-hidden />
            </BarButton>
          </div>
        </>
      )}

      {(data.kind === "shape" || data.kind === "draw") && (
        <>
          <Divider />
          <label className="flex items-center gap-2">
            Weight
            <input
              type="range"
              min={1}
              max={16}
              value={data.strokeWidth ?? (data.kind === "draw" ? 3 : 2)}
              onChange={(e) => onStyle(id, { strokeWidth: Number(e.target.value) })}
              className="h-1 w-20 accent-acc"
            />
          </label>
        </>
      )}

      {(colorable || data.kind === "text") && <Divider />}
      <div className="flex items-center gap-0.5">
        <BarButton label="Bring to front" title="Bring to front  ( ] )" onClick={() => onLayer(id, "front")}>
          <BringToFront aria-hidden />
        </BarButton>
        <BarButton label="Send to back" title="Send to back  ( [ )" onClick={() => onLayer(id, "back")}>
          <SendToBack aria-hidden />
        </BarButton>
      </div>
    </div>
  );
}

const SWATCH = "size-[22px] shrink-0 rounded-full border border-line2";
const PICKED = "ring-2 ring-acc ring-offset-2 ring-offset-panel";

const Divider = () => <span aria-hidden className="h-5 w-px bg-line" />;

function BarButton({ label, title = label, on, onClick, children }: { label: string; title?: string; on?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={label}
      aria-pressed={on}
      onClick={onClick}
      className={`inline-flex size-7 items-center justify-center rounded-md [&_svg]:size-[15px] ${on ? "bg-tint text-acc-ink" : "text-ink2 hover:bg-raise hover:text-ink"}`}
    >
      {children}
    </button>
  );
}
