"use client";

import { Suspense, lazy, useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { AlertTriangle, ArrowUpRight, CloudOff, FileX2, Loader2, RotateCcw, X } from "lucide-react";
import { exportDocument, runFactCheck, runResearch } from "@/components/flow/docActions";
import { useResearchAsk } from "@/components/flow/ResearchAsk";
import { FLOW_CHANGED, IGNORE_KEYS, SOFT_KEYS, TEXT_KEYS } from "@/components/flow/live";
import type { Depth, FlowNodeData } from "@/components/flow/types";
import { mergeFields, sameJson, verOf } from "@/lib/flow/merge";
import { useProperty } from "@/components/providers/PropertyProvider";
import { Site } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import type { PlannerDocState } from "@/lib/planner/types";
import {
  DOC_CHANGED_EVENT,
  createDocSaver,
  emitDocChanged,
  fetchPlannerDoc,
  type DocChangedDetail,
  type DocSaveStatus,
  type DocSaver,
} from "./DocNode";
import { useFocusTrap } from "./useFocusTrap";

/**
 * An AI Flow document, edited over the planner board with AI Flow's own full-screen editor.
 *
 * The document is a node in a `flows` row, so this is the same editor, the same SEO / Links /
 * Facts panels and the same exports the user knows from AI Flow. What differs is how it
 * saves: AI Flow PUTs its whole canvas; here each change is a PATCH of that one node
 * (/api/planner/doc), debounced, one request at a time, so nothing else in the flow is touched.
 *
 * Closing is careful because AI Flow's editor hands over text 600 ms after the last keystroke.
 * Close (and "Open in AI Flow") first waits for the editor to go quiet, then flushes, and only
 * then leaves — or says the save failed and lets the user choose, rather than dropping the
 * last sentence. If the board unmounts the overlay without asking (navigation), the saver is
 * detached: it flushes with keepalive and sends any late keystrokes on its own.
 *
 * FullScreenEditor (BlockNote, the SEO panels) is loaded lazily, so importing this component
 * costs the board nothing until a document is opened.
 *
 * AI chat can change the same document while it is open here ("flow:changed", components/flow/
 * live.ts). Every save names the node version this copy was read at, so the server refuses one
 * made from before AI chat's change (409). Either way the overlay saves what it has, reads the
 * node again and merges: AI chat's words show when the user had not changed them; when both
 * changed them, the user's stay on screen, AI chat's stay saved, and a notice lets them choose.
 */

const FullScreenEditor = lazy(() =>
  import("@/components/flow/FullScreenEditor").then((m) => ({ default: m.FullScreenEditor })),
);

/** AI Flow's editor flushes 600 ms after its last change; wait this long for quiet. */
const EDITOR_QUIET_MS = 680;
/** …but never hold a close longer than this (a streaming AI write keeps changing the text). */
const SETTLE_LIMIT_MS = 1600;
/** A save that has not answered by now counts as failed for the purpose of closing. */
const CLOSE_SAVE_TIMEOUT_MS = 10_000;

/** Fields another save of this document may change while it is open (a research job finishing). */
const MERGE_KEYS = ["digest", "factReport", "formatId", "formatName", "score"] as const;

type Load = { kind: "loading" } | { kind: "error" } | { kind: "gone" } | { kind: "ready" };
/** AI chat's version of the node, while the user's differing edits wait for their choice. */
type Conflict = { ver: number; data: Record<string, unknown> };
type Job = { kind: "research" | "factcheck"; phase: string };

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

/** A job failure in words a user can act on. */
function jobError(kind: Job["kind"], err: unknown): string | null {
  const reason = err instanceof Error ? err.message : String(err ?? "");
  const what = kind === "research" ? "Research" : "The fact check";
  if (reason === "cancelled") return null;
  if (reason === "lost job") return `${what} stopped because the app restarted while it ran. Run it again.`;
  if (reason === "timed out") return `${what} took longer than 15 minutes and was stopped. Try again.`;
  if (reason === "no_markdown") return "There is nothing to fact-check yet. Write something first.";
  if (reason === "could_not_start" || reason === "Failed to fetch" || /^(no_|bad_)/.test(reason))
    return `${what} could not start. Check your connection and try again.`;
  return `${what} failed: ${reason.slice(0, 160)}`;
}

function SaveBadge({ status, onRetry }: { status: DocSaveStatus; onRetry: () => void }) {
  if (status === "error") {
    return (
      <span role="alert" className="inline-flex items-center gap-2 text-[11px]">
        <StatusMark tone="bad">Couldn&apos;t save</StatusMark>
        <button type="button" onClick={onRetry} className="rn-btn h-[26px] px-2">
          Retry
        </button>
      </span>
    );
  }
  if (status === "conflict") {
    return (
      <StatusMark tone="mid" wrap className="text-[11px]">
        Not saved. AI chat changed it
      </StatusMark>
    );
  }
  if (status === "gone") {
    return (
      <StatusMark tone="bad" wrap className="text-[11px]">
        Deleted in AI Flow. Changes are no longer saved
      </StatusMark>
    );
  }
  if (status === "pending" || status === "saving") {
    return (
      <span className="inline-flex items-center gap-1.5 text-[11px] text-ink2" aria-live="polite">
        <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> Saving…
      </span>
    );
  }
  if (status === "saved") {
    return (
      <span className="inline-flex text-[11px]" aria-live="polite">
        <StatusMark tone="ok">Saved</StatusMark>
      </span>
    );
  }
  return (
    <StatusMark tone="ok" className="text-[11px]">
      Synced with AI Flow
    </StatusMark>
  );
}

/** One of the questions asked before closing. Escape answers "Keep editing", and Tab stays inside. */
function CloseQuestion({ title, text, onKeep, children }: { title: string; text: ReactNode; onKeep: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const textId = useId();
  useFocusTrap(ref);
  // At the end of <body>, over the quick note and AI chat buttons, as ChoiceDialog is.
  return createPortal(
    <div className="rn-scrim z-[98] flex items-center justify-center p-4">
      <div
        ref={ref}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={textId}
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.stopPropagation();
          onKeep();
        }}
        className="rn-dialog max-h-full w-full max-w-[500px] overflow-y-auto p-5 focus:outline-none"
      >
        <h2 id={titleId} className="text-[14px] font-semibold leading-5 text-ink">
          {title}
        </h2>
        <p id={textId} className="mt-2 text-xs leading-[19px] text-ink2">
          {text}
        </p>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button type="button" autoFocus onClick={onKeep} className="rn-btn">
            Keep editing
          </button>
          {children}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Shown instead of the editor when there's no document to edit. */
function Blank({ icon, title, text, children }: { icon: ReactNode; title: string; text: string; children: ReactNode }) {
  return (
    <div role="alert" className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
      {icon}
      <h2 className="text-[14px] font-semibold leading-5 text-ink">{title}</h2>
      <p className="max-w-sm text-xs leading-[18px] text-ink2">{text}</p>
      <div className="mt-1.5 flex flex-wrap justify-center gap-2">{children}</div>
    </div>
  );
}

export function DocOverlay({
  flowId,
  seq,
  nodeId,
  onClose,
}: {
  flowId: string;
  seq: number;
  nodeId: string;
  /** Called once the document is saved (or could not be). `latest` updates the card's cached title. */
  onClose: (latest?: { title?: string; formatName?: string }) => void;
}) {
  const router = useRouter();
  const { selected } = useProperty();
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [doc, setDoc] = useState<PlannerDocState | null>(null);
  const [data, setData] = useState<FlowNodeData | null>(null);
  const [status, setStatus] = useState<DocSaveStatus>("idle");
  const [job, setJob] = useState<Job | null>(null);
  // Research that spends DataForSEO asks first, as on the canvas (components/flow/ResearchAsk).
  const researchAsk = useResearchAsk();
  const askResearch = researchAsk.ask;
  const [notice, setNotice] = useState<string | null>(null);
  const [closing, setClosing] = useState<"idle" | "saving" | "failed" | "conflict">("idle");
  const [attempt, setAttempt] = useState(0);
  const [conflict, setConflictState] = useState<Conflict | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const dataRef = useRef<FlowNodeData | null>(null);
  dataRef.current = data;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const saverRef = useRef<DocSaver | null>(null);
  const lastTyped = useRef(0);
  const leaving = useRef(false);
  /** The node's data as the server last had it, to this overlay's knowledge (load, a save, a merge). */
  const baseRef = useRef<Record<string, unknown> | null>(null);
  const conflictRef = useRef<Conflict | null>(null);
  const setConflict = useCallback((next: Conflict | null) => {
    conflictRef.current = next;
    setConflictState(next);
  }, []);
  const reconcileRef = useRef<(state: PlannerDocState) => void>(() => undefined);

  // The document's own site wins: its formats, internal links and research context. A
  // document filed under General uses the site selected in the header, as AI Flow does.
  const property = doc?.flow?.property ?? selected?.siteUrl ?? null;
  const propertyRef = useRef(property);
  propertyRef.current = property;

  /* ---------------------------------------------------------------- saver (one per document) */

  useEffect(() => {
    const saver = createDocSaver({
      flowId,
      nodeId,
      onStatus: setStatus,
      onSaved: (patch, updatedAt) => {
        // What landed is now the synced copy (null is how a patch drops a field).
        const base: Record<string, unknown> = { ...(baseRef.current ?? {}) };
        for (const [k, v] of Object.entries(patch)) {
          if (v === null) delete base[k];
          else base[k] = v;
        }
        baseRef.current = base;
        emitDocChanged({ flowId, nodeId, patch, updatedAt });
      },
      onStale: (state) => reconcileRef.current(state),
    });
    saverRef.current = saver;
    const flushNow = () => void saver.flush({ keepalive: true });
    const onHidden = () => {
      if (document.visibilityState === "hidden") flushNow();
    };
    window.addEventListener("pagehide", flushNow);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      window.removeEventListener("pagehide", flushNow);
      document.removeEventListener("visibilitychange", onHidden);
      saver.detach();
    };
  }, [flowId, nodeId]);

  /* ---------------------------------------------------------------- load */

  useEffect(() => {
    const ctrl = new AbortController();
    setLoad({ kind: "loading" });
    fetchPlannerDoc(flowId, nodeId, ctrl.signal)
      .then((state) => {
        if (ctrl.signal.aborted) return;
        setDoc(state);
        if (!state.exists || !state.node) {
          setLoad({ kind: "gone" });
          return;
        }
        baseRef.current = state.node.data;
        saverRef.current?.setVer(verOf(state.node));
        setConflict(null);
        setData({ kind: "content", ...(state.node.data as Partial<FlowNodeData>) } as FlowNodeData);
        setLoad({ kind: "ready" });
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setLoad({ kind: "error" });
      });
    return () => ctrl.abort();
  }, [flowId, nodeId, attempt, setConflict]);

  /**
   * Merge the node as the server has it now (after AI chat changed it) into what is on screen. The
   * words take AI chat's version unless the user changed them too (or is typing): then theirs
   * stay, the saver waits, and the notice asks.
   */
  const reconcileWith = useCallback(
    (state: PlannerDocState) => {
      const saver = saverRef.current;
      const local = dataRef.current as Record<string, unknown> | null;
      if (!saver || !local || !state.exists || !state.node) return;
      const server = state.node.data;
      const sv = verOf(state.node);
      if (sv <= (saver.ver() ?? 0) && saver.status() !== "conflict") return;
      const open = conflictRef.current;
      if (open && open.ver >= sv) return;
      const base = baseRef.current ?? local;
      const typing = Date.now() - lastTyped.current < EDITOR_QUIET_MS;
      const merged = mergeFields(base, local, server, {
        groups: [TEXT_KEYS],
        ignore: IGNORE_KEYS,
        soft: SOFT_KEYS,
        touched: typing ? TEXT_KEYS : [],
      });
      if (merged.conflicts.length) {
        saver.block();
        setConflict({ ver: sv, data: server });
        return;
      }
      const words = TEXT_KEYS.some((k) => !sameJson(merged.merged[k], local[k]));
      const next = { ...merged.merged, ver: sv } as Record<string, unknown>;
      if (words) next.rev = (typeof local.rev === "number" ? local.rev : 0) + 1;
      baseRef.current = server;
      setConflict(null);
      setData(next as FlowNodeData);
      saver.resume(sv);
    },
    [setConflict],
  );
  reconcileRef.current = reconcileWith;

  // A research or fact-check run started before this overlay (and still running) lands here.
  useEffect(() => {
    const onChanged = (e: Event) => {
      const change = (e as CustomEvent<DocChangedDetail>).detail;
      if (!change || change.flowId !== flowId || change.nodeId !== nodeId) return;
      const picked = MERGE_KEYS.filter((k) => k in change.patch);
      if (!picked.length) return;
      setData((d) => {
        if (!d) return d;
        // This overlay's own saves come back through here too; those change nothing.
        const cur = d as Record<string, unknown>;
        const changed = picked.filter((k) => (change.patch[k] ?? undefined) !== (cur[k] ?? undefined));
        if (!changed.length) return d;
        const next = { ...cur };
        for (const k of changed) next[k] = change.patch[k] ?? undefined;
        return next as FlowNodeData;
      });
    };
    window.addEventListener(DOC_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(DOC_CHANGED_EVENT, onChanged);
  }, [flowId, nodeId]);

  // Keystrokes reach us 600 ms late (AI Flow's editor debounces); watch the editor's DOM so a
  // close can tell whether a last flush is still on its way.
  useEffect(() => {
    const host = hostRef.current;
    if (!host || load.kind !== "ready") return;
    const observer = new MutationObserver((records) => {
      for (const r of records) {
        const el = r.target instanceof Element ? r.target : r.target.parentElement;
        if (el?.closest(".ProseMirror")) {
          lastTyped.current = Date.now();
          return;
        }
      }
    });
    observer.observe(host, { subtree: true, childList: true, characterData: true });
    return () => observer.disconnect();
  }, [load.kind]);

  // First, so it knows what had the focus: the card gets it back when the document closes.
  useFocusTrap(rootRef);
  useEffect(() => {
    rootRef.current?.focus({ preventScroll: true });
  }, []);

  /* ---------------------------------------------------------------- edits */

  const onUpdateMarkdown = useCallback((markdown: string) => {
    setData((d) => (d ? { ...d, markdown, score: undefined } : d));
    // AI Flow drops a stale score when the text changes; null is how a PATCH says "drop".
    saverRef.current?.queue({ markdown, score: null });
  }, []);

  const onUpdateTitle = useCallback((title: string) => {
    setData((d) => (d ? { ...d, title } : d));
    saverRef.current?.queue({ title });
  }, []);

  const onUpdateFormat = useCallback((formatId: string, formatName: string) => {
    setData((d) => (d ? { ...d, formatId, formatName } : d));
    saverRef.current?.queue({ formatId, formatName }, { immediate: true });
  }, []);

  const onAnalyze = useCallback(
    async (keyword: string, depth: Depth) => {
      setNotice(null);
      const choice = await askResearch({ topic: keyword, depth });
      if (!choice) return;
      setJob({ kind: "research", phase: "Starting…" });
      try {
        const digest = await runResearch({
          property: propertyRef.current,
          nodeId,
          topic: keyword,
          depth,
          paid: choice === "paid",
          onPhase: (phase) => setJob({ kind: "research", phase }),
        });
        setData((d) => (d ? { ...d, digest } : d));
        saverRef.current?.queue({ digest }, { immediate: true });
      } catch (err) {
        setNotice(jobError("research", err));
      } finally {
        setJob(null);
      }
    },
    [nodeId, askResearch],
  );

  const onFactCheck = useCallback(async () => {
    const markdown = dataRef.current?.markdown ?? "";
    setNotice(null);
    if (!markdown.trim()) {
      setNotice(jobError("factcheck", new Error("no_markdown")));
      return;
    }
    setJob({ kind: "factcheck", phase: "Starting…" });
    try {
      const factReport = await runFactCheck({
        property: propertyRef.current,
        nodeId,
        markdown,
        onPhase: (phase) => setJob({ kind: "factcheck", phase }),
      });
      setData((d) => (d ? { ...d, factReport } : d));
      saverRef.current?.queue({ factReport }, { immediate: true });
    } catch (err) {
      setNotice(jobError("factcheck", err));
    } finally {
      setJob(null);
    }
  }, [nodeId]);

  // Runs inside the click: the PDF print window has to open before anything is awaited.
  const onExport = useCallback((format: string) => {
    const d = dataRef.current;
    if (!d?.markdown?.trim()) {
      setNotice("There is nothing to export yet. Write something first.");
      return;
    }
    setNotice(null);
    exportDocument({ markdown: d.markdown, title: d.title, format }).catch((err: unknown) => {
      const reason = err instanceof Error ? err.message : "";
      setNotice(
        reason === "print_window_blocked"
          ? "The PDF window was blocked. Allow pop-ups for RanknestAI and try again."
          : `Couldn't export the ${format.toUpperCase()}. Try again.`,
      );
    });
  }, []);

  /* ---------------------------------------------------------------- leaving */

  /** Wait until AI Flow's editor has delivered its last change (or the limit passes). */
  const settle = useCallback(async () => {
    const deadline = Date.now() + SETTLE_LIMIT_MS;
    for (;;) {
      const quiet = Date.now() - lastTyped.current;
      if (quiet >= EDITOR_QUIET_MS || Date.now() >= deadline) break;
      await sleep(Math.min(EDITOR_QUIET_MS - quiet, deadline - Date.now()) + 15);
    }
  }, []);

  // AI chat changed this document: save what was typed, read the node again, merge.
  useEffect(() => {
    let running = false;
    let again = false;
    const follow = async () => {
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        do {
          again = false;
          await settle();
          // A save AI chat's change made stale is refused and merged right there (onStale).
          await saverRef.current?.flush();
          if (conflictRef.current) continue;
          const state = await fetchPlannerDoc(flowId, nodeId).catch(() => null);
          if (state) reconcileRef.current(state);
        } while (again);
      } finally {
        running = false;
      }
    };
    const onFlowChanged = (e: Event) => {
      const change = (e as CustomEvent<{ flowId?: string; nodeIds?: string[] }>).detail;
      if (!change || change.flowId !== flowId || (change.nodeIds && !change.nodeIds.includes(nodeId))) return;
      if (load.kind === "ready") void follow();
    };
    window.addEventListener(FLOW_CHANGED, onFlowChanged);
    return () => window.removeEventListener(FLOW_CHANGED, onFlowChanged);
  }, [flowId, nodeId, load.kind, settle]);

  /**
   * The user's answer to the notice: "saved" shows AI chat's version (what they typed since is
   * dropped), "mine" keeps theirs and saves it over AI chat's.
   */
  const resolveConflict = useCallback(
    (choice: "saved" | "mine") => {
      const open = conflictRef.current;
      const saver = saverRef.current;
      if (!open || !saver) return;
      baseRef.current = open.data;
      if (choice === "saved") {
        const rev = (typeof dataRef.current?.rev === "number" ? dataRef.current.rev : 0) + 1;
        setData({ kind: "content", ...(open.data as Partial<FlowNodeData>), rev } as FlowNodeData);
        saver.discard(open.ver);
      } else {
        // Their words as shown go out whole (the saver is still holding, so this is one save),
        // even when what they changed had already reached the server before AI chat's edit.
        const d = dataRef.current;
        if (d) saver.queue({ markdown: d.markdown ?? "", ...(typeof d.title === "string" ? { title: d.title } : {}) });
        saver.resume(open.ver);
      }
      setConflict(null);
    },
    [setConflict],
  );

  /** Settle, save, then run `then` — or stop and say the save failed. */
  const leave = useCallback(
    async (then: () => void) => {
      if (leaving.current) return;
      leaving.current = true;
      setClosing("saving");
      await settle();
      const saver = saverRef.current;
      const result = saver
        ? await withTimeout(saver.flush(), CLOSE_SAVE_TIMEOUT_MS, { ok: false as const, gone: false })
        : ({ ok: true, updatedAt: "" } as const);
      // AI chat changed the words the user was still editing: they choose before leaving.
      if (conflictRef.current && saver?.hasPending()) {
        leaving.current = false;
        setClosing("conflict");
        return;
      }
      if (!result.ok && !result.gone && saver?.hasPending()) {
        leaving.current = false;
        setClosing("failed");
        return;
      }
      then();
    },
    [settle],
  );

  const latest = useCallback(() => {
    const d = dataRef.current;
    const title = typeof d?.title === "string" && d.title.trim() ? d.title.trim() : undefined;
    const formatName = typeof d?.formatName === "string" && d.formatName ? d.formatName : undefined;
    return title || formatName ? { title, formatName } : undefined;
  }, []);

  const requestClose = useCallback(() => {
    if (load.kind !== "ready") {
      onCloseRef.current();
      return;
    }
    void leave(() => onCloseRef.current(latest()));
  }, [load.kind, leave, latest]);

  const closeAnyway = useCallback(() => {
    leaving.current = true;
    onCloseRef.current(latest());
  }, [latest]);

  // Saving through AI Flow's own canvas while a PATCH is still in the air would let AI Flow's
  // whole-canvas autosave write the older text back, so the save completes first.
  const openInFlow = useCallback(() => {
    void leave(() => router.push(`/flow/${seq}`));
  }, [leave, router, seq]);

  /* ---------------------------------------------------------------- render */

  const running = data?.status === "running";

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label={data?.title ? `Document: ${data.title}` : "Document"}
      tabIndex={-1}
      // Keys typed here are the editor's, never the board's: the board's shortcuts (Delete, N,
      // ⌘D, ⌘Z…) listen on the window. Escape still passes, so BlockNote's popovers can close.
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "s") {
          e.preventDefault();
          void saverRef.current?.flush();
        }
        if (e.key !== "Escape") e.stopPropagation();
      }}
      onPaste={(e) => e.stopPropagation()}
      onCopy={(e) => e.stopPropagation()}
      onCut={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      className="nokey nowheel nodrag nopan fixed inset-0 z-[70] flex flex-col bg-bg text-ink outline-none animate-fade motion-reduce:animate-none"
    >
      <div className="flex min-h-[42px] shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-panel px-4 py-[5px]">
        <span className="text-[11px] font-medium text-ink2">Planner document</span>
        {load.kind === "ready" && <SaveBadge status={status} onRetry={() => void saverRef.current?.flush()} />}
        {job && (
          <span
            className="inline-flex max-w-[360px] items-center gap-1.5 truncate rounded-full bg-tint px-2.5 py-[3px] text-[11px] text-acc-ink"
            aria-live="polite"
          >
            <Loader2 aria-hidden className="h-3 w-3 shrink-0 animate-spin motion-reduce:animate-none" />
            <span className="truncate">
              {job.kind === "research" ? "Researching" : "Fact-checking"}: {job.phase}
            </span>
          </span>
        )}
        <span className="min-w-0 flex-1" />
        {doc?.flow?.property && (
          <span className="hidden min-w-0 max-w-[300px] items-center gap-1.5 text-[11px] text-ink2 sm:flex">
            <span className="shrink-0">Filed under</span>
            <Site site={doc.flow.property.replace(/^sc-domain:/, "")} untrusted>
              {doc.flow.property.replace(/^sc-domain:/, "").replace(/^https?:\/\//, "").replace(/\/$/, "")}
            </Site>
          </span>
        )}
        {seq > 0 && load.kind !== "gone" && (
          <button
            type="button"
            onClick={load.kind === "ready" ? openInFlow : () => router.push(`/flow/${seq}`)}
            disabled={closing === "saving"}
            className="rn-btn rn-btn-sm"
          >
            Open in AI Flow <ArrowUpRight aria-hidden />
          </button>
        )}
        {load.kind !== "ready" && (
          <button
            type="button"
            onClick={requestClose}
            className="rn-btn rn-btn-sm"
          >
            <X aria-hidden /> Close
          </button>
        )}
      </div>

      {conflict && load.kind === "ready" && (
        <div
          role="status"
          aria-live="polite"
          className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line bg-raise px-4 py-2 text-xs text-ink"
        >
          <AlertTriangle aria-hidden className="h-3.5 w-3.5 shrink-0 text-mid" />
          <span className="min-w-[280px] flex-1">
            <span className="font-semibold">AI chat changed this document. Reload to see its version.</span>{" "}
            <span className="text-ink2">You were editing it too: your words stay here, AI chat&apos;s stay saved until you choose.</span>
          </span>
          <span className="flex shrink-0 gap-1.5">
            <button
              type="button"
              onClick={() => resolveConflict("saved")}
              className="rn-btn rn-btn-pri rn-btn-sm"
            >
              Reload
            </button>
            <button
              type="button"
              onClick={() => resolveConflict("mine")}
              className="rn-btn rn-btn-sm hover:bg-line"
            >
              Keep mine
            </button>
          </span>
        </div>
      )}

      {(notice || running) && load.kind === "ready" && (
        <div
          role="alert"
          className="flex min-h-11 shrink-0 items-center gap-2 border-b border-line bg-raise px-4 py-2 text-xs text-ink"
        >
          <AlertTriangle aria-hidden className="h-3.5 w-3.5 shrink-0 text-mid" />
          <span className="min-w-0 flex-1">
            {notice ??
              "AI Flow is still writing this document. What you type now may be replaced when it finishes. Open it in AI Flow to follow along."}
          </span>
          {notice && (
            <button
              type="button"
              onClick={() => setNotice(null)}
              aria-label="Dismiss"
              title="Dismiss"
              className="rn-btn rn-btn-sm rn-btn-icon rn-btn-quiet hover:bg-line"
            >
              <X aria-hidden />
            </button>
          )}
        </div>
      )}

      <div ref={hostRef} className="relative min-h-0 flex-1">
        {load.kind === "loading" && (
          <div className="flex h-full items-center justify-center gap-2 text-xs text-ink2" aria-live="polite">
            <Loader2 aria-hidden className="h-4 w-4 animate-spin text-acc motion-reduce:animate-none" /> Opening the document…
          </div>
        )}

        {load.kind === "error" && (
          <Blank
            icon={<CloudOff aria-hidden className="h-6 w-6 text-ink3" />}
            title="Couldn't open this document"
            text="The app didn't answer. Nothing was changed. Try again in a moment."
          >
            <button type="button" onClick={requestClose} className="rn-btn">
              Close
            </button>
            <button type="button" onClick={() => setAttempt((n) => n + 1)} className="rn-btn rn-btn-pri">
              <RotateCcw aria-hidden /> Try again
            </button>
          </Blank>
        )}

        {load.kind === "gone" && (
          <Blank
            icon={<FileX2 aria-hidden className="h-6 w-6 text-ink3" />}
            title="This document was deleted in AI Flow"
            text="The card on your planner no longer opens anything. You can remove it from the board."
          >
            <button type="button" onClick={requestClose} className="rn-btn rn-btn-pri">
              Back to the planner
            </button>
          </Blank>
        )}

        {load.kind === "ready" && data && (
          <Suspense
            fallback={
              <div role="status" className="flex h-full items-center justify-center gap-2 text-xs text-ink2">
                <Loader2 aria-hidden className="h-4 w-4 animate-spin text-acc motion-reduce:animate-none" /> Loading the editor…
              </div>
            }
          >
            <FullScreenEditor
              nodeId={nodeId}
              data={data}
              property={property}
              onClose={requestClose}
              onUpdateMarkdown={onUpdateMarkdown}
              onUpdateTitle={onUpdateTitle}
              onUpdateFormat={onUpdateFormat}
              onAnalyze={onAnalyze}
              onFactCheck={onFactCheck}
              onExport={onExport}
            />
          </Suspense>
        )}

        {closing === "saving" && (
          <div className="absolute inset-0 z-40 flex items-start justify-center bg-black/35 pt-[130px]">
            <span role="status" className="inline-flex items-center gap-2 rounded-full bg-panel px-4 py-2.5 text-xs font-medium text-ink shadow-[var(--shadow)]">
              <Loader2 aria-hidden className="h-[15px] w-[15px] animate-spin text-acc motion-reduce:animate-none" /> Saving your changes…
            </span>
          </div>
        )}

        {closing === "conflict" && (
          <CloseQuestion
            title="AI chat changed this document while you edited it"
            text="Your latest edits aren't saved. AI chat's version is. Keep yours to save them over it, or close with AI chat's version."
            onKeep={() => setClosing("idle")}
          >
            <button
              type="button"
              onClick={() => {
                setClosing("idle");
                resolveConflict("saved");
                requestClose();
              }}
              className="rn-btn"
            >
              Close with AI chat&apos;s
            </button>
            <button
              type="button"
              onClick={() => {
                setClosing("idle");
                resolveConflict("mine");
                requestClose();
              }}
              className="rn-btn rn-btn-pri"
            >
              Keep mine and close
            </button>
          </CloseQuestion>
        )}

        {closing === "failed" && (
          <CloseQuestion
            title="Your latest changes aren't saved"
            text="The app couldn't reach its database. Keep editing and try again, or close now. One more save is attempted as the editor closes, but what you changed since the last save may be lost."
            onKeep={() => setClosing("idle")}
          >
            <button type="button" onClick={closeAnyway} className="rn-btn border-bad">
              Close anyway
            </button>
            <button
              type="button"
              onClick={() => {
                setClosing("idle");
                requestClose();
              }}
              className="rn-btn rn-btn-pri"
            >
              <RotateCcw aria-hidden /> Try again
            </button>
          </CloseQuestion>
        )}
      </div>
      {researchAsk.dialog}
    </div>
  );
}

export default DocOverlay;
