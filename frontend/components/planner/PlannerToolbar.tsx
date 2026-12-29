"use client";

import { type ComponentType, type ReactNode } from "react";
import dynamic from "next/dynamic";
import {
  Eraser,
  FileText,
  Hand,
  Highlighter,
  Image as ImageIcon,
  Loader2,
  Lock,
  MousePointer2,
  NotebookPen,
  Pencil,
  Redo2,
  Shapes,
  Spline,
  Sticker,
  StickyNote,
  Type,
  Undo2,
} from "lucide-react";
import type { ShapeType } from "@/components/flow/types";
import type { PickedSticker } from "./StickerPicker";
import { toggleTool } from "./interaction";

/**
 * The planner's left tool rail, and the small options bar a drawing or placing tool shows at
 * the top of the board.
 *
 * Tools follow Excalidraw's letters (V H T R O P E A Q) with the planner's own additions: N note,
 * S sticky, L stickers & logos, I image, D document, M highlighter. The hand is the default: the
 * board starts on it and comes back to it (a drawing tool pressed again, Esc). Under the hand the
 * items still work, and selecting one moves the rail to Select by itself. A placing tool (note,
 * sticky, text, shape, sticker, document) places on the next click and hands over to Select with
 * the new item selected, unless the tool lock (Q) is on — then it stays, for stamping ten stickers
 * in a row.
 *
 * Shapes opens the shape library AI Flow shares: shapes, every Lucide icon and the brand logos.
 * A shape arms the shape tool; an icon or a logo is handed to the board exactly like a sticker
 * pick, so it places on the next click (or stays armed under the tool lock) the same way.
 *
 * The rail fits the smallest window (640 px tall): its buttons are a little shorter there.
 */

export type PlannerTool =
  | "select"
  | "hand"
  | "note"
  | "sticky"
  | "text"
  | "shape"
  | "sticker"
  | "image"
  | "doc"
  | "pen"
  | "highlighter"
  | "eraser"
  | "connector";

/** Tools that place something at the next click. */
export const PLACING_TOOLS: ReadonlySet<PlannerTool> = new Set(["note", "sticky", "text", "shape", "sticker", "doc"]);

/** The theme-following ink (defined on the board): near-black on paper, near-white in dark mode. */
export const INK = "var(--planner-ink)";

export interface StrokeSettings {
  color: string;
  width: number;
}

export const PEN_COLORS = [INK, "#ef4444", "#f97316", "#eab308", "#22c55e", "#06b6d4", "#3b82f6", "#8b5cf6", "#ec4899"];
export const PEN_WIDTHS = [2, 3, 6];
export const HIGHLIGHTER_COLORS = ["#fde047", "#86efac", "#67e8f9", "#93c5fd", "#f9a8d4", "#fdba74", "#c4b5fd"];
export const HIGHLIGHTER_WIDTHS = [12, 18, 28];
export const DEFAULT_PEN: StrokeSettings = { color: INK, width: 3 };
export const DEFAULT_HIGHLIGHTER: StrokeSettings = { color: "#fde047", width: 18 };

export type Flyout = "shapes" | "stickers" | null;

const FlyoutLoading = () => (
  <div role="status" aria-label="Loading" className="flex h-40 w-[360px] items-center justify-center rounded-[14px] border border-line2 bg-panel shadow-[var(--shadow)]">
    <Loader2 aria-hidden className="h-5 w-5 animate-spin text-acc motion-reduce:animate-none" />
  </div>
);

// The picker carries the whole brand-logo catalogue; it loads the first time it is opened.
const StickerPicker = dynamic(() => import("./StickerPicker").then((m) => m.StickerPicker), {
  ssr: false,
  loading: FlyoutLoading,
});

// Likewise the shape library (logos, and the door to the full Lucide set, itself a lazy chunk):
// nothing of it is in the board's first load.
const ShapeLibrary = dynamic(() => import("@/components/flow/ShapeLibrary").then((m) => m.ShapeLibrary), {
  ssr: false,
  loading: FlyoutLoading,
});

const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const modKey = () => (isMac() ? "⌘" : "Ctrl+");

function RailButton({
  active,
  label,
  shortcut,
  onClick,
  disabled,
  pressed,
  children,
}: {
  active?: boolean;
  label: string;
  shortcut?: string;
  onClick: () => void;
  disabled?: boolean;
  /** For toggles (tool lock): announced as pressed rather than as the current tool. */
  pressed?: boolean;
  children: ReactNode;
}) {
  const title = shortcut ? `${label} (${shortcut})` : label;
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={pressed ?? active}
      disabled={disabled}
      onClick={onClick}
      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-[9px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc disabled:cursor-not-allowed disabled:opacity-35 motion-reduce:transition-none [@media(max-height:740px)]:h-[30px] ${
        active ? "bg-acc text-on-acc" : "text-ink2 enabled:hover:bg-line enabled:hover:text-ink"
      }`}
    >
      {children}
    </button>
  );
}

const Divider = () => <div aria-hidden className="mx-1.5 my-1 h-px shrink-0 bg-line" />;

interface ToolDef {
  tool: PlannerTool;
  label: string;
  key: string;
  icon: ComponentType<{ className?: string }>;
}

const SELECT_TOOLS: ToolDef[] = [
  { tool: "select", label: "Select and move, stays on after you click away", key: "V", icon: MousePointer2 },
  { tool: "hand", label: "Hand: drag to pan, click or drag an item to select it", key: "H", icon: Hand },
];

const DRAW_TOOLS: ToolDef[] = [
  { tool: "pen", label: "Pen", key: "P", icon: Pencil },
  { tool: "highlighter", label: "Highlighter", key: "M", icon: Highlighter },
  { tool: "eraser", label: "Eraser", key: "E", icon: Eraser },
  { tool: "connector", label: "Connector, or drag from any item's edge", key: "A", icon: Spline },
];

export function PlannerToolbar({
  tool,
  shape,
  onTool,
  lock,
  onToggleLock,
  flyout,
  setFlyout,
  onPickSticker,
  onImage,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  disabled,
}: {
  tool: PlannerTool;
  shape: ShapeType;
  /** `hint`: the hand picked on purpose, which shows its hint for a moment. */
  onTool: (tool: PlannerTool, shape?: ShapeType, opts?: { hint?: boolean }) => void;
  lock: boolean;
  onToggleLock: () => void;
  flyout: Flyout;
  setFlyout: (f: Flyout) => void;
  onPickSticker: (s: PickedSticker) => void;
  onImage: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  /** While the page loads or failed to — nothing may be added yet. */
  disabled?: boolean;
}) {
  const mod = modKey();
  const pick = (t: PlannerTool, opts?: { hint?: boolean }) => {
    setFlyout(null);
    onTool(t, undefined, opts);
  };

  return (
    <div className="pointer-events-none absolute bottom-3 left-3 top-3 z-20 flex items-center">
      <div className="pointer-events-auto relative">
        {/* data-shape-library-host: a click on the rail is not a click outside the shape library —
            the rail's own buttons decide (Shapes toggles it, Stickers swaps it, a tool closes it). */}
        <div
          role="toolbar"
          aria-label="Planner tools"
          aria-orientation="vertical"
          data-shape-library-host
          className="flex max-h-[calc(100dvh-76px)] flex-col gap-0.5 overflow-y-auto rounded-[12px] border border-line2 bg-panel p-1.5 shadow-[var(--shadow)]"
        >
          {SELECT_TOOLS.map((t) => (
            <RailButton
              key={t.tool}
              label={t.label}
              shortcut={t.key}
              active={tool === t.tool && !flyout}
              onClick={() => pick(t.tool, { hint: t.tool === "hand" })}
            >
              <t.icon className="h-[18px] w-[18px]" />
            </RailButton>
          ))}
          <Divider />
          <RailButton label="Note" shortcut="N" active={tool === "note"} disabled={disabled} onClick={() => pick("note")}>
            <NotebookPen className="h-[18px] w-[18px]" />
          </RailButton>
          <RailButton label="Sticky note" shortcut="S" active={tool === "sticky"} disabled={disabled} onClick={() => pick("sticky")}>
            <StickyNote className="h-[18px] w-[18px]" />
          </RailButton>
          <RailButton label="Text" shortcut="T" active={tool === "text"} disabled={disabled} onClick={() => pick("text")}>
            <Type className="h-[18px] w-[18px]" />
          </RailButton>
          <RailButton
            label="Shapes, icons and logos"
            shortcut="R rectangle, O ellipse"
            active={tool === "shape" || flyout === "shapes"}
            disabled={disabled}
            onClick={() => setFlyout(flyout === "shapes" ? null : "shapes")}
          >
            <Shapes className="h-[18px] w-[18px]" />
          </RailButton>
          <RailButton
            label="Stickers and logos"
            shortcut="L"
            active={tool === "sticker" || flyout === "stickers"}
            disabled={disabled}
            onClick={() => setFlyout(flyout === "stickers" ? null : "stickers")}
          >
            <Sticker className="h-[18px] w-[18px]" />
          </RailButton>
          <RailButton
            label="Image: upload, paste or drop"
            shortcut="I"
            disabled={disabled}
            onClick={() => {
              setFlyout(null);
              onImage();
            }}
          >
            <ImageIcon className="h-[18px] w-[18px]" />
          </RailButton>
          <RailButton label="Document (AI Flow)" shortcut="D" active={tool === "doc"} disabled={disabled} onClick={() => pick("doc")}>
            <FileText className="h-[18px] w-[18px]" />
          </RailButton>
          <Divider />
          {DRAW_TOOLS.map((t) => (
            <RailButton
              key={t.tool}
              label={t.label}
              shortcut={t.key}
              active={tool === t.tool}
              disabled={disabled}
              onClick={() => pick(toggleTool(tool, t.tool))}
            >
              <t.icon className="h-[18px] w-[18px]" />
            </RailButton>
          ))}
          <Divider />
          <RailButton
            label={lock ? "Keep tool: on, the tool stays after placing" : "Keep tool: off, back to Select after placing"}
            shortcut="Q"
            active={lock}
            pressed={lock}
            onClick={onToggleLock}
          >
            <Lock className="h-4 w-4" />
          </RailButton>
          <RailButton label="Undo" shortcut={`${mod}Z`} disabled={!canUndo} onClick={onUndo}>
            <Undo2 className="h-[18px] w-[18px]" />
          </RailButton>
          <RailButton label="Redo" shortcut={`${mod}⇧Z`} disabled={!canRedo} onClick={onRedo}>
            <Redo2 className="h-[18px] w-[18px]" />
          </RailButton>
        </div>

        {flyout === "shapes" && (
          <div className="absolute left-full top-0 ml-2">
            <ShapeLibrary
              activeShape={tool === "shape" ? shape : undefined}
              onShape={(key) => {
                setFlyout(null);
                onTool("shape", key);
              }}
              // Icons and logos are sticker picks: handed over before closing, like the picker's.
              onIcon={(name) => {
                onPickSticker({ kind: "icon", icon: name });
                setFlyout(null);
              }}
              onLogo={(brand) => {
                onPickSticker({ kind: "logo", brand });
                setFlyout(null);
              }}
              onClose={() => setFlyout(null)}
            />
          </div>
        )}

        {flyout === "stickers" && (
          <div className="absolute left-full top-0 ml-2">
            <StickerPicker
              anchor="left"
              onClose={() => setFlyout(null)}
              onPick={(s) => {
                // Hand the pick over before closing: the board may be placing it where a
                // right-click menu asked for it, and closing forgets that spot.
                onPickSticker(s);
                setFlyout(null);
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ the options bar */

/** A colour's outline: the accent on the one in use, a thin line on the rest. The focus ring sits outside it. */
export const SWATCH_ON = "shadow-[0_0_0_2px_var(--acc)]";
export const SWATCH_OFF = "shadow-[0_0_0_1px_var(--line2)]";
export const SWATCH_FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-acc";

function Swatch({ color, active, label, onClick }: { color: string; active: boolean; label: string; onClick: () => void }) {
  const ink = color === INK;
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
      className={`h-6 w-6 shrink-0 rounded-full border-2 border-panel ${SWATCH_FOCUS} ${active ? SWATCH_ON : SWATCH_OFF}`}
      style={{ background: ink ? "var(--planner-ink)" : color }}
    />
  );
}

const COLOR_NAMES: Record<string, string> = {
  [INK]: "Ink",
  "#ef4444": "Red",
  "#f97316": "Orange",
  "#eab308": "Amber",
  "#22c55e": "Green",
  "#06b6d4": "Cyan",
  "#3b82f6": "Blue",
  "#8b5cf6": "Violet",
  "#ec4899": "Pink",
  "#fde047": "Yellow",
  "#86efac": "Mint",
  "#67e8f9": "Aqua",
  "#93c5fd": "Sky",
  "#f9a8d4": "Rose",
  "#fdba74": "Peach",
  "#c4b5fd": "Lilac",
};

/** Colour name for a swatch's tooltip — the palette's own hex when it has no name. */
export const colorName = (c: string) => COLOR_NAMES[c] ?? c;

/** Pen / highlighter options: colour and three widths, remembered by the board. */
export function StrokeOptions({
  tool,
  settings,
  onChange,
}: {
  tool: "pen" | "highlighter";
  settings: StrokeSettings;
  onChange: (s: StrokeSettings) => void;
}) {
  const colors = tool === "pen" ? PEN_COLORS : HIGHLIGHTER_COLORS;
  const widths = tool === "pen" ? PEN_WIDTHS : HIGHLIGHTER_WIDTHS;
  const names = ["Thin", "Medium", "Thick"];
  return (
    <div className="flex items-center gap-2">
      <span className="text-[11px] font-medium text-ink2">{tool === "pen" ? "Pen" : "Highlighter"}</span>
      <div className="flex items-center gap-[5px]" role="group" aria-label="Colour">
        {colors.map((c) => (
          <Swatch key={c} color={c} label={colorName(c)} active={settings.color === c} onClick={() => onChange({ ...settings, color: c })} />
        ))}
      </div>
      <span aria-hidden className="mx-1 h-5 w-px bg-line2" />
      <div className="flex items-center gap-0.5" role="group" aria-label="Stroke width">
        {widths.map((w, i) => (
          <button
            key={w}
            type="button"
            title={names[i]}
            aria-label={`${names[i]} stroke`}
            aria-pressed={settings.width === w}
            onClick={() => onChange({ ...settings, width: w })}
            className={`flex h-[30px] w-[30px] items-center justify-center rounded-[8px] focus-visible:outline-2 focus-visible:outline-acc ${
              settings.width === w ? "bg-tint" : "hover:bg-line"
            }`}
          >
            <span
              className="rounded-full"
              style={{
                width: Math.min(18, 4 + i * 5),
                height: Math.min(18, 4 + i * 5),
                background: settings.color === INK ? "var(--planner-ink)" : settings.color,
                opacity: tool === "highlighter" ? 0.7 : 1,
              }}
            />
          </button>
        ))}
      </div>
    </div>
  );
}

/** The copy for a placing or pointer tool, shown while it is active. */
export function toolHint(tool: PlannerTool, placing: string | null, lock: boolean): string | null {
  const again = lock ? " Keep tool is on. Press Esc when you are done." : " Esc cancels.";
  switch (tool) {
    case "note":
      return `Click where the note should go.${again}`;
    case "sticky":
      return `Click to place a sticky note.${again}`;
    case "text":
      return `Click to place a text box.${again}`;
    case "shape":
      return `Click to place ${placing ? `the ${placing.toLowerCase()}` : "the shape"}.${again}`;
    case "sticker":
      return `Click to place ${placing ?? "the sticker"}.${again}`;
    case "doc":
      return `Click to place a new AI Flow document.${again}`;
    case "eraser":
      return "Drag across strokes, stickers, logos, shapes and text to erase them. Notes, documents and pictures are kept.";
    case "connector":
      return "Drag from one item to another, or click one, then the other. End on the empty board to create an item there.";
    case "hand":
      return "Drag the board to pan. Click or drag an item to select it. Space + drag pans with any tool.";
    default:
      return null;
  }
}

/** The quiet line at the bottom of the board: what the mouse and keys do right now. */
export function boardHint(s: {
  tool: PlannerTool;
  day: boolean;
  /** Select switched itself on for a selection that is gone again: say what the hand would. */
  auto: boolean;
  /** A note's editor is open. */
  writing: boolean;
  items: number;
  connectors: number;
}): string {
  const mac = isMac();
  const open = s.day ? "Double-click to add a note, or pick a tool on the left." : "Click a day to open it, or pick a tool on the left to add here.";
  switch (s.tool) {
    case "hand":
      return open;
    case "select":
      if (s.writing) return "Type / for lists, checklists and headings. Esc when you are done.";
      if (s.items > 1) return `Arrows nudge, ${mac ? "⇧" : "Shift"} for 10. Right-click for more.`;
      if (s.items) return "Drag to move. Drag an edge to connect. Right-click for more.";
      if (s.connectors) return `Double-click a connector to name it. ${mac ? "⌫" : "Delete"} deletes it.`;
      return s.auto ? open : `Click or drag an item. ${mac ? "⇧ or ⌘" : "Shift or Ctrl"} + drag selects several.`;
    case "pen":
      return "Draw on the page. Press P again, or Esc, for the hand.";
    case "highlighter":
      return "Highlights stay under ink, stickers and notes. Press M again, or Esc, for the hand.";
    case "eraser":
      return "Press E again, or Esc, for the hand.";
    case "connector":
      return "Press A again, or Esc, for the hand.";
    default:
      return "Drag to pan. Q keeps the tool after placing.";
  }
}
