"use client";

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import Link from "next/link";
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignStartVertical,
  ArrowLeftRight,
  Bold,
  BringToFront,
  CalendarArrowUp,
  Copy,
  ExternalLink,
  FileText,
  Lock,
  LockOpen,
  Minus,
  MoveRight,
  Plus,
  RotateCcw,
  RotateCw,
  SendToBack,
  Square,
  SquareCheck,
  Trash2,
  X,
} from "lucide-react";
import { addDays, dayKey, isDayKey, NOTE_COLORS, parseDay, type NoteColor, type PlannerEdgeData } from "@/lib/planner/types";
import { SHAPE_LABELS } from "@/components/flow/shapes";
import type { ShapeType } from "@/components/flow/types";
import { HIGHLIGHTER_COLORS, INK, PEN_COLORS, SWATCH_FOCUS, SWATCH_OFF, SWATCH_ON, colorName } from "./PlannerToolbar";
import type { AlignHow, PlannerEdge, PlannerNode } from "./serialize";

/**
 * The floating bar for whatever is selected on the planner — the board's one place for "how
 * does this look" and "what can I do with it", so the canvas stays clean.
 *
 *  - one whiteboard item (shape, text, sticky, sticker icon, stroke, picture): its colours, text
 *    size and weight, stroke width;
 *  - a note: its colour, time and done state, and Move to…;
 *  - a stamp: rotation and ink colour; a logo: bare or on a tile; a document card: Open, AI Flow;
 *  - several items: align, Move to…;
 *  - a connector: colour, dashed, arrowheads, label, delete.
 *
 * Every variant ends with layering, lock, duplicate and delete, in the same order.
 */

export interface BarActions {
  data: (id: string, patch: Record<string, unknown>) => void;
  layer: (ids: string[], dir: "front" | "back") => void;
  lock: (ids: string[], locked: boolean) => void;
  duplicate: (ids: string[]) => void;
  /** The board asks first when a document card is among them. */
  remove: (ids: string[]) => void;
  align: (ids: string[], how: AlignHow) => void;
  moveTo: (ids: string[], day: string) => void;
  openDoc: (id: string) => void;
  edge: (id: string, patch: Partial<PlannerEdgeData>) => void;
  removeEdges: (ids: string[]) => void;
}

/* ------------------------------------------------------------------ palettes */

/** Ink for text, strokes and icons: the theme ink, then the whiteboard palette's clear hues. */
const INK_COLORS = [INK, "#ef4444", "#f97316", "#eab308", "#22c55e", "#06b6d4", "#3b82f6", "#8b5cf6", "#ec4899", "#94a3b8"];
/** Fills for shapes: none, the palette's pastels, then its clear hues. */
const FILL_COLORS = ["transparent", "#fde68a", "#bbf7d0", "#bfdbfe", "#c7d2fe", "#fbcfe8", "#ef4444", "#f59e0b", "#22c55e", "#3b82f6", "#8b5cf6"];
/** Shape outlines are SVG presentation attributes, where var() does not resolve — so no theme ink here. */
const STROKE_COLORS = ["transparent", "#ef4444", "#f97316", "#eab308", "#22c55e", "#3b82f6", "#8b5cf6", "#ec4899", "#64748b"];
const STICKY_COLORS = ["#fef08a", "#fde68a", "#fed7aa", "#fbcfe8", "#ddd6fe", "#bfdbfe", "#bbf7d0", "#e2e8f0"];
const STAMP_COLORS = ["#ef4444", "#f97316", "#eab308", "#22c55e", "#10b981", "#3b82f6", "#6366f1", "#8b5cf6", "#ec4899", "#64748b"];
const EDGE_COLORS = ["", INK, "#ef4444", "#f97316", "#eab308", "#22c55e", "#3b82f6", "#8b5cf6", "#ec4899"];

const EXTRA_NAMES: Record<string, string> = {
  transparent: "None",
  "": "Default",
  "#fde68a": "Butter",
  "#bbf7d0": "Mint",
  "#bfdbfe": "Sky",
  "#c7d2fe": "Periwinkle",
  "#fbcfe8": "Blush",
  "#f59e0b": "Amber",
  "#fef08a": "Lemon",
  "#fed7aa": "Apricot",
  "#ddd6fe": "Lavender",
  "#e2e8f0": "Cloud",
  "#10b981": "Emerald",
  "#6366f1": "Indigo",
  "#64748b": "Slate",
  "#94a3b8": "Grey",
};
const swatchName = (c: string) => EXTRA_NAMES[c] ?? colorName(c);

/* ------------------------------------------------------------------ small parts */

function Sep() {
  return <span aria-hidden className="mx-0.5 h-5 w-px shrink-0 bg-line2" />;
}

function Label({ children }: { children: ReactNode }) {
  return <span className="shrink-0 whitespace-nowrap px-1 text-[11px] font-medium text-ink2">{children}</span>;
}

function IconBtn({
  label,
  onClick,
  active,
  danger,
  disabled,
  expanded,
  children,
}: {
  label: string;
  onClick: () => void;
  active?: boolean;
  danger?: boolean;
  disabled?: boolean;
  /** For a button that opens a panel: whether it is open. */
  expanded?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={expanded === undefined ? active : undefined}
      aria-expanded={expanded}
      aria-haspopup={expanded === undefined ? undefined : "dialog"}
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex h-7 min-w-7 shrink-0 items-center justify-center gap-[5px] whitespace-nowrap rounded-[7px] px-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-acc disabled:cursor-not-allowed disabled:opacity-40 motion-reduce:transition-none ${
        active || expanded
          ? "bg-tint text-acc-ink"
          : danger
            ? "text-ink2 enabled:hover:bg-line enabled:hover:text-bad"
            : "text-ink2 enabled:hover:bg-line enabled:hover:text-ink"
      }`}
    >
      {children}
    </button>
  );
}

function SwatchDot({ color }: { color: string }) {
  if (color === "transparent" || color === "") {
    return (
      <span className="relative block h-full w-full overflow-hidden rounded-full bg-panel">
        {color === "transparent" ? (
          <span aria-hidden className="absolute left-1/2 top-[-2px] h-[130%] w-[2px] -translate-x-1/2 rotate-45 bg-bad" />
        ) : (
          <span aria-hidden className="absolute inset-[5px] rounded-full bg-(--ref)" />
        )}
      </span>
    );
  }
  return <span className="block h-full w-full rounded-full" style={{ background: color }} />;
}

function Swatches({
  colors,
  value,
  onPick,
  custom = true,
  label,
}: {
  colors: string[];
  value: string | undefined;
  onPick: (color: string) => void;
  custom?: boolean;
  label: string;
}) {
  const current = (value ?? "").toLowerCase();
  const hex = /^#[0-9a-f]{6}$/i.test(value ?? "") ? (value as string) : "#000000";
  return (
    <div className="flex shrink-0 items-center gap-1" role="group" aria-label={label}>
      {colors.map((c) => {
        const active = current === c.toLowerCase();
        return (
          <button
            key={c || "default"}
            type="button"
            title={swatchName(c)}
            aria-label={`${label}: ${swatchName(c)}`}
            aria-pressed={active}
            onClick={() => onPick(c)}
            className={`h-[22px] w-[22px] shrink-0 rounded-full border-2 border-panel p-0 ${SWATCH_FOCUS} ${active ? SWATCH_ON : SWATCH_OFF}`}
          >
            <SwatchDot color={c} />
          </button>
        );
      })}
      {custom && (
        <label
          title="Custom colour"
          className={`relative inline-flex h-[22px] w-[22px] shrink-0 cursor-pointer overflow-hidden rounded-full border-2 border-panel has-focus-visible:outline-2 has-focus-visible:outline-offset-[3px] has-focus-visible:outline-acc ${SWATCH_OFF}`}
          // The colour wheel is what this button is for, so it's the one gradient here.
          style={{ background: "conic-gradient(#e5484d,#f5893b,#ffc53d,#30a46c,#12a594,#3e8bff,#8e4ec6,#e5484d)" }}
        >
          <span className="sr-only">{label}: custom colour</span>
          <input
            type="color"
            value={hex}
            onChange={(e) => onPick(e.target.value)}
            className="absolute inset-0 cursor-pointer opacity-0"
          />
        </label>
      )}
    </div>
  );
}

/**
 * A popover anchored under its trigger that closes on Escape and on a click outside `within`
 * (the trigger's wrapper — so clicking the trigger again toggles it rather than reopening it).
 */
function Popover({
  open,
  onClose,
  within,
  label,
  children,
}: {
  open: boolean;
  onClose: () => void;
  within: RefObject<HTMLElement | null>;
  label: string;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (within.current && !within.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
        // Back to the button that opened it, so the keyboard can carry on from there.
        within.current?.querySelector("button")?.focus();
      }
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open, onClose, within]);
  if (!open) return null;
  return (
    <div role="dialog" aria-label={label} className="rn-pop absolute left-1/2 top-full z-40 mt-2 w-[268px] -translate-x-1/2 p-3 text-left">
      {children}
    </div>
  );
}

const shortDay = (key: string) =>
  parseDay(key)?.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }) ?? key;

/** "Move to…": a date field with the likely picks as chips. The board moves the items to that day's page. */
export function MoveToDate({ from, onMove, compact }: { from: string; onMove: (day: string) => void; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(from);
  const base = parseDay(from) ?? new Date();
  const nextMonday = addDays(base, ((8 - base.getDay()) % 7) || 7);
  const chips: [string, string][] = [
    ["Next day", dayKey(addDays(base, 1))],
    ["Next Monday", dayKey(nextMonday)],
    ["A week later", dayKey(addDays(base, 7))],
  ];
  const wrap = useRef<HTMLDivElement>(null);
  const submit = (day: string) => {
    if (!isDayKey(day)) return;
    setOpen(false);
    onMove(day);
  };
  return (
    <div ref={wrap} className="relative shrink-0">
      <IconBtn
        label="Move to another day"
        expanded={open}
        onClick={() => {
          setValue(from);
          setOpen((o) => !o);
        }}
      >
        <CalendarArrowUp className="h-4 w-4" />
        {!compact && <span className="pr-0.5">Move to…</span>}
      </IconBtn>
      <Popover open={open} within={wrap} label="Move to another day" onClose={() => setOpen(false)}>
        <form
          className="flex flex-col gap-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            submit(value);
          }}
        >
          <label className="rn-label">
            <span>Move to the day page of</span>
            <input type="date" value={value} autoFocus onChange={(e) => setValue(e.target.value)} className="rn-in" />
          </label>
          <div className="flex flex-wrap gap-1.5">
            {chips.map(([label, day]) => (
              <button
                key={label}
                type="button"
                onClick={() => submit(day)}
                title={shortDay(day)}
                className="rn-chip px-2"
              >
                {label}
              </button>
            ))}
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                wrap.current?.querySelector("button")?.focus();
              }}
              className="rn-btn rn-btn-quiet"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!isDayKey(value)}
              className="rn-btn rn-btn-pri"
            >
              Move to {isDayKey(value) ? shortDay(value) : "…"}
            </button>
          </div>
        </form>
      </Popover>
    </div>
  );
}

/** Layer, lock, duplicate, delete — the same four at the end of every variant. */
function CommonActions({ ids, locked, actions }: { ids: string[]; locked: boolean; actions: BarActions }) {
  return (
    <>
      <Sep />
      <IconBtn label="Bring to front (])" onClick={() => actions.layer(ids, "front")}>
        <BringToFront className="h-4 w-4" />
      </IconBtn>
      <IconBtn label="Send to back ([)" onClick={() => actions.layer(ids, "back")}>
        <SendToBack className="h-4 w-4" />
      </IconBtn>
      <IconBtn label={locked ? "Unlock, so it can move again" : "Lock in place"} active={locked} onClick={() => actions.lock(ids, !locked)}>
        {locked ? <Lock className="h-4 w-4" /> : <LockOpen className="h-4 w-4" />}
      </IconBtn>
      <IconBtn label="Duplicate (⌘D)" onClick={() => actions.duplicate(ids)}>
        <Copy className="h-4 w-4" />
      </IconBtn>
      <IconBtn label={locked ? "Locked items can't be deleted. Unlock first" : "Delete (⌫)"} danger disabled={locked} onClick={() => actions.remove(ids)}>
        <Trash2 className="h-4 w-4" />
      </IconBtn>
    </>
  );
}

function Shell({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div
      role="toolbar"
      aria-label={label}
      className="pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1 rounded-[12px] border border-line2 bg-panel px-2 py-1.5 shadow-[var(--shadow)]"
    >
      {children}
    </div>
  );
}

/* ------------------------------------------------------------------ variants */

type Data = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const numOr = (v: unknown, d: number): number => (typeof v === "number" && Number.isFinite(v) ? v : d);

const KIND_LABEL: Record<string, string> = {
  note: "Note",
  sticky: "Sticky note",
  text: "Text",
  shape: "Shape",
  icon: "Sticker",
  sticker: "Sticker",
  logo: "Logo",
  draw: "Drawing",
  image: "Picture",
  doc: "Document",
};

function NodeBar({ node, day, actions }: { node: PlannerNode; day: string; actions: BarActions }) {
  const data = (node.data ?? {}) as Data;
  const id = node.id;
  const set = (patch: Data) => actions.data(id, patch);
  const locked = data.locked === true;
  const type = node.type ?? "";
  let label = KIND_LABEL[type] ?? "Item";
  if (type === "shape") label = SHAPE_LABELS[(str(data.shapeType) ?? "rect") as ShapeType] ?? "Shape";
  if (type === "draw" && data.fill === "marker") label = "Highlight";
  if (type === "sticker" && data.stamp) label = "Stamp";

  const parts: ReactNode[] = [];

  if (type === "note") {
    const color = (str(data.color) ?? "yellow") as NoteColor;
    const time = str(data.time) ?? "";
    parts.push(
      <div key="c" className="flex shrink-0 items-center gap-1" role="group" aria-label="Note colour">
        {(Object.keys(NOTE_COLORS) as NoteColor[]).map((key) => {
          const c = NOTE_COLORS[key];
          return (
            <button
              key={key}
              type="button"
              title={c.label}
              aria-label={`Note colour: ${c.label}`}
              aria-pressed={color === key}
              onClick={() => set({ color: key })}
              className={`relative h-[22px] w-[22px] shrink-0 overflow-hidden rounded-full border-2 border-panel ${SWATCH_FOCUS} ${color === key ? SWATCH_ON : SWATCH_OFF}`}
              style={{ background: c.light }}
            >
              <span aria-hidden className="absolute inset-0 hidden dark:block" style={{ background: c.dark }} />
            </button>
          );
        })}
      </div>,
      <Sep key="s1" />,
      <label key="t" className="flex shrink-0 items-center gap-1" title="Time on the day">
        <span className="sr-only">Time</span>
        <input
          type="time"
          step={900}
          value={time}
          onChange={(e) => set({ time: e.target.value || null })}
          className="rn-in h-7 min-h-7 w-auto px-2 py-0.5"
        />
        {time && (
          <IconBtn label="Clear the time" onClick={() => set({ time: null })}>
            <X className="h-3.5 w-3.5" />
          </IconBtn>
        )}
      </label>,
      <IconBtn key="d" label={data.done ? "Mark as not done" : "Mark as done"} active={data.done === true} onClick={() => set({ done: !data.done })}>
        {data.done ? <SquareCheck className="h-4 w-4" /> : <Square className="h-4 w-4" />}
        <span className="pr-0.5">Done</span>
      </IconBtn>,
      <Sep key="s2" />,
      <MoveToDate key="m" from={day} onMove={(d) => actions.moveTo([id], d)} />,
    );
  }

  if (type === "shape") {
    parts.push(
      <Label key="fl">Fill</Label>,
      <Swatches key="f" label="Fill" colors={FILL_COLORS} value={str(data.fill) ?? "#c7d2fe"} onPick={(c) => set({ fill: c })} />,
      <Sep key="s1" />,
      <Label key="sl">Line</Label>,
      <Swatches key="st" label="Line colour" colors={STROKE_COLORS} value={str(data.stroke) ?? "transparent"} onPick={(c) => set({ stroke: c })} />,
      <WidthControl key="w" value={numOr(data.strokeWidth, 2)} min={1} max={12} onChange={(v) => set({ strokeWidth: v })} />,
    );
  }

  if (type === "text") {
    const size = numOr(data.fontSize, 18);
    parts.push(
      <Swatches key="c" label="Text colour" colors={INK_COLORS} value={str(data.color) ?? INK} onPick={(c) => set({ color: c })} />,
      <Sep key="s1" />,
      <IconBtn key="-" label="Smaller text" onClick={() => set({ fontSize: Math.max(10, size - 2) })}>
        <Minus className="h-3.5 w-3.5" />
      </IconBtn>,
      <span key="n" role="status" className="w-7 shrink-0 text-center text-[11px] font-medium text-ink2" aria-label={`Text size ${size}`}>
        {size}
      </span>,
      <IconBtn key="+" label="Bigger text" onClick={() => set({ fontSize: Math.min(120, size + 2) })}>
        <Plus className="h-3.5 w-3.5" />
      </IconBtn>,
      <IconBtn key="b" label="Bold" active={data.bold === true} onClick={() => set({ bold: !data.bold })}>
        <Bold className="h-3.5 w-3.5" />
      </IconBtn>,
    );
  }

  if (type === "sticky") {
    parts.push(
      <Label key="l">Colour</Label>,
      <Swatches key="f" label="Sticky colour" colors={STICKY_COLORS} value={str(data.fill) ?? "#fef08a"} onPick={(c) => set({ fill: c })} />,
    );
  }

  if (type === "icon" && !data.emoji) {
    parts.push(<Swatches key="c" label="Colour" colors={INK_COLORS} value={str(data.color)} onPick={(c) => set({ color: c })} />);
  }

  if (type === "draw") {
    const marker = data.fill === "marker";
    parts.push(
      <Swatches
        key="c"
        label={marker ? "Highlight colour" : "Ink colour"}
        colors={marker ? HIGHLIGHTER_COLORS : PEN_COLORS}
        value={str(data.color)}
        onPick={(c) => set({ color: c })}
      />,
      <WidthControl key="w" value={numOr(data.strokeWidth, 3)} min={1} max={marker ? 48 : 16} onChange={(v) => set({ strokeWidth: v })} />,
    );
  }

  if (type === "sticker") {
    const stamp = data.stamp && typeof data.stamp === "object" ? (data.stamp as { label: string; color: string }) : null;
    // A stamp lands tilted (StickerNode's default); an emoji lands straight.
    const rotation = numOr(data.rotation, stamp ? -6 : 0);
    if (stamp) {
      parts.push(
        <Swatches key="c" label="Stamp ink" custom={false} colors={STAMP_COLORS} value={stamp.color} onPick={(c) => set({ stamp: { ...stamp, color: c } })} />,
        <Sep key="s1" />,
      );
    }
    parts.push(
      <IconBtn key="l" label="Rotate left" onClick={() => set({ rotation: rotation - 15 })}>
        <RotateCcw className="h-4 w-4" />
      </IconBtn>,
      <span key="r" className="w-[38px] shrink-0 text-center text-[11px] font-medium text-ink2">
        {Math.round(rotation)}°
      </span>,
      <IconBtn key="rr" label="Rotate right" onClick={() => set({ rotation: rotation + 15 })}>
        <RotateCw className="h-4 w-4" />
      </IconBtn>,
    );
  }

  if (type === "logo") {
    parts.push(
      <IconBtn key="t" label={data.tile ? "Show the bare logo" : "Put the logo on a tile"} active={data.tile === true} onClick={() => set({ tile: !data.tile })}>
        <span className="px-1">Tile</span>
      </IconBtn>,
    );
  }

  if (type === "doc") {
    const seq = numOr(data.seq, 0);
    parts.push(
      <IconBtn key="o" label="Open the document" onClick={() => actions.openDoc(id)}>
        <FileText className="h-4 w-4" />
        <span className="pr-0.5">Open</span>
      </IconBtn>,
      seq ? (
        <Link
          key="f"
          href={`/flow/${seq}`}
          title="Open in AI Flow"
          className="inline-flex h-7 shrink-0 items-center gap-[5px] rounded-[7px] px-[7px] text-xs font-medium text-ink2 hover:bg-line hover:text-ink focus-visible:outline-2 focus-visible:outline-acc"
        >
          <ExternalLink aria-hidden className="h-3.5 w-3.5" /> AI Flow
        </Link>
      ) : null,
    );
  }

  if (type !== "note") parts.push(<Sep key="mv-s" />, <MoveToDate key="mv" compact from={day} onMove={(d) => actions.moveTo([id], d)} />);

  return (
    <Shell label={`${label} options`}>
      <Label>{label}</Label>
      {parts}
      <CommonActions ids={[id]} locked={locked} actions={actions} />
    </Shell>
  );
}

function WidthControl({ value, min, max, onChange }: { value: number; min: number; max: number; onChange: (v: number) => void }) {
  return (
    <label className="flex shrink-0 items-center gap-1.5 pl-1" title="Line width">
      <span className="text-[11px] font-medium text-ink2">Width</span>
      <input
        type="range"
        min={min}
        max={max}
        step={1}
        value={Math.min(max, Math.max(min, Math.round(value)))}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-1 w-[84px] accent-acc"
        aria-label="Line width"
      />
    </label>
  );
}

const ALIGN: [AlignHow, string, typeof AlignStartVertical][] = [
  ["left", "Align left edges", AlignStartVertical],
  ["center", "Align centres", AlignCenterVertical],
  ["right", "Align right edges", AlignEndVertical],
  ["top", "Align top edges", AlignStartHorizontal],
  ["middle", "Align middles", AlignCenterHorizontal],
  ["bottom", "Align bottom edges", AlignEndHorizontal],
];

function MultiBar({ nodes, day, actions }: { nodes: PlannerNode[]; day: string; actions: BarActions }) {
  const ids = nodes.map((n) => n.id);
  const allLocked = nodes.every((n) => ((n.data ?? {}) as Data).locked === true);
  const anyLocked = nodes.some((n) => ((n.data ?? {}) as Data).locked === true);
  return (
    <Shell label="Selection options">
      <Label>{nodes.length} selected</Label>
      <Sep />
      {ALIGN.map(([how, label, Icon]) => (
        <IconBtn key={how} label={label} disabled={anyLocked} onClick={() => actions.align(ids, how)}>
          <Icon className="h-4 w-4" />
        </IconBtn>
      ))}
      <Sep />
      <MoveToDate from={day} onMove={(d) => actions.moveTo(ids, d)} />
      <CommonActions ids={ids} locked={allLocked} actions={actions} />
    </Shell>
  );
}

/** The dashed-line choice's icon, drawn like the Lucide ones beside it. */
export function DashedLine() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" className="h-4 w-4">
      <path d="M2 12h4M10 12h4M18 12h4" />
    </svg>
  );
}

function EdgeBar({ edges, actions }: { edges: PlannerEdge[]; actions: BarActions }) {
  const edge = edges[0];
  const data = (edge.data ?? {}) as PlannerEdgeData;
  const arrow = data.arrow ?? "end";
  const [label, setLabel] = useState(data.label ?? "");
  // Follow the stored label when another connector is selected or undo changes it.
  useEffect(() => setLabel(data.label ?? ""), [edge.id, data.label]);
  const all = (patch: Partial<PlannerEdgeData>) => edges.forEach((e) => actions.edge(e.id, patch));
  return (
    <Shell label="Connector options">
      <Label>{edges.length > 1 ? `${edges.length} connectors` : "Connector"}</Label>
      <Swatches label="Line colour" colors={EDGE_COLORS} value={data.color ?? ""} onPick={(c) => all({ color: c || undefined })} />
      <Sep />
      <IconBtn label={data.dashed ? "Solid line" : "Dashed line"} active={data.dashed === true} onClick={() => all({ dashed: !data.dashed })}>
        <DashedLine />
      </IconBtn>
      <div className="flex shrink-0 items-center gap-0.5" role="group" aria-label="Arrowheads">
        <IconBtn label="No arrowheads" active={arrow === "none"} onClick={() => all({ arrow: "none" })}>
          <Minus className="h-4 w-4" />
        </IconBtn>
        <IconBtn label="Arrow at the end" active={arrow === "end"} onClick={() => all({ arrow: "end" })}>
          <MoveRight className="h-4 w-4" />
        </IconBtn>
        <IconBtn label="Arrows at both ends" active={arrow === "both"} onClick={() => all({ arrow: "both" })}>
          <ArrowLeftRight className="h-4 w-4" />
        </IconBtn>
      </div>
      {edges.length === 1 && (
        <>
          <Sep />
          <input
            id="planner-edge-label"
            value={label}
            maxLength={120}
            placeholder="Label"
            aria-label="Connector label"
            onChange={(e) => {
              setLabel(e.target.value);
              actions.edge(edge.id, { label: e.target.value || undefined });
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === "Escape") (e.target as HTMLInputElement).blur();
            }}
            className="rn-in h-7 min-h-7 w-40 px-2 py-0.5"
          />
        </>
      )}
      <Sep />
      <IconBtn label="Delete (⌫)" danger onClick={() => actions.removeEdges(edges.map((e) => e.id))}>
        <Trash2 className="h-4 w-4" />
      </IconBtn>
    </Shell>
  );
}

/**
 * The bar for the current selection, or nothing. `dayOf` gives the day an item belongs to (the
 * default for Move to…).
 */
export function StyleBar({
  nodes,
  edges,
  dayOf,
  actions,
}: {
  nodes: PlannerNode[];
  edges: PlannerEdge[];
  dayOf: (node: PlannerNode) => string;
  actions: BarActions;
}) {
  if (nodes.length === 1) return <NodeBar key={nodes[0].id} node={nodes[0]} day={dayOf(nodes[0])} actions={actions} />;
  if (nodes.length > 1) return <MultiBar nodes={nodes} day={dayOf(nodes[0])} actions={actions} />;
  if (edges.length) return <EdgeBar edges={edges} actions={actions} />;
  return null;
}
