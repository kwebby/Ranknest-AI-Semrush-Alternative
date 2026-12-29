"use client";

import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type Ref,
  type RefObject,
} from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  Controls,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  useStore,
  useStoreApi,
  type Connection,
  type ConnectionLineComponentProps,
  type EdgeTypes,
  type FitViewOptions,
  type NodeTypes,
  type OnBeforeDelete,
  type OnConnectEnd,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignStartVertical,
  ArrowLeftRight,
  BringToFront,
  CalendarArrowUp,
  CalendarDays,
  Circle,
  Clipboard as ClipboardIcon,
  ClipboardPaste,
  Copy,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  Loader2,
  Lock,
  LockOpen,
  Minus,
  MoveRight,
  NotebookPen,
  Pencil,
  RotateCcw,
  SendToBack,
  Square,
  Sticker,
  StickyNote,
  Trash2,
  TriangleAlert,
  Type,
  X,
} from "lucide-react";
import { useProperty } from "@/components/providers/PropertyProvider";
import { FlowContext, type FlowActions } from "@/components/flow/context";
import { NODE_TYPES } from "@/components/flow/canvasNodes";
import { SHAPE_LABELS } from "@/components/flow/shapes";
import { BRAND_BY_KEY } from "@/components/icons/brands";
import { lucideLabel } from "@/components/icons/lucideCatalog";
import type { ShapeType } from "@/components/flow/types";
import {
  dayAt,
  dayKey,
  fitsInNote,
  pageFor,
  parseDay,
  templateFor,
  timeAt,
  type PlannerDaySummary,
  type PlannerDocInfo,
  type PlannerEdgeData,
  type PlannerItemRecord,
  type PlannerPage,
  type PlannerSaveBody,
  type PlannerView,
  type TemplateLayout,
} from "@/lib/planner/types";
import { PlannerContext, type PlannerActions } from "./context";
import { CalendarNode, type CalendarData } from "./CalendarNode";
import { NoteNode } from "./NoteNode";
import { DocNode } from "./DocNode";
import { LogoNode, StickerNode } from "./StickerNodes";
import { FloatingEdge, borderPoint } from "./FloatingEdge";
import { withSideHandles } from "./SideHandles";
import {
  AUTO_SELECT,
  CLICK_SLOP_PX,
  DEFAULT_TOOL,
  INITIAL_MODE,
  boardClick,
  clickTarget,
  dropDecision,
  escapeStep,
  eventPoint,
  hitLayer,
  isPointerTool,
  keepsSelect,
  movedPast,
  opensDayOnClick,
  pickTool,
  selectionStep,
  startMode,
  stripsOverEdge,
  toggleTool,
  type ToolMode,
} from "./interaction";
import { StatusMark } from "@/components/v2/StatusMark";
import { stickerSize } from "./stickers";
import type { PickedSticker } from "./StickerPicker";
import {
  DEFAULT_HIGHLIGHTER,
  DEFAULT_PEN,
  INK,
  PLACING_TOOLS,
  PlannerToolbar,
  StrokeOptions,
  boardHint,
  modKey,
  toolHint,
  type Flyout,
  type PlannerTool,
  type StrokeSettings,
} from "./PlannerToolbar";
import { DashedLine, StyleBar, type BarActions } from "./StyleBar";
import { ChoiceDialog, PlannerMenu, type MenuEntry } from "./PlannerMenu";
import { useHistory, type Snapshot } from "./useHistory";
import { normalizeStroke, simplify, smoothPath, type Pt } from "./freehand";
import {
  CALENDAR_ID,
  PageSaver,
  Z,
  alignPositions,
  backZ,
  boundsOf,
  cloneElements,
  decorateEdge,
  decorateNode,
  edgeToRecord,
  eraserHits,
  fromClipboard,
  frontZ,
  isMarker,
  landingOffset,
  mapSnapshot,
  mergeReloaded,
  newId,
  nodeDay,
  nodeRect,
  nodeToRecord,
  plainNode,
  recordToElement,
  recordsToElements,
  toClipboard,
  toRecords,
  type AlignHow,
  type PlannerEdge,
  type PlannerNode,
  type SaveStatus,
  type SendResult,
} from "./serialize";

/**
 * One planner page as a drawing board — the calendar printed underneath, the user's notes,
 * stickers, logos, sketches, pictures, connectors and AI Flow document cards on top.
 *
 * How it hangs together:
 *  - State is xyflow's nodes and edges. The printed calendar is node `__calendar` (never saved,
 *    never selectable, pointer-transparent except its day buttons); everything else is an item.
 *  - Saving is a diff (serialize.ts PageSaver): 700 ms after the board settles, only the items
 *    that changed and the ids that went away are PUT. Ids the board never loaded — a quick note
 *    from the dock — are never deleted. Leaving the page, hiding the window or unmounting flushes.
 *  - Undo is a stack of committed snapshots (useHistory): whatever settled 400 ms after the last
 *    change, except mid-drag, mid-resize or while a note is being written (that is one step,
 *    committed when the editor closes — undo and redo close it first). Restoring a snapshot is
 *    just another edit to the saver.
 *  - The board starts on the hand (interaction.ts): dragging the empty board pans, and the items
 *    stay fully usable — selecting one switches the rail to Select, and the board comes back to
 *    the hand once nothing is selected (unless Select was picked on purpose).
 *  - Every tool other than Select and Hand works through one transparent overlay that captures
 *    the pointer: click to place, drag to pan, draw, erase, or connect. It forwards the wheel,
 *    so zooming works whatever tool is active, and Space turns it off to pan with the board.
 *  - Connections start anywhere along an item's border (SideHandles). A connection let go of on
 *    the empty board — or a connector-tool drag or click that ends there — asks what to create at
 *    that spot, and makes the item and its connector together, as one undo step.
 *  - Nodes talk back through two contexts: PlannerContext (the planner's own nodes) and AI
 *    Flow's FlowContext (the whiteboard nodes the planner reuses: shape, text, sticky, icon,
 *    stroke, picture). Both read the board's latest functions through a ref, so the context
 *    values stay stable and memoised nodes do not re-render on every change.
 */

/* ------------------------------------------------------------------ node and edge types */

// DocOverlay carries AI Flow's full-screen editor (BlockNote, the SEO panels) — loaded on first open.
const DocOverlay = dynamic(() => import("./DocOverlay").then((m) => m.DocOverlay), {
  ssr: false,
  loading: () => (
    <div role="status" className="fixed inset-0 z-[70] flex items-center justify-center gap-2 bg-bg text-xs text-ink2">
      <Loader2 aria-hidden className="h-4 w-4 animate-spin text-acc motion-reduce:animate-none" /> Opening the document…
    </div>
  ),
});

const PLANNER_NODE_TYPES = {
  ...NODE_TYPES,
  // AI Flow's whiteboard nodes, with the planner's connection strips along every side; the
  // board's stylesheet hides the two dots they bring from AI Flow.
  shape: withSideHandles(NODE_TYPES.shape),
  text: withSideHandles(NODE_TYPES.text),
  sticky: withSideHandles(NODE_TYPES.sticky),
  icon: withSideHandles(NODE_TYPES.icon),
  image: withSideHandles(NODE_TYPES.image),
  calendar: CalendarNode,
  note: NoteNode,
  sticker: StickerNode,
  logo: LogoNode,
  doc: DocNode,
} as unknown as NodeTypes;

const PLANNER_EDGE_TYPES = { floating: FloatingEdge } as unknown as EdgeTypes;

const PRO_OPTIONS = { hideAttribution: true };
const SELECT_KEYS = ["Shift", "Meta", "Control"];
// The left edge clears the tool rail (≈ 64px wide at left 12) and the bottom the zoom controls,
// so a fitted page never starts under them — the week's Monday and the day's hour labels did.
const FIT_PAGE: FitViewOptions = {
  nodes: [{ id: CALENDAR_ID }],
  padding: { top: "20px", right: "28px", bottom: "64px", left: "92px" },
};
const ARIA = { "controls.fitView.ariaLabel": "Fit the page" };
const PRIMARY = "var(--acc)";
/** The floating bars, hints and notices over the board. */
const FLOAT = "border border-line2 bg-panel shadow-[var(--shadow)]";

/** New items' sizes in page units, by view — a month cell is 280 × 230, a week column 280 wide. */
const SIZES: Record<PlannerView, { note: number; doc: { w: number; h: number }; image: number; sticky: number }> = {
  month: { note: 236, doc: { w: 260, h: 184 }, image: 240, sticky: 170 },
  week: { note: 250, doc: { w: 264, h: 190 }, image: 260, sticky: 180 },
  day: { note: 280, doc: { w: 320, h: 220 }, image: 360, sticky: 190 },
};

/* ------------------------------------------------------------------ small hooks and helpers */

function useDarkClass(): boolean {
  const [dark, setDark] = useState(() => typeof document !== "undefined" && document.documentElement.classList.contains("dark"));
  useEffect(() => {
    const el = document.documentElement;
    const observer = new MutationObserver(() => setDark(el.classList.contains("dark")));
    observer.observe(el, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);
  return dark;
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(mq.matches);
    const on = () => setReduced(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduced;
}

function readStroke(key: string, fallback: StrokeSettings): StrokeSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? "null") as StrokeSettings | null;
    if (raw && typeof raw.color === "string" && typeof raw.width === "number") return raw;
  } catch {
    /* private window or cleared storage — the default is fine */
  }
  return fallback;
}

function writeStroke(key: string, value: StrokeSettings) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* a remembered pen is a convenience */
  }
}

/** Keys typed into a field, a note or a document are theirs, never the board's. */
export function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== "function") return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable || !!el.closest("[contenteditable='true'], .bn-container");
}

const inPlanner = (el: Element) => !!el.closest("[data-planner-root], .planner-board");

/** Whether the last press landed on the planner (kept by the board, see usePressTracking). */
let pressedInPlanner = true;

/**
 * Whether a key or clipboard event that reached the window is the planner's: it started inside
 * the planner screen (PlannerApp's root) — or on the page body, where focus sits after a click on
 * plain content, and then it follows where that click was: the empty board, or the dock's chat.
 * The app's dock (mini chat, quick note), toasts and anything else layered over the planner keep
 * their own keys, copies and pastes: a ⌘X on a chat answer must not cut the selected sticky, nor
 * Backspace after a click in the dock delete it.
 */
export function fromPlanner(target: EventTarget | null): boolean {
  const node = typeof Node !== "undefined" && target instanceof Node ? target : null;
  const el = node instanceof Element ? node : (node?.parentElement ?? null);
  if (!el || el === document.body || el === document.documentElement) return pressedInPlanner;
  return inPlanner(el);
}

function usePressTracking() {
  useEffect(() => {
    const onPress = (e: PointerEvent) => {
      pressedInPlanner = !(e.target instanceof Element) || inPlanner(e.target);
    };
    window.addEventListener("pointerdown", onPress, true);
    return () => {
      window.removeEventListener("pointerdown", onPress, true);
      pressedInPlanner = true;
    };
  }, []);
}

/**
 * Make the note being written report its last keystrokes now. NoteEditor answers this event
 * synchronously (see NoteEditor.tsx — not imported here, which would pull BlockNote into the
 * board's first load); on its own it reports 400 ms after typing stops, or as it unmounts, which
 * is after the board has saved and gone when the board itself is what goes away.
 */
function flushNoteEditors(within: ParentNode | null) {
  within?.querySelectorAll(".planner-note-editor").forEach((el) => el.dispatchEvent(new Event("planner:flush-note")));
}

/** A note with nothing written in it (the markdown an empty BlockNote document exports). */
const blankNote = (n: PlannerNode | undefined) =>
  !String(((n?.data ?? {}) as Record<string, unknown>).markdown ?? "").replace(/[#\s\\*_>[\]-]/g, "");

const shortDay = (key: string) =>
  parseDay(key)?.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }) ?? key;

const longDay = (key: string) =>
  parseDay(key)?.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" }) ?? key;

/** A picture ready to upload: long side at most 2400 px (GIFs and SVGs untouched), and its size. */
async function prepareImage(file: File): Promise<{ blob: Blob; name: string; width: number; height: number }> {
  const name = file.name || "picture";
  const size = (w: number, h: number) => ({ width: w || 320, height: h || 240 });
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    bitmap = null;
  }
  if (!bitmap) {
    const dims = await new Promise<{ width: number; height: number }>((resolve) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        resolve(size(img.naturalWidth, img.naturalHeight));
        URL.revokeObjectURL(url);
      };
      img.onerror = () => {
        resolve(size(0, 0));
        URL.revokeObjectURL(url);
      };
      img.src = url;
    });
    return { blob: file, name, ...dims };
  }
  const { width, height } = bitmap;
  const scale = Math.min(1, 2400 / Math.max(width, height));
  if (scale === 1 || file.type === "image/gif" || file.type === "image/svg+xml") {
    bitmap.close();
    return { blob: file, name, ...size(width, height) };
  }
  const w = Math.round(width * scale);
  const h = Math.round(height * scale);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  const type = file.type === "image/png" || file.type === "image/webp" ? file.type : "image/jpeg";
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.9));
  if (!blob) return { blob: file, name, ...size(width, height) };
  const ext = type === "image/png" ? ".png" : type === "image/webp" ? ".webp" : ".jpg";
  return { blob, name: name.replace(/\.[^.]+$/, "") + ext, width: w, height: h };
}

async function sendSave(body: PlannerSaveBody, { keepalive }: { keepalive: boolean }): Promise<SendResult> {
  const payload = JSON.stringify(body);
  try {
    const res = await fetch("/api/planner", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: payload,
      // Browsers cap keepalive bodies at 64 KB; a bigger final save goes as a normal request.
      keepalive: keepalive && payload.length < 60_000,
    });
    if (!res.ok) return { ok: false };
    const json = (await res.json().catch(() => ({}))) as { rejected?: { id: string; error: string }[] };
    return { ok: true, rejected: Array.isArray(json.rejected) ? json.rejected : [] };
  } catch {
    return { ok: false };
  }
}

/** Put the caret in a new text box or sticky once it has rendered. */
function focusTextarea(id: string) {
  requestAnimationFrame(() =>
    requestAnimationFrame(() =>
      document.querySelector<HTMLTextAreaElement>(`.react-flow__node[data-id="${CSS.escape(id)}"] textarea`)?.focus(),
    ),
  );
}

function loadError(code: string): string {
  if (code === "no_db") return "The planner's database isn't available right now.";
  if (code === "network") return "The app's server didn't answer.";
  return "Something went wrong reading it.";
}

/* ------------------------------------------------------------------ types */

export interface PlannerCanvasHandle {
  /** Try the failed save again now. */
  retrySave: () => void;
  /** A record created somewhere else — the dock's quick note. */
  itemAdded: (record: PlannerItemRecord) => void;
  /** Select an item on this page and bring it into view. */
  focusItem: (id: string) => void;
  /**
   * AI chat changed, moved or deleted items on these pages (components/planner/live): read this
   * page again if it is one of them (all pages when none are named), once the board's own edits
   * are saved, and refresh a month or week page's day lists.
   */
  reloadPage: (pages?: string[]) => void;
}

export interface PlannerCanvasProps {
  page: PlannerPage;
  /** An item to select and centre once the page has loaded. */
  focus?: string | null;
  onStatus: (status: SaveStatus) => void;
  onGo: (view: PlannerView, day: string, focus?: string) => void;
  /** Open on Select: the user picked it on the page before (see keepsSelect). */
  keepSelect?: boolean;
  /** Told whenever the user's own choice of Select comes or goes, so the next page can keep it. */
  onKeepSelect?: (keep: boolean) => void;
  ref?: Ref<PlannerCanvasHandle>;
}

type LoadState = { state: "loading" } | { state: "ready" } | { state: "error"; message: string };

interface Toast {
  id: number;
  text: string;
  tone?: "info" | "error";
  busy?: boolean;
  actions?: { label: string; run: () => void }[];
}

type MenuTarget =
  | { kind: "pane"; day: string | null }
  | { kind: "node"; id: string }
  | { kind: "selection"; ids: string[] }
  | { kind: "edge"; id: string }
  /** A connection let go of on the empty board: what to create there, connected from `source`. */
  | { kind: "connect"; source: string };

interface MenuState {
  x: number;
  y: number;
  flow: Pt;
  target: MenuTarget;
}

type Gesture =
  | { kind: "place"; pointerId: number; start: Pt; last: Pt; panned: boolean }
  | { kind: "stroke"; pointerId: number; points: Pt[]; rect: DOMRect }
  | { kind: "erase"; pointerId: number; last: Pt; hits: Set<string>; trail: Pt[]; rect: DOMRect }
  | { kind: "connect"; pointerId: number; source: string; start: Pt; moved: boolean };

type Preview =
  | { kind: "stroke"; d: string; color: string; width: number; marker: boolean }
  | { kind: "erase"; trail: string; at: Pt | null }
  | { kind: "connect"; from: Pt; to: Pt; ring?: boolean }
  | null;

/* ------------------------------------------------------------------ the board */

function Board({ page, focus, onStatus, onGo, keepSelect = false, onKeepSelect, ref }: PlannerCanvasProps) {
  const layout = useMemo(() => templateFor(page), [page]);
  const sizes = SIZES[page.view];
  const router = useRouter();
  const { selected: selectedProperty } = useProperty();
  const property = selectedProperty?.siteUrl ?? null;
  const rf = useReactFlow<PlannerNode, PlannerEdge>();
  const store = useStoreApi<PlannerNode, PlannerEdge>();
  const dark = useDarkClass();
  const reducedMotion = useReducedMotion();
  const duration = reducedMotion ? 0 : 280;

  const [days, setDays] = useState<Record<string, PlannerDaySummary>>({});
  const [today, setToday] = useState(() => dayKey(new Date()));
  const calendar = useMemo<PlannerNode>(
    () => ({
      id: CALENDAR_ID,
      type: "calendar",
      position: { x: 0, y: 0 },
      width: layout.width,
      height: layout.height,
      draggable: false,
      selectable: false,
      deletable: false,
      focusable: false,
      connectable: false,
      zIndex: Z.calendar,
      style: { pointerEvents: "none" },
      data: { page, layout, days, today } satisfies CalendarData,
    }),
    [page, layout, days, today],
  );

  const calendarRef = useRef(calendar);
  calendarRef.current = calendar;
  const [nodes, setNodes, onNodesChange] = useNodesState<PlannerNode>([calendar]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<PlannerEdge>([]);
  const nodesRef = useRef(nodes);
  const edgesRef = useRef(edges);
  nodesRef.current = nodes;
  edgesRef.current = edges;

  const [load, setLoad] = useState<LoadState>({ state: "loading" });
  const loadedRef = useRef(false);
  const [mode, setMode] = useState<ToolMode>(() => startMode(keepSelect));
  const tool = mode.tool;
  // The hand's hint shows for a moment when the hand is picked on purpose, never as the default.
  const [handHint, setHandHint] = useState(false);
  const [shape, setShape] = useState<ShapeType>("rect");
  const [lock, setLock] = useState(false);
  const [flyout, setFlyout] = useState<Flyout>(null);
  const [pendingSticker, setPendingSticker] = useState<PickedSticker | null>(null);
  const [pen, setPen] = useState<StrokeSettings>(DEFAULT_PEN);
  const [highlighter, setHighlighter] = useState<StrokeSettings>(DEFAULT_HIGHLIGHTER);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [docOpen, setDocOpen] = useState<string | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [dialog, setDialog] = useState<{ ids: string[] } | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [spacePan, setSpacePan] = useState(false);
  const [preview, setPreview] = useState<Preview>(null);
  const [fading, setFading] = useState<string[]>([]);
  const [hoverTarget, setHoverTarget] = useState<string | null>(null);
  const [pendingSource, setPendingSource] = useState<string | null>(null);
  const [dropping, setDropping] = useState(false);

  const wrapRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const frame = useRef<number | null>(null);
  const pointer = useRef<{ flow: Pt; inside: boolean }>({ flow: { x: 0, y: 0 }, inside: false });
  const placeAtRef = useRef<Pt | null>(null);
  // With placeAtRef: the item a sticker or picture placed from "Create here" connects from.
  const connectFromRef = useRef<string | null>(null);
  const freshNote = useRef<string | null>(null);
  const editingRef = useRef<string | null>(null);
  editingRef.current = editingId;
  const lastCopied = useRef<string | null>(null);
  const alive = useRef(true);
  const toastSeq = useRef(0);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onGoRef = useRef(onGo);
  onGoRef.current = onGo;
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;

  const history = useHistory(100);
  usePressTracking();

  // Pen and highlighter settings are remembered per viewer.
  useEffect(() => {
    setPen(readStroke("seofy.planner.pen", DEFAULT_PEN));
    setHighlighter(readStroke("seofy.planner.highlighter", DEFAULT_HIGHLIGHTER));
  }, []);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /* ---------------------------------------------------------------- toasts */

  const showToast = useCallback((t: Omit<Toast, "id"> | null) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    if (!t) {
      setToast(null);
      return;
    }
    const next = { ...t, id: ++toastSeq.current };
    setToast(next);
    if (!t.busy) {
      const ms = t.tone === "error" ? 9000 : t.actions?.length ? 7000 : 4000;
      toastTimer.current = setTimeout(() => setToast((cur) => (cur?.id === next.id ? null : cur)), ms);
    }
  }, []);

  /* ---------------------------------------------------------------- the printed calendar */

  // Keep the calendar node current (its days summary, today) without touching any item.
  useEffect(() => {
    setNodes((prev) => (prev[0] === calendar ? prev : [calendar, ...prev.filter((n) => n.id !== CALENDAR_ID)]));
  }, [calendar, setNodes]);

  // Roll "today" over at local midnight.
  useEffect(() => {
    const now = new Date();
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 5);
    const t = setTimeout(() => setToday(dayKey(new Date())), next.getTime() - now.getTime());
    return () => clearTimeout(t);
  }, [today]);

  const daysAt = useRef(0);
  const loadDays = useCallback(async () => {
    if (page.view === "day") return;
    daysAt.current = Date.now();
    const from = layout.cells[0].day;
    const to = layout.cells[layout.cells.length - 1].day;
    try {
      const res = await fetch(`/api/planner/days?from=${from}&to=${to}`, { cache: "no-store" });
      const json = (await res.json().catch(() => null)) as { days?: Record<string, PlannerDaySummary> } | null;
      if (!res.ok || !json?.days) throw new Error("days");
      if (alive.current) setDays(json.days);
    } catch {
      if (alive.current) {
        showToast({
          text: "Couldn't load the notes for these days.",
          tone: "error",
          actions: [{ label: "Retry", run: () => void loadDays() }],
        });
      }
    }
  }, [page.view, layout, showToast]);

  const inRange = useCallback((day: string | null | undefined) => !!day && layout.cells.some((c) => c.day === day), [layout]);

  /* ---------------------------------------------------------------- saving */

  // Items on their way to another day's page (moveTo): out of this page's saves until they land.
  const leaving = useRef(new Set<string>());
  const readRecords = useCallback(() => {
    const records = toRecords(nodesRef.current, edgesRef.current, page, layout);
    return leaving.current.size ? records.filter((r) => !leaving.current.has(r.id)) : records;
  }, [page, layout]);
  const saverRef = useRef<PageSaver | null>(null);
  // reloadPage: asked for and not done yet (it waits for the board's own save), running, and itself.
  const reloadWanted = useRef(false);
  const reloadBusy = useRef(false);
  const reloadRef = useRef<() => Promise<void>>(async () => undefined);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retries = useRef(0);
  if (!saverRef.current) saverRef.current = new PageSaver({ page: page.id, send: sendSave });
  const saver = saverRef.current;

  useEffect(() => {
    saver.setOnStatus((status, { rejected }) => {
      onStatusRef.current(status);
      if (retryTimer.current) clearTimeout(retryTimer.current);
      if (status === "error") {
        // Back off 3 s, 10 s, 30 s, then every minute; any edit also tries again.
        const wait = [3000, 10_000, 30_000][retries.current] ?? 60_000;
        retries.current += 1;
        retryTimer.current = setTimeout(() => void saver.save(readRecords), wait);
      } else if (status === "saved") {
        retries.current = 0;
        // A reload that waited for the user's edits to be saved (reloadPage) goes now.
        if (reloadWanted.current && !reloadBusy.current) setTimeout(() => void reloadRef.current(), 0);
      }
      if (rejected.length) {
        showToast({
          text:
            rejected.length === 1
              ? "One item is too large to save. It stays on the board until you reload. Try a smaller picture or shorter text."
              : `${rejected.length} items are too large to save. They stay on the board until you reload.`,
          tone: "error",
        });
      }
    });
  }, [saver, readRecords, showToast]);

  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (load.state !== "ready") return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => void saver.save(readRecords), 700);
  }, [nodes, edges, load.state, saver, readRecords]);

  // Hiding the window (or closing it) saves now, with what is being typed in a note; a keepalive
  // request outlives the page.
  useEffect(() => {
    const flush = () => {
      if (!loadedRef.current) return;
      flushNoteEditors(wrapRef.current);
      void saver.save(readRecords, { keepalive: true });
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", flush);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", flush);
    };
  }, [saver, readRecords]);

  // Leaving the page, an open note hands over its last keystrokes first. A layout cleanup on
  // purpose: it runs while the editor is still mounted and before the save below (a passive
  // cleanup, run once the whole board is gone). The editor's own unmount report would reach the
  // board only after that save, and be dropped.
  useLayoutEffect(() => {
    const board = wrapRef.current;
    return () => flushNoteEditors(board);
  }, []);

  // Leaving the page (another day, another view, another route): save what is left, and keep
  // trying a couple of times — the board is gone, so there is nobody left to show a Retry to.
  useEffect(
    () => () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      if (retryTimer.current) clearTimeout(retryTimer.current);
      saver.setOnStatus(undefined);
      if (!loadedRef.current) return;
      const records = readRecords();
      void (async () => {
        for (const wait of [0, 2000, 6000]) {
          if (wait) await new Promise((r) => setTimeout(r, wait));
          await saver.save(() => records);
          if (saver.status !== "error") return;
        }
      })();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  /* ---------------------------------------------------------------- undo */

  const snapshot = useCallback((): Snapshot => ({ nodes: nodesRef.current.filter((n) => n.id !== CALENDAR_ID), edges: edgesRef.current }), []);
  const commitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushCommit = useCallback(() => {
    if (commitTimer.current) {
      clearTimeout(commitTimer.current);
      commitTimer.current = null;
      if (loadedRef.current) history.push(snapshot());
    }
  }, [history, snapshot]);

  useEffect(() => {
    if (load.state !== "ready") return;
    if (commitTimer.current) clearTimeout(commitTimer.current);
    commitTimer.current = null;
    // A note being written is one step, committed when its editor closes (or when undo/redo
    // ends the edit — see endEdit); drags and resizes commit when they stop.
    if (editingId) return;
    if (nodes.some((n) => n.dragging || (n as { resizing?: boolean }).resizing)) return;
    commitTimer.current = setTimeout(() => {
      commitTimer.current = null;
      history.push(snapshot());
    }, 400);
  }, [nodes, edges, editingId, load.state, history, snapshot]);

  const restore = useCallback(
    (snap: Snapshot | null) => {
      if (!snap) return;
      setEditingId(null);
      freshNote.current = null;
      setNodes((prev) => [prev.find((n) => n.id === CALENDAR_ID) ?? calendarRef.current, ...snap.nodes.map((n) => decorateNode({ ...n, selected: false }))]);
      setEdges(snap.edges.map((e) => ({ ...e, selected: false })));
    },
    [setNodes, setEdges],
  );

  /* ---------------------------------------------------------------- loading */

  const queued = useRef<PlannerItemRecord[]>([]);

  const addExternal = useCallback(
    (records: PlannerItemRecord[]) => {
      const have = new Set(nodesRef.current.map((n) => n.id));
      const incoming: PlannerNode[] = [];
      for (const record of records) {
        if (have.has(record.id)) continue;
        const el = recordToElement(record);
        if (el?.node) incoming.push(el.node);
      }
      if (!incoming.length) return;
      saver.markSaved(incoming.map((n) => nodeToRecord(n, page, layout)));
      // Undo must never take away what the board did not add.
      history.mapAll((snap) => ({ ...snap, nodes: [...snap.nodes, ...incoming.filter((n) => !snap.nodes.some((s) => s.id === n.id))] }));
      setNodes((prev) => [...prev, ...incoming]);
    },
    [saver, page, layout, history, setNodes],
  );

  const loadPage = useCallback(async () => {
    setLoad({ state: "loading" });
    let json: { items?: PlannerItemRecord[]; error?: string } | null = null;
    let code = "network";
    try {
      const res = await fetch(`/api/planner?page=${encodeURIComponent(page.id)}`, { cache: "no-store" });
      json = await res.json().catch(() => null);
      code = res.ok ? "" : (json?.error ?? `http_${res.status}`);
    } catch {
      code = "network";
    }
    if (!alive.current) return;
    if (code || !Array.isArray(json?.items)) {
      setLoad({ state: "error", message: loadError(code || "bad_response") });
      return;
    }
    const loaded = recordsToElements(json!.items!);
    saver.markSaved(toRecords(loaded.nodes, loaded.edges, page, layout));
    setNodes([calendarRef.current, ...loaded.nodes]);
    setEdges(loaded.edges);
    history.reset({ nodes: loaded.nodes, edges: loaded.edges });
    loadedRef.current = true;
    setLoad({ state: "ready" });
    // Changed by AI chat while this first read was on its way: read once more.
    if (reloadWanted.current) setTimeout(() => void reloadRef.current(), 0);
    if (queued.current.length) {
      const waiting = queued.current;
      queued.current = [];
      // After the load has rendered, so they are checked against the loaded items.
      setTimeout(() => addExternal(waiting), 0);
    }
  }, [page, layout, saver, history, setNodes, setEdges, addExternal]);

  useEffect(() => {
    void loadPage();
    void loadDays();
    // Once per page: the board is keyed by page id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Coming back to the window: the user may have added notes elsewhere (the dock, another day).
  useEffect(() => {
    const onFocus = () => {
      if (Date.now() - daysAt.current > 10_000) void loadDays();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [loadDays]);

  /* ---------------------------------------------------------------- focus */

  const pendingFocus = useRef<string | null>(focus ?? null);
  const focusNow = useCallback(
    (id: string) => {
      const node = nodesRef.current.find((n) => n.id === id);
      if (!node || node.id === CALENDAR_ID) return false;
      setNodes((prev) => prev.map((n) => (n.id === id ? { ...n, selected: true } : n.selected ? { ...n, selected: false } : n)));
      setEdges((prev) => prev.map((e) => (e.selected ? { ...e, selected: false } : e)));
      const r = nodeRect(node);
      void rf.setCenter(r.x + r.w / 2, r.y + Math.min(r.h, 320) / 2, { zoom: 1, duration });
      return true;
    },
    [rf, duration, setNodes, setEdges],
  );

  useEffect(() => {
    if (focus) pendingFocus.current = focus;
  }, [focus]);

  useEffect(() => {
    if (load.state !== "ready" || !pendingFocus.current) return;
    const id = pendingFocus.current;
    const t = requestAnimationFrame(() => {
      if (focusNow(id)) pendingFocus.current = null;
    });
    return () => cancelAnimationFrame(t);
  }, [load.state, nodes.length, focus, focusNow]);

  /* ---------------------------------------------------------------- edits */

  const updateData = useCallback(
    (id: string, patch: Record<string, unknown>) => {
      const apply = (list: PlannerNode[]) =>
        list.map((n) => (n.id === id ? decorateNode({ ...n, data: { ...((n.data ?? {}) as Record<string, unknown>), ...patch } }) : n));
      // Mirrored at once: a note editor's flush lands here right before the board reads its items
      // in the same tick (a save as the board goes away, the empty-note check, an undo step).
      nodesRef.current = apply(nodesRef.current);
      setNodes(apply);
    },
    [setNodes],
  );

  const resizeNode = useCallback(
    (id: string, w: number, h: number) => updateData(id, { w: Math.round(w), h: Math.round(h) }),
    [updateData],
  );

  const deselectAll = useCallback(() => {
    setNodes((prev) => (prev.some((n) => n.selected) ? prev.map((n) => (n.selected ? { ...n, selected: false } : n)) : prev));
    setEdges((prev) => (prev.some((e) => e.selected) ? prev.map((e) => (e.selected ? { ...e, selected: false } : e)) : prev));
  }, [setNodes, setEdges]);

  const addElements = useCallback(
    (list: PlannerNode[], newEdges: PlannerEdge[] = []) => {
      setNodes((prev) => [...prev.map((n) => (n.selected ? { ...n, selected: false } : n)), ...list]);
      setEdges((prev) => [...prev.map((e) => (e.selected ? { ...e, selected: false } : e)), ...newEdges]);
    },
    [setNodes, setEdges],
  );

  /** Remove items (and their connectors) with no questions — the callers have asked already. */
  const removeNow = useCallback(
    (ids: string[]) => {
      const set = new Set(ids);
      setNodes((prev) => prev.filter((n) => !set.has(n.id) || n.id === CALENDAR_ID));
      setEdges((prev) => prev.filter((e) => !set.has(e.id) && !set.has(e.source) && !set.has(e.target)));
      if (editingRef.current && set.has(editingRef.current)) setEditingId(null);
      if (docOpen && set.has(docOpen)) setDocOpen(null);
    },
    [setNodes, setEdges, docOpen],
  );

  /** Delete what was asked for; document cards ask first, locked items stay. */
  const removeIds = useCallback(
    (ids: string[]) => {
      const nodesById = new Map(nodesRef.current.map((n) => [n.id, n]));
      const deletable = ids.filter((id) => {
        const n = nodesById.get(id);
        return n && n.id !== CALENDAR_ID && ((n.data ?? {}) as Record<string, unknown>).locked !== true;
      });
      if (!deletable.length) return;
      if (deletable.some((id) => nodesById.get(id)?.type === "doc")) {
        setDialog({ ids: deletable });
        return;
      }
      removeNow(deletable);
    },
    [removeNow],
  );

  const layer = useCallback(
    (ids: string[], dir: "front" | "back") => {
      setNodes((prev) => {
        const set = new Set(ids);
        let z = frontZ(prev, set);
        return prev.map((n) => {
          if (!set.has(n.id) || n.id === CALENDAR_ID) return n;
          return { ...n, zIndex: dir === "front" ? z++ : backZ(prev, set, isMarker(n)) };
        });
      });
    },
    [setNodes],
  );

  const lockIds = useCallback(
    (ids: string[], locked: boolean) => {
      const set = new Set(ids);
      setNodes((prev) =>
        prev.map((n) =>
          set.has(n.id) && n.id !== CALENDAR_ID
            ? decorateNode({ ...n, data: { ...((n.data ?? {}) as Record<string, unknown>), locked: locked || undefined } })
            : n,
        ),
      );
    },
    [setNodes],
  );

  const duplicate = useCallback(
    (ids: string[]) => {
      const set = new Set(ids);
      const picked = nodesRef.current.filter((n) => set.has(n.id) && n.id !== CALENDAR_ID);
      if (!picked.length) return;
      const copy = cloneElements(picked, edgesRef.current, 28, 28);
      const z = frontZ(nodesRef.current);
      addElements(copy.nodes.map((n, i) => (isMarker(n) ? n : { ...n, zIndex: z + i })), copy.edges);
    },
    [addElements],
  );

  const align = useCallback(
    (ids: string[], how: AlignHow) => {
      const set = new Set(ids);
      const moves = alignPositions(nodesRef.current.filter((n) => set.has(n.id)), how);
      setNodes((prev) => prev.map((n) => (moves.has(n.id) ? { ...n, position: moves.get(n.id)! } : n)));
    },
    [setNodes],
  );

  const setEdgeData = useCallback(
    (id: string, patch: Partial<PlannerEdgeData>) => {
      setEdges((prev) => prev.map((e) => (e.id === id ? decorateEdge({ ...e, data: { ...(e.data ?? {}), ...patch } }) : e)));
    },
    [setEdges],
  );

  const removeEdges = useCallback((ids: string[]) => setEdges((prev) => prev.filter((e) => !ids.includes(e.id))), [setEdges]);

  const connect = useCallback(
    (source: string, target: string) => {
      if (!source || !target || source === target || source === CALENDAR_ID || target === CALENDAR_ID) return false;
      if (edgesRef.current.some((e) => e.source === source && e.target === target)) return false;
      addElements([], [decorateEdge({ id: newId("e"), source, target, type: "floating", data: {}, selected: true })]);
      return true;
    },
    [addElements],
  );

  /**
   * The connector from `from` to an item being created, to add in the same addElements as the
   * item (one undo step, the item selected). Nothing when `from` has left the board meanwhile —
   * a document is created over the network, a sticker waits for its pick — so no connector is
   * ever saved to an item that is not there.
   */
  const linkFrom = useCallback((from: string | null | undefined, node: PlannerNode): PlannerEdge[] => {
    if (!from || from === node.id || from === CALENDAR_ID || !nodesRef.current.some((n) => n.id === from)) return [];
    return [decorateEdge({ id: newId("e"), source: from, target: node.id, type: "floating", data: {} })];
  }, []);

  /* ---------------------------------------------------------------- notes: edit mode */

  const setEditing = useCallback(
    (id: string | null, justPlaced?: PlannerNode) => {
      const prev = editingRef.current;
      // A locked note is read-only until it is unlocked — the one gate for every way in (double-
      // click and Enter say so on the note; the menu's "Edit note" is disabled).
      if (id && id !== prev) {
        const n = justPlaced ?? nodesRef.current.find((x) => x.id === id);
        if (((n?.data ?? {}) as Record<string, unknown>).locked === true) return;
      }
      // The note being left reports its last keystrokes now, so what follows sees it as written:
      // the empty-note check below, and the undo step committed once it closes.
      if (prev && prev !== id) flushNoteEditors(wrapRef.current);
      editingRef.current = id;
      setEditingId(id);
      // A month page fits the screen at about half size — too small to write in. Bring the note
      // up to reading size first (only when it is that small; otherwise the view stays put).
      if (id && rf.getZoom() < 0.7) {
        const n = justPlaced ?? nodesRef.current.find((x) => x.id === id);
        if (n) {
          const r = nodeRect(n);
          void rf.setCenter(r.x + r.w / 2, r.y + Math.min(r.h, 240) / 2 + 40, { zoom: 1, duration });
        }
      }
      if (prev && prev !== id && freshNote.current === prev) {
        // A note placed and left empty goes away, like an empty text box in any drawing app.
        freshNote.current = null;
        const n = nodesRef.current.find((x) => x.id === prev);
        if (n && blankNote(n)) removeNow([prev]);
      }
    },
    [removeNow, rf, duration],
  );

  /**
   * End an edit that is still open, as its own undo step, before undo or redo. The rail's buttons
   * are reachable mid-edit (a click is quicker than the note's blur), and a note's text reaches
   * history only when its editor closes: stepping back without this jumped past the typing and
   * the step before it, the restore overwrote what was typed (the autosave then saved that), and
   * redo could not bring it back. A note placed and left empty just goes — that is the undo, so
   * this returns true and undo stops there.
   */
  const endEdit = useCallback((): boolean => {
    const id = editingRef.current;
    if (!id) return false;
    const fresh = freshNote.current === id;
    setEditing(null);
    if (fresh && blankNote(nodesRef.current.find((n) => n.id === id))) return true;
    if (loadedRef.current) history.push(snapshot());
    return false;
  }, [setEditing, history, snapshot]);

  const undo = useCallback(() => {
    if (endEdit()) return;
    flushCommit();
    restore(history.undo());
  }, [endEdit, flushCommit, history, restore]);

  const redo = useCallback(() => {
    endEdit();
    flushCommit();
    restore(history.redo());
  }, [endEdit, flushCommit, history, restore]);

  /* ---------------------------------------------------------------- placing */

  const viewportCentre = useCallback((): Pt => {
    const rect = wrapRef.current?.getBoundingClientRect();
    return rect ? rf.screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }) : { x: 0, y: 0 };
  }, [rf]);

  const makeNode = useCallback(
    (type: string, data: Record<string, unknown>, at: Pt, box: { w: number; h: number }, anchor: "centre" | "corner"): PlannerNode => {
      let position =
        anchor === "centre"
          ? { x: Math.round(at.x - box.w / 2), y: Math.round(at.y - box.h / 2) }
          : { x: Math.round(at.x - 10), y: Math.round(at.y - 10) };
      // On a month or week page, keep what was placed inside the day it was placed in and below
      // that day's date: an item near a cell's edge used to hang into the next day or week, where
      // it read as belonging there. Something bigger than the cell starts at its top-left.
      if (page.view !== "day") {
        const cell = layout.cells.find((c) => at.x >= c.x && at.x < c.x + c.w && at.y >= c.y && at.y < c.y + c.h);
        if (cell) {
          const inset = 8;
          const top = cell.y + 40;
          const clamp = (v: number, lo: number, hi: number) => (hi < lo ? lo : Math.min(Math.max(v, lo), hi));
          position = {
            x: Math.round(clamp(position.x, cell.x + inset, cell.x + cell.w - box.w - inset)),
            y: Math.round(clamp(position.y, top, cell.y + cell.h - box.h - inset)),
          };
        }
      }
      return decorateNode({ id: newId(), type, position, data, zIndex: frontZ(nodesRef.current), selected: true });
    },
    [page.view, layout],
  );

  const placeNote = useCallback(
    (at: Pt, markdown = "", from?: string | null) => {
      const s = layout.schedule;
      const inSchedule = !!s && at.x >= s.x && at.x < s.x + s.w;
      const time = page.view === "day" && inSchedule ? timeAt(layout, at.y) : null;
      const node = makeNode("note", { kind: "note", markdown, color: "yellow", w: sizes.note, ...(time ? { time } : {}) }, at, { w: sizes.note, h: 160 }, "corner");
      addElements([node], linkFrom(from, node));
      if (!markdown) {
        // setEditing first: it tidies away the previous note if that one was placed and left empty.
        setEditing(node.id, node);
        freshNote.current = node.id;
      }
      return node.id;
    },
    [layout, page.view, sizes.note, makeNode, addElements, linkFrom, setEditing],
  );

  const stickerNode = useCallback(
    (picked: PickedSticker, at: Pt): PlannerNode => {
      if (picked.kind === "logo") return makeNode("logo", { kind: "logo", brand: picked.brand, w: 72, h: 72 }, at, { w: 72, h: 72 }, "centre");
      if (picked.kind === "icon") return makeNode("icon", { kind: "icon", icon: picked.icon, color: "#3b82f6", w: 64, h: 64 }, at, { w: 64, h: 64 }, "centre");
      if ("stamp" in picked) {
        const box = stickerSize({ stamp: picked.stamp });
        return makeNode("sticker", { kind: "sticker", stamp: picked.stamp, rotation: -6, w: box.w, h: box.h }, at, box, "centre");
      }
      const box = stickerSize({ emoji: picked.emoji });
      return makeNode("sticker", { kind: "sticker", emoji: picked.emoji, w: box.w, h: box.h }, at, box, "centre");
    },
    [makeNode],
  );

  const createDoc = useCallback(
    async (at: Pt, from?: string | null) => {
      showToast({ text: "Creating a document in AI Flow…", busy: true });
      let info: PlannerDocInfo | null = null;
      try {
        const res = await fetch("/api/planner/doc", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
        const json = (await res.json().catch(() => null)) as PlannerDocInfo | null;
        if (res.ok && json?.flowId) info = json;
      } catch {
        info = null;
      }
      if (!alive.current) return;
      if (!info) {
        showToast({
          text: "Couldn't create the document.",
          tone: "error",
          actions: [{ label: "Retry", run: () => void createDoc(at, from) }],
        });
        return;
      }
      const box = sizes.doc;
      const node = makeNode("doc", { kind: "doc", flowId: info.flowId, seq: info.seq, nodeId: info.nodeId, title: info.title, w: box.w, h: box.h }, at, box, "corner");
      addElements([node], linkFrom(from, node));
      showToast(null);
      setDocOpen(node.id);
    },
    [sizes.doc, makeNode, addElements, linkFrom, showToast],
  );

  const addImages = useCallback(
    async (files: File[], at: Pt | null, from?: string | null) => {
      const images = files.filter((f) => f.type.startsWith("image/"));
      if (!images.length) {
        showToast({ text: "Only pictures can go on the board: PNG, JPG, GIF, WebP or SVG.", tone: "error" });
        return;
      }
      const base = at ?? viewportCentre();
      for (let i = 0; i < images.length; i++) {
        const file = images[i];
        const point = { x: base.x + i * 32, y: base.y + i * 32 };
        const label = file.name || "the picture";
        showToast({ text: images.length > 1 ? `Adding picture ${i + 1} of ${images.length}…` : `Adding ${label}…`, busy: true });
        try {
          const prepared = await prepareImage(file);
          const form = new FormData();
          form.append("file", prepared.blob, prepared.name);
          const res = await fetch("/api/flow/upload", { method: "POST", body: form });
          const json = (await res.json().catch(() => null)) as { url?: string } | null;
          if (!res.ok || !json?.url) throw new Error("upload");
          if (!alive.current) return;
          const max = sizes.image;
          const scale = Math.min(1, max / Math.max(prepared.width, prepared.height));
          const box = { w: Math.max(40, Math.round(prepared.width * scale)), h: Math.max(30, Math.round(prepared.height * scale)) };
          const node = makeNode("image", { kind: "image", url: json.url, w: box.w, h: box.h }, point, box, "centre");
          addElements([node], linkFrom(from, node));
          showToast(null);
        } catch {
          if (!alive.current) return;
          showToast({
            text: `Couldn't add ${label}.`,
            tone: "error",
            actions: [{ label: "Retry", run: () => void addImages([file], point, from) }],
          });
          return;
        }
      }
    },
    [sizes.image, viewportCentre, makeNode, addElements, linkFrom, showToast],
  );

  // The item just placed is selected, so the rail shows Select — as if selected under the hand:
  // once the selection clears, the board is back on the hand. Select picked on purpose stays.
  const afterPlacing = useCallback(() => {
    if (!lock) {
      setMode((m) => (m.tool === "select" ? m : AUTO_SELECT));
      setPendingSticker(null);
    }
  }, [lock]);

  /**
   * Place what a tool makes at a point on the board — the armed sticker, or `picked`; the armed
   * shape, or `shape`; connected from `from` when it is made from "Create here".
   */
  const placeAt = useCallback(
    (t: PlannerTool, at: Pt, opts: { picked?: PickedSticker | null; shape?: ShapeType; from?: string | null } = {}) => {
      const picked = opts.picked === undefined ? pendingSticker : opts.picked;
      const kind = opts.shape ?? shape;
      const from = opts.from;
      if (t === "note") {
        placeNote(at, "", from);
      } else if (t === "sticky") {
        const w = sizes.sticky;
        const node = makeNode("sticky", { kind: "sticky", text: "", fill: "#fef08a", color: "#1f2937", w, h: w }, at, { w, h: w }, "centre");
        addElements([node], linkFrom(from, node));
        focusTextarea(node.id);
      } else if (t === "text") {
        const node = makeNode("text", { kind: "text", text: "", color: INK, fontSize: 22, w: 240 }, at, { w: 240, h: 40 }, "corner");
        addElements([node], linkFrom(from, node));
        focusTextarea(node.id);
      } else if (t === "shape") {
        const box = kind === "line" ? { w: 200, h: 24 } : kind === "arrow" ? { w: 180, h: 90 } : kind === "ellipse" ? { w: 180, h: 110 } : { w: 160, h: 120 };
        const node = makeNode("shape", { kind: "shape", shapeType: kind, fill: "transparent", stroke: "#ef4444", strokeWidth: 3, w: box.w, h: box.h }, at, box, "centre");
        addElements([node], linkFrom(from, node));
      } else if (t === "sticker" && picked) {
        const node = stickerNode(picked, at);
        addElements([node], linkFrom(from, node));
      } else if (t === "doc") {
        void createDoc(at, from);
      }
      afterPlacing();
    },
    [pendingSticker, placeNote, sizes.sticky, makeNode, addElements, linkFrom, shape, stickerNode, createDoc, afterPlacing],
  );

  // An item that disappears (undo, delete) cannot stay in edit mode.
  useEffect(() => {
    if (editingId && !nodes.some((n) => n.id === editingId)) setEditingId(null);
    if (docOpen && !nodes.some((n) => n.id === docOpen)) setDocOpen(null);
  }, [nodes, editingId, docOpen]);

  /* ---------------------------------------------------------------- moving to another day */

  /**
   * Send items to another page: one PUT there, which moves their rows (an upsert files a row under
   * the page it names). First the save in flight lands (with anything it folds in), so nothing
   * this page sent earlier can arrive after the move. Then, until the caller lets go, the items
   * are out of this page's saves — left out of its records (`leaving`) and forgotten by the saver
   * — because a save of this page landing after the move filed them back here, and once they had
   * left the board the save after that deleted them for good. `read` builds the records then, so
   * an edit made just before (ticking Done, then Move) goes with them, and an item deleted
   * meanwhile is left to the saver, which deletes it as usual.
   */
  const transfer = useCallback(
    async (target: PlannerPage, read: () => PlannerItemRecord[]) => {
      await saver.idle();
      const records = read();
      for (const r of records) {
        leaving.current.add(r.id);
        saver.forget(r.id);
      }
      const res = await sendSave({ page: target.id, upserts: records, deletes: [] }, { keepalive: false });
      return { res, records, ids: records.map((r) => r.id) };
    },
    [saver],
  );

  /**
   * Back into this page's saves, known to the saver as nothing: what is still on the board (a move
   * that failed) is filed here again, and what left is neither sent nor deleted.
   */
  const letGo = useCallback(
    (ids: Iterable<string>) => {
      for (const id of ids) {
        leaving.current.delete(id);
        saver.forget(id);
      }
      if (alive.current && loadedRef.current) void saver.save(readRecords);
    },
    [saver, readRecords],
  );

  const moveTo = useCallback(
    async (ids: string[], day: string) => {
      const date = parseDay(day);
      if (!date) return;
      const target = pageFor("day", date);
      if (target.id === page.id) {
        showToast({ text: "It's already on this day." });
        return;
      }
      const set = new Set(ids);
      // A note being written moves as written: leaving edit mode takes its last keystrokes.
      if (editingRef.current && set.has(editingRef.current)) setEditing(null);
      const pick = () => nodesRef.current.filter((n) => set.has(n.id) && n.id !== CALENDAR_ID);
      if (!pick().length) return;
      const targetLayout = templateFor(target);

      let existing: PlannerNode[] = [];
      if (page.view !== "day") {
        try {
          const res = await fetch(`/api/planner?page=${encodeURIComponent(target.id)}`, { cache: "no-store" });
          const json = (await res.json().catch(() => null)) as { items?: PlannerItemRecord[] } | null;
          if (res.ok && Array.isArray(json?.items)) existing = recordsToElements(json.items).nodes;
        } catch {
          /* place it at the top of the notes area; the PUT below says whether the move worked */
        }
        if (!alive.current) return;
      }

      // The items, and the connectors between them, which go with them.
      const nodeIds = new Set(pick().map((n) => n.id));
      if (!nodeIds.size) return;
      const edgeIds = new Set(edgesRef.current.filter((e) => nodeIds.has(e.source) && nodeIds.has(e.target)).map((e) => e.id));
      const label = nodeIds.size === 1 ? "it" : `${nodeIds.size} items`;

      const { res, records, ids: sentIds } = await transfer(target, () => {
        const moving = pick();
        const off = landingOffset(moving, existing, targetLayout, page.view === "day");
        const shifted = (n: PlannerNode) => plainNode({ ...n, position: { x: n.position.x + off.x, y: n.position.y + off.y } });
        const along = edgesRef.current.filter((e) => edgeIds.has(e.id) && nodeIds.has(e.source) && nodeIds.has(e.target));
        return [...moving.map((n) => nodeToRecord(shifted(n), target, targetLayout)), ...along.map((e) => edgeToRecord(e, target))];
      });
      if (!alive.current) return;
      const refused = new Set((res.rejected ?? []).map((r) => r.id));
      const moved = new Set(records.filter((r) => r.kind !== "edge" && !refused.has(r.id)).map((r) => r.id));
      if (!res.ok || !moved.size) {
        // Still here, and back in this page's saves: they are re-filed here, in case the PUT
        // landed after all.
        letGo(sentIds);
        showToast({
          text: `Couldn't move ${label} to ${shortDay(day)}. ${nodeIds.size === 1 ? "It's" : "They're"} still here.`,
          tone: "error",
          actions: [{ label: "Retry", run: () => void moveTo(ids, day) }],
        });
        return;
      }

      flushCommit();
      const before = snapshot();
      const gone = (e: PlannerEdge) => moved.has(e.source) || moved.has(e.target);
      const next: Snapshot = { nodes: before.nodes.filter((n) => !moved.has(n.id)), edges: before.edges.filter((e) => !gone(e)) };
      // Off the board (mirrored at once) before they rejoin this page's saves, so no save in
      // between can see them. Connectors to items that stayed are deleted here as usual.
      nodesRef.current = nodesRef.current.filter((n) => !moved.has(n.id));
      edgesRef.current = edgesRef.current.filter((e) => !gone(e));
      setNodes((prev) => prev.filter((n) => !moved.has(n.id)));
      setEdges((prev) => prev.filter((e) => !gone(e)));
      letGo(sentIds);

      // Undo puts them back here (they were forgotten, so the autosave files them on this page
      // again — connectors too); redo sends them over again, the same way.
      const sent = records.filter((r) => !refused.has(r.id));
      history.push(next, {
        redo: () => {
          void transfer(target, () => sent).then(({ res: again, ids: resent }) => {
            if (!alive.current) return;
            if (again.ok) {
              letGo(resent);
              void loadDays();
              return;
            }
            // The redo already took them off the board: put back what is missing, so they stay here.
            const have = new Set(nodesRef.current.map((n) => n.id));
            const back = before.nodes.filter((n) => moved.has(n.id) && !have.has(n.id)).map((n) => decorateNode({ ...n, selected: false }));
            back.forEach((n) => have.add(n.id));
            const haveEdges = new Set(edgesRef.current.map((e) => e.id));
            const backEdges = before.edges.filter((e) => gone(e) && !haveEdges.has(e.id) && have.has(e.source) && have.has(e.target));
            nodesRef.current = [...nodesRef.current, ...back];
            edgesRef.current = [...edgesRef.current, ...backEdges];
            setNodes((prev) => [...prev, ...back.filter((n) => !prev.some((p) => p.id === n.id))]);
            setEdges((prev) => [...prev, ...backEdges.filter((e) => !prev.some((p) => p.id === e.id))]);
            letGo(resent);
            showToast({ text: `Couldn't move ${label} to ${shortDay(day)} again. ${nodeIds.size === 1 ? "It's" : "They're"} still here.`, tone: "error" });
          });
        },
      });
      const step = history.depth();
      void loadDays();
      const count = moved.size;
      showToast({
        text: `Moved ${count === 1 ? "" : `${count} items `}to ${shortDay(day)}${refused.size ? `. ${refused.size} too large to move stayed here` : ""}`,
        actions: [
          {
            label: "Undo",
            run: () => {
              // Only the move: an edit still open or a change not yet committed is a later step,
              // so record those first — then the move is either still the latest step or not.
              endEdit();
              flushCommit();
              if (history.depth() === step) undo();
            },
          },
          { label: "Open", run: () => onGoRef.current("day", day, count === 1 ? [...moved][0] : undefined) },
        ],
      });
    },
    [page, setEditing, transfer, letGo, flushCommit, snapshot, setNodes, setEdges, history, loadDays, showToast, endEdit, undo],
  );

  /* ---------------------------------------------------------------- documents */

  const openDoc = useCallback((id: string) => {
    const n = nodesRef.current.find((x) => x.id === id);
    if (n?.type === "doc") setDocOpen(id);
  }, []);

  const deleteDocuments = useCallback(
    async (ids: string[]) => {
      const cards = nodesRef.current.filter((n) => ids.includes(n.id) && n.type === "doc");
      const flowIds = [...new Set(cards.map((n) => String(((n.data ?? {}) as Record<string, unknown>).flowId ?? "")).filter(Boolean))];
      showToast({ text: flowIds.length === 1 ? "Deleting the document…" : `Deleting ${flowIds.length} documents…`, busy: true });
      const failed: string[] = [];
      for (const flowId of flowIds) {
        const ok = await fetch(`/api/flow?id=${encodeURIComponent(flowId)}`, { method: "DELETE" })
          .then((r) => r.ok)
          .catch(() => false);
        if (!ok) failed.push(flowId);
      }
      if (!alive.current) return;
      const failedCards = new Set(cards.filter((n) => failed.includes(String(((n.data ?? {}) as Record<string, unknown>).flowId))).map((n) => n.id));
      removeNow(ids.filter((id) => !failedCards.has(id)));
      if (failed.length) {
        showToast({
          text: failed.length === 1 ? "Couldn't delete the document, so its card is still here." : `Couldn't delete ${failed.length} documents; their cards are still here.`,
          tone: "error",
        });
      } else {
        showToast({ text: flowIds.length === 1 ? "Document deleted from AI Flow." : `${flowIds.length} documents deleted from AI Flow.` });
      }
    },
    [removeNow, showToast],
  );

  /* ---------------------------------------------------------------- the actions nodes call */

  const actions = useRef({ updateData, resizeNode, removeNow, removeIds, openDoc, setEditing, layer });
  actions.current = { updateData, resizeNode, removeNow, removeIds, openDoc, setEditing, layer };

  const plannerCtx = useMemo<PlannerActions>(
    () => ({
      page,
      editingId,
      setEditing: (id) => actions.current.setEditing(id),
      updateData: (id, patch) => actions.current.updateData(id, patch),
      resize: (id, w, h) => actions.current.resizeNode(id, w, h),
      // A node removing itself (a card whose document is gone) — no question to ask.
      remove: (id) => actions.current.removeNow([id]),
      unlock: (id) => actions.current.updateData(id, { locked: undefined }),
      openDoc: (id) => actions.current.openDoc(id),
      go: (view, day, focusId) => onGoRef.current(view, day, focusId),
    }),
    [page, editingId],
  );

  const flowCtx = useMemo<FlowActions>(() => {
    const noop = () => {};
    return {
      property,
      editingId: null,
      updateNodeMarkdown: noop,
      updateNodeTitle: noop,
      regenerate: noop,
      score: noop,
      exportNode: noop,
      repurpose: noop,
      repurposeAll: noop,
      fanOut: noop,
      expand: noop,
      resize: (id, w, h) => actions.current.resizeNode(id, w, h),
      setNodeData: (id, data) => actions.current.updateData(id, data as Record<string, unknown>),
      bringToFront: (id) => actions.current.layer([id], "front"),
      sendToBack: (id) => actions.current.layer([id], "back"),
      remove: (id) => actions.current.removeIds([id]),
    };
  }, [property]);

  /* ---------------------------------------------------------------- selection */

  const selectedNodes = useMemo(() => nodes.filter((n) => n.selected && n.id !== CALENDAR_ID), [nodes]);
  const selectedEdges = useMemo(() => edges.filter((e) => e.selected), [edges]);
  const hasSelection = selectedNodes.length > 0 || selectedEdges.length > 0;

  // Selecting under the hand switches to Select, and an automatic Select goes back to the hand
  // once nothing is selected. Every way a selection changes passes through here — a click, a
  // drag, a marquee, the right-click menu, an item placed, ⌘A, undo, delete, a click on the
  // empty board — so this follows the selection rather than each of them.
  useEffect(() => {
    setMode((m) => selectionStep(m, hasSelection));
  }, [hasSelection, mode]);

  // Select picked on purpose outlives this board: the next page opens on it too.
  const keeps = keepsSelect(mode);
  const onKeepSelectRef = useRef(onKeepSelect);
  onKeepSelectRef.current = onKeepSelect;
  useEffect(() => {
    onKeepSelectRef.current?.(keeps);
  }, [keeps]);

  const dayOf = useCallback((n: PlannerNode) => nodeDay(n, page, layout) ?? (page.view === "month" ? dayKey(page.start) : page.key), [page, layout]);

  const selectAll = useCallback(() => {
    setNodes((prev) => prev.map((n) => (n.id === CALENDAR_ID || n.selected ? n : { ...n, selected: true })));
  }, [setNodes]);

  const barActions: BarActions = useMemo(
    () => ({
      data: updateData,
      layer,
      lock: lockIds,
      duplicate,
      remove: removeIds,
      align,
      moveTo: (ids, day) => void moveTo(ids, day),
      openDoc,
      edge: setEdgeData,
      removeEdges,
    }),
    [updateData, layer, lockIds, duplicate, removeIds, align, moveTo, openDoc, setEdgeData, removeEdges],
  );

  /* ---------------------------------------------------------------- clipboard */

  const pasteElements = useCallback(
    (parsed: { nodes: PlannerNode[]; edges: PlannerEdge[] }, at: Pt | null) => {
      const box = boundsOf(parsed.nodes);
      if (!box) return;
      const dx = at ? at.x - (box.x + box.w / 2) : 32;
      const dy = at ? at.y - (box.y + box.h / 2) : 32;
      const copy = cloneElements(parsed.nodes, parsed.edges, dx, dy);
      const z = frontZ(nodesRef.current);
      addElements(copy.nodes.map((n, i) => (isMarker(n) ? n : { ...n, zIndex: z + i })), copy.edges);
    },
    [addElements],
  );

  const pasteText = useCallback(
    (text: string, at: Pt | null) => {
      const parsed = fromClipboard(text);
      if (parsed) {
        pasteElements(parsed, at);
        return true;
      }
      const clean = text.replace(/\r\n?/g, "\n").trim();
      if (!clean) return false;
      // All of it, or none of it: a shortened note would look whole.
      if (fitsInNote(clean)) placeNote(at ?? viewportCentre(), clean);
      else showToast({ text: "That text is too long for one note, so nothing was pasted. Paste it in smaller parts.", tone: "error" });
      return true;
    },
    [pasteElements, placeNote, showToast, viewportCentre],
  );

  /** "Paste" from the menu: the system clipboard when the app may read it, else what ⌘C copied here. */
  const pasteFromMenu = useCallback(
    async (at: Pt) => {
      try {
        const items = await navigator.clipboard.read();
        const files: File[] = [];
        for (const item of items) {
          const type = item.types.find((t) => t.startsWith("image/"));
          if (type) files.push(new File([await item.getType(type)], `pasted.${type.split("/")[1] || "png"}`, { type }));
        }
        if (files.length) {
          void addImages(files, at);
          return;
        }
      } catch {
        /* reading images needs permission; text below is usually allowed */
      }
      try {
        const text = await navigator.clipboard.readText();
        if (text && pasteText(text, at)) return;
      } catch {
        /* fall back to what this board copied */
      }
      if (lastCopied.current && pasteText(lastCopied.current, at)) return;
      showToast({ text: `Nothing to paste here. Copy something, then press ${modKey()}V.` });
    },
    [addImages, pasteText, showToast],
  );

  const blocked = !!(docOpen || dialog || menu);
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;

  useEffect(() => {
    const at = () => (pointer.current.inside ? pointer.current.flow : null);
    const onCopy = (e: ClipboardEvent) => {
      if (blocked || isTyping(e.target) || load.state !== "ready" || !fromPlanner(e.target)) return;
      // Text selected on screen is what the user means to copy (the selected items stay put).
      const text = window.getSelection();
      if (text && !text.isCollapsed) return;
      const sel = nodesRef.current.filter((n) => n.selected && n.id !== CALENDAR_ID);
      if (!sel.length || !e.clipboardData) return;
      const copied = toClipboard(sel, edgesRef.current);
      e.clipboardData.setData("text/plain", copied);
      lastCopied.current = copied;
      e.preventDefault();
      if (e.type === "cut") removeIds(sel.map((n) => n.id));
    };
    const onPaste = (e: ClipboardEvent) => {
      if (blocked || isTyping(e.target) || load.state !== "ready" || !e.clipboardData || !fromPlanner(e.target)) return;
      const files = Array.from(e.clipboardData.files ?? []).filter((f) => f.type.startsWith("image/"));
      if (files.length) {
        e.preventDefault();
        void addImages(files, at());
        return;
      }
      const text = e.clipboardData.getData("text/plain");
      if (text && pasteText(text, at())) e.preventDefault();
    };
    window.addEventListener("copy", onCopy);
    window.addEventListener("cut", onCopy);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("copy", onCopy);
      window.removeEventListener("cut", onCopy);
      window.removeEventListener("paste", onPaste);
    };
  }, [blocked, load.state, removeIds, addImages, pasteText]);

  /* ---------------------------------------------------------------- tools */

  /** Forget where a menu asked for a sticker or picture to go (and what it was to connect from). */
  const forgetPlace = useCallback(() => {
    placeAtRef.current = null;
    connectFromRef.current = null;
  }, []);

  /** Close the stickers/shapes flyout — and forget where a menu asked for the sticker to go. */
  const closeFlyout = useCallback(() => {
    forgetPlace();
    setFlyout(null);
  }, [forgetPlace]);

  const chooseTool = useCallback(
    (next: PlannerTool, nextShape?: ShapeType, opts?: { hint?: boolean }) => {
      if (next !== "sticker") setPendingSticker(null);
      if (next !== "connector") setPendingSource(null);
      if (nextShape) setShape(nextShape);
      closeFlyout();
      if (next === "image") {
        forgetPlace();
        fileRef.current?.click();
        return;
      }
      // Every tool but Select starts with nothing selected — the hand too: a selection under the
      // hand would switch straight back to Select.
      if (next !== "select") deselectAll();
      setMode(pickTool(next));
      setHandHint(next === "hand" && !!opts?.hint);
    },
    [deselectAll, closeFlyout, forgetPlace],
  );

  const onPickSticker = useCallback(
    (picked: PickedSticker) => {
      setFlyout(null);
      // Picked from a menu's "Sticker or logo…": it goes where the menu was (connected from the
      // item a "Create here" menu came from).
      if (placeAtRef.current) {
        const at = placeAtRef.current;
        const from = connectFromRef.current;
        forgetPlace();
        const node = stickerNode(picked, at);
        addElements([node], linkFrom(from, node));
        return;
      }
      deselectAll();
      setPendingSticker(picked);
      setMode(pickTool("sticker"));
    },
    [addElements, linkFrom, stickerNode, deselectAll, forgetPlace],
  );

  // Closing the file dialog without a picture places nothing, and forgets where a menu asked for
  // it (React has no prop for the file input's cancel event).
  useEffect(() => {
    const input = fileRef.current;
    if (!input) return;
    input.addEventListener("cancel", forgetPlace);
    return () => input.removeEventListener("cancel", forgetPlace);
  }, [forgetPlace]);

  // The hand's hint goes after a few seconds, and as soon as the board leaves the hand.
  useEffect(() => {
    if (!handHint) return;
    if (tool !== "hand") {
      setHandHint(false);
      return;
    }
    const t = setTimeout(() => setHandHint(false), 4000);
    return () => clearTimeout(t);
  }, [handHint, tool]);

  // Escape leaves any tool; everything else on the keyboard.
  const keyHandler = useRef<(e: KeyboardEvent) => void>(() => {});
  keyHandler.current = (e: KeyboardEvent) => {
    if (e.defaultPrevented || blocked || isTyping(e.target) || !fromPlanner(e.target)) return;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    if (mod && !e.altKey) {
      if (key === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (key === "y") {
        e.preventDefault();
        redo();
      } else if (key === "d" && load.state === "ready") {
        e.preventDefault();
        duplicate(selectedNodes.map((n) => n.id));
      } else if (key === "a" && load.state === "ready") {
        e.preventDefault();
        selectAll();
      }
      return;
    }
    // ⌥ combinations and digits belong to the page navigation (PlannerApp).
    if (e.altKey || mod) return;
    if (key === "escape") {
      const step = escapeStep({ flyout: !!flyout, pendingSource: !!pendingSource, tool, hasSelection });
      if (step === "flyout") closeFlyout();
      else if (step === "pending") setPendingSource(null);
      else if (step === "tool") chooseTool(DEFAULT_TOOL);
      else if (step === "deselect") deselectAll();
      else if (handHint) setHandHint(false);
      return;
    }
    if (key === "v") return chooseTool("select");
    if (key === "h") return chooseTool("hand", undefined, { hint: true });
    if (load.state !== "ready") return;
    if (key === "backspace" || key === "delete") {
      // xyflow's delete key, answered here instead (deleteKeyCode is off) so that only the
      // planner's own keys count. Its rules otherwise: once per press, never from a .nokey
      // surface (menus, the style bar, the header), never while a note is being written.
      const target = e.target as Element | null;
      if (e.shiftKey || e.repeat || editingRef.current || target?.closest?.(".nokey")) return;
      const state = store.getState();
      const nodesSel = state.nodes.filter((n) => n.selected);
      const edgesSel = state.edges.filter((x) => x.selected);
      if (!nodesSel.length && !edgesSel.length) return;
      e.preventDefault();
      // Locked items are not deletable, and a document card asks first (onBeforeDelete).
      void rf.deleteElements({ nodes: nodesSel, edges: edgesSel });
      store.setState({ nodesSelectionActive: false });
      return;
    }
    const selectedIds = selectedNodes.map((n) => n.id);
    const byKey: Record<string, () => void> = {
      n: () => chooseTool("note"),
      s: () => chooseTool("sticky"),
      t: () => chooseTool("text"),
      r: () => chooseTool("shape", "rect"),
      o: () => chooseTool("shape", "ellipse"),
      l: () => {
        forgetPlace();
        setFlyout((f) => (f === "stickers" ? null : "stickers"));
      },
      i: () => chooseTool("image"),
      d: () => chooseTool("doc"),
      p: () => chooseTool(toggleTool(tool, "pen")),
      m: () => chooseTool(toggleTool(tool, "highlighter")),
      e: () => chooseTool(toggleTool(tool, "eraser")),
      a: () => chooseTool(toggleTool(tool, "connector")),
      q: () => setLock((l) => !l),
      "]": () => selectedIds.length && layer(selectedIds, "front"),
      "[": () => selectedIds.length && layer(selectedIds, "back"),
    };
    if (byKey[key] && !e.repeat) {
      e.preventDefault();
      byKey[key]();
      return;
    }
    if (key.startsWith("arrow") && tool === "select" && selectedNodes.length) {
      // xyflow moves a keyboard-focused node itself; this nudges a clicked selection.
      if ((document.activeElement as HTMLElement | null)?.closest?.(".react-flow__node")) return;
      const movable = new Set(selectedNodes.filter((n) => ((n.data ?? {}) as Record<string, unknown>).locked !== true).map((n) => n.id));
      if (!movable.size) return;
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      const dx = key === "arrowleft" ? -step : key === "arrowright" ? step : 0;
      const dy = key === "arrowup" ? -step : key === "arrowdown" ? step : 0;
      setNodes((prev) => prev.map((n) => (movable.has(n.id) ? { ...n, position: { x: n.position.x + dx, y: n.position.y + dy } } : n)));
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === "Space" && !e.repeat && !isTyping(e.target) && !blockedRef.current && fromPlanner(e.target)) setSpacePan(true);
      keyHandler.current(e);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") setSpacePan(false);
    };
    const onBlur = () => setSpacePan(false);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  /* ---------------------------------------------------------------- the pointer overlay */

  const overlayOn = load.state === "ready" && !isPointerTool(tool) && !spacePan && !blocked;

  const flowAt = useCallback((clientX: number, clientY: number) => rf.screenToFlowPosition({ x: clientX, y: clientY }), [rf]);

  /** The item under a screen point (the calendar and the overlay itself are see-through). */
  const nodeAt = useCallback((clientX: number, clientY: number): string | null => {
    for (const el of document.elementsFromPoint(clientX, clientY)) {
      const nodeEl = (el as HTMLElement).closest?.(".react-flow__node") as HTMLElement | null;
      if (nodeEl && wrapRef.current?.contains(nodeEl)) {
        const id = nodeEl.getAttribute("data-id");
        if (id && id !== CALENDAR_ID) return id;
      }
    }
    return null;
  }, []);

  /**
   * The connector under a side strip at a click, a double-click or a right-click (stripsOverEdge):
   * on a month or week page the strips of two neighbouring items cover the whole of the short
   * connector between them, which could then not be selected, restyled or deleted. Those three go
   * to the connector; a drag from the strip still starts a connection there, so several connectors
   * can still fan out from the middle of one side. Touch taps arrive as clicks too.
   */
  const edgeUnderStrip = useCallback((e: ReactMouseEvent): PlannerEdge | null => {
    if (!(e.target as Element).closest?.(".planner-side")) return null;
    const hit = stripsOverEdge(document.elementsFromPoint(e.clientX, e.clientY), hitLayer);
    const id = hit?.edge.closest(".react-flow__edge")?.getAttribute("data-id");
    return (id && edgesRef.current.find((x) => x.id === id)) || null;
  }, []);

  /**
   * Where a line from an item towards a screen point leaves the item's border, on screen and
   * relative to the board — where the dashed connection preview starts, as the connector will.
   */
  const nodeAnchor = useCallback(
    (id: string, clientX: number, clientY: number): Pt | null => {
      const internal = rf.getInternalNode(id);
      const rect = wrapRef.current?.getBoundingClientRect();
      if (!internal || !rect) return null;
      const { x, y } = internal.internals.positionAbsolute;
      const box = { x, y, w: internal.measured?.width ?? 0, h: internal.measured?.height ?? 0 };
      const towards = rf.screenToFlowPosition({ x: clientX, y: clientY });
      const edge = borderPoint(box, towards.x, towards.y);
      const p = rf.flowToScreenPosition({ x: edge.x, y: edge.y });
      return { x: p.x - rect.left, y: p.y - rect.top };
    },
    [rf],
  );

  /** Whether a screen point is over the board itself — not the tool rail, the zoom buttons or past the window. */
  const onBoardAt = useCallback((clientX: number, clientY: number): boolean => {
    const el = document.elementFromPoint(clientX, clientY);
    const flowEl = wrapRef.current?.querySelector(".react-flow");
    return !!el && !!flowEl?.contains(el) && !el.closest(".react-flow__panel");
  }, []);

  /**
   * "Create here": a connection let go of on the empty board asks what to make at that spot. The
   * dashed line stays from the item to the spot while the menu is open; Escape or a click
   * elsewhere closes it with nothing made.
   */
  const openCreateMenu = useCallback(
    (source: string, client: Pt) => {
      if (load.state !== "ready" || !nodesRef.current.some((n) => n.id === source)) return;
      closeFlyout();
      const from = nodeAnchor(source, client.x, client.y);
      const rect = wrapRef.current?.getBoundingClientRect();
      if (from && rect) setPreview({ kind: "connect", from, to: { x: client.x - rect.left, y: client.y - rect.top }, ring: true });
      setMenu({ x: client.x, y: client.y, flow: flowAt(client.x, client.y), target: { kind: "connect", source } });
    },
    [load.state, closeFlyout, nodeAnchor, flowAt],
  );

  /** A new item from "Create here" leaves the connector tool, unless Keep tool is on. */
  const leaveConnector = useCallback(() => {
    if (!lock) setMode((m) => (m.tool === "connector" ? INITIAL_MODE : m));
  }, [lock]);

  const schedulePreview = (next: () => Preview) => {
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      setPreview(next());
    });
  };

  const strokeSettings = tool === "highlighter" ? highlighter : pen;

  const onOverlayDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    e.currentTarget.setPointerCapture(e.pointerId);
    const client = { x: e.clientX, y: e.clientY };
    if (tool === "pen" || tool === "highlighter") {
      gesture.current = { kind: "stroke", pointerId: e.pointerId, points: [{ x: client.x - rect.left, y: client.y - rect.top }], rect };
      const s = strokeSettings;
      setPreview({ kind: "stroke", d: smoothPath(gesture.current.points), color: s.color, width: s.width, marker: tool === "highlighter" });
    } else if (tool === "eraser") {
      const at = flowAt(client.x, client.y);
      const hits = new Set(eraserHits(nodesRef.current, at, at, 10 / (rf.getZoom() || 1)));
      gesture.current = { kind: "erase", pointerId: e.pointerId, last: at, hits, trail: [{ x: client.x - rect.left, y: client.y - rect.top }], rect };
      setFading([...hits]);
    } else if (tool === "connector") {
      const hit = nodeAt(client.x, client.y);
      if (pendingSource) {
        if (hit && hit !== pendingSource) {
          connect(pendingSource, hit);
          setPendingSource(null);
          setPreview(null);
          setHoverTarget(null);
          if (!lock) setMode(AUTO_SELECT);
        } else if (!hit) {
          // A click on the empty board asks what to create there (see finishGesture); a drag
          // pans, and the item stays picked.
          gesture.current = { kind: "place", pointerId: e.pointerId, start: client, last: client, panned: false };
        }
        return;
      }
      if (!hit) {
        gesture.current = { kind: "place", pointerId: e.pointerId, start: client, last: client, panned: true };
        return;
      }
      gesture.current = { kind: "connect", pointerId: e.pointerId, source: hit, start: client, moved: false };
    } else {
      gesture.current = { kind: "place", pointerId: e.pointerId, start: client, last: client, panned: false };
    }
  };

  const onOverlayMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    const rect = e.currentTarget.getBoundingClientRect();
    const local = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    pointer.current = { flow: flowAt(e.clientX, e.clientY), inside: true };
    if (!g) {
      if (tool === "eraser") schedulePreview(() => ({ kind: "erase", trail: "", at: local }));
      if (tool === "connector" && pendingSource) {
        const from = nodeAnchor(pendingSource, e.clientX, e.clientY);
        const target = nodeAt(e.clientX, e.clientY);
        setHoverTarget(target && target !== pendingSource ? target : null);
        if (from) schedulePreview(() => ({ kind: "connect", from, to: local }));
      }
      return;
    }
    if (g.pointerId !== e.pointerId) return;
    if (g.kind === "stroke") {
      const events = (e.nativeEvent.getCoalescedEvents?.() ?? []) as PointerEvent[];
      const list = events.length ? events : [e.nativeEvent];
      for (const ev of list) g.points.push({ x: ev.clientX - g.rect.left, y: ev.clientY - g.rect.top });
      const s = strokeSettings;
      schedulePreview(() => ({ kind: "stroke", d: smoothPath(g.points), color: s.color, width: s.width, marker: tool === "highlighter" }));
    } else if (g.kind === "erase") {
      const at = flowAt(e.clientX, e.clientY);
      const found = eraserHits(nodesRef.current, g.last, at, 10 / (rf.getZoom() || 1));
      g.last = at;
      let grew = false;
      for (const id of found) {
        if (!g.hits.has(id)) {
          g.hits.add(id);
          grew = true;
        }
      }
      if (grew) setFading([...g.hits]);
      g.trail.push(local);
      if (g.trail.length > 14) g.trail.shift();
      schedulePreview(() => ({ kind: "erase", trail: smoothPath(g.trail), at: local }));
    } else if (g.kind === "place") {
      const dx = e.clientX - g.last.x;
      const dy = e.clientY - g.last.y;
      if (!g.panned && Math.hypot(e.clientX - g.start.x, e.clientY - g.start.y) > 4) g.panned = true;
      if (g.panned) {
        const vp = rf.getViewport();
        void rf.setViewport({ x: vp.x + dx, y: vp.y + dy, zoom: vp.zoom });
      }
      g.last = { x: e.clientX, y: e.clientY };
    } else if (g.kind === "connect") {
      if (!g.moved && Math.hypot(e.clientX - g.start.x, e.clientY - g.start.y) > 4) g.moved = true;
      const from = nodeAnchor(g.source, e.clientX, e.clientY);
      const target = nodeAt(e.clientX, e.clientY);
      setHoverTarget(target && target !== g.source ? target : null);
      if (from && g.moved) schedulePreview(() => ({ kind: "connect", from, to: local }));
    }
  };

  const finishGesture = (e: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const g = gesture.current;
    if (!g || g.pointerId !== e.pointerId) return;
    gesture.current = null;
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current);
      frame.current = null;
    }
    if (g.kind === "stroke") {
      setPreview(null);
      if (cancelled || !g.points.length) return;
      const zoom = rf.getZoom() || 1;
      const flowPts = g.points.map((p) => rf.screenToFlowPosition({ x: p.x + g.rect.left, y: p.y + g.rect.top }));
      const points = simplify(flowPts, 0.6 / zoom);
      const marker = tool === "highlighter";
      const s = marker ? highlighter : pen;
      const width = Math.round((s.width / zoom) * 10) / 10;
      const norm = normalizeStroke(points, width);
      const node = decorateNode({
        id: newId(),
        type: "draw",
        position: norm.position,
        zIndex: marker ? Z.marker : frontZ(nodesRef.current),
        data: { kind: "draw", points: norm.points, color: s.color, strokeWidth: width, ...(marker ? { fill: "marker" } : {}), w: norm.w, h: norm.h },
      });
      setNodes((prev) => [...prev, node]);
    } else if (g.kind === "erase") {
      setFading([]);
      setPreview(tool === "eraser" ? { kind: "erase", trail: "", at: null } : null);
      if (!cancelled && g.hits.size) removeNow([...g.hits]);
    } else if (g.kind === "place") {
      if (cancelled || g.panned) return;
      if (tool === "connector") {
        // The second click of click-then-click landed on the empty board.
        if (pendingSource) {
          const source = pendingSource;
          setPendingSource(null);
          setHoverTarget(null);
          openCreateMenu(source, { x: e.clientX, y: e.clientY });
        }
        return;
      }
      placeAt(tool, flowAt(e.clientX, e.clientY));
    } else if (g.kind === "connect") {
      setPreview(null);
      setHoverTarget(null);
      if (cancelled) return;
      const target = nodeAt(e.clientX, e.clientY);
      if (g.moved && target && target !== g.source) {
        connect(g.source, target);
        if (!lock) setMode(AUTO_SELECT);
      } else if (g.moved && !target) {
        // Dragged out onto the empty board: ask what to create there.
        if (onBoardAt(e.clientX, e.clientY)) openCreateMenu(g.source, { x: e.clientX, y: e.clientY });
      } else {
        // Click, then click the other item.
        setPendingSource(g.source);
      }
    }
  };

  // The overlay sits above the board, so it passes the wheel on: zoom around the pointer exactly
  // as xyflow does (d3-zoom's wheel delta), whatever tool is active.
  useEffect(() => {
    const el = overlayRef.current;
    if (!el || !overlayOn) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const vp = rf.getViewport();
      const delta = -e.deltaY * (e.deltaMode === 1 ? 0.05 : e.deltaMode ? 1 : 0.002) * (e.ctrlKey ? 10 : 1);
      const zoom = Math.min(3, Math.max(0.1, vp.zoom * 2 ** delta));
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const fx = (px - vp.x) / vp.zoom;
      const fy = (py - vp.y) / vp.zoom;
      void rf.setViewport({ x: px - fx * zoom, y: py - fy * zoom, zoom });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [overlayOn, rf]);

  // Leaving a tool clears what it was showing.
  useEffect(() => {
    setPreview(null);
    setFading([]);
    setHoverTarget(null);
    gesture.current = null;
    if (tool !== "connector") setPendingSource(null);
  }, [tool, spacePan]);

  /* ---------------------------------------------------------------- xyflow handlers */

  const onConnect = useCallback((c: Connection) => void connect(c.source, c.target), [connect]);

  /**
   * A connection dragged from a side strip, let go of. On a strip, xyflow has connected it already
   * (onConnect). Anywhere on another item's body connects to that item; on the empty board it
   * asks what to create there; back on its own item, or off the board, it is dropped.
   */
  const onConnectEnd: OnConnectEnd = useCallback(
    (event, state) => {
      setHoverTarget(null);
      const point = eventPoint(event);
      const source = state.fromNode?.id ?? null;
      const step = dropDecision({
        connected: state.isValid === true,
        source,
        hit: point ? nodeAt(point.x, point.y) : null,
        onBoard: !!point && onBoardAt(point.x, point.y),
      });
      if (step.kind === "connect" && source) connect(source, step.target);
      else if (step.kind === "menu" && source && point) openCreateMenu(source, point);
    },
    [nodeAt, onBoardAt, connect, openCreateMenu],
  );

  const onBeforeDelete: OnBeforeDelete<PlannerNode, PlannerEdge> = useCallback(
    async ({ nodes: going, edges: goingEdges }) => {
      const cards = going.filter((n) => n.type === "doc");
      if (cards.length) {
        // Keyboard delete on a document card asks the same question as the menu.
        setDialog({ ids: going.map((n) => n.id) });
        return false;
      }
      return { nodes: going.filter((n) => n.id !== CALENDAR_ID), edges: goingEdges };
    },
    [],
  );

  const onNodeDragStop = useCallback(
    (_e: MouseEvent | TouchEvent, _node: PlannerNode, dragged: PlannerNode[]) => {
      // On a day page, a note dropped on the schedule column takes that time.
      const s = layout.schedule;
      if (page.view !== "day" || !s) return;
      for (const n of dragged) {
        if (n.type !== "note") continue;
        const r = nodeRect(n);
        if (r.x + r.w / 2 >= s.x + s.w) continue;
        const time = timeAt(layout, r.y + 8);
        if (time && time !== ((n.data ?? {}) as Record<string, unknown>).time) updateData(n.id, { time });
      }
    },
    [layout, page.view, updateData],
  );

  const openMenu = useCallback(
    (e: { clientX: number; clientY: number; preventDefault: () => void }, target: MenuTarget) => {
      e.preventDefault();
      closeFlyout();
      setMenu({ x: e.clientX, y: e.clientY, flow: flowAt(e.clientX, e.clientY), target });
    },
    [flowAt, closeFlyout],
  );

  const onNodeContextMenu = useCallback(
    (e: ReactMouseEvent, node: PlannerNode) => {
      if (node.id === CALENDAR_ID) return;
      const selected = nodesRef.current.filter((n) => n.selected && n.id !== CALENDAR_ID);
      if (node.selected && selected.length > 1) {
        openMenu(e, { kind: "selection", ids: selected.map((n) => n.id) });
        return;
      }
      setNodes((prev) => prev.map((n) => (n.id === node.id ? { ...n, selected: true } : n.selected ? { ...n, selected: false } : n)));
      setEdges((prev) => prev.map((x) => (x.selected ? { ...x, selected: false } : x)));
      openMenu(e, { kind: "node", id: node.id });
    },
    [openMenu, setNodes, setEdges],
  );

  const onPaneContextMenu = useCallback(
    (e: ReactMouseEvent | MouseEvent) => {
      const at = flowAt(e.clientX, e.clientY);
      openMenu(e, { kind: "pane", day: page.view === "day" ? null : dayAt(page, layout, at.x, at.y) });
    },
    [flowAt, openMenu, page, layout],
  );

  /* ---------------------------------------------------------------- a click on a day */

  // The last primary press on the board: where it went down (a click that travelled is a pan),
  // and whether there was something to put away — read in the capture phase, before the press's
  // own handlers clear it (a note's blur, xyflow's deselect). And how many presses this board has
  // had: a double-click whose first press was on the page before is not this board's.
  const press = useRef<{ x: number; y: number; busy: boolean } | null>(null);
  const presses = useRef(0);
  const onPressCapture = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    presses.current += 1;
    const s = store.getState();
    const selected = s.nodes.some((n) => n.selected && n.id !== CALENDAR_ID) || s.edges.some((x) => x.selected);
    press.current = { x: e.clientX, y: e.clientY, busy: selected || !!editingRef.current || blocked || !!flyout };
  };

  // One page change per click: the second click of a double-click, and the double-click itself,
  // can still reach this board while it is on its way out.
  const openedAt = useRef(0);
  const openDay = useCallback((day: string) => {
    if (Date.now() - openedAt.current < 1000) return;
    openedAt.current = Date.now();
    onGoRef.current("day", day);
  }, []);

  const boardClickAt = useCallback(
    (e: ReactMouseEvent, double: boolean) => {
      const at = flowAt(e.clientX, e.clientY);
      const step = boardClick({
        view: page.view,
        tool,
        double,
        target: clickTarget(e.target as Element | null),
        day: dayAt(page, layout, at.x, at.y),
        moved: movedPast(press.current, { x: e.clientX, y: e.clientY }),
        count: e.detail,
        modifier: e.shiftKey || e.metaKey || e.ctrlKey || e.altKey,
        spacePan,
        busy: press.current?.busy ?? false,
        ownPresses: presses.current >= 2,
      });
      return { at, step };
    },
    [flowAt, page, layout, tool, spacePan],
  );

  // A click on the board (xyflow calls this only for the pane itself, never an item): on a month
  // or week page it opens the day under it. xyflow clears the selection after it, as before.
  const onPaneClick = useCallback(
    (e: ReactMouseEvent) => {
      const { step } = boardClickAt(e, false);
      if (step.kind === "open") openDay(step.day);
    },
    [boardClickAt, openDay],
  );

  const onSelectionContextMenu = useCallback(
    (e: ReactMouseEvent, sel: PlannerNode[]) => openMenu(e, { kind: "selection", ids: sel.map((n) => n.id) }),
    [openMenu],
  );

  const onEdgeContextMenu = useCallback(
    (e: ReactMouseEvent, edge: PlannerEdge) => {
      setEdges((prev) => prev.map((x) => (x.id === edge.id ? { ...x, selected: true } : x.selected ? { ...x, selected: false } : x)));
      openMenu(e, { kind: "edge", id: edge.id });
    },
    [openMenu, setEdges],
  );

  const onEdgeDoubleClick = useCallback(
    (_e: ReactMouseEvent, edge: PlannerEdge) => {
      setEdges((prev) => prev.map((x) => (x.id === edge.id ? { ...x, selected: true } : x.selected ? { ...x, selected: false } : x)));
      requestAnimationFrame(() => document.getElementById("planner-edge-label")?.focus());
    },
    [setEdges],
  );

  const onOverlayContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    gesture.current = null;
    setPreview(null);
    const id = nodeAt(e.clientX, e.clientY);
    const node = id ? nodesRef.current.find((n) => n.id === id) : null;
    if (node) onNodeContextMenu(e, node);
    else onPaneContextMenu(e);
  };

  /* ---------------------------------------------------------------- menus */

  const menuEntries = (m: MenuState): { label: string; entries: MenuEntry[] } => {
    const t = m.target;
    const icon = (C: typeof Pencil) => <C className="h-4 w-4" />;
    const mod = modKey();
    if (t.kind === "connect") {
      const from = t.source;
      // Made where the connection was let go of, connected from the item it came from, in one step.
      const create = (fn: () => void) => () => {
        leaveConnector();
        fn();
      };
      const entries: MenuEntry[] = [
        { kind: "heading", label: "Create here" },
        { kind: "item", label: "Note", icon: icon(NotebookPen), shortcut: "N", onSelect: create(() => placeAt("note", m.flow, { from })) },
        { kind: "item", label: "Sticky note", icon: icon(StickyNote), shortcut: "S", onSelect: create(() => placeAt("sticky", m.flow, { from })) },
        { kind: "item", label: "Text", icon: icon(Type), shortcut: "T", onSelect: create(() => placeAt("text", m.flow, { from })) },
        { kind: "item", label: "Rectangle", icon: icon(Square), shortcut: "R", onSelect: create(() => placeAt("shape", m.flow, { from, shape: "rect" })) },
        { kind: "item", label: "Ellipse", icon: icon(Circle), shortcut: "O", onSelect: create(() => placeAt("shape", m.flow, { from, shape: "ellipse" })) },
        { kind: "item", label: "Document", icon: icon(FileText), shortcut: "D", onSelect: create(() => placeAt("doc", m.flow, { from })) },
        {
          kind: "item",
          label: "Sticker or logo…",
          icon: icon(Sticker),
          shortcut: "L",
          onSelect: create(() => {
            placeAtRef.current = m.flow;
            connectFromRef.current = from;
            setFlyout("stickers");
          }),
        },
        {
          kind: "item",
          label: "Picture…",
          icon: icon(ImageIcon),
          shortcut: "I",
          onSelect: create(() => {
            placeAtRef.current = m.flow;
            connectFromRef.current = from;
            fileRef.current?.click();
          }),
        },
      ];
      if (load.state !== "ready") {
        for (const en of entries) if (en.kind === "item") en.disabled = true;
      }
      return { label: "Create here", entries };
    }
    if (t.kind === "pane") {
      const entries: MenuEntry[] = [
        { kind: "heading", label: "Add here" },
        { kind: "item", label: "Note", icon: icon(NotebookPen), shortcut: "N", onSelect: () => placeNote(m.flow) },
        { kind: "item", label: "Sticky note", icon: icon(StickyNote), shortcut: "S", onSelect: () => placeAt("sticky", m.flow) },
        { kind: "item", label: "Text", icon: icon(Type), shortcut: "T", onSelect: () => placeAt("text", m.flow) },
        { kind: "item", label: "Document", icon: icon(FileText), shortcut: "D", onSelect: () => void createDoc(m.flow) },
        {
          kind: "item",
          label: "Sticker or logo…",
          icon: icon(Sticker),
          shortcut: "L",
          onSelect: () => {
            placeAtRef.current = m.flow;
            setFlyout("stickers");
          },
        },
        {
          kind: "item",
          label: "Picture…",
          icon: icon(ImageIcon),
          shortcut: "I",
          onSelect: () => {
            placeAtRef.current = m.flow;
            fileRef.current?.click();
          },
        },
      ];
      if (load.state !== "ready") {
        for (const en of entries) if (en.kind === "item") en.disabled = true;
      }
      if (t.day) {
        entries.push({ kind: "divider" }, {
          kind: "item",
          label: `Open ${longDay(t.day)}`,
          icon: icon(CalendarDays),
          onSelect: () => onGoRef.current("day", t.day!),
        });
      }
      entries.push(
        { kind: "divider" },
        { kind: "item", label: "Paste", icon: icon(ClipboardPaste), shortcut: `${mod}V`, disabled: load.state !== "ready", onSelect: () => void pasteFromMenu(m.flow) },
      );
      return { label: "Board", entries };
    }

    if (t.kind === "edge") {
      const edge = edgesRef.current.find((e) => e.id === t.id);
      const data = (edge?.data ?? {}) as PlannerEdgeData;
      return {
        label: "Connector",
        entries: [
          {
            kind: "item",
            label: data.label ? "Edit label" : "Add a label",
            icon: icon(Pencil),
            onSelect: () => requestAnimationFrame(() => document.getElementById("planner-edge-label")?.focus()),
          },
          {
            kind: "row",
            label: "Arrowheads",
            items: [
              { label: "No arrowheads", icon: icon(Minus), onSelect: () => setEdgeData(t.id, { arrow: "none" }) },
              { label: "Arrow at the end", icon: icon(MoveRight), onSelect: () => setEdgeData(t.id, { arrow: "end" }) },
              { label: "Arrows at both ends", icon: icon(ArrowLeftRight), onSelect: () => setEdgeData(t.id, { arrow: "both" }) },
            ],
          },
          { kind: "item", label: data.dashed ? "Solid line" : "Dashed line", icon: <DashedLine />, onSelect: () => setEdgeData(t.id, { dashed: !data.dashed }) },
          { kind: "divider" },
          { kind: "item", label: "Delete", icon: icon(Trash2), shortcut: "⌫", danger: true, onSelect: () => removeEdges([t.id]) },
        ],
      };
    }

    const ids = t.kind === "node" ? [t.id] : t.ids;
    const picked = nodesRef.current.filter((n) => ids.includes(n.id));
    if (!picked.length) return { label: "Item", entries: [] };
    const allLocked = picked.every((n) => ((n.data ?? {}) as Record<string, unknown>).locked === true);
    const anyLocked = picked.some((n) => ((n.data ?? {}) as Record<string, unknown>).locked === true);
    const first = picked[0];
    const from = dayOf(first);
    const entries: MenuEntry[] = [];

    if (t.kind === "node") {
      const data = (first.data ?? {}) as Record<string, unknown>;
      if (first.type === "note") {
        entries.push({
          kind: "item",
          label: data.locked === true ? "Edit note (unlock first)" : "Edit note",
          icon: icon(Pencil),
          shortcut: "↵",
          disabled: data.locked === true,
          onSelect: () => setEditing(first.id),
        });
      } else if (first.type === "doc") {
        entries.push(
          { kind: "item", label: "Open document", icon: icon(FileText), shortcut: "↵", onSelect: () => openDoc(first.id) },
          { kind: "item", label: "Document settings…", icon: icon(Pencil), onSelect: () => openDoc(first.id) },
        );
        if (typeof data.seq === "number") {
          entries.push({ kind: "item", label: "Open in AI Flow", icon: icon(ExternalLink), onSelect: () => router.push(`/flow/${data.seq}`) });
        }
      } else if (first.type === "text" || first.type === "sticky") {
        entries.push({ kind: "item", label: "Edit text", icon: icon(Pencil), onSelect: () => focusTextarea(first.id) });
      }
      if (entries.length) entries.push({ kind: "divider" });
    } else {
      entries.push(
        { kind: "heading", label: `${picked.length} items` },
        {
          kind: "row",
          label: "Align",
          items: (
            [
              ["left", "Align left edges", AlignStartVertical],
              ["center", "Align centres", AlignCenterVertical],
              ["right", "Align right edges", AlignEndVertical],
              ["top", "Align top edges", AlignStartHorizontal],
              ["middle", "Align middles", AlignCenterHorizontal],
              ["bottom", "Align bottom edges", AlignEndHorizontal],
            ] as [AlignHow, string, typeof Pencil][]
          ).map(([how, label, C]) => ({ label, icon: icon(C), disabled: anyLocked, onSelect: () => align(ids, how) })),
        },
        { kind: "divider" },
      );
    }

    entries.push(
      { kind: "item", label: "Duplicate", icon: icon(Copy), shortcut: `${mod}D`, onSelect: () => duplicate(ids) },
      {
        kind: "item",
        label: "Copy",
        icon: icon(ClipboardIcon),
        shortcut: `${mod}C`,
        onSelect: () => {
          const text = toClipboard(picked, edgesRef.current);
          lastCopied.current = text;
          void navigator.clipboard?.writeText(text).catch(() => undefined);
        },
      },
      {
        kind: "date",
        label: "Move to date…",
        icon: icon(CalendarArrowUp),
        initial: from,
        submitLabel: (d) => `Move to ${shortDay(d)}`,
        onSubmit: (d) => void moveTo(ids, d),
      },
      { kind: "divider" },
      { kind: "item", label: "Bring to front", icon: icon(BringToFront), shortcut: "]", onSelect: () => layer(ids, "front") },
      { kind: "item", label: "Send to back", icon: icon(SendToBack), shortcut: "[", onSelect: () => layer(ids, "back") },
      {
        kind: "item",
        label: allLocked ? "Unlock" : "Lock in place",
        icon: allLocked ? icon(LockOpen) : icon(Lock),
        onSelect: () => lockIds(ids, !allLocked),
      },
      { kind: "divider" },
      {
        kind: "item",
        label: allLocked ? "Delete (unlock first)" : "Delete",
        icon: icon(Trash2),
        shortcut: "⌫",
        danger: true,
        disabled: allLocked,
        onSelect: () => removeIds(ids),
      },
    );
    const kindLabel = t.kind === "selection" ? "Selection" : first.type === "doc" ? "Document" : first.type === "note" ? "Note" : "Item";
    return { label: kindLabel, entries };
  };

  /* ---------------------------------------------------------------- drop */

  const onDragOver = (e: ReactDragEvent<HTMLDivElement>) => {
    if (!Array.from(e.dataTransfer.types).includes("Files") || load.state !== "ready") return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    if (!dropping) setDropping(true);
  };

  const onDrop = (e: ReactDragEvent<HTMLDivElement>) => {
    setDropping(false);
    if (!e.dataTransfer.files?.length || load.state !== "ready") return;
    e.preventDefault();
    void addImages(Array.from(e.dataTransfer.files), flowAt(e.clientX, e.clientY));
  };

  /* ---------------------------------------------------------------- reading the page again */

  /**
   * Take in what AI chat changed on this page. The board's own edits are saved first — a merge
   * is only ever made over a board with nothing unsaved (mergeReloaded) — and an edit made while
   * the page is being read sends it round again. Until it has merged, a later save (or a failed
   * one that is retried) brings it back here: a board that kept its stale copy would file a note
   * chat moved on its old day again, or insert one chat deleted, on its next autosave.
   */
  const applyReload = useCallback(
    (records: PlannerItemRecord[]) => {
      const localNow = () => ({ nodes: nodesRef.current.filter((n) => n.id !== CALENDAR_ID), edges: edgesRef.current });
      let merge = mergeReloaded(localNow(), records, saver.saved, page, layout);
      if (!merge.updated.length && !merge.removed.length && !merge.arrived.length) return;
      const editing = editingRef.current;
      if (editing && (merge.updated.includes(editing) || merge.removed.includes(editing))) {
        // Its editor closes first: left open, it would hand back the old text when it closes.
        setEditing(null);
        merge = mergeReloaded(localNow(), records, saver.saved, page, layout);
      }
      for (const id of merge.removed) saver.forget(id);
      const known = [...merge.fromServer.values()];
      saver.markSaved(
        toRecords(
          known.flatMap((k) => ("node" in k ? [k.node] : [])),
          known.flatMap((k) => ("edge" in k ? [k.edge] : [])),
          page,
          layout,
        ),
      );
      history.mapAll((snap) => mapSnapshot(snap, merge));
      nodesRef.current = [calendarRef.current, ...merge.nodes];
      edgesRef.current = merge.edges;
      setNodes((prev) => [prev.find((n) => n.id === CALENDAR_ID) ?? calendarRef.current, ...merge.nodes]);
      setEdges(merge.edges);
    },
    [saver, page, layout, history, setNodes, setEdges, setEditing],
  );

  const reloadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reloadPage = useCallback(async () => {
    if (!loadedRef.current || reloadBusy.current) {
      reloadWanted.current = true;
      return;
    }
    reloadBusy.current = true;
    if (reloadTimer.current) clearTimeout(reloadTimer.current);
    try {
      for (let round = 0; round < 4 && alive.current; round++) {
        reloadWanted.current = false;
        await saver.idle();
        if (saver.dirty(readRecords())) {
          await saver.save(readRecords);
          if (saver.status === "error" || saver.dirty(readRecords())) {
            // Not saved yet: the next save that goes through brings the reload back (setOnStatus).
            reloadWanted.current = true;
            return;
          }
        }
        let records: PlannerItemRecord[] | null = null;
        try {
          const res = await fetch(`/api/planner?page=${encodeURIComponent(page.id)}`, { cache: "no-store" });
          const json = (await res.json().catch(() => null)) as { items?: PlannerItemRecord[] } | null;
          records = res.ok && Array.isArray(json?.items) ? json.items : null;
        } catch {
          records = null;
        }
        if (!alive.current) return;
        if (!records) {
          reloadWanted.current = true;
          reloadTimer.current = setTimeout(() => void reloadRef.current(), 5000);
          return;
        }
        // Edited while the page was on its way: save that first, then read again.
        if (saver.dirty(readRecords())) {
          reloadWanted.current = true;
          continue;
        }
        applyReload(records);
        if (!reloadWanted.current) return;
      }
    } finally {
      reloadBusy.current = false;
    }
  }, [saver, readRecords, page.id, applyReload]);
  reloadRef.current = reloadPage;

  useEffect(
    () => () => {
      if (reloadTimer.current) clearTimeout(reloadTimer.current);
    },
    [],
  );

  /* ---------------------------------------------------------------- handle for PlannerApp */

  useImperativeHandle(
    ref,
    () => ({
      retrySave: () => {
        retries.current = 0;
        void saver.save(readRecords);
      },
      itemAdded: (record) => {
        if (record.page === page.id) {
          if (loadedRef.current) addExternal([record]);
          else queued.current.push(record);
        }
        if (inRange(record.day ?? (record.page.startsWith("day:") ? record.page.slice(4) : null))) void loadDays();
      },
      focusItem: (id) => {
        pendingFocus.current = id;
        if (loadedRef.current && focusNow(id)) pendingFocus.current = null;
      },
      reloadPage: (pages) => {
        const all = !pages?.length;
        if (all || pages.includes(page.id)) void reloadPage();
        // A month or week page lists the day pages' notes in its cells.
        if (all || pages.some((p) => p.startsWith("day:") && inRange(p.slice(4)))) void loadDays();
      },
    }),
    [saver, readRecords, page.id, addExternal, inRange, loadDays, focusNow, reloadPage],
  );

  /* ---------------------------------------------------------------- render */

  const docCard = docOpen ? nodes.find((n) => n.id === docOpen) : null;
  const docData = (docCard?.data ?? null) as { flowId?: string; seq?: number; nodeId?: string } | null;
  const placing = PLACING_TOOLS.has(tool);
  const pointerTool = isPointerTool(tool);
  const hint =
    tool === "pen" || tool === "highlighter" || (tool === "hand" && !handHint)
      ? null
      : toolHint(tool, tool === "shape" ? SHAPE_LABELS[shape] : tool === "sticker" && pendingSticker ? stickerName(pendingSticker) : null, lock);
  const connectHint =
    tool === "connector" && pendingSource ? "Now click the item to connect it to, or the empty board to create one. Esc cancels." : null;
  const cursor =
    tool === "eraser" ? "cursor-none" : placing || tool === "pen" || tool === "highlighter" || tool === "connector" ? "cursor-crosshair" : "";
  const dynamicCss = [
    fading.length
      ? `${fading.map((id) => `.planner-board .react-flow__node[data-id="${CSS.escape(id)}"]`).join(",")}{opacity:.22;transition:opacity .08s}`
      : "",
    hoverTarget || pendingSource
      ? `${[hoverTarget, pendingSource]
          .filter(Boolean)
          .map((id) => `.planner-board .react-flow__node[data-id="${CSS.escape(id!)}"]`)
          .join(",")}{outline:2px solid ${PRIMARY};outline-offset:6px;border-radius:10px}`
      : "",
  ].join("");
  const menuContent = menu ? menuEntries(menu) : null;
  const dialogCards = dialog ? nodes.filter((n) => dialog.ids.includes(n.id) && n.type === "doc") : [];
  const dialogTitle = (dialogCards[0]?.data as { title?: string } | undefined)?.title?.trim() || "Untitled document";

  return (
    <PlannerContext.Provider value={plannerCtx}>
      <FlowContext.Provider value={flowCtx}>
        <div
          ref={wrapRef}
          data-planner-modal={blocked ? "true" : undefined}
          className={`planner-board relative h-full w-full ${tool === "hand" ? "planner-hand" : ""} ${spacePan ? "planner-space" : ""} ${editingId ? "planner-writing" : ""}`}
          onPointerMove={(e) => {
            if ((e.target as HTMLElement).closest?.(".react-flow")) pointer.current = { flow: flowAt(e.clientX, e.clientY), inside: true };
            // Dragging a connection from a side strip: outline the item it would connect to, body
            // included (xyflow itself only lights the strip under the pointer).
            const linking = store.getState().connection;
            if (linking.inProgress) {
              const over = nodeAt(e.clientX, e.clientY);
              setHoverTarget(over && over !== linking.fromNode.id ? over : null);
            }
          }}
          onPointerLeave={() => {
            pointer.current = { ...pointer.current, inside: false };
            if (tool === "eraser" && !gesture.current) setPreview(null);
          }}
          // A connector under a side strip takes the click, double-click and right-click from the
          // item the strip belongs to (edgeUnderStrip); the capture phase gets there first.
          onClickCapture={(e) => {
            const edge = pointerTool ? edgeUnderStrip(e) : null;
            if (!edge) return;
            e.stopPropagation();
            store.getState().addSelectedEdges([edge.id]);
          }}
          onDoubleClickCapture={(e) => {
            const edge = pointerTool ? edgeUnderStrip(e) : null;
            if (!edge) return;
            e.stopPropagation();
            onEdgeDoubleClick(e, edge);
          }}
          onContextMenuCapture={(e) => {
            const edge = pointerTool ? edgeUnderStrip(e) : null;
            if (!edge) return;
            e.stopPropagation();
            onEdgeContextMenu(e, edge);
          }}
          onPointerDownCapture={onPressCapture}
          // A double-click on the board writes a note there on a day page; on a month or week page
          // it opens the day, as a click does (the overview is for getting to a day — adding to
          // one from there is the right-click menu or a placing tool).
          onDoubleClick={(e) => {
            const { at, step } = boardClickAt(e, true);
            if (step.kind === "open") openDay(step.day);
            else if (step.kind === "note" && load.state === "ready") placeNote(at);
          }}
          onDragOver={onDragOver}
          onDragLeave={(e) => {
            // relatedTarget is where the drag went: null (left the window) or outside the board.
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false);
          }}
          onDrop={onDrop}
        >
          <style>{BOARD_CSS}</style>
          {dynamicCss && <style>{dynamicCss}</style>}
          <DayHover
            wrapRef={wrapRef}
            page={page}
            layout={layout}
            on={opensDayOnClick({ view: page.view, tool, busy: hasSelection || !!editingId || blocked || !!flyout, spacePan })}
          />

          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = "";
              const at = placeAtRef.current;
              const from = at ? connectFromRef.current : null;
              forgetPlace();
              if (files.length) void addImages(files, at, from);
            }}
          />

          <ReactFlow<PlannerNode, PlannerEdge>
            nodes={nodes}
            edges={edges}
            nodeTypes={PLANNER_NODE_TYPES}
            edgeTypes={PLANNER_EDGE_TYPES}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onConnectEnd={onConnectEnd}
            connectionMode={ConnectionMode.Loose}
            // The whole side strip under the pointer is the target, and a body drop is resolved in
            // onConnectEnd — no snapping to the nearest strip's middle. A click on a strip selects
            // the item rather than arming a click-to-connect (the connector tool, A, does that).
            connectionRadius={0}
            connectOnClick={false}
            connectionLineComponent={PlannerConnectionLine}
            onBeforeDelete={onBeforeDelete}
            onNodeDragStop={onNodeDragStop}
            onNodeContextMenu={onNodeContextMenu}
            onPaneContextMenu={onPaneContextMenu}
            onPaneClick={onPaneClick}
            paneClickDistance={CLICK_SLOP_PX}
            onSelectionContextMenu={onSelectionContextMenu}
            onEdgeContextMenu={onEdgeContextMenu}
            onEdgeDoubleClick={onEdgeDoubleClick}
            fitView
            fitViewOptions={FIT_PAGE}
            minZoom={0.1}
            maxZoom={3}
            zoomOnDoubleClick={false}
            // The hand and Select take the same pointer: items stay usable under the hand, and
            // selecting one is what switches the rail to Select (see the selection effect).
            panOnDrag={pointerTool}
            nodesDraggable={pointerTool}
            nodesConnectable={pointerTool}
            elementsSelectable={pointerTool}
            selectionKeyCode={SELECT_KEYS}
            multiSelectionKeyCode={SELECT_KEYS}
            deleteKeyCode={null}
            onlyRenderVisibleElements
            proOptions={PRO_OPTIONS}
            colorMode={dark ? "dark" : "light"}
            ariaLabelConfig={ARIA}
          >
            <Background variant={BackgroundVariant.Dots} gap={24} size={2.4} color="var(--dots)" />
            {/* The tool overlay lives inside the flow at its panels' level (z 5) and before them,
                so it covers the board but not the zoom controls. */}
            {overlayOn && (
              <div
                ref={overlayRef}
                aria-hidden
                className={`absolute inset-0 z-[5] ${cursor}`}
                style={{ touchAction: "none" }}
                onPointerDown={onOverlayDown}
                onPointerMove={onOverlayMove}
                onPointerUp={(e) => finishGesture(e, false)}
                onPointerCancel={(e) => finishGesture(e, true)}
                onContextMenu={onOverlayContextMenu}
              />
            )}
            <Controls position="bottom-left" orientation="horizontal" showInteractive={false} fitViewOptions={FIT_PAGE} style={{ marginLeft: 74 }} />
          </ReactFlow>

          {preview && (
            <svg
              aria-hidden
              // The blend goes on the <svg>: it is the positioned box, so only it can mix with the board.
              className={`pointer-events-none absolute inset-0 z-[16] h-full w-full overflow-visible ${
                preview.kind === "stroke" && preview.marker ? "planner-marker-preview" : ""
              }`}
            >
              {preview.kind === "stroke" && (
                <path d={preview.d} fill="none" strokeWidth={preview.width} strokeLinecap="round" strokeLinejoin="round" style={{ stroke: preview.color }} />
              )}
              {preview.kind === "erase" && (
                <>
                  {preview.trail && (
                    <path d={preview.trail} fill="none" strokeWidth={10} strokeLinecap="round" strokeLinejoin="round" className="stroke-ink3 opacity-35" />
                  )}
                  {preview.at && (
                    <circle cx={preview.at.x} cy={preview.at.y} r={10} className="fill-panel stroke-ink2 [fill-opacity:0.6]" strokeWidth={1.5} />
                  )}
                </>
              )}
              {preview.kind === "connect" && (
                <>
                  <line
                    x1={preview.from.x}
                    y1={preview.from.y}
                    x2={preview.to.x}
                    y2={preview.to.y}
                    strokeWidth={2}
                    strokeDasharray="6 5"
                    strokeLinecap="round"
                    style={{ stroke: PRIMARY }}
                  />
                  {preview.ring && <circle cx={preview.to.x} cy={preview.to.y} r={5} strokeWidth={2} className="fill-panel" style={{ stroke: PRIMARY }} />}
                </>
              )}
            </svg>
          )}

          <PlannerToolbar
            tool={tool}
            shape={shape}
            onTool={chooseTool}
            lock={lock}
            onToggleLock={() => setLock((l) => !l)}
            flyout={flyout}
            setFlyout={(f) => {
              forgetPlace();
              setFlyout(f);
            }}
            onPickSticker={onPickSticker}
            onImage={() => chooseTool("image")}
            canUndo={history.canUndo}
            canRedo={history.canRedo}
            onUndo={undo}
            onRedo={redo}
            disabled={load.state !== "ready"}
          />

          {/* Top centre: the options for the drawing tool, the hint for the placing tool, or the
              selection's bar — one at a time. */}
          <div className="pointer-events-none absolute inset-x-0 top-3 z-30 flex justify-center px-16 sm:px-20">
            {flyout ? null : load.state === "ready" && (tool === "pen" || tool === "highlighter") ? (
              <div role="toolbar" aria-label={tool === "pen" ? "Pen options" : "Highlighter options"} className={`nokey pointer-events-auto rounded-[12px] px-3 py-1.5 ${FLOAT}`}>
                <StrokeOptions
                  tool={tool}
                  settings={strokeSettings}
                  onChange={(s) => {
                    if (tool === "pen") {
                      setPen(s);
                      writeStroke("seofy.planner.pen", s);
                    } else {
                      setHighlighter(s);
                      writeStroke("seofy.planner.highlighter", s);
                    }
                  }}
                />
              </div>
            ) : load.state === "ready" && (connectHint || hint) ? (
              <div
                role="status"
                className={`pointer-events-auto flex min-h-[38px] items-center gap-2 rounded-[19px] py-1 pl-3.5 pr-[5px] text-xs font-medium text-ink ${FLOAT}`}
              >
                <span>{connectHint ?? hint}</span>
                <button
                  type="button"
                  onClick={() => (tool === "hand" ? setHandHint(false) : chooseTool(DEFAULT_TOOL))}
                  aria-label={tool === "hand" ? "Dismiss" : "Back to the hand"}
                  title={tool === "hand" ? "Dismiss" : "Back to the hand (Esc)"}
                  className="rn-btn rn-btn-sm rn-btn-icon rn-btn-quiet rounded-full"
                >
                  <X aria-hidden />
                </button>
              </div>
            ) : pointerTool && load.state === "ready" ? (
              <div className="nokey pointer-events-auto max-w-full">
                <StyleBar nodes={selectedNodes} edges={selectedNodes.length ? [] : selectedEdges} dayOf={dayOf} actions={barActions} />
              </div>
            ) : null}
          </div>

          {/* Loading and failure. The calendar is already printed underneath, so loading is a pill. */}
          {load.state === "loading" && (
            <div role="status" className="pointer-events-none absolute inset-x-0 top-3 z-30 flex justify-center">
              <div className={`flex min-h-[38px] items-center gap-2 rounded-[19px] px-3.5 py-1 text-xs text-ink ${FLOAT}`}>
                <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin text-acc motion-reduce:animate-none" /> Loading {page.label}…
              </div>
            </div>
          )}
          {load.state === "error" && (
            <div className="absolute inset-0 z-30 flex items-center justify-center bg-bg/60 p-6">
              <div role="alert" className="rn-dialog nokey flex w-full max-w-[380px] flex-col items-center gap-2 p-[22px] text-center">
                <TriangleAlert aria-hidden className="h-6 w-6 text-bad" />
                <h2 className="text-[14px] font-semibold leading-5 text-ink">{`Couldn't open ${page.label}`}</h2>
                <p className="text-xs leading-[18px] text-ink2">{load.message} Your notes are safe. Nothing was changed.</p>
                <button type="button" onClick={() => void loadPage()} className="rn-btn rn-btn-pri mt-2">
                  <RotateCcw aria-hidden /> Try again
                </button>
              </div>
            </div>
          )}

          {/* Bottom centre (the corners belong to the zoom controls and the app's dock). */}
          <div className="pointer-events-none absolute inset-x-0 bottom-4 z-[29] flex flex-col items-center px-[min(212px,30%)]">
            {toast ? (
              <div
                key={toast.id}
                role={toast.tone === "error" ? "alert" : "status"}
                className="nokey rise pointer-events-auto flex min-h-10 max-w-[560px] items-center gap-2.5 rounded-[12px] border border-line2 bg-raise py-[5px] pl-3.5 pr-1.5 text-xs text-ink shadow-[var(--shadow)]"
              >
                {toast.busy && <Loader2 aria-hidden className="h-[15px] w-[15px] shrink-0 animate-spin text-acc motion-reduce:animate-none" />}
                {toast.tone === "error" ? (
                  <StatusMark tone="bad" wrap>
                    {toast.text}
                  </StatusMark>
                ) : (
                  <span className="min-w-0 [overflow-wrap:anywhere]">{toast.text}</span>
                )}
                {toast.actions?.map((a) => (
                  <button
                    key={a.label}
                    type="button"
                    onClick={() => {
                      showToast(null);
                      a.run();
                    }}
                    className="rn-btn rn-btn-sm rn-btn-quiet px-2 text-acc-ink hover:bg-line hover:text-acc-ink"
                  >
                    {a.label}
                  </button>
                ))}
                {!toast.busy && (
                  <button
                    type="button"
                    aria-label="Dismiss"
                    onClick={() => showToast(null)}
                    title="Dismiss"
                    className="rn-btn rn-btn-sm rn-btn-icon rn-btn-quiet hover:bg-line"
                  >
                    <X aria-hidden />
                  </button>
                )}
              </div>
            ) : load.state === "ready" ? (
              <div className="planner-hint rounded-[18px] border border-line bg-panel px-4 py-[7px] text-center text-xs text-ink2">
                {boardHint({
                  tool,
                  day: page.view === "day",
                  auto: mode.auto,
                  writing: !!editingId,
                  items: selectedNodes.length,
                  connectors: selectedEdges.length,
                })}
              </div>
            ) : null}
          </div>

          {dropping && (
            <div className="pointer-events-none absolute inset-3 z-40 flex items-center justify-center rounded-[20px] border-2 border-dashed border-acc">
              <span className="rounded-full bg-panel px-[18px] py-[9px] text-[14px] font-semibold text-acc-ink shadow-[var(--shadow)]">Drop pictures to add them here</span>
            </div>
          )}

          {menu && menuContent && menuContent.entries.length > 0 && (
            <div className="nokey">
              <PlannerMenu
                x={menu.x}
                y={menu.y}
                label={menuContent.label}
                entries={menuContent.entries}
                onClose={() => {
                  setMenu(null);
                  // "Create here" keeps its dashed line only while it is open.
                  if (menu.target.kind === "connect") setPreview(null);
                }}
              />
            </div>
          )}

          {dialog && (
            <div className="nokey">
              <ChoiceDialog
                title={dialogCards.length > 1 ? `Remove ${dialogCards.length} document cards?` : `Remove “${dialogTitle}” from the planner?`}
                detail={
                  dialogCards.length > 1
                    ? "Removing the cards keeps the documents in AI Flow. Deleting the documents too removes them from AI Flow and every planner page. That can't be undone."
                    : "Removing the card keeps the document in AI Flow. Deleting the document too removes it from AI Flow and every planner page. That can't be undone."
                }
                choices={[
                  {
                    label: dialogCards.length > 1 ? "Remove cards" : "Remove card",
                    onSelect: () => {
                      const ids = dialog.ids;
                      setDialog(null);
                      removeNow(ids);
                    },
                  },
                  {
                    label: dialogCards.length > 1 ? "Delete documents too" : "Delete document too",
                    tone: "danger",
                    onSelect: () => {
                      const ids = dialog.ids;
                      setDialog(null);
                      void deleteDocuments(ids);
                    },
                  },
                ]}
                onCancel={() => setDialog(null)}
              />
            </div>
          )}

          {docCard && docData?.flowId && docData.nodeId && (
            <div className="nokey">
              <DocOverlay
                flowId={docData.flowId}
                seq={Number(docData.seq) || 0}
                nodeId={docData.nodeId}
                onClose={(latest?: { title?: string; formatName?: string }) => {
                  const id = docCard.id;
                  setDocOpen(null);
                  const patch: Record<string, unknown> = {};
                  if (latest?.title && latest.title !== (docCard.data as { title?: string }).title) patch.title = latest.title;
                  if (Object.keys(patch).length) updateData(id, patch);
                }}
              />
            </div>
          )}
        </div>
      </FlowContext.Provider>
    </PlannerContext.Provider>
  );
}

/**
 * The line while a connection is dragged from a side strip: dashed, from where the item's border
 * faces the pointer to the pointer itself, like the connector tool's preview. xyflow's own line
 * starts at the middle of the strip's side and snaps to the middle of a strip it passes over.
 */
function PlannerConnectionLine({ fromNode, pointer }: ConnectionLineComponentProps<PlannerNode>) {
  const [tx, ty, zoom] = useStore((s) => s.transform);
  const to = { x: (pointer.x - tx) / zoom, y: (pointer.y - ty) / zoom };
  const { x, y } = fromNode.internals.positionAbsolute;
  const w = fromNode.measured?.width ?? 0;
  const h = fromNode.measured?.height ?? 0;
  const from = w && h ? borderPoint({ x, y, w, h }, to.x, to.y) : { x, y };
  return (
    <g>
      <path
        d={`M ${from.x} ${from.y} L ${to.x} ${to.y}`}
        fill="none"
        strokeWidth={2 / zoom}
        strokeDasharray={`${6 / zoom} ${5 / zoom}`}
        strokeLinecap="round"
        style={{ stroke: PRIMARY }}
      />
      <circle cx={to.x} cy={to.y} r={4 / zoom} style={{ fill: PRIMARY }} />
    </g>
  );
}

/**
 * The day under the pointer on a month or week page, lit up — its cell tinted, its number shown
 * hovered, a pointer and an "Open …" tooltip — so that a click there reads as what it does: open
 * that day. Only while a plain click would (opensDayOnClick), and only over the board itself:
 * over an item, a note line or a button the cue goes, and so it does while a button is held (a
 * pan keeps the grabbing hand). Its own component, so moving across the grid re-renders one
 * <style>, not the board. Nothing in it moves or fades.
 */
function DayHover({ wrapRef, page, layout, on }: { wrapRef: RefObject<HTMLDivElement | null>; page: PlannerPage; layout: TemplateLayout; on: boolean }) {
  const rf = useReactFlow<PlannerNode, PlannerEdge>();
  const [day, setDay] = useState<string | null>(null);
  const shown = on ? day : null;

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || !on) return;
    const onMove = (e: PointerEvent) => {
      if (e.buttons || clickTarget(e.target as Element | null) !== "board") {
        setDay(null);
        return;
      }
      const at = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
      setDay(dayAt(page, layout, at.x, at.y));
    };
    const onLeave = () => setDay(null);
    wrap.addEventListener("pointermove", onMove);
    wrap.addEventListener("pointerleave", onLeave);
    return () => {
      wrap.removeEventListener("pointermove", onMove);
      wrap.removeEventListener("pointerleave", onLeave);
      // Back on after a selection or a menu, the day lights up again where the pointer next moves.
      setDay(null);
    };
  }, [wrapRef, on, page, layout, rf]);

  // The tooltip goes on xyflow's pane: that is what is under the pointer, the printed cell lets
  // it through.
  useEffect(() => {
    const pane = wrapRef.current?.querySelector(".react-flow__pane");
    if (!pane || !shown) return;
    pane.setAttribute("title", `Open ${longDay(shown)}`);
    return () => pane.removeAttribute("title");
  }, [wrapRef, shown]);

  if (!shown) return null;
  const cell = `.planner-board [data-planner-day="${shown}"]`;
  return (
    <style>
      {`${cell}{box-shadow:inset 0 0 0 9999px var(--planner-day-hover)}` +
        `${cell} .planner-day-number{background-color:var(--planner-day-number-hover)}` +
        ".planner-board .react-flow__pane.draggable:not(.dragging){cursor:pointer}"}
    </style>
  );
}

function stickerName(p: PickedSticker): string {
  // Named: with every Lucide icon and 80-odd logos to pick from, the hint says which one is armed.
  if (p.kind === "logo") return BRAND_BY_KEY[p.brand] ? `the ${BRAND_BY_KEY[p.brand].name} logo` : "the logo";
  if (p.kind === "icon") return `the ${lucideLabel(p.icon)} icon`;
  if ("stamp" in p) return `the ${p.stamp.label} stamp`;
  return `${p.emoji}`;
}

/**
 * Board-wide styles that Tailwind classes cannot reach: xyflow's own elements, the theme ink
 * pen strokes and text default to, and the highlighter's blend. The blend sits on the node's
 * wrapper — its transform makes it the compositing group, so a blend inside it would only mix
 * with its own empty box — multiply on paper, screen on the dark board.
 */
const BOARD_CSS = `
.planner-board { --planner-ink: #1f2937; --planner-edge: var(--ref); }
.dark .planner-board { --planner-ink: #f1f5f9; }
.planner-board .react-flow {
  --xy-background-color: var(--bg);
  --xy-controls-button-background-color: transparent;
  --xy-controls-button-background-color-hover: var(--raise);
  --xy-controls-button-color: var(--ink2);
  --xy-controls-button-color-hover: var(--ink);
  --xy-controls-button-border-color: transparent;
  --xy-selection-background-color: color-mix(in srgb, var(--acc) 10%, transparent);
  --xy-selection-border: 1px dashed var(--acc);
}
.planner-board .react-flow__node.planner-marker { mix-blend-mode: multiply; }
.dark .planner-board .react-flow__node.planner-marker { mix-blend-mode: screen; }
.planner-board .planner-marker-preview { opacity: .5; mix-blend-mode: multiply; }
.dark .planner-board .planner-marker-preview { opacity: .55; mix-blend-mode: screen; }
.planner-board .react-flow__marker { color: var(--planner-edge); }
/* The connection strips (SideHandles): invisible along each border, sized inline; hovering one, or
   dragging from or onto it, lights a bar on the border line. The two dots AI Flow's whiteboard
   items bring are hidden — the strips replace them on the planner. Resizing wins where the two
   meet: NodeResizer's corners and lines sit above the strips. */
.planner-board .react-flow__handle:not(.planner-side) { visibility: hidden; pointer-events: none; }
.planner-board .react-flow__handle.planner-side { min-width: 0; min-height: 0; border: 0; border-radius: 0; background: transparent; z-index: 1; }
.planner-board .planner-side::after { content: ""; position: absolute; pointer-events: none; border-radius: 999px; background: var(--acc); opacity: 0; transition: opacity .12s ease; }
.planner-board .planner-side.react-flow__handle-top::after { left: 0; right: 0; top: calc(var(--ps-out) - var(--ps-bar) / 2); height: var(--ps-bar); }
.planner-board .planner-side.react-flow__handle-bottom::after { left: 0; right: 0; bottom: calc(var(--ps-out) - var(--ps-bar) / 2); height: var(--ps-bar); }
.planner-board .planner-side.react-flow__handle-left::after { top: 0; bottom: 0; left: calc(var(--ps-out) - var(--ps-bar) / 2); width: var(--ps-bar); }
.planner-board .planner-side.react-flow__handle-right::after { top: 0; bottom: 0; right: calc(var(--ps-out) - var(--ps-bar) / 2); width: var(--ps-bar); }
.planner-board .planner-side.connectionindicator:hover::after,
.planner-board .planner-side.connectingfrom::after,
.planner-board .planner-side.connectingto::after { opacity: 1; }
/* Space held: a drag pans from anywhere, items and connectors included, with any tool — nothing
   under the pointer is moved, selected or connected. Inline pointer-events (edge labels) too. */
.planner-board.planner-space .react-flow__node,
.planner-board.planner-space .react-flow__node *,
.planner-board.planner-space .react-flow__edge,
.planner-board.planner-space .react-flow__edge *,
.planner-board.planner-space .react-flow__edgelabel-renderer * { pointer-events: none !important; }
.planner-board.planner-space .react-flow__pane { cursor: grab; }
.planner-board.planner-space .react-flow__pane.dragging { cursor: grabbing; }
.planner-board .react-flow__resize-control { z-index: 2; }
/* The corners look the same on AI Flow's items as on the planner's own. Theirs are set with !important
   utilities, which an !important rule only beats from an earlier layer. */
@layer base {
  .planner-board .react-flow__resize-control.handle { border: 2px solid var(--acc) !important; background: var(--panel) !important; }
}
.planner-board .react-flow__node:focus-visible { outline: 2px solid var(--acc); outline-offset: 4px; border-radius: 8px; }
.planner-board .react-flow__controls { padding: 2px; border: 1px solid var(--line2); border-radius: 10px; background: var(--panel); box-shadow: var(--shadow); }
.planner-board .react-flow__controls-button { width: 32px; height: 32px; padding: 0; border: 0; border-radius: 6px; }
.planner-board .react-flow__controls-button:focus-visible { outline: 2px solid var(--acc); outline-offset: -2px; }
.planner-board .react-flow__controls-button svg { max-width: 12px; max-height: 12px; }
.planner-board .react-flow__selection { border-radius: 6px; }
/* A note's "/" menu can reach the bottom of the board: the hint there makes way for it. */
.planner-writing:has(.bn-suggestion-menu) .planner-hint { visibility: hidden; }
.planner-board.planner-hand .react-flow__pane { cursor: grab; }
.planner-board.planner-hand .react-flow__pane.dragging { cursor: grabbing; }
/* The day under the pointer on a month or week page (DayHover): its cell tinted, its number as
   when hovered. */
.planner-board { --planner-day-hover: color-mix(in srgb, var(--acc) 10%, transparent); --planner-day-number-hover: var(--raise); }
@media (prefers-reduced-motion: reduce) {
  .planner-board .planner-side::after { transition: none; }
  .planner-board .planner-day-number { transition: none; }
}
`;

/** The planner board for one page. Mount it with `key={page.id}`: each page is its own board. */
export function PlannerCanvas(props: PlannerCanvasProps) {
  return (
    <ReactFlowProvider>
      <Board {...props} />
    </ReactFlowProvider>
  );
}

export default PlannerCanvas;
