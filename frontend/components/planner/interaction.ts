import type { PlannerView } from "@/lib/planner/types";
import type { PlannerTool } from "./PlannerToolbar";

/**
 * The board's pointer rules, kept free of React so they can be tested on their own
 * (`node components/planner/__tests__/run.mjs`).
 *
 * Tools. The hand is where the board starts and where it comes back to: it pans, and every item
 * stays fully usable under it. Clicking, dragging or marquee-selecting an item switches the rail
 * to Select by itself (so the style bar shows and the arrows nudge), and once nothing is selected
 * any more the board goes back to the hand. Select picked on purpose (V or the rail) is the
 * user's choice and stays when the selection clears, and from one page to the next. `auto` is
 * what tells the two apart.
 *
 * Connecting. Every connectable item carries four thin strips along its sides, so a connection
 * can start anywhere along a border rather than on a small dot. Where a connector runs under a
 * strip, a click there is the connector's and a drag is still the strip's. Where a connection
 * ends decides what happens: on another item (its strip or its body) it connects; back on the
 * item it came from it is dropped; on the empty board it asks what to create there.
 *
 * Days. On a month or week page a plain click on a day — anywhere in its cell the board shows
 * through — opens that day's page, under the hand and under Select alike; so does a double-click.
 * Only a day page writes a note where it is double-clicked. Adding to a day from the overview is
 * the right-click menu's "Add here" or a placing tool (N, then click the day).
 */

/* ------------------------------------------------------------------ tools */

/** The tool the board starts with and returns to. */
export const DEFAULT_TOOL: PlannerTool = "hand";

export interface ToolMode {
  tool: PlannerTool;
  /** Select reached by selecting something under the hand (not picked by the user). */
  auto: boolean;
}

export const INITIAL_MODE: ToolMode = { tool: DEFAULT_TOOL, auto: false };

/** Select because something got selected — it gives way to the hand once the selection clears. */
export const AUTO_SELECT: ToolMode = { tool: "select", auto: true };

/** The tools under which the items themselves take the pointer (no capture overlay). */
export const isPointerTool = (tool: PlannerTool) => tool === "select" || tool === "hand";

/** A tool the user picked (key, rail, menu): never automatic. */
export const pickTool = (tool: PlannerTool): ToolMode => ({ tool, auto: false });

/**
 * Whether the user is on Select by their own choice. Each page is its own board, so the planner
 * keeps this across a change of page (a day, a week, a view) and the next board starts on Select
 * too, rather than falling back to the hand the user had turned away from.
 */
export const keepsSelect = (mode: ToolMode): boolean => mode.tool === "select" && !mode.auto;

/** The tool a page's board opens with: Select when the user chose it on the page before, else the hand. */
export const startMode = (keepSelect: boolean): ToolMode => (keepSelect ? pickTool("select") : INITIAL_MODE);

/** A rail button or key pressed for the tool already on turns it off, back to the default. */
export const toggleTool = (current: PlannerTool, tool: PlannerTool): PlannerTool => (current === tool ? DEFAULT_TOOL : tool);

/**
 * Where the tool goes when the selection changes. Returns the same object when nothing changes,
 * so a state setter given this bails out without a render.
 */
export function selectionStep(mode: ToolMode, hasSelection: boolean): ToolMode {
  if (mode.tool === "hand" && hasSelection) return AUTO_SELECT;
  if (mode.tool === "select" && mode.auto && !hasSelection) return INITIAL_MODE;
  return mode;
}

/** What one press of Escape does, first match wins. */
export type EscapeStep = "flyout" | "pending" | "tool" | "deselect" | "none";

export function escapeStep(s: { flyout: boolean; pendingSource: boolean; tool: PlannerTool; hasSelection: boolean }): EscapeStep {
  if (s.flyout) return "flyout";
  if (s.pendingSource) return "pending";
  if (!isPointerTool(s.tool)) return "tool";
  if (s.hasSelection) return "deselect";
  // Select picked on purpose, with nothing selected: the next Escape goes back to the hand.
  if (s.tool === "select") return "tool";
  return "none";
}

/* ------------------------------------------------------------------ the side strips */

export type Side = "t" | "r" | "b" | "l";
export const SIDES: Side[] = ["t", "r", "b", "l"];

/** The strip's thickness on screen, and how much of it lies inside the item's border. */
export const STRIP_PX = 12;
export const STRIP_INSIDE_PX = 3;
/** The highlight bar drawn along the border while a strip is hovered. */
export const BAR_PX = 3;

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 3;

/**
 * The zoom the strips are sized for, in eighth-of-an-octave steps (about 9% apart). The strips
 * live inside the zoomed board, so they are sized in page units — 12 px on screen is 24 units at
 * half size — and each item re-renders its strips only when the zoom crosses a step, not on every
 * frame of a pinch. Within a step the strip stays between about 11.5 and 12.5 px.
 */
export function stripZoom(zoom: number): number {
  const clamp = (v: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v));
  const z = Number.isFinite(zoom) && zoom > 0 ? clamp(zoom) : 1;
  return clamp(Math.round(2 ** (Math.round(Math.log2(z) * 8) / 8) * 10_000) / 10_000);
}

export interface StripMetrics {
  /** Thickness, page units. */
  thick: number;
  /** The part outside the border. */
  out: number;
  /** The highlight bar's thickness. */
  bar: number;
}

const round2 = (v: number) => Math.round(v * 100) / 100;

export function stripMetrics(zoom: number): StripMetrics {
  const z = stripZoom(zoom);
  return { thick: round2(STRIP_PX / z), out: round2((STRIP_PX - STRIP_INSIDE_PX) / z), bar: round2(BAR_PX / z) };
}

/**
 * A strip's box, against the item's own box (xyflow's node wrapper): the full length of its side,
 * mostly outside the border so the item keeps nearly all of its body for dragging. Plain values,
 * applied as an inline style over xyflow's dot-sized handle rules; `--ps-out` and `--ps-bar` place
 * the highlight bar on the border line (see the board's stylesheet).
 */
export function stripBox(side: Side, m: StripMetrics): Record<string, string | number> {
  const bar = { "--ps-out": `${m.out}px`, "--ps-bar": `${m.bar}px` };
  const across = { width: "100%", height: m.thick, left: 0, right: "auto" };
  const along = { width: m.thick, height: "100%", top: 0, bottom: "auto" };
  switch (side) {
    case "t":
      return { ...across, top: -m.out, bottom: "auto", transform: "none", ...bar };
    case "b":
      return { ...across, top: "auto", bottom: -m.out, transform: "none", ...bar };
    case "l":
      return { ...along, left: -m.out, right: "auto", transform: "none", ...bar };
    case "r":
      return { ...along, left: "auto", right: -m.out, transform: "none", ...bar };
  }
}

/* ------------------------------------------------------------------ strips over a connector */

/** One element under the pointer, as far as the strips care. */
export type HitLayer = "strip" | "edge" | "other";

/** What an element under the pointer is: a side strip, part of a connector, or anything else. */
export function hitLayer(el: { closest?: (selector: string) => unknown } | null | undefined): HitLayer {
  if (!el || typeof el.closest !== "function") return "other";
  if (el.closest(".planner-side")) return "strip";
  if (el.closest(".react-flow__edge")) return "edge";
  return "other";
}

/**
 * A connector lying just under the strips at a point, from what is under the pointer, topmost
 * first (document.elementsFromPoint). A strip reaches 9 px past its item's border, over whatever
 * runs there, and two items in neighbouring cells of a month or week page are only about 12 px
 * apart: their strips met over the connector between them, so a click there selected an item and
 * the connector could not be picked to restyle or delete it. Where a connector is the first thing
 * under the strips, the board hands it the click, double-click and right-click (a drag still
 * starts a connection from the strip); over the item's own body or the empty board nothing
 * changes. Null when no connector is there; otherwise the strips and the connector's element.
 */
export function stripsOverEdge<T>(stack: readonly T[], layer: (el: T) => HitLayer): { strips: T[]; edge: T } | null {
  let i = 0;
  while (i < stack.length && layer(stack[i]) === "strip") i++;
  return i > 0 && i < stack.length && layer(stack[i]) === "edge" ? { strips: stack.slice(0, i), edge: stack[i] } : null;
}

/* ------------------------------------------------------------------ where a connection ends */

export type DropStep =
  /** xyflow connected it already (or refused it: the same item, a connector that exists). */
  | { kind: "done" }
  | { kind: "connect"; target: string }
  /** Ask what to create at the drop point. */
  | { kind: "menu" }
  | { kind: "cancel" };

/**
 * A connection let go of: `connected` is xyflow's verdict (it ended on a strip), `hit` the item
 * under the pointer (the printed calendar never counts), `onBoard` whether the pointer was over
 * the board at all rather than the tool rail, the zoom buttons or outside the window.
 */
export function dropDecision(input: { connected: boolean; source: string | null; hit: string | null; onBoard: boolean }): DropStep {
  if (input.connected) return { kind: "done" };
  if (!input.source) return { kind: "cancel" };
  if (input.hit && input.hit !== input.source) return { kind: "connect", target: input.hit };
  // Back on the item it started from: let go, nothing to make.
  if (input.hit) return { kind: "cancel" };
  return input.onBoard ? { kind: "menu" } : { kind: "cancel" };
}

interface PointLike {
  clientX?: number;
  clientY?: number;
  changedTouches?: ArrayLike<{ clientX: number; clientY: number }>;
}

/** The screen point a mouse or touch event ended at (a touchend has it in changedTouches). */
export function eventPoint(event: PointLike | null | undefined): { x: number; y: number } | null {
  if (!event) return null;
  const touch = event.changedTouches && event.changedTouches.length ? event.changedTouches[0] : null;
  const x = touch ? touch.clientX : event.clientX;
  const y = touch ? touch.clientY : event.clientY;
  return typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

/* ------------------------------------------------------------------ a click on a day */

/**
 * How far a press may travel and still be a click, in screen pixels; past it, it was a pan. The
 * pane is given the same allowance (paneClickDistance), so a click that wobbles a pixel or two
 * on a trackpad neither nudges the page nor gets swallowed as a pan. The tools' overlay uses 4 too.
 */
export const CLICK_SLOP_PX = 4;

/** Whether a press that went down at `from` and was let go of at `to` travelled far enough to be a drag. */
export function movedPast(from: { x: number; y: number } | null | undefined, to: { x: number; y: number }, slop = CLICK_SLOP_PX): boolean {
  if (!from) return false;
  return Math.hypot(to.x - from.x, to.y - from.y) > slop;
}

/**
 * What a click landed on: a control (a day number, a note line, any button or field — they answer
 * it themselves), an item or a connector (it selects them), the board itself (xyflow's pane: the
 * paper and the empty space round it, which every day cell is, since the printed calendar lets
 * the pointer through), or something else over the board (the rail, a toast, a menu).
 */
export type ClickTarget = "control" | "item" | "board" | "other";

interface TargetLike {
  closest?: (selector: string) => unknown;
  classList?: { contains(name: string): boolean };
}

export function clickTarget(el: TargetLike | null | undefined): ClickTarget {
  if (!el || typeof el.closest !== "function") return "other";
  if (el.closest("button, a, input, textarea, select, [contenteditable='true']")) return "control";
  if (el.closest(".react-flow__node, .react-flow__edge, .react-flow__edgelabel-renderer, .react-flow__nodesselection")) return "item";
  return el.classList?.contains("react-flow__pane") ? "board" : "other";
}

/**
 * Whether a plain click on the board opens the day under it right now — and so whether the day
 * under the pointer is lit up to say so. Not on a day page (it is the day), not with a placing or
 * drawing tool (it places or draws there instead), not while Space pans, and not while something
 * is selected, a note is being written or a menu, dialog or picker is open: that first click only
 * puts those away, as a click on the empty board always has.
 */
export function opensDayOnClick(s: { view: PlannerView; tool: PlannerTool; busy: boolean; spacePan: boolean }): boolean {
  return s.view !== "day" && isPointerTool(s.tool) && !s.busy && !s.spacePan;
}

export interface BoardClick {
  view: PlannerView;
  tool: PlannerTool;
  /** The double-click event, rather than one of its clicks. */
  double: boolean;
  target: ClickTarget;
  /** The day under the pointer (lib/planner/types dayAt): a cell of the grid, or null outside it. */
  day: string | null;
  /** The press travelled past CLICK_SLOP_PX: it panned. */
  moved: boolean;
  /** The click's count (MouseEvent.detail): 2 for the second click of a double-click. */
  count: number;
  /** Shift, ⌘, Ctrl or ⌥ held: those presses select several or belong to the page navigation. */
  modifier: boolean;
  /** Space held: the press pans whatever is under it. */
  spacePan: boolean;
  /** Something to put away when the press went down (see opensDayOnClick). */
  busy: boolean;
  /**
   * Both presses of a double-click landed on this board. When the first click opened a page, the
   * second lands on the new one, and that page must not take the pair as its own double-click (a
   * day page would write a note there).
   */
  ownPresses: boolean;
}

export type BoardClickStep = { kind: "open"; day: string } | { kind: "note" } | { kind: "none" };

const NO_STEP: BoardClickStep = { kind: "none" };

/**
 * What a click or a double-click on the board does, past what xyflow does with it anyway (a click
 * on the empty board clears the selection). Items, connectors, the day numbers and note lines keep
 * their own clicks; a pan is not a click.
 */
export function boardClick(c: BoardClick): BoardClickStep {
  if (c.target !== "board" || !isPointerTool(c.tool) || c.moved || c.modifier || c.spacePan) return NO_STEP;
  if (c.double && !c.ownPresses) return NO_STEP;
  if (c.view === "day") return c.double ? { kind: "note" } : NO_STEP;
  if (!c.day) return NO_STEP;
  // The first click put something away (or opened the day already): the double-click opens it.
  if (c.double) return { kind: "open", day: c.day };
  // The second click of a double-click is the double-click's to answer.
  if (c.count > 1) return NO_STEP;
  return opensDayOnClick(c) ? { kind: "open", day: c.day } : NO_STEP;
}

/* ------------------------------------------------------------------ focus */

/**
 * Whether a note editor still waiting for its focus may take it (NoteEditor retries while a new
 * note's box is hidden for measuring): nothing holds the focus (the page itself), or only
 * something the editor sits in does (the note's box on the board) — not a field, a menu or another
 * editor the user has moved to since.
 */
export function focusUnclaimed<T extends { tagName: string; contains(other: T): boolean }>(root: T | null, active: T | null): boolean {
  if (!active || active.tagName === "BODY" || active.tagName === "HTML") return true;
  return !!root && !root.contains(active) && active.contains(root);
}
