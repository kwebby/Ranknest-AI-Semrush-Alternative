"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { flushSync } from "react-dom";
import Link from "next/link";
import {
  Background,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  addEdge,
  useEdgesState,
  useNodesState,
  useReactFlow,
  useStore,
  useStoreApi,
  type Connection,
  type Edge,
  type FinalConnectionState,
  type FitViewOptions,
  type Node,
  type NodeChange,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import "./flow.css";
import { ArrowLeft, ChevronDown, FileX2, Globe, Keyboard, Loader2, Plus, Search, TriangleAlert, X } from "lucide-react";
import { useProperty } from "@/components/providers/PropertyProvider";
import { BrandMark } from "@/components/ui/BrandMark";
import { usePageTitle } from "@/components/v2/PageTools";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { verOf } from "@/lib/flow/merge";
import { canvasSave } from "./autosave";
import { CardInside } from "./CardInside";
import { FlowContext, type FlowActions } from "./context";
import { CanvasToolbar, type AddKind, type CanvasTool } from "./CanvasToolbar";
import { jobProblem, messageIn, startJob } from "./ask";
import { exportDocument } from "./docActions";
import { ContextMenu, type CanvasMenu } from "./ContextMenu";
import { FlowChat } from "./FlowChat";
import { FullScreenEditor } from "./FullScreenEditor";
import { HAND_OVER, left, whenLeaving, type HandOver, type Leaving } from "./leaving";
import { Menu, MenuChoice } from "./Menu";
import { CARD_CONTROLS, TYPING_PLACES, doubleClick, isTypingKey, opensAs, type Presses } from "./opening";
import { NODE_TYPES } from "./canvasNodes";
import { FLOW_CHANGED, applyReload, planReload, type CanvasConflict, type CanvasEdgeLike, type CanvasNodeLike } from "./live";
import { SOCIAL_FORMATS } from "./social";
import { imagePostOf, usePostImages } from "./PostImage";
import { useResearchAsk } from "./ResearchAsk";
import { useReducedMotion } from "@/lib/ui/useReducedMotion";
import { useDark } from "./useDark";
import { postImageOf } from "@/lib/flow/socialImages";
import { nextSlot, placedAtOf, POST_ESTIMATE, postGrid, provisionalPostPosition, samePoint, slotOf, type Box, type Point } from "@/lib/flow/layout";
import type { Depth, FlowNode, FlowNodeData, GenerateResult, JobState, ResearchDigest } from "./types";

/**
 * The AI Flow canvas.
 *
 * Two things are worth knowing before editing:
 *  - `nodesRef` / `edgesRef` mirror state so the long-running job callbacks read
 *    current data without re-creating themselves on every node change.
 *  - `actionsRef` holds the latest generate/research/repurpose closures, so the
 *    memoised context value never has to change when they do.
 *
 * The whole document is PUT back to /api/flow on a 2.5s debounce — with the `data.ver` of each
 * node and of every node it last synced (`baseRef`), so the server keeps what AI chat or the
 * Planner changed since instead of taking this canvas's older copy (lib/flow/merge.ts). When AI
 * chat changes this document ("flow:changed", components/flow/live.ts) or a save reports a node
 * kept, the canvas saves its own edits, reads the document again and merges it: AI chat's nodes
 * show live, the user's unsaved edits elsewhere stay, and a node both changed keeps the user's
 * words on screen with a notice until they choose.
 *
 * Only edits are saved: opening a document, measuring its cards or selecting one sends nothing. And
 * only a pick in the property menu here moves the document to another property — the property
 * selected in the app is not the document's (components/flow/autosave.ts).
 *
 * A double-click on a card, or Enter when it's selected, shows what's inside it (opening.ts): the
 * full-screen editor, or CardInside for research, outlines and images. While either is open the
 * canvas behind it is inert and its shortcuts are off, so Delete there can't remove a card.
 */

const PRO_OPTIONS = { hideAttribution: true };
/** AI Flow's editor hands its text over 600 ms after the last key; a re-read waits this long for quiet… */
const EDITOR_QUIET_MS = 680;
/** …but never longer than this (a user typing without pause). */
const SETTLE_LIMIT_MS = 1600;
const DELETE_KEYS = ["Backspace", "Delete"];
const MULTI_SELECT_KEYS = ["Meta", "Shift"];
const DEFAULT_EDGE_OPTIONS = {
  animated: true,
  markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18 },
};

const SHORTCUTS: [string, string][] = [
  ["V / Esc", "Select"],
  ["T", "Text"],
  ["R", "Rectangle"],
  ["O", "Ellipse"],
  ["S", "Sticky note"],
  ["I", "Image"],
  ["P", "Pen"],
  ["M", "Marker"],
  ["[  /  ]", "Send back / front"],
  ["⌫ / Del", "Delete"],
  ["⇧ / ⌘ + drag", "Multi-select"],
  ["double-click / ↵", "See inside a card"],
  ["right-click", "More actions"],
];

const CARD_HELP =
  "Press Enter or Space to select a card, then Enter again to see what's inside it. Use the arrow keys to move it, Delete to remove it and Escape to cancel.";
const ARIA_LABELS = {
  "node.a11yDescription.default": CARD_HELP,
  "node.a11yDescription.keyboardDisabled": CARD_HELP,
};
const MINIMAP_SIZE = { width: 190, height: 120 };
/**
 * Fitting the canvas to the window keeps its cards clear of the tool rail and the buttons around the edges,
 * and never makes them bigger than full size (a document's only card used to open at 250%).
 */
const FIT: FitViewOptions = { padding: { top: "64px", right: "32px", bottom: "64px", left: "92px" }, maxZoom: 1 };

/** How far a press may move and still count as a click. */
const DRAG_PX = 4;

const KIND_NAME: Record<FlowNodeData["kind"], string> = {
  content: "Document",
  social: "Social post",
  research: "Research",
  outline: "Outline",
  note: "Note",
  shape: "Shape",
  text: "Text",
  sticky: "Sticky note",
  icon: "Icon",
  draw: "Drawing",
  image: "Image",
};

/**
 * Each card with its name for screen readers. It's added only to what React Flow is given, never to the
 * state: the canvas saves its state, and a new field on a card would look like an edit. The copies are
 * kept per card, so an unchanged card is still the same object and isn't drawn again.
 */
const named = new WeakMap<FlowNode, FlowNode>();
function withName(node: FlowNode): FlowNode {
  let copy = named.get(node);
  if (!copy) {
    const words = (node.data.title || node.data.text || "").trim().slice(0, 80);
    const kind = KIND_NAME[node.data.kind] ?? "Card";
    copy = { ...node, ariaLabel: words ? `${kind}: ${words}` : kind };
    named.set(node, copy);
  }
  return copy;
}

const cardElement = (id: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`.flow-canvas .react-flow__node[data-id="${CSS.escape(id)}"]`);

/** Poll a background job to completion, reporting each phase change. */
async function pollJob<T>(jobId: string, onPhase: (state: JobState<T>) => void): Promise<JobState<T>> {
  for (;;) {
    await new Promise((r) => setTimeout(r, 1800));
    const state = (await fetch(`/api/flow/job?jobId=${jobId}`)
      .then((r) => r.json())
      .catch(() => null)) as JobState<T> | null;
    // Without a status, it's the answer for a job the app doesn't know any more.
    if (typeof state?.status !== "string") return { status: "error", error: "lost job" };
    if (state.status === "error") return state;
    onPhase(state);
    if (state.status === "done") return state;
  }
}

const prettyProperty = (property: string) =>
  property
    .replace(/^sc-domain:/, "")
    .replace(/^https?:\/\//, "")
    .replace(/\/$/, "");

/** The canvas's property menu: a pick selects the property for the whole app and moves this document to it. */
function PropertyBadge({ onPick }: { onPick: (siteUrl: string, before: string | null) => void }) {
  const { properties, selected, select } = useProperty();
  const [open, setOpen] = useState(false);

  const nameOf = (p: (typeof properties)[number]) => p.displayName || prettyProperty(p.siteUrl);
  return (
    <div data-menu-host className="relative ml-auto shrink-0">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={selected ? `Property: ${nameOf(selected)}` : "Property: none"}
        title="Brand Voice and links come from this property"
        className="inline-flex h-[30px] items-center gap-[7px] rounded-md border border-transparent bg-raise px-2.5 text-xs font-medium text-ink hover:border-line2 aria-expanded:border-line2"
      >
        {selected ? <SiteIcon site={selected.siteUrl} size={18} /> : <Globe aria-hidden className="h-[15px] w-[15px]" />}
        <span className="max-w-[180px] truncate">{selected ? nameOf(selected) : "no property"}</span>
        <ChevronDown aria-hidden className="h-3 w-3" />
      </button>

      {open && (
        <Menu
          label="Brand Voice and property"
          onClose={() => setOpen(false)}
          className="absolute top-full right-0 z-50 mt-1.5 max-h-72 w-64 overflow-y-auto"
        >
          <div className="px-2.5 pt-1.5 pb-1 text-[11px] text-ink2">Brand Voice · property</div>
          {properties.length === 0 && (
            <p className="px-2.5 py-2 text-[11px] text-ink2">No properties — connect Google Search Console.</p>
          )}
          {properties.map((p) => (
            <MenuChoice
              key={p.siteUrl}
              on={p.siteUrl === selected?.siteUrl}
              label={nameOf(p)}
              icon={<SiteIcon site={p.siteUrl} size={18} />}
              onPick={() => {
                select(p.siteUrl);
                onPick(p.siteUrl, selected?.siteUrl ?? null);
                setOpen(false);
              }}
            />
          ))}
        </Menu>
      )}
    </div>
  );
}

/** Shown after one connection point is picked by a click or Enter, until the second one is. */
function ConnectHint() {
  const store = useStoreApi();
  const from = useStore((state) => state.connectionClickStartHandle);
  const cancel = useCallback(() => store.setState({ connectionClickStartHandle: null }), [store]);
  useEffect(() => {
    if (!from) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && cancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [from, cancel]);
  if (!from) return null;
  return (
    <div role="status" className={FLOATING_NOTE}>
      <span>{from.type === "source" ? "Now pick the left point of the card to connect to." : "Now pick the right point of the card to connect from."}</span>
      <button type="button" onClick={cancel} className="rn-btn rn-btn-sm rn-btn-quiet">
        Cancel
      </button>
    </div>
  );
}

const FLOATING_NOTE =
  "absolute bottom-3.5 left-1/2 z-[21] flex w-max max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-3 rounded-[10px] border border-line2 bg-panel px-3 py-2 text-xs text-ink shadow-[var(--shadow)]";

function FlowCanvas({ seq }: { seq: number }) {
  const { selected, select, properties } = useProperty();
  const property = selected?.siteUrl ?? null;
  const selectRef = useRef(select);
  selectRef.current = select;

  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [flowId, setFlowId] = useState<string | null>(null);
  const [name, setName] = useState("Untitled flow");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  /** The research, outline or image shown in full (CardInside). */
  const [insideId, setInsideId] = useState<string | null>(null);
  /** Why a card didn't open: it's still being made. */
  const [notice, setNotice] = useState<string | null>(null);
  /** The last save kept the work but didn't move the document: why, and the property it's still filed under. */
  const [notFiled, setNotFiled] = useState<{ seq: number | null; message: string; property: string | null } | null>(null);
  /** What that was said about. Autosave asks again every time, so it's only said once. */
  const notFiledTold = useRef<string | null>(null);
  /** How opening this document went. Anything for another seq is out of date: that one is still loading. */
  const [opened, setOpened] = useState<{ seq: number; state: "ready" | "missing" | "failed" } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const load = opened?.seq === seq ? opened.state : "loading";
  const [tool, setTool] = useState<CanvasTool>("select");
  const [menu, setMenu] = useState<CanvasMenu | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [stroke, setStroke] = useState<{ x: number; y: number }[] | null>(null);

  const paneRef = useRef<HTMLDivElement>(null);
  const paneRectRef = useRef<DOMRect | null>(null);
  const strokeRef = useRef<{ cx: number; cy: number }[]>([]);
  const dropPointRef = useRef<{ x: number; y: number } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Saves go one at a time, in order; a re-read waits for the one in flight. */
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  const counter = useRef(0);
  const nodesRef = useRef<FlowNode[]>([]);
  const edgesRef = useRef<Edge[]>([]);
  const flowIdRef = useRef<string | null>(null);
  /** The /flow/<seq> the document in `flowIdRef` was loaded for. */
  const flowSeqRef = useRef<number | null>(null);
  const nameRef = useRef(name);
  const propertyRef = useRef(property);
  /** Each node as the server last had it, to this canvas's knowledge (load, a save that landed, a merge). */
  const baseRef = useRef<Map<string, FlowNode>>(new Map());
  /** The flow's name as last synced: only a name the user changed is sent, so AI chat's rename stays. */
  const baseNameRef = useRef<string | null>(null);
  /** The rest of the document as the server last had it: the order of its nodes, its edges, the property it is filed under. */
  const baseOrderRef = useRef<string[]>([]);
  const baseEdgesRef = useRef<Edge[]>([]);
  const basePropertyRef = useRef<string | null>(null);
  /** A save went out and no answer has come: the server may or may not have it. */
  const unconfirmedRef = useRef(false);
  /** How many saves are being sent, and how many are waiting for one to end. */
  const sending = useRef(0);
  const queued = useRef(0);
  /** Picked in this canvas's property menu and not saved yet: the only thing that moves the document. */
  const pickedRef = useRef<{ seq: number; property: string; before: string | null } | null>(null);
  /** When the user last typed into each node (its editor hands the text over 600 ms later). */
  const typedAt = useRef<Map<string, number>>(new Map());
  /** The card the user is typing in: a double-click there selects a word (opening.ts). */
  const typingIn = useRef<string | null>(null);
  /** The last two presses on the canvas, and where the one being held down started. */
  const presses = useRef<Presses>([null, null]);
  const heldAt = useRef<{ x: number; y: number } | null>(null);
  const closeEditorRef = useRef<(id: string) => void>(() => undefined);
  /** Cards this canvas is making now. One left "running" by a closed canvas isn't here, so it still opens. */
  const working = useRef<Set<string>>(new Set());
  const conflictsRef = useRef<Map<string, CanvasConflict>>(new Map());
  const [conflicts, setConflicts] = useState<CanvasConflict[]>([]);
  /** Parts AI chat changed after the user deleted them, so they came back (said once). */
  const [restored, setRestored] = useState<string[]>([]);
  const reconciling = useRef(false);
  const readAgain = useRef(false);
  const reconcileRef = useRef<() => Promise<void>>(async () => undefined);

  const { screenToFlowPosition, getZoom, fitView } = useReactFlow();
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    nodesRef.current = nodes;
    edgesRef.current = edges;
  }, [nodes, edges]);
  const editingIdRef = useRef<string | null>(null);
  useEffect(() => {
    nameRef.current = name;
    propertyRef.current = property;
    editingIdRef.current = editingId;
  }, [name, property, editingId]);

  const showConflicts = useCallback((next: Map<string, CanvasConflict>) => {
    conflictsRef.current = next;
    setConflicts([...next.values()]);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const res = await fetch(`/api/flow?seq=${seq}`).catch(() => null);
      const json = ((await res?.json().catch(() => null)) ?? null) as {
        flow?: { id: string; name: string; property?: string | null; nodes?: FlowNode[]; edges?: Edge[] };
      } | null;
      if (cancelled) return;
      if (!json?.flow) {
        setOpened({ seq, state: res?.status === 404 ? "missing" : "failed" });
        return;
      }
      flowIdRef.current = json.flow.id;
      flowSeqRef.current = seq;
      baseRef.current = new Map((json.flow.nodes ?? []).map((n) => [n.id, n]));
      baseNameRef.current = json.flow.name;
      baseOrderRef.current = (json.flow.nodes ?? []).map((n) => n.id);
      baseEdgesRef.current = json.flow.edges ?? [];
      basePropertyRef.current = json.flow.property ?? null;
      unconfirmedRef.current = false;
      showConflicts(new Map());
      setOpened({ seq, state: "ready" });
      setFlowId(json.flow.id);
      setName(json.flow.name);
      setNodes(json.flow.nodes ?? []);
      setEdges(json.flow.edges ?? []);
      counter.current = (json.flow.nodes ?? []).length;
      // A post left mid-image (a reload, the canvas closed): settle it — picked up, still coming, or stopped.
      images.settle(json.flow.id, json.flow.nodes ?? []);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seq, attempt]);

  usePageTitle(load === "ready" ? name : null);

  /**
   * PUT the canvas now, if anything in it was edited since the server last had it. `saveNow` does it
   * after any save still in flight, and a page that's closing does it at once (`leaving`). The answer's
   * `kept` nodes are ones the server kept its newer copy of: unless they are conflicts the user
   * already sees, the canvas reads the document again.
   */
  const putCanvas = useCallback(async (leaving: boolean): Promise<void> => {
    const id = flowIdRef.current;
    if (!id) return;
    const sent = nodesRef.current;
    const sentEdges = edgesRef.current;
    const picked = pickedRef.current?.seq === flowSeqRef.current ? pickedRef.current : null;
    const body = canvasSave({
      id,
      name: nameRef.current,
      nodes: sent as unknown as CanvasNodeLike[],
      edges: sentEdges as unknown as CanvasEdgeLike[],
      saved: {
        name: baseNameRef.current,
        property: basePropertyRef.current,
        nodes: baseRef.current as unknown as Map<string, CanvasNodeLike>,
        order: baseOrderRef.current,
        edges: baseEdgesRef.current as unknown as CanvasEdgeLike[],
        unconfirmed: unconfirmedRef.current,
      },
      picked: picked?.property ?? null,
      selected: propertyRef.current,
    });
    if (!body) {
      // A pick of the property the document is already in: nothing to move.
      if (pickedRef.current === picked) pickedRef.current = null;
      return;
    }
    unconfirmedRef.current = true;
    const text = JSON.stringify(body);
    const res = await fetch("/api/flow", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: text,
      ...(leaving ? whenLeaving(text) : {}),
    }).catch(() => null);
    const json = (res?.ok ? await res.json().catch(() => null) : null) as {
      ok?: boolean;
      kept?: { id: string; ver: number }[];
      property?: string | null;
      notFiled?: { error?: string; message?: string };
    } | null;
    if (!json?.ok) return;
    if (pickedRef.current === picked) pickedRef.current = null;
    // The work is saved, but the document is where it was. The menu shows the app's property, so a
    // refused pick is undone there too, unless the user has picked another since.
    if (json.notFiled && picked?.before && propertyRef.current === picked.property) selectRef.current(picked.before);
    if (flowIdRef.current !== id) return;
    unconfirmedRef.current = false;
    if (body.name !== undefined) baseNameRef.current = body.name;
    basePropertyRef.current = json.property ?? null;
    const asked = body.property ?? body.defaultProperty ?? null;
    if (json.notFiled) {
      const about = `${id} ${asked} ${json.notFiled.error}`;
      if (body.property || notFiledTold.current !== about) {
        setNotFiled({ seq: flowSeqRef.current, message: messageIn(json.notFiled) ?? "Your work is saved, but the document wasn’t moved.", property: json.property ?? null });
      }
      notFiledTold.current = about;
    } else if (asked) {
      notFiledTold.current = null;
      setNotFiled(null);
    }
    baseOrderRef.current = sent.map((n) => n.id);
    baseEdgesRef.current = sentEdges;
    const kept = Array.isArray(json.kept) ? json.kept : [];
    const keptIds = new Set(kept.map((k) => k.id));
    const sentIds = new Set<string>();
    for (const n of sent) {
      sentIds.add(n.id);
      if (keptIds.has(n.id)) continue;
      // A merge may have taken a newer copy while this request was out.
      const b = baseRef.current.get(n.id);
      if (b && verOf(b) > verOf(n)) continue;
      baseRef.current.set(n.id, n);
    }
    for (const nid of [...baseRef.current.keys()]) if (!sentIds.has(nid) && !keptIds.has(nid)) baseRef.current.delete(nid);
    if (kept.some((k) => (conflictsRef.current.get(k.id)?.ver ?? -1) < k.ver)) void reconcileRef.current();
  }, []);

  /** Counts as being sent until its answer has been dealt with, so nothing sends it again meanwhile. */
  const sendSave = useCallback(
    async (leaving: boolean): Promise<void> => {
      sending.current += 1;
      try {
        await putCanvas(leaving);
      } finally {
        sending.current -= 1;
      }
    },
    [putCanvas],
  );

  const saveNow = useCallback(
    (leaving = false): Promise<void> => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = null;
      queued.current += 1;
      const run = saveChain.current.then(() => {
        queued.current -= 1;
        return sendSave(leaving);
      });
      saveChain.current = run.catch(() => undefined);
      return saveChain.current;
    },
    [sendSave],
  );

  const scheduleSave = useCallback(() => {
    if (!flowId) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => void saveNow(), 2500);
  }, [flowId, saveNow]);

  // The selected property is not here: it is the whole app's, and changing it edits no document.
  useEffect(() => {
    scheduleSave();
  }, [nodes, edges, name, scheduleSave]);

  const pickProperty = useCallback(
    (siteUrl: string, before: string | null) => {
      setNotFiled(null);
      pickedRef.current = { seq, property: siteUrl, before };
      scheduleSave();
    },
    [seq, scheduleSave],
  );

  // Leaving this canvas sends the pending autosave now. Left to its timer, the PUT would fire
  // after the user has moved on, carrying this canvas's copy of every node — overwriting a
  // document the Planner has edited since through PATCH /api/planner/doc.
  useEffect(
    () => () => {
      if (!saveTimer.current) return;
      void saveNow();
    },
    [seq, saveNow],
  );

  // A hidden, reloaded or closed page saves what's waiting too (./leaving.ts).
  useEffect(() => {
    const page: Leaving = {
      handOver: () => {
        const event: HandOver = new CustomEvent(HAND_OVER, { detail: { handed: false } });
        // Drawn before this returns, so the save below has it.
        flushSync(() => void window.dispatchEvent(event));
        return event.detail.handed;
      },
      waiting: () => !!saveTimer.current || queued.current > 0,
      sending: () => sending.current > 0,
      unconfirmed: () => unconfirmedRef.current,
      sendNow: () => {
        if (saveTimer.current) clearTimeout(saveTimer.current);
        saveTimer.current = null;
        // Later saves wait for this one as well.
        saveChain.current = Promise.all([saveChain.current, sendSave(true).catch(() => undefined)]).then(() => undefined);
      },
      sendNext: () => void saveNow(true),
    };
    const onHide = () => left(true, page);
    const onVisibility = () => {
      if (document.visibilityState === "hidden") left(false, page);
    };
    window.addEventListener("pagehide", onHide);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", onHide);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [saveNow, sendSave]);

  /** Nodes the user typed into within the editor's hand-over delay. */
  const typingNow = useCallback((): Set<string> => {
    const now = Date.now();
    return new Set([...typedAt.current].filter(([, at]) => now - at < EDITOR_QUIET_MS).map(([id]) => id));
  }, []);

  /**
   * The document changed outside this canvas: let the editors hand over what was typed, save it,
   * read the document and merge (components/flow/live.ts). Calls that arrive while one runs are
   * folded into one more read.
   */
  const reconcile = useCallback(async () => {
    if (!flowIdRef.current) return;
    if (reconciling.current) {
      readAgain.current = true;
      return;
    }
    reconciling.current = true;
    try {
      do {
        readAgain.current = false;
        const deadline = Date.now() + SETTLE_LIMIT_MS;
        for (;;) {
          const last = Math.max(0, ...typedAt.current.values());
          const quiet = Date.now() - last;
          if (quiet >= EDITOR_QUIET_MS || Date.now() >= deadline) break;
          await new Promise((r) => setTimeout(r, Math.min(EDITOR_QUIET_MS - quiet, deadline - Date.now()) + 15));
        }
        await saveNow();
        const lastSave = saveChain.current;
        const id: string | null = flowIdRef.current;
        if (!id) break;
        const json = (await fetch(`/api/flow?id=${encodeURIComponent(id)}`, { cache: "no-store" })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null)) as {
          flow?: { id: string; name: string; property?: string | null; nodes?: FlowNode[]; edges?: Edge[] };
        } | null;
        if (!json?.flow || flowIdRef.current !== id) break;
        // A save sent while this was being read can be newer than it. Taking the older copy as the
        // last saved one could make a change the user then undoes look saved when it is not.
        if (saveChain.current === lastSave) {
          baseOrderRef.current = (json.flow.nodes ?? []).map((n) => n.id);
          baseEdgesRef.current = json.flow.edges ?? [];
          basePropertyRef.current = json.flow.property ?? null;
        }
        const snapshot = nodesRef.current;
        const plan = planReload({
          local: snapshot as unknown as CanvasNodeLike[],
          localEdges: edgesRef.current as unknown as CanvasEdgeLike[],
          base: baseRef.current as unknown as Map<string, CanvasNodeLike>,
          server: (json.flow.nodes ?? []) as unknown as CanvasNodeLike[],
          serverEdges: (json.flow.edges ?? []) as unknown as CanvasEdgeLike[],
          touched: typingNow(),
          conflicts: conflictsRef.current,
        });
        const seen = new Map(snapshot.map((n) => [n.id, n.data as Record<string, unknown>]));
        if (plan.update.size || plan.add.length) {
          setNodes((prev) => {
            const out = applyReload(prev as unknown as CanvasNodeLike[], plan, seen);
            // Only what was applied is synced; a node changed meanwhile is read again after its save.
            for (const nid of out.applied) {
              const synced = plan.synced.get(nid);
              if (synced) baseRef.current.set(nid, synced as unknown as FlowNode);
            }
            return out.nodes as unknown as FlowNode[];
          });
        }
        if (plan.addEdges.length) {
          setEdges((prev) => {
            const have = new Set(prev.map((e) => e.id));
            const more = plan.addEdges.filter((e) => !have.has(e.id)) as unknown as Edge[];
            return more.length ? [...prev, ...more] : prev;
          });
        }
        showConflicts(plan.conflicts);
        if (plan.restored.length) {
          const titles = plan.restored.map((rid) => {
            const d = plan.add.find((n) => n.id === rid)?.data;
            return typeof d?.title === "string" && d.title.trim() ? d.title.trim() : "a part";
          });
          setRestored((prev) => [...prev, ...titles]);
        }
        // AI chat renamed the canvas (it names it after its main document): take it, unless the
        // user is renaming it right now.
        if (json.flow.name !== baseNameRef.current) {
          if (nameRef.current === baseNameRef.current) setName(json.flow.name);
          baseNameRef.current = json.flow.name;
        }
      } while (readAgain.current);
    } finally {
      reconciling.current = false;
    }
  }, [saveNow, setNodes, setEdges, showConflicts, typingNow]);

  useEffect(() => {
    reconcileRef.current = reconcile;
  }, [reconcile]);

  useEffect(() => {
    const onChanged = (e: Event) => {
      const detail = (e as CustomEvent<{ flowId?: string }>).detail;
      if (!detail?.flowId || detail.flowId !== flowIdRef.current) return;
      void reconcile();
    };
    window.addEventListener(FLOW_CHANGED, onChanged);
    return () => window.removeEventListener(FLOW_CHANGED, onChanged);
  }, [reconcile]);

  /**
   * The user's answer to the notice: "saved" shows AI chat's version of each node in conflict,
   * "mine" keeps theirs and saves it over AI chat's (their copy now counts as made from it).
   */
  const resolveConflicts = useCallback(
    (choice: "saved" | "mine") => {
      const open = conflictsRef.current;
      if (!open.size) return;
      setNodes((prev) =>
        prev.map((n) => {
          const c = open.get(n.id);
          if (!c) return n;
          const rev = (typeof n.data.rev === "number" ? n.data.rev : 0) + 1;
          return choice === "saved"
            ? { ...n, data: { ...(c.server.data as FlowNodeData), rev } }
            : { ...n, data: { ...n.data, ver: c.ver } };
        }),
      );
      for (const c of open.values()) baseRef.current.set(c.id, c.server as unknown as FlowNode);
      showConflicts(new Map());
    },
    [setNodes, showConflicts],
  );

  // Which node the user is typing in: the inline editor's node, or the one open full screen.
  const noteTyping = useCallback(
    (e: { target: EventTarget | null; key?: string }) => {
      const el = e.target instanceof Element ? e.target : null;
      if (!el?.closest("[contenteditable='true'], textarea, input")) return;
      const cardId = el.closest(".react-flow__node")?.getAttribute("data-id");
      const nodeId = cardId ?? (el.closest(".flow-editor-full") ? editingIdRef.current : null);
      if (nodeId) typedAt.current.set(nodeId, Date.now());
      if (cardId && el.closest(TYPING_PLACES) && (e.key === undefined || isTypingKey(e.key))) typingIn.current = cardId;
    },
    [],
  );

  const patchNode = useCallback(
    (id: string, data: Partial<FlowNodeData>) => {
      if (data.status === "running") working.current.add(id);
      else if (data.status) working.current.delete(id);
      setNodes((prev) => prev.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...data } } : n)));
    },
    [setNodes],
  );

  // Post images: the card (prompt and price first) and the one-at-a-time runner (components/flow/PostImage).
  const images = usePostImages({ property, flowIdRef, nodesRef, patchNode });
  // Research that spends DataForSEO asks first, every time, with its calls and prices (components/flow/ResearchAsk).
  const researchAsk = useResearchAsk();
  const askResearch = researchAsk.ask;
  /** The social posts with text wired from a document: what "Images for posts" makes images for. */
  const postsFromRef = useCallback(
    (id: string): string[] =>
      edgesRef.current
        .filter((e) => e.source === id)
        .map((e) => e.target)
        .filter((t, i, all) => all.indexOf(t) === i && !!imagePostOf(nodesRef.current.find((n) => n.id === t))),
    [],
  );

  /**
   * Generated posts sit in a grid beside their document (lib/flow/layout), re-laid whenever one's
   * size changes (its text arrives, an image is attached). Only posts still exactly where the grid
   * put them move: one the user dragged is theirs, and a node with no slot (every canvas saved
   * before this, anything the user made) never moves.
   */
  const tidyPosts = useCallback(() => {
    const nodes = nodesRef.current;
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const pos = new Map<string, Point>(nodes.map((n) => [n.id, n.position]));
    const boxOf = (n: FlowNode): Box => {
      const d = n.data;
      const est = d.status === "running" ? POST_ESTIMATE.running : POST_ESTIMATE.text + (d.image || d.imageJob ? POST_ESTIMATE.image : 0);
      const p = pos.get(n.id) ?? n.position;
      return {
        id: n.id,
        x: p.x,
        y: p.y,
        w: n.measured?.width ?? n.width ?? d.w ?? (d.kind === "social" ? POST_ESTIMATE.w : 380),
        h: n.measured?.height ?? n.height ?? d.h ?? est,
      };
    };
    const groups = new Map<string, string[]>();
    const owned = new Set<string>();
    for (const e of edgesRef.current) {
      const t = byId.get(e.target);
      if (!t || owned.has(t.id) || !byId.has(e.source) || t.data.kind !== "social") continue;
      if (slotOf(t.data) === null || !samePoint(t.position, placedAtOf(t.data))) continue;
      owned.add(t.id);
      groups.set(e.source, [...(groups.get(e.source) ?? []), t.id]);
    }
    const moves = new Map<string, Point>();
    for (const [sourceId, ids] of groups) {
      const members = new Set(ids);
      const grid = postGrid(
        boxOf(byId.get(sourceId)!),
        ids.map((id) => ({ ...boxOf(byId.get(id)!), slot: slotOf(byId.get(id)!.data)! })),
        nodes.filter((n) => n.id !== sourceId && !members.has(n.id)).map(boxOf),
      );
      for (const [id, p] of grid) {
        if (!samePoint(pos.get(id), p)) moves.set(id, p);
        pos.set(id, p);
      }
    }
    if (!moves.size) return;
    setNodes((prev) =>
      prev.map((n) => {
        const p = moves.get(n.id);
        // Checked again here: a drag that started since is the user's.
        return p && samePoint(n.position, placedAtOf(n.data)) ? { ...n, position: p, data: { ...n.data, placedAt: p } } : n;
      }),
    );
  }, [setNodes]);

  const tidyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleTidy = useCallback(() => {
    if (tidyTimer.current) clearTimeout(tidyTimer.current);
    tidyTimer.current = setTimeout(() => {
      tidyTimer.current = null;
      tidyPosts();
    }, 160);
  }, [tidyPosts]);
  useEffect(
    () => () => {
      if (tidyTimer.current) clearTimeout(tidyTimer.current);
    },
    [],
  );
  /** React Flow's own changes, plus a tidy whenever a node's measured size changed. */
  const onNodesChangeTidy = useCallback(
    (changes: NodeChange<FlowNode>[]) => {
      onNodesChange(changes);
      if (changes.some((c) => c.type === "dimensions")) scheduleTidy();
    },
    [onNodesChange, scheduleTidy],
  );

  /** The next free cell beside `sourceId` (posts the user moved away keep theirs) and its first position. */
  const placeNewPosts = useCallback((sourceId: string, count: number): { slot: number; position: Point }[] => {
    const source = nodesRef.current.find((n) => n.id === sourceId);
    if (!source) return [];
    const targets = new Set(edgesRef.current.filter((e) => e.source === sourceId).map((e) => e.target));
    const base = nextSlot(nodesRef.current.filter((n) => targets.has(n.id)).map((n) => slotOf(n.data)));
    const box = { x: source.position.x, y: source.position.y, w: source.measured?.width ?? source.data.w ?? 380 };
    return Array.from({ length: count }, (_, i) => ({ slot: base + i, position: provisionalPostPosition(box, base + i) }));
  }, []);

  const addNode = useCallback(
    (type: string, data: FlowNodeData, position?: { x: number; y: number }, sourceId?: string) => {
      const id = `n_${Math.random().toString(36).slice(2, 9)}`;
      if (data.status === "running") working.current.add(id);
      setNodes((prev) => {
        const n = counter.current++;
        return [
          ...prev,
          {
            id,
            type,
            position: position ?? { x: 80 + (n % 3) * 410, y: 60 + 300 * Math.floor(n / 3) },
            data,
          } as FlowNode,
        ];
      });
      if (sourceId)
        setEdges((eds) =>
          addEdge(
            {
              id: `e_${sourceId}_${id}`,
              source: sourceId,
              target: id,
              markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18 },
            },
            eds,
          ),
        );
      return id;
    },
    [setNodes, setEdges],
  );

  /** Where a new node should land: last right-click / cursor point, else pane centre. */
  const centerPoint = useCallback(() => {
    if (dropPointRef.current) return dropPointRef.current;
    const rect = paneRef.current?.getBoundingClientRect();
    return rect
      ? screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
      : { x: 0, y: 0 };
  }, [screenToFlowPosition]);

  const addCanvasNode = useCallback(
    (kind: AddKind, extra: Partial<FlowNodeData> = {}) => {
      const data: FlowNodeData =
        kind === "text"
          ? { kind: "text", text: "", color: "#111827", fontSize: 20, w: 240, ...extra }
          : kind === "sticky"
            ? { kind: "sticky", text: "", fill: "#fef08a", color: "#1f2937", w: 190, h: 190, ...extra }
            : kind === "shape"
              ? { kind: "shape", shapeType: extra.shapeType ?? "rect", fill: "#c7d2fe", w: 160, h: 130, ...extra }
              : { kind: "icon", color: "#4f46e5", w: 76, h: 76, ...extra };

      // Sizes are in flow units, so divide by the zoom to keep new objects a
      // consistent size on screen however far the canvas is zoomed out.
      const zoom = getZoom() || 1;
      if (data.w) data.w = Math.round(data.w / zoom);
      if (data.h) data.h = Math.round(data.h / zoom);
      if (data.fontSize) data.fontSize = Math.max(8, Math.round(data.fontSize / zoom));

      const point = centerPoint();
      setSelectedId(
        addNode(kind, data, {
          x: Math.round(point.x - (data.w ?? 120) / 2),
          y: Math.round(point.y - (data.h ?? 60) / 2),
        }),
      );
    },
    [addNode, centerPoint, getZoom],
  );

  const trackPointer = useCallback(
    (e: ReactMouseEvent) => {
      if ((e.target as HTMLElement).closest(".react-flow"))
        dropPointRef.current = screenToFlowPosition({ x: e.clientX, y: e.clientY });
    },
    [screenToFlowPosition],
  );

  const uploadImage = useCallback(
    async (file: File) => {
      const form = new FormData();
      form.append("file", file);
      const json = (await fetch("/api/flow/upload", { method: "POST", body: form })
        .then((r) => r.json())
        .catch(() => null)) as { url?: string } | null;
      if (!json?.url) return;
      const zoom = getZoom() || 1;
      const w = Math.round(280 / zoom);
      const h = Math.round(200 / zoom);
      const point = centerPoint();
      setSelectedId(
        addNode(
          "image",
          { kind: "image", url: json.url, w, h },
          { x: Math.round(point.x - w / 2), y: Math.round(point.y - h / 2) },
        ),
      );
    },
    [addNode, centerPoint, getZoom],
  );

  const onStrokeStart = useCallback((e: ReactPointerEvent) => {
    const rect = paneRef.current?.getBoundingClientRect() ?? null;
    paneRectRef.current = rect;
    strokeRef.current = [{ cx: e.clientX, cy: e.clientY }];
    setStroke([{ x: e.clientX - (rect?.left ?? 0), y: e.clientY - (rect?.top ?? 0) }]);
    e.currentTarget.setPointerCapture?.(e.pointerId);
  }, []);

  const onStrokeMove = useCallback((e: ReactPointerEvent) => {
    if (!strokeRef.current.length) return;
    strokeRef.current.push({ cx: e.clientX, cy: e.clientY });
    const rect = paneRectRef.current;
    setStroke((prev) => [...(prev ?? []), { x: e.clientX - (rect?.left ?? 0), y: e.clientY - (rect?.top ?? 0) }]);
  }, []);

  const onStrokeEnd = useCallback(() => {
    const raw = strokeRef.current;
    strokeRef.current = [];
    setStroke(null);
    if (raw.length < 2) return;

    const points = raw.map((p) => screenToFlowPosition({ x: p.cx, y: p.cy }));
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);
    const maxX = Math.max(...xs);
    const maxY = Math.max(...ys);
    // 8px of padding so the stroke isn't clipped by its own bounding box.
    const local = points.map((p) => ({ x: Math.round(p.x - minX + 8), y: Math.round(p.y - minY + 8) }));
    const marker = tool === "marker";

    addNode(
      "draw",
      {
        kind: "draw",
        points: local,
        color: marker ? "#fde047" : "#111827",
        strokeWidth: (marker ? 16 : 3) / (getZoom() || 1),
        fill: marker ? "marker" : undefined,
        w: Math.round(maxX - minX + 16),
        h: Math.round(maxY - minY + 16),
      },
      { x: Math.round(minX - 8), y: Math.round(minY - 8) },
    );
  }, [addNode, screenToFlowPosition, getZoom, tool]);

  const onNodeContextMenu = useCallback((e: ReactMouseEvent, node: Node) => {
    e.preventDefault();
    setSelectedId(node.id);
    setMenu({ x: e.clientX, y: e.clientY, nodeId: node.id });
  }, []);

  const onPaneContextMenu = useCallback(
    (e: ReactMouseEvent | MouseEvent) => {
      e.preventDefault();
      setMenu({ x: e.clientX, y: e.clientY, flow: screenToFlowPosition({ x: e.clientX, y: e.clientY }) });
    },
    [screenToFlowPosition],
  );

  const duplicate = useCallback(
    (id: string) => {
      const node = nodesRef.current.find((n) => n.id === id);
      if (!node) return;
      const copy = addNode(
        node.type as string,
        { ...node.data },
        { x: (node.position?.x ?? 0) + 28, y: (node.position?.y ?? 0) + 28 },
      );
      // A copy of a card being made isn't being made itself.
      working.current.delete(copy);
      setSelectedId(copy);
    },
    [addNode],
  );

  /** Upstream nodes feed a generate: their markdown becomes context, first digest wins. */
  const gatherContext = useCallback((id: string | null) => {
    if (!id) return { context: "", digest: null as ResearchDigest | null };
    const byId = new Map(nodesRef.current.map((n) => [n.id, n]));
    const sources = edgesRef.current.filter((e) => e.target === id).map((e) => e.source);
    const ids = new Set([id, ...sources]);
    let context = "";
    let digest: ResearchDigest | null = null;
    for (const nid of ids) {
      const data = byId.get(nid)?.data;
      if (!data) continue;
      if (data.digest && !digest) digest = data.digest;
      if (data.markdown && nid !== id)
        context += `\n\n--- ${data.title ?? "node"} ---\n${data.markdown.slice(0, 2500)}`;
    }
    return { context: context.trim(), digest };
  }, []);

  const repurposeAllFrom = useCallback(
    async (markdown: string, x: number, y: number, sourceId?: string) => {
      // Each post takes a cell of the grid beside its document; the grid is tidied as they fill in.
      const cells = sourceId ? placeNewPosts(sourceId, SOCIAL_FORMATS.length) : [];
      await Promise.all(
        SOCIAL_FORMATS.map(async (format, i) => {
          const cell = cells[i];
          const nodeId = addNode(
            "social",
            {
              kind: "social",
              title: format.name,
              platform: format.platform,
              formatName: format.name,
              status: "running",
              phase: format.name,
              ...(cell ? { slot: cell.slot, placedAt: cell.position } : {}),
            },
            cell?.position ?? { x, y: y + 150 * i },
            sourceId,
          );
          if (i === SOCIAL_FORMATS.length - 1) scheduleTidy();
          const started = await startJob({ kind: "repurpose", property, source: markdown, target: format, nodeId });
          if (started.problem !== undefined) {
            patchNode(nodeId, { status: "error", error: started.problem });
            return;
          }
          const state = await pollJob<GenerateResult>(started.data.jobId, (s) => patchNode(nodeId, { phase: s.phase }));
          if (state.status === "done" && state.result) {
            const result = state.result;
            patchNode(nodeId, {
              status: "ready",
              title: result.title,
              markdown: result.markdown,
              // The format decides the post's image size (a Reel's cover is 9:16, a carousel's 4:5).
              formatId: result.formatId || format.id,
              formatName: result.formatName,
              platform: result.platform,
              contentType: result.contentType,
              jobId: started.data.jobId,
            });
          } else {
            patchNode(nodeId, { status: "error", error: jobProblem(state.error) });
          }
        }),
      );
      // The document shows "Images for posts" now that it has posts (a memoised node re-renders on its data).
      if (sourceId) patchNode(sourceId, { postsAt: Date.now() });
    },
    [property, addNode, patchNode, placeNewPosts, scheduleTidy],
  );

  const repurposeAll = useCallback(
    async (id: string) => {
      const node = nodesRef.current.find((n) => n.id === id);
      const data = node?.data;
      if (!data?.markdown?.trim()) return;
      await repurposeAllFrom(data.markdown, (node?.position?.x ?? 0) + 460, node?.position?.y ?? 0, id);
    },
    [repurposeAllFrom],
  );

  const repurposeUrl = useCallback(
    async (url: string, onCard?: (id: string) => void) => {
      const position = {
        x: (nodesRef.current.length ? Math.max(...nodesRef.current.map((n) => (n.position?.x ?? 0) + 380)) : 60) + 80,
        y: 80,
      };
      const nodeId = addNode("content", { kind: "content", title: url, status: "running", phase: "Fetching page…" }, position);
      onCard?.(nodeId);
      const grabbed = (await fetch("/api/flow/grab", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      })
        .then((r) => r.json())
        .catch(() => null)) as { title?: string; markdown?: string } | null;

      if (grabbed?.markdown?.trim()) {
        patchNode(nodeId, {
          status: "ready",
          title: grabbed.title || url,
          markdown: grabbed.markdown,
          formatName: "Source article",
          contentType: "blog",
          jobId: "grab",
        });
        await repurposeAllFrom(grabbed.markdown, position.x + 460, position.y, nodeId);
      } else {
        patchNode(nodeId, {
          status: "error",
          error:
            "Couldn't fetch that page. Paste the article text into a Document node, then use its “All socials” button.",
        });
      }
    },
    [addNode, patchNode, repurposeAllFrom],
  );

  const generate = useCallback(
    async (request: string, depth: Depth, formatId?: string, onCard?: (id: string) => void) => {
      const ctx = gatherContext(selectedId);
      // Research runs only when no research node is wired in; then it asks first (cancel: nothing starts).
      const choice = ctx.digest ? "free" : await askResearch({ topic: request, depth, purpose: "write" });
      if (!choice) return;
      const selectedNode = selectedId ? nodesRef.current.find((n) => n.id === selectedId) : null;
      const selectedData = selectedNode?.data;
      // An empty document/note that's selected gets written into rather than
      // spawning a second node next to it.
      const reuse =
        !!selectedNode &&
        (selectedData?.kind === "content" || selectedData?.kind === "note") &&
        !((selectedData?.markdown ?? "").replace(/[#\s]/g, "").length > 0);

      const nodeId = reuse
        ? (selectedId as string)
        : addNode(
            "content",
            { kind: "content", title: request.slice(0, 60), status: "running", phase: "Starting" },
            undefined,
            selectedId ?? undefined,
          );
      onCard?.(nodeId);

      if (reuse)
        patchNode(nodeId, {
          kind: "content",
          status: "running",
          phase: "Starting",
          title: request.slice(0, 60),
          text: undefined,
        });

      const started = await startJob({
          kind: "generate",
          property,
          request,
          depth,
          formatId,
          context: ctx.context,
          digest: ctx.digest,
          nodeId,
          paid: choice === "paid",
        });

      if (started.problem !== undefined) {
        patchNode(nodeId, { status: "error", error: started.problem });
        return;
      }

      const state = await pollJob<GenerateResult>(started.data.jobId, (s) => patchNode(nodeId, { phase: s.phase }));
      if (state.status === "done" && state.result) {
        const result = state.result;
        patchNode(nodeId, {
          status: "ready",
          title: result.title,
          markdown: result.markdown,
          links: result.links,
          formatId: result.formatId,
          formatName: result.formatName,
          platform: result.platform,
          contentType: result.contentType,
          digest: result.digest ?? undefined,
          jobId: started.data.jobId,
        });
      } else {
        patchNode(nodeId, { status: "error", error: jobProblem(state.error) });
      }
    },
    [property, selectedId, gatherContext, addNode, patchNode, askResearch],
  );

  const research = useCallback(
    async (topic: string, depth: Depth, onCard?: (id: string) => void) => {
      const choice = await askResearch({ topic, depth });
      if (!choice) return;
      const nodeId = addNode("research", {
        kind: "research",
        title: topic,
        topic,
        status: "running",
        phase: "Starting",
      });
      onCard?.(nodeId);
      const started = await startJob({ kind: "research", property, topic, depth, nodeId, paid: choice === "paid" });

      if (started.problem !== undefined) {
        patchNode(nodeId, { status: "error", error: started.problem });
        return;
      }

      const state = await pollJob<ResearchDigest>(started.data.jobId, (s) => patchNode(nodeId, { phase: s.phase }));
      if (state.status === "done" && state.result) patchNode(nodeId, { status: "ready", digest: state.result });
      else patchNode(nodeId, { status: "error", error: jobProblem(state.error) });
    },
    [property, addNode, patchNode, askResearch],
  );

  /** Show what's inside a card, or start typing in it (opening.ts). */
  const openCard = useCallback((id: string) => {
    const data = nodesRef.current.find((n) => n.id === id)?.data;
    const opens = opensAs(data?.kind);
    if (!data || !opens) return;
    if (opens === "typing") {
      const area = cardElement(id)?.querySelector("textarea");
      if (!area || area === document.activeElement) return;
      area.focus({ preventScroll: true });
      area.setSelectionRange(area.value.length, area.value.length);
      return;
    }
    // Opened now it would be empty, and what's typed would replace the text that's on its way.
    if (data.status === "running" && working.current.has(id)) {
      setNotice(`Still working on “${data.title?.trim() || data.topic?.trim() || "this card"}”. You can open it when it’s done.`);
      return;
    }
    if (opens === "editor") setEditingId(id);
    else setInsideId(id);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(t);
  }, [notice]);

  // Never just by the event's target: a press on a card can send the double-click to the canvas.
  const onPressCapture = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    // A dialog an editor opened is drawn elsewhere, but React still passes its presses up to here.
    const el = e.target instanceof Element && e.currentTarget.contains(e.target) ? e.target : null;
    const card = el?.closest<HTMLElement>(".react-flow__node") ?? null;
    const control = el?.closest(CARD_CONTROLS);
    const place = document.activeElement?.closest(TYPING_PLACES);
    if (!place || !card?.contains(place)) typingIn.current = null;
    const id = card?.dataset.id ?? "";
    const press = el && {
      id: card && control && card.contains(control) ? null : id,
      onCard: !!card,
      typing: !!card && !!el.closest(TYPING_PLACES) && typingIn.current === id,
      moved: false,
    };
    presses.current = [presses.current[1], press];
    heldAt.current = el ? { x: e.clientX, y: e.clientY } : null;
  }, []);

  const onMoveCapture = useCallback((e: ReactPointerEvent) => {
    const [first, held] = presses.current;
    if (!heldAt.current || !held || held.moved) return;
    if (Math.hypot(e.clientX - heldAt.current.x, e.clientY - heldAt.current.y) > DRAG_PX) presses.current = [first, { ...held, moved: true }];
  }, []);

  const onReleaseCapture = useCallback(() => {
    heldAt.current = null;
  }, []);

  const onDoubleClickCapture = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      if (!(e.target instanceof Element) || !e.currentTarget.contains(e.target)) return;
      const what = doubleClick(presses.current, {
        onCard: !!e.target.closest(".react-flow__node"),
        plain: !e.shiftKey && !e.metaKey && !e.ctrlKey,
        selecting: tool === "select",
      });
      if (what === "leave") return;
      // Before React Flow hears it, so the canvas doesn't zoom as well.
      e.preventDefault();
      e.stopPropagation();
      if (what === "stop") return;
      presses.current = [null, null];
      openCard(what.open);
    },
    [openCard, tool],
  );

  /** Bring a card into view and select it. Closes whatever is open over the canvas first. */
  const showCard = useCallback(
    (id: string) => {
      if (!nodesRef.current.some((n) => n.id === id)) {
        setNotice("That card isn’t on the canvas any more.");
        return;
      }
      setInsideId(null);
      if (editingIdRef.current) closeEditorRef.current(editingIdRef.current);
      setNodes((prev) => prev.map((n) => (!!n.selected === (n.id === id) ? n : { ...n, selected: n.id === id })));
      void fitView({ ...FIT, nodes: [{ id }], duration: reducedMotion ? 0 : 300 });
    },
    [fitView, reducedMotion, setNodes],
  );

  const openId = editingId ?? insideId;

  // The view that opens takes the focus, and closing it gives the focus back to its card.
  useEffect(() => {
    if (!openId) return;
    const frame = requestAnimationFrame(() => paneRef.current?.querySelector<HTMLElement>("[data-flow-start]")?.focus({ preventScroll: true }));
    return () => {
      cancelAnimationFrame(frame);
      requestAnimationFrame(() => {
        const now = document.activeElement;
        if (!now || now === document.body) cardElement(openId)?.focus({ preventScroll: true });
      });
    };
  }, [openId]);

  /**
   * Close the full-screen editor. The card's own editor reads its text once, so it starts again with the
   * new text (`rev`). Words typed just before closing arrive up to 600 ms later, so it waits for them.
   */
  const closeEditor = useCallback(
    (id: string) => {
      setEditingId(null);
      const restart = () => patchNode(id, { rev: (nodesRef.current.find((n) => n.id === id)?.data.rev ?? 0) + 1 });
      const wait = EDITOR_QUIET_MS - (Date.now() - (typedAt.current.get(id) ?? 0));
      if (wait > 0) setTimeout(restart, wait);
      else restart();
    },
    [patchNode],
  );

  useEffect(() => {
    closeEditorRef.current = closeEditor;
  }, [closeEditor]);

  const actionsRef = useRef({ generate, research, repurposeAll });
  useEffect(() => {
    actionsRef.current = { generate, research, repurposeAll };
  });

  const actions = useMemo<FlowActions>(
    () => ({
      property,
      editingId,
      updateNodeMarkdown: (id, markdown) => patchNode(id, { markdown, score: undefined }),
      updateNodeTitle: (id, title) => patchNode(id, { title }),
      repurposeAll: (id) => void actionsRef.current.repurposeAll(id),
      expand: (id) => openCard(id),
      resize: (id, w, h) => patchNode(id, { w: Math.round(w), h: Math.round(h) }),
      setNodeData: (id, data) => patchNode(id, data),
      bringToFront: (id) =>
        setNodes((prev) => {
          const i = prev.findIndex((n) => n.id === id);
          if (i < 0) return prev;
          const node = prev[i];
          return [...prev.slice(0, i), ...prev.slice(i + 1), node];
        }),
      sendToBack: (id) =>
        setNodes((prev) => {
          const i = prev.findIndex((n) => n.id === id);
          return i < 0 ? prev : [prev[i], ...prev.slice(0, i), ...prev.slice(i + 1)];
        }),
      remove: (id) => {
        setNodes((prev) => prev.filter((n) => n.id !== id));
        setEdges((prev) => prev.filter((e) => e.source !== id && e.target !== id));
        setEditingId((prev) => (prev === id ? null : prev));
        setInsideId((prev) => (prev === id ? null : prev));
      },
      regenerate: (id) => {
        const data = nodesRef.current.find((n) => n.id === id)?.data;
        if (!data) return;
        if (data.kind === "research") actionsRef.current.research(data.topic ?? data.title ?? "", data.depth ?? "deep");
        else actionsRef.current.generate(data.title ?? "rewrite this", data.depth ?? "deep", data.formatId);
      },
      score: async (id) => {
        const data = nodesRef.current.find((n) => n.id === id)?.data;
        if (!data?.markdown) return;
        const result = await fetch("/api/flow/score", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            markdown: data.markdown,
            keyword: data.title,
            internalLinks: data.links?.length,
            entities: data.digest?.entities,
          }),
        })
          .then((r) => r.json())
          .catch(() => null);
        if (result) patchNode(id, { score: result });
      },
      exportNode: async (id, format) => {
        const data = nodesRef.current.find((n) => n.id === id)?.data;
        if (!data?.markdown) return;
        // PDF prints from a sandboxed frame (never a same-origin window the export is written
        // into: its words and links can come from researched pages); the rest download.
        // A social post's image goes with it (embedded in HTML / Word / PDF, beside the Markdown in a zip).
        const image = data.kind === "social" ? postImageOf(data.image) : null;
        await exportDocument({ markdown: data.markdown, title: data.title, format, image }).catch(() => undefined);
      },
      repurpose: async (id, formatId) => {
        const data = nodesRef.current.find((n) => n.id === id)?.data;
        if (!data?.markdown) return;
        const cell = placeNewPosts(id, 1)[0];
        const nodeId = addNode(
          "social",
          {
            kind: "social",
            title: `${formatId.replace("social_", "")} post`,
            status: "running",
            phase: "Repurposing",
            ...(cell ? { slot: cell.slot, placedAt: cell.position } : {}),
          },
          cell?.position,
          id,
        );
        scheduleTidy();
        const started = await startJob({
            kind: "repurpose",
            property,
            source: data.markdown,
            formatId,
            platform: formatId,
            nodeId,
          });
        if (started.problem !== undefined) {
          patchNode(nodeId, { status: "error", error: started.problem });
          return;
        }
        const state = await pollJob<GenerateResult>(started.data.jobId, (s) => patchNode(nodeId, { phase: s.phase }));
        if (state.status === "done" && state.result) {
          const result = state.result;
          patchNode(nodeId, {
            status: "ready",
            title: result.title,
            markdown: result.markdown,
            formatName: result.formatName,
            platform: result.platform,
            contentType: result.contentType,
            jobId: started.data.jobId,
          });
          patchNode(id, { postsAt: Date.now() });
        } else {
          patchNode(nodeId, { status: "error", error: jobProblem(state.error) });
        }
      },
      fanOut: async (id) => {
        const data = nodesRef.current.find((n) => n.id === id)?.data;
        for (const section of (data?.sections ?? []).slice(0, 8))
          actionsRef.current.generate(`Write the section "${section.heading}" — ${section.guidance}`, "quick");
      },
      createImage: (id) => images.openFor([id]),
      createImagesFor: (id) => images.openFor(postsFromRef(id)),
      postsFrom: (id) => postsFromRef(id).length,
      connectByKey: true,
      themedInk: true,
    }),
    [property, editingId, openCard, patchNode, setNodes, setEdges, addNode, images.openFor, postsFromRef, placeNewPosts, scheduleTidy],
  );

  /** Something is over the canvas, so its shortcuts are off (Delete would remove a card behind it). */
  const covered = load !== "ready" || !!openId || !!researchAsk.dialog || !!images.dialog;

  // Enter on a selected card opens it. Before React Flow's own Enter, which selects the card: the first
  // Enter on a card that isn't selected still only selects it.
  useEffect(() => {
    if (covered || menu || tool !== "select") return;
    const onEnter = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || e.repeat || e.isComposing || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      const onCard = target?.matches(".flow-canvas .react-flow__node") ? target.dataset.id : undefined;
      // Nothing focused: the one card that's selected. Anything else (a button, a field) keeps its Enter.
      if (!onCard && target !== document.body) return;
      const picked = nodesRef.current.filter((n) => n.selected).map((n) => n.id);
      const id = onCard ?? (picked.length > 1 ? null : (picked[0] ?? selectedId));
      if (!id || !(picked.includes(id) || id === selectedId) || !opensAs(nodesRef.current.find((n) => n.id === id)?.data.kind)) return;
      e.preventDefault();
      e.stopPropagation();
      openCard(id);
    };
    window.addEventListener("keydown", onEnter, true);
    return () => window.removeEventListener("keydown", onEnter, true);
  }, [covered, menu, tool, selectedId, openCard]);

  useEffect(() => {
    if (covered) return;
    const onKeyDown = (e: KeyboardEvent) => {
      // A key event can come from the document itself, which isn't an element.
      const target = e.target instanceof HTMLElement ? e.target : null;
      // Done typing: the focus goes to the note itself, so the arrow keys and Delete work on it.
      if (e.key === "Escape" && target?.tagName === "TEXTAREA") target.closest<HTMLElement>(".flow-canvas .react-flow__node")?.focus({ preventScroll: true });
      if (
        (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable || target.closest(".nokey"))) ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey
      )
        return;

      const key = e.key.toLowerCase();
      const map: Record<string, () => void> = {
        escape: () => setTool("select"),
        v: () => setTool("select"),
        p: () => setTool((t) => (t === "pen" ? "select" : "pen")),
        m: () => setTool((t) => (t === "marker" ? "select" : "marker")),
        t: () => addCanvasNode("text"),
        r: () => addCanvasNode("shape", { shapeType: "rect" }),
        o: () => addCanvasNode("shape", { shapeType: "ellipse" }),
        s: () => addCanvasNode("sticky"),
        i: () => fileRef.current?.click(),
        "]": () => selectedId && actions.bringToFront(selectedId),
        "[": () => selectedId && actions.sendToBack(selectedId),
      };
      if (map[key]) {
        e.preventDefault();
        map[key]();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [covered, addCanvasNode, selectedId, actions]);

  const analyze = useCallback(
    async (nodeId: string, topic: string, depth: Depth): Promise<string | void> => {
      const choice = await askResearch({ topic, depth });
      if (!choice) return;
      const started = await startJob({ kind: "research", property, topic, depth, nodeId, paid: choice === "paid" });
      if (started.problem !== undefined) return started.problem;
      const state = await pollJob<ResearchDigest>(started.data.jobId, () => {});
      if (state.status !== "done" || !state.result) return jobProblem(state.error);
      patchNode(nodeId, { digest: state.result });
    },
    [property, patchNode, askResearch],
  );

  const factCheck = useCallback(
    async (nodeId: string, markdown: string): Promise<string | void> => {
      if (!markdown.trim()) return;
      const started = await startJob({ kind: "factcheck", property, markdown, nodeId });
      if (started.problem !== undefined) return started.problem;
      const state = await pollJob<FlowNodeData["factReport"]>(started.data.jobId, () => {});
      if (state.status !== "done" || !state.result) return jobProblem(state.error);
      patchNode(nodeId, { factReport: state.result });
    },
    [property, patchNode],
  );

  const onConnect = useCallback(
    (connection: Connection) =>
      setEdges((eds) =>
        addEdge({ ...connection, markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18 } }, eds),
      ),
    [setEdges],
  );

  /** Dropping a connection on empty canvas spawns a blank document there. */
  const onConnectEnd = useCallback(
    (e: MouseEvent | TouchEvent, state: FinalConnectionState) => {
      if (state.isValid) return;
      const source = state.fromNode?.id;
      if (!source) return;
      const point = "changedTouches" in e ? e.changedTouches[0] : e;
      addNode(
        "content",
        { kind: "content", title: "Untitled document", markdown: "# \n\n" },
        screenToFlowPosition({ x: point.clientX, y: point.clientY }),
        source,
      );
    },
    [screenToFlowPosition, addNode],
  );

  const onSelectionChange = useCallback((params: { nodes: Node[] }) => setSelectedId(params.nodes[0]?.id ?? null), []);

  const selectedData = nodes.find((n) => n.id === selectedId)?.data ?? null;
  const editingData = (editingId ? nodes.find((n) => n.id === editingId)?.data : undefined) ?? null;
  const insideData = (insideId ? nodes.find((n) => n.id === insideId)?.data : undefined) ?? null;
  // A note's words are in `text`. Opened without them, the editor would show an empty page.
  const isNote = editingData?.kind === "note";
  const shownData = editingData && isNote ? { ...editingData, markdown: editingData.markdown ?? editingData.text ?? "" } : editingData;
  const isDark = useDark();
  const shownNodes = useMemo(() => nodes.map(withName), [nodes]);

  // The card that was open has gone (AI chat or another window deleted it).
  const openGone = !!openId && !nodes.some((n) => n.id === openId);
  useEffect(() => {
    if (!openGone) return;
    setEditingId(null);
    setInsideId(null);
  }, [openGone]);

  return (
    <FlowContext.Provider value={actions}>
      <div
        onKeyDownCapture={noteTyping}
        onInputCapture={noteTyping}
        onPasteCapture={noteTyping}
        className="flow-canvas fixed inset-0 z-[60] flex h-screen flex-col bg-bg text-xs text-ink"
      >
        <header className="relative z-[45] flex min-h-12 shrink-0 items-center gap-2 border-b border-line bg-panel py-[7px] pr-4 pl-3">
          <Link href="/dashboard" aria-label="RanknestAI home" title="RanknestAI home" className="rn-btn rn-btn-quiet rn-btn-icon [&_svg]:!size-[22px]">
            <BrandMark size={22} decorative />
          </Link>
          <Link href="/flow" className="rn-btn">
            <ArrowLeft aria-hidden /> Documents
          </Link>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            disabled={load !== "ready"}
            aria-label="Document name"
            className="h-8 w-64 min-w-20 truncate rounded-md border border-transparent bg-transparent px-2 text-[13px] font-semibold text-ink hover:border-line2 focus:border-acc disabled:invisible"
          />
          <PropertyBadge onPick={pickProperty} />
        </header>

        {notFiled && notFiled.seq === seq && (
          <div role="alert" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line2 bg-raise px-4 py-2 leading-[18px]">
            <TriangleAlert className="h-4 w-4 shrink-0 text-mid" aria-hidden />
            <span className="min-w-[260px] flex-1 text-ink2">
              {notFiled.message}{" "}
              {notFiled.property ? (
                <>
                  It’s still filed under{" "}
                  <span className="inline-flex items-center gap-1.5 align-bottom font-semibold text-ink">
                    <SiteIcon site={notFiled.property} size={16} />
                    {properties.find((p) => p.siteUrl === notFiled.property)?.displayName || prettyProperty(notFiled.property)}
                  </span>
                  .
                </>
              ) : (
                "It isn’t filed under a property."
              )}
            </span>
            <button type="button" onClick={() => setNotFiled(null)} aria-label="Dismiss" title="Dismiss" className="rn-btn rn-btn-quiet rn-btn-sm rn-btn-icon">
              <X aria-hidden />
            </button>
          </div>
        )}

        {(conflicts.length > 0 || restored.length > 0) && (
          <div
            role="status"
            aria-live="polite"
            className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line2 bg-raise px-4 py-2 leading-[18px]"
          >
            <TriangleAlert className="h-4 w-4 shrink-0 text-mid" aria-hidden />
            <span className="min-w-[260px] flex-1 text-ink2">
              {conflicts.length > 0 ? (
                <>
                  <span className="font-semibold text-ink">AI chat changed this document — reload to see its version.</span>{" "}
                  You were editing{" "}
                  {conflicts.length === 1
                    ? `“${conflicts[0].title}”`
                    : `${conflicts.length} of its parts (${conflicts.map((c) => `“${c.title}”`).join(", ")})`}{" "}
                  too: your words stay here, AI chat&apos;s stay saved until you choose.
                </>
              ) : (
                <>
                  AI chat changed {restored.map((t) => `“${t}”`).join(", ")} after you deleted{" "}
                  {restored.length === 1 ? "it, so it is" : "them, so they are"} back. Delete again if you don&apos;t need{" "}
                  {restored.length === 1 ? "it" : "them"}.
                </>
              )}
            </span>
            {conflicts.length > 0 ? (
              <span className="flex shrink-0 gap-2">
                <button type="button" onClick={() => resolveConflicts("saved")} className="rn-btn rn-btn-pri">
                  Reload
                </button>
                <button type="button" onClick={() => resolveConflicts("mine")} className="rn-btn">
                  Keep mine
                </button>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => setRestored([])}
                aria-label="Dismiss"
                title="Dismiss"
                className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm"
              >
                <X aria-hidden />
              </button>
            )}
          </div>
        )}

        <div className="flex min-h-0 flex-1">
          {/* Off until there's a document: what the chat makes goes on its canvas, and couldn't be saved. */}
          <div inert={load !== "ready"} className={`flex flex-none ${load === "missing" || load === "failed" ? "opacity-60" : ""}`}>
            <FlowChat
              property={property}
              selectedData={selectedData}
              onGenerate={generate}
              onResearch={research}
              onRepurpose={({ url }, onCard) => {
                if (url) void repurposeUrl(url, onCard);
                else if (selectedId) {
                  onCard?.(selectedId);
                  void repurposeAll(selectedId);
                }
              }}
              onShow={showCard}
            />
          </div>

          <section ref={paneRef} aria-label="Canvas" onMouseMove={trackPointer} className="relative min-w-0 flex-1">
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void uploadImage(file);
                e.target.value = "";
              }}
            />

            {/* Behind an opened card, nothing here can be reached or pressed. */}
            <div inert={!!openId} className="absolute inset-0">
              <div className="absolute top-3 right-3 z-10 flex gap-1.5">
                <button
                  type="button"
                  onClick={() => addNode("research", { kind: "research", title: "Research" })}
                  className="rn-btn !bg-panel hover:!bg-raise"
                >
                  <Search aria-hidden /> Research
                </button>
                <button
                  type="button"
                  onClick={() =>
                    addNode("content", { kind: "content", title: "Untitled document", markdown: "# \n\n" })
                  }
                  className="rn-btn !bg-panel hover:!bg-raise"
                >
                  <Plus aria-hidden /> Document
                </button>
              </div>

              <div
                className="absolute inset-0"
                onPointerDownCapture={onPressCapture}
                onPointerMoveCapture={onMoveCapture}
                onPointerUpCapture={onReleaseCapture}
                onPointerCancelCapture={onReleaseCapture}
                onDoubleClickCapture={onDoubleClickCapture}
              >
                <ReactFlow
                  nodes={shownNodes}
                  edges={edges}
                  nodeTypes={NODE_TYPES}
                  onNodesChange={onNodesChangeTidy}
                  onEdgesChange={onEdgesChange}
                  onConnect={onConnect}
                  onConnectEnd={onConnectEnd}
                  onSelectionChange={onSelectionChange}
                  onNodeContextMenu={onNodeContextMenu}
                  onPaneContextMenu={onPaneContextMenu}
                  fitView
                  fitViewOptions={FIT}
                  minZoom={0.05}
                  maxZoom={2.5}
                  nodesDraggable={tool === "select"}
                  elementsSelectable={tool === "select"}
                  deleteKeyCode={covered ? null : DELETE_KEYS}
                  multiSelectionKeyCode={MULTI_SELECT_KEYS}
                  proOptions={PRO_OPTIONS}
                  colorMode={isDark ? "dark" : "light"}
                  defaultEdgeOptions={DEFAULT_EDGE_OPTIONS}
                  ariaLabelConfig={ARIA_LABELS}
                >
                  <Background gap={18} size={1.6} />
                  <Controls showInteractive={false} fitViewOptions={FIT} />
                  <MiniMap pannable zoomable nodeBorderRadius={12} style={MINIMAP_SIZE} className="!hidden md:!block" />
                </ReactFlow>
              </div>

              <CanvasToolbar
                tool={tool}
                setTool={setTool}
                onAdd={addCanvasNode}
                onAddImage={() => fileRef.current?.click()}
                selected={selectedId && selectedData ? { id: selectedId, data: selectedData } : null}
                onStyle={(id, patch) => patchNode(id, patch)}
                onLayer={(id, direction) => (direction === "front" ? actions.bringToFront(id) : actions.sendToBack(id))}
              />

              <div data-menu-host className="absolute bottom-3 left-[68px] z-20">
                <button
                  type="button"
                  onClick={() => setShortcutsOpen((o) => !o)}
                  title="Keyboard shortcuts"
                  aria-label="Keyboard shortcuts"
                  aria-haspopup="dialog"
                  aria-expanded={shortcutsOpen}
                  className={`flex h-8 w-8 items-center justify-center rounded-lg border border-line2 shadow-[var(--shadow)] ${
                    shortcutsOpen ? "bg-tint text-acc-ink" : "bg-panel text-ink2 hover:bg-raise hover:text-ink"
                  }`}
                >
                  <Keyboard aria-hidden className="h-4 w-4" />
                </button>

                {shortcutsOpen && (
                  <Menu
                    label="Keyboard shortcuts"
                    role="dialog"
                    onClose={() => setShortcutsOpen(false)}
                    className="absolute bottom-10 left-0 z-20 w-[264px] !px-3 !py-2.5"
                  >
                    <h2 className="mb-1.5 text-xs font-semibold text-ink">Keyboard shortcuts</h2>
                    <dl className="space-y-1">
                      {SHORTCUTS.map(([keys, label]) => (
                        <div key={label} className="flex min-h-5 items-center justify-between gap-3">
                          <dt className="text-ink2">{label}</dt>
                          <dd className="shrink-0 rounded border border-line2 px-1.5 text-[11px] leading-[18px] text-ink2">{keys}</dd>
                        </div>
                      ))}
                    </dl>
                  </Menu>
                )}
              </div>

              {tool !== "select" && (
                <div
                  className="absolute inset-0 z-[15] cursor-crosshair"
                  onPointerDown={onStrokeStart}
                  onPointerMove={onStrokeMove}
                  onPointerUp={onStrokeEnd}
                  onPointerLeave={onStrokeEnd}
                />
              )}

              {stroke && stroke.length > 1 && (
                <svg aria-hidden className="pointer-events-none absolute inset-0 z-[16] h-full w-full">
                  <path
                    d={stroke.map((p, i) => `${i ? "L" : "M"} ${p.x} ${p.y}`).join(" ")}
                    fill="none"
                    stroke={tool === "marker" ? "#fde047" : "var(--ink)"}
                    strokeWidth={tool === "marker" ? 16 : 3}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    opacity={tool === "marker" ? 0.45 : 1}
                  />
                </svg>
              )}

              <ConnectHint />
              {notice && (
                <div role="status" className={`${FLOATING_NOTE} z-[22]`}>
                  {notice}
                </div>
              )}
            </div>

            {load !== "ready" && (
              <div className="absolute inset-0 z-[25] flex items-center justify-center bg-bg p-6">
                {load === "loading" ? (
                  <span role="status" className="flex items-center gap-2 text-ink2">
                    <Loader2 aria-hidden className="h-4 w-4 animate-spin motion-reduce:animate-none" /> Opening the document…
                  </span>
                ) : (
                  <div role="alert" className="flex max-w-sm flex-col items-center gap-2 text-center">
                    <FileX2 aria-hidden className="h-7 w-7 text-ink3" />
                    <h2 className="text-sm font-semibold text-ink">
                      {load === "missing" ? "This document isn’t here" : "Couldn’t open this document"}
                    </h2>
                    <p className="leading-[18px] text-ink2">
                      {load === "missing"
                        ? "It may have been deleted. Your other documents are in the list."
                        : "The app didn’t answer. Nothing was changed."}
                    </p>
                    <div className="mt-2 flex gap-2">
                      <Link href="/flow" className="rn-btn">
                        Documents
                      </Link>
                      {load === "failed" && (
                        <button
                          type="button"
                          onClick={() => {
                            setOpened(null);
                            setAttempt((n) => n + 1);
                          }}
                          className="rn-btn rn-btn-pri"
                        >
                          Try again
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {images.progress}
            {images.dialog}
            {researchAsk.dialog}

            {menu && (
              <ContextMenu
                menu={menu}
                kind={menu.nodeId ? nodes.find((n) => n.id === menu.nodeId)?.data?.kind : undefined}
                onClose={() => setMenu(null)}
                // After the menu has closed and given the focus back, so the card that opens keeps it.
                onEdit={() => setTimeout(() => openCard(menu.nodeId!), 0)}
                onAskAI={() => {
                  setSelectedId(menu.nodeId ?? null);
                  setTimeout(() => document.getElementById("flow-chat-input")?.focus(), 0);
                }}
                onDuplicate={() => duplicate(menu.nodeId!)}
                onFront={() => actions.bringToFront(menu.nodeId!)}
                onBack={() => actions.sendToBack(menu.nodeId!)}
                onDelete={() => actions.remove(menu.nodeId!)}
                onAddDoc={() => {
                  const point = menu.flow ?? { x: 0, y: 0 };
                  setSelectedId(
                    addNode(
                      "content",
                      { kind: "content", title: "Untitled document", markdown: "# \n\n" },
                      { x: Math.round(point.x), y: Math.round(point.y) },
                    ),
                  );
                }}
                onAddSticky={() => {
                  if (menu.flow) dropPointRef.current = menu.flow;
                  addCanvasNode("sticky");
                }}
                onAddResearch={() => {
                  const point = menu.flow ?? { x: 0, y: 0 };
                  setSelectedId(
                    addNode(
                      "research",
                      { kind: "research", title: "Research" },
                      { x: Math.round(point.x), y: Math.round(point.y) },
                    ),
                  );
                }}
              />
            )}

            {editingId && editingData && shownData && (
              <FullScreenEditor
                nodeId={editingId}
                data={shownData}
                property={property}
                onClose={() => closeEditor(editingId)}
                // A note's card shows its `text`, so an edit goes there as well.
                onUpdateMarkdown={(markdown) =>
                  isNote ? patchNode(editingId, { markdown, text: markdown.trim(), score: undefined }) : actions.updateNodeMarkdown(editingId, markdown)
                }
                onUpdateTitle={(title) => actions.updateNodeTitle(editingId, title)}
                onUpdateFormat={(formatId, formatName) => patchNode(editingId, { formatId, formatName })}
                onAnalyze={(keyword, depth) => analyze(editingId, keyword, depth)}
                onFactCheck={() => factCheck(editingId, shownData.markdown ?? "")}
                onExport={(format) => actions.exportNode(editingId, format)}
              />
            )}

            {insideId && insideData && <CardInside data={insideData} onClose={() => setInsideId(null)} />}
          </section>
        </div>
      </div>
    </FlowContext.Provider>
  );
}

export function FlowApp({ seq }: { seq: number }) {
  return (
    <ReactFlowProvider>
      <FlowCanvas seq={seq} />
    </ReactFlowProvider>
  );
}
