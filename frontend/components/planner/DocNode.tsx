"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { NodeResizer, useStoreApi, type Node, type NodeProps } from "@xyflow/react";
import { ArrowUpRight, FileText, FileX2, Loader2, Lock, RotateCcw } from "lucide-react";
import { FLOW_CHANGED } from "@/components/flow/live";
import { SiteText } from "@/components/v2/SiteIcon";
import { togglesAsText } from "@/lib/pictures/editor/markdown";
import type { PlannerDocData, PlannerDocPatchBody, PlannerDocState } from "@/lib/planner/types";
import { usePlanner } from "./context";
import { SideHandles } from "./SideHandles";

/**
 * A card on the planner for an AI Flow document.
 *
 * The document itself is a row in `flows` (it shows in AI Flow's list and edits there show
 * here); the card stores only the pointer `{ flowId, seq, nodeId }` and the last title it saw,
 * so it can draw before its fetch lands and still say something if the fetch fails. The rest —
 * the excerpt, the format, "Updated 2 hrs ago" — is re-read from GET /api/planner/doc on mount
 * and whenever the window regains focus (the user may have been writing in AI Flow).
 *
 * The overlay that edits the document (DocOverlay) announces each save with a
 * `planner:doc-changed` window event, so every card showing that document updates at once.
 *
 * Deleting the card only unlinks it; the board asks separately before deleting the document.
 */

/* ------------------------------------------------------------------ the planner document API (client) */

/** Window event DocOverlay fires after each successful save of a document. */
export const DOC_CHANGED_EVENT = "planner:doc-changed";

export interface DocChangedDetail {
  flowId: string;
  nodeId: string;
  /** The fields that were saved (title, markdown, formatName…), merged into the node's data. */
  patch: Record<string, unknown>;
  updatedAt: string;
}

export function emitDocChanged(detail: DocChangedDetail) {
  window.dispatchEvent(new CustomEvent<DocChangedDetail>(DOC_CHANGED_EVENT, { detail }));
}

/** GET /api/planner/doc — throws on a network or server failure (a missing document is `exists: false`). */
export async function fetchPlannerDoc(flowId: string, nodeId: string, signal?: AbortSignal): Promise<PlannerDocState> {
  const res = await fetch(`/api/planner/doc?flowId=${encodeURIComponent(flowId)}&nodeId=${encodeURIComponent(nodeId)}`, {
    cache: "no-store",
    signal,
  });
  if (res.status === 404) return { exists: false };
  if (!res.ok) throw new Error(`doc_${res.status}`);
  const json = (await res.json()) as PlannerDocState;
  return json && typeof json.exists === "boolean" ? json : { exists: false };
}

/**
 * `ver`: the node's `data.ver` after the save. `stale`: refused because the node changed since the
 * copy the save was made from (AI chat's edit) — the node as it is now, to merge or ask about.
 */
export type PatchResult = { ok: true; updatedAt: string; ver?: number } | { ok: false; gone: boolean; stale?: PlannerDocState };

/**
 * PATCH /api/planner/doc — merge fields into the flow node (a title also renames the flow).
 * `keepalive` lets the last save outlive a closing window; browsers cap a keepalive body at
 * 64 KB, so a longer document goes as a normal request and takes its chances.
 */
export async function patchPlannerDoc(body: PlannerDocPatchBody, { keepalive = false } = {}): Promise<PatchResult> {
  const payload = JSON.stringify(body);
  try {
    const res = await fetch("/api/planner/doc", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: payload,
      keepalive: keepalive && payload.length < 60_000,
    });
    if (res.status === 404) return { ok: false, gone: true };
    if (res.status === 409) {
      const state = (await res.json().catch(() => null)) as PlannerDocState | null;
      return state?.exists ? { ok: false, gone: false, stale: state } : { ok: false, gone: false };
    }
    if (!res.ok) return { ok: false, gone: false };
    const json = (await res.json().catch(() => null)) as
      | { updatedAt?: string; flow?: { updatedAt?: string }; node?: { data?: Record<string, unknown> } }
      | null;
    const ver = json?.node?.data?.ver;
    return {
      ok: true,
      updatedAt: json?.updatedAt ?? json?.flow?.updatedAt ?? new Date().toISOString(),
      ...(typeof ver === "number" ? { ver } : {}),
    };
  } catch {
    return { ok: false, gone: false };
  }
}

/* ------------------------------------------------------------------ saving an open document */

/**
 * - pending: an edit is waiting out the debounce
 * - saving:  a PATCH is in flight
 * - saved:   everything typed so far is in the database
 * - error:   the last PATCH failed; the edits are kept and go with the next save or a retry
 * - gone:    the flow or its node was deleted in AI Flow; nothing more can be saved
 * - conflict: AI chat changed the document since this copy was read; the edits are kept and wait
 *            for the user to choose (resume / discard)
 */
export type DocSaveStatus = "idle" | "pending" | "saving" | "saved" | "error" | "gone" | "conflict";

export interface DocSaver {
  /** Merge fields into the next save. `immediate` skips the debounce (format, research results). */
  queue: (patch: Record<string, unknown>, opts?: { immediate?: boolean }) => void;
  /** Send whatever is waiting now. Resolves with the outcome of the last request it made. */
  flush: (opts?: { keepalive?: boolean }) => Promise<PatchResult>;
  /**
   * The editor is going away without a proper close (the board unmounted, the app navigated).
   * Flushes with keepalive, and from now on every late edit — AI Flow's editor delivers its
   * last keystrokes 600 ms after they happen — is sent at once instead of debounced.
   */
  detach: () => void;
  status: () => DocSaveStatus;
  hasPending: () => boolean;
  /** Save only onto this `data.ver` of the node from now on (the copy the editor shows). */
  setVer: (ver: number | undefined) => void;
  ver: () => number | undefined;
  /** Stop saving: AI chat changed the node and the user has not chosen yet. Edits keep queueing. */
  block: () => void;
  /** Carry on from `ver` (the version the editor now builds on), sending what waited. */
  resume: (ver: number) => void;
  /** Drop what waited (the user took AI chat's version) and carry on from `ver`. */
  discard: (ver: number) => void;
}

type SendPatch = (body: PlannerDocPatchBody, opts: { keepalive?: boolean }) => Promise<PatchResult>;

/**
 * Saves one AI Flow document node from outside AI Flow, a field at a time.
 *
 * Edits are merged into one pending patch and sent after `delayMs` of quiet. Requests go one at
 * a time, in order, so a title typed after a body edit can never land before it. A failed save
 * keeps its fields (newer edits win) and they go out with the next one; nothing retries on its
 * own, so an unreachable server is not hammered — the caller shows the error and a Retry.
 *
 * Each save names the node version it was made from (`ifVer`, once setVer is called). A save AI
 * chat's change made stale is refused by the server; its fields are kept, `onStale` gets the node
 * as it is now, and nothing more is sent until the caller resumes or discards.
 */
export function createDocSaver({
  flowId,
  nodeId,
  delayMs = 800,
  onStatus,
  onSaved,
  onStale,
  send = patchPlannerDoc,
}: {
  flowId: string;
  nodeId: string;
  delayMs?: number;
  onStatus?: (status: DocSaveStatus) => void;
  /** After each successful save, with exactly what was saved. */
  onSaved?: (patch: Record<string, unknown>, updatedAt: string) => void;
  /** A save was refused as stale: the node as the server has it now. */
  onStale?: (state: PlannerDocState) => void;
  /** The transport — PATCH /api/planner/doc; replaceable in tests. */
  send?: SendPatch;
}): DocSaver {
  let pending: Record<string, unknown> = {};
  let timer: ReturnType<typeof setTimeout> | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  let status: DocSaveStatus = "idle";
  let detached = false;
  let gone = false;
  let blocked = false;
  let ver: number | undefined;
  let last: PatchResult = { ok: true, updatedAt: "" };

  // A listener that throws must not wedge the saver in "saving" with its chain broken.
  const setStatus = (next: DocSaveStatus) => {
    if (next === status) return;
    status = next;
    try {
      onStatus?.(next);
    } catch {
      /* the status is still tracked here */
    }
  };
  const announce = (patch: Record<string, unknown>, updatedAt: string) => {
    try {
      onSaved?.(patch, updatedAt);
    } catch {
      /* the save itself succeeded */
    }
  };
  const hasPending = () => Object.keys(pending).length > 0;
  const clearTimer = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };

  const flush = ({ keepalive = false }: { keepalive?: boolean } = {}): Promise<PatchResult> => {
    clearTimer();
    const run = chain.then(async (): Promise<PatchResult> => {
      if (gone) return { ok: false, gone: true };
      if (blocked) return { ok: false, gone: false };
      if (!hasPending()) return last;
      const patch = pending;
      pending = {};
      setStatus("saving");
      let result: PatchResult;
      try {
        result = await send({ flowId, nodeId, patch, ...(ver !== undefined ? { ifVer: ver } : {}) }, { keepalive });
      } catch {
        result = { ok: false, gone: false };
      }
      last = result;
      if (result.ok) {
        if (result.ver !== undefined) ver = result.ver;
        announce(patch, result.updatedAt);
        setStatus(hasPending() ? "pending" : "saved");
      } else if (result.stale) {
        pending = { ...patch, ...pending };
        blocked = true;
        clearTimer();
        setStatus("conflict");
        try {
          onStale?.(result.stale);
        } catch {
          /* the edits are kept either way */
        }
      } else if (result.gone) {
        gone = true;
        pending = {};
        clearTimer();
        setStatus("gone");
      } else {
        pending = { ...patch, ...pending };
        setStatus("error");
      }
      return result;
    });
    chain = run.catch(() => undefined);
    return run;
  };

  return {
    queue(patch, { immediate = false } = {}) {
      if (gone) return;
      Object.assign(pending, patch);
      if (blocked) return;
      if (detached || immediate) {
        void flush({ keepalive: detached });
        return;
      }
      setStatus("pending");
      clearTimer();
      timer = setTimeout(() => {
        timer = null;
        void flush();
      }, delayMs);
    },
    flush,
    detach() {
      detached = true;
      if (hasPending()) void flush({ keepalive: true });
    },
    status: () => status,
    hasPending,
    setVer(next) {
      ver = next;
    },
    ver: () => ver,
    block() {
      if (gone || blocked) return;
      blocked = true;
      clearTimer();
      setStatus("conflict");
    },
    resume(next) {
      ver = next;
      if (!blocked) return;
      blocked = false;
      if (hasPending()) void flush({ keepalive: detached });
      else setStatus("saved");
    },
    discard(next) {
      ver = next;
      pending = {};
      clearTimer();
      blocked = false;
      setStatus("saved");
    },
  };
}

/** "just now", "5 min ago", "2 hrs ago", "3 days ago", then the date. */
export function ago(iso: string | null | undefined, now = Date.now()): string {
  const then = iso ? new Date(iso).getTime() : NaN;
  if (!Number.isFinite(then)) return "";
  const mins = Math.floor((now - then) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} hr${hours === 1 ? "" : "s"} ago`;
  const days = Math.floor(hours / 24);
  if (days <= 14) return `${days} day${days === 1 ? "" : "s"} ago`;
  return new Date(then).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

/* ------------------------------------------------------------------ shared doc state */

type DocView = { status: "loading" } | { status: "error" } | { status: "ready"; doc: PlannerDocState };

/**
 * One copy of each document's state for every card that shows it. With
 * onlyRenderVisibleElements, cards mount and unmount as the board pans; without this cache
 * every pan would refetch and flash the shimmer.
 */
const cache = new Map<string, { doc: PlannerDocState; at: number }>();
const inflight = new Map<string, Promise<PlannerDocState>>();
/** A card newer than this is shown from the cache without refetching. */
const FRESH_MS = 30_000;
/** Focus refetches closer together than this are skipped. */
const FOCUS_GAP_MS = 5_000;

function loadDoc(flowId: string, nodeId: string): Promise<PlannerDocState> {
  const key = `${flowId}:${nodeId}`;
  const running = inflight.get(key);
  if (running) return running;
  const request = fetchPlannerDoc(flowId, nodeId)
    .then((doc) => {
      cache.set(key, { doc, at: Date.now() });
      return doc;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, request);
  return request;
}

function mergeChange(doc: PlannerDocState, change: DocChangedDetail): PlannerDocState {
  if (!doc.exists || !doc.node) return doc;
  const title = typeof change.patch.title === "string" ? change.patch.title.trim() : "";
  return {
    ...doc,
    flow: doc.flow ? { ...doc.flow, name: title || doc.flow.name, updatedAt: change.updatedAt } : doc.flow,
    node: { ...doc.node, data: { ...doc.node.data, ...change.patch } },
  };
}

function useDoc(flowId: string, nodeId: string) {
  const key = `${flowId}:${nodeId}`;
  const valid = !!flowId && !!nodeId;
  const [view, setView] = useState<DocView>(() => {
    const hit = cache.get(key);
    return hit ? { status: "ready", doc: hit.doc } : { status: "loading" };
  });
  const lastLoad = useRef(0);

  const load = useCallback(async () => {
    if (!valid) return;
    lastLoad.current = Date.now();
    try {
      const doc = await loadDoc(flowId, nodeId);
      setView({ status: "ready", doc });
    } catch {
      // A failed refresh keeps what the card already shows; only an empty card says so.
      setView((prev) => (prev.status === "ready" ? prev : { status: "error" }));
    }
  }, [valid, flowId, nodeId]);

  // A card always points at the same document, so the cache read in useState's initialiser
  // is the first paint; this only decides whether that copy needs a refresh.
  useEffect(() => {
    if (!valid) return;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < FRESH_MS) return;
    void load();
  }, [key, valid, load]);

  useEffect(() => {
    if (!valid) return;
    const onFocus = () => {
      if (Date.now() - lastLoad.current > FOCUS_GAP_MS) void load();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") onFocus();
    };
    const onChanged = (e: Event) => {
      const change = (e as CustomEvent<DocChangedDetail>).detail;
      if (!change || change.flowId !== flowId || change.nodeId !== nodeId) return;
      const hit = cache.get(key);
      if (hit) cache.set(key, { doc: mergeChange(hit.doc, change), at: hit.at });
      setView((prev) => (prev.status === "ready" ? { status: "ready", doc: mergeChange(prev.doc, change) } : prev));
    };
    // AI chat changed this document (components/flow/live.ts): read it again now.
    const onFlowChanged = (e: Event) => {
      const change = (e as CustomEvent<{ flowId?: string; nodeIds?: string[] }>).detail;
      if (!change || change.flowId !== flowId || (change.nodeIds && !change.nodeIds.includes(nodeId))) return;
      void load();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener(DOC_CHANGED_EVENT, onChanged);
    window.addEventListener(FLOW_CHANGED, onFlowChanged);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener(DOC_CHANGED_EVENT, onChanged);
      window.removeEventListener(FLOW_CHANGED, onFlowChanged);
    };
  }, [valid, key, flowId, nodeId, load]);

  const retry = useCallback(() => {
    setView({ status: "loading" });
    void load();
  }, [load]);

  return { view: valid ? view : ({ status: "ready", doc: { exists: false } } as DocView), retry };
}

/* ------------------------------------------------------------------ excerpt */

interface ExcerptLine {
  text: string;
  heading: boolean;
  bullet: boolean;
}

const plain = (s: string) =>
  s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/[*_`~\\]/g, "")
    .replace(/\s+/g, " ")
    .trim();

/**
 * The first lines of a document as plain text, for the card. AI Flow documents open with
 * "# <title>", which the card already shows, so a leading heading that repeats the title is
 * skipped. Code blocks and table rules are left out; list items keep a bullet.
 */
export function excerptLines(markdown: string, title: string, max = 10): ExcerptLine[] {
  const out: ExcerptLine[] = [];
  let fence = false;
  let first = true;
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  for (const raw of togglesAsText(markdown.replace(/\r\n/g, "\n")).split("\n")) {
    if (/^\s*(```|~~~)/.test(raw)) {
      fence = !fence;
      continue;
    }
    const rule = /^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/.test(raw) || /^\s*([-*_])(\s*\1){2,}\s*$/.test(raw);
    if (fence || !raw.trim() || rule) continue;
    const heading = /^\s*#{1,6}\s+/.test(raw);
    const bullet = /^\s*(?:[-*+]|\d+[.)])\s+/.test(raw);
    const text = plain(
      raw
        .replace(/^\s*#{1,6}\s+/, "")
        .replace(/^\s*>\s?/, "")
        .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, "")
        .replace(/^\s*\|/, "")
        .replace(/\|\s*$/, "")
        .replace(/\s*\|\s*/g, " · "),
    );
    if (!text) continue;
    if (first && heading && norm(text) === norm(title)) {
      first = false;
      continue;
    }
    first = false;
    out.push({ text, heading, bullet });
    if (out.length >= max) break;
  }
  return out;
}

export const wordCount = (markdown: string): number =>
  (
    togglesAsText(markdown)
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/[#>*_`~|-]/g, " ")
      .match(/\S+/g) ?? []
  ).length;

/* ------------------------------------------------------------------ the card */

function DocNodeImpl({ id, data, selected }: NodeProps<Node<PlannerDocData, "doc">>) {
  const planner = usePlanner();
  const plannerRef = useRef(planner);
  plannerRef.current = planner;
  const store = useStoreApi();
  const { view, retry } = useDoc(String(data.flowId ?? ""), String(data.nodeId ?? ""));
  const w = data.w ?? 320;
  const h = data.h ?? 220;

  // Enter opens the document when this card is the only thing selected, like double-click.
  useEffect(() => {
    if (!selected) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.repeat) return;
      const t = e.target as HTMLElement | null;
      const typing = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
      if (typing) return;
      if (t?.closest?.("button, a, [role='dialog'], [role='menu']")) return;
      if (store.getState().nodes.filter((n) => n.selected).length !== 1) return;
      e.preventDefault();
      plannerRef.current.openDoc(id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected, id, store]);

  const doc = view.status === "ready" ? view.doc : null;
  const gone = !!doc && !doc.exists;
  const nodeData = doc?.node?.data ?? {};
  const title =
    (typeof nodeData.title === "string" && nodeData.title.trim()) ||
    doc?.flow?.name?.trim() ||
    data.title?.trim() ||
    "Untitled document";
  const markdown = typeof nodeData.markdown === "string" ? nodeData.markdown : "";
  const formatName = typeof nodeData.formatName === "string" ? nodeData.formatName : "";
  const running = nodeData.status === "running";
  const exists = !!doc?.exists;
  const lines = useMemo(() => (exists ? excerptLines(markdown, title) : []), [exists, markdown, title]);
  const words = useMemo(() => (exists ? wordCount(markdown) : 0), [exists, markdown]);
  const when = ago(doc?.flow?.updatedAt);
  const updated = when ? `Updated ${when}` : "";
  const wordsLabel = words > 0 ? `${words.toLocaleString()} word${words === 1 ? "" : "s"}` : "";
  const meta = [updated, wordsLabel].filter(Boolean).join(", ");
  const seq = Number(data.seq);

  // The card is deliberately NOT `position: relative`: the resize handles and connection strips
  // below are absolutely positioned and partly outside the card, so they must take xyflow's node
  // wrapper (same box) as their containing block — otherwise `overflow-hidden` here clips them.
  return (
    <div
      style={{ width: w, height: h }}
      onDoubleClick={(e) => {
        if (gone || (e.target as HTMLElement).closest("button, a")) return;
        e.stopPropagation();
        planner.openDoc(id);
      }}
      role="group"
      aria-label={`Document: ${title}`}
      className={`group flex flex-col overflow-hidden rounded-[16px] border bg-panel text-ink shadow-[0_1px_2px_rgb(0_0_0/0.16),0_5px_14px_rgb(0_0_0/0.15)] dark:bg-[color-mix(in_srgb,var(--panel),var(--raise))] ${
        selected ? "border-acc ring-1 ring-acc" : "border-line2"
      }`}
    >
      <NodeResizer
        minWidth={240}
        minHeight={150}
        isVisible={!!selected && !data.locked}
        onResize={(_, p) => planner.resize(id, p.width, p.height)}
        lineClassName="!border-acc/50"
        handleClassName="!h-2.5 !w-2.5 !rounded-sm !border-2 !border-acc !bg-panel"
      />
      <SideHandles />

      <div className="flex items-start gap-2.5 px-3.5 pb-2 pt-3">
        <span
          aria-hidden
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] ${gone ? "bg-line text-ink3" : "bg-tint text-acc-ink"}`}
        >
          {gone ? <FileX2 className="h-4 w-4" /> : <FileText className="h-4 w-4" />}
        </span>
        <div className="min-w-0 flex-1">
          <div
            title={title}
            className={`line-clamp-2 text-[14px] font-semibold leading-snug ${gone ? "text-ink2 line-through decoration-1" : "text-ink"}`}
          >
            {/* AI Flow writes these words, so only icons the app already has. */}
            <SiteText untrusted>{title}</SiteText>
          </div>
          {!gone && (formatName || running) && (
            <div className="mt-1 flex flex-wrap items-center gap-1">
              {formatName && (
                <span className="max-w-full truncate rounded-full bg-line px-2 py-px text-[11px] font-medium text-ink2 dark:text-ink">
                  {formatName}
                </span>
              )}
              {running && (
                <span className="inline-flex items-center gap-1 rounded-full bg-tint px-2 py-px text-[11px] font-medium text-acc-ink">
                  <Loader2 aria-hidden className="h-3 w-3 animate-spin motion-reduce:animate-none" /> Writing…
                </span>
              )}
            </div>
          )}
        </div>
        {data.locked && (
          <button
            type="button"
            onClick={() => planner.unlock(id)}
            title="Locked. Click to unlock"
            aria-label="Unlock document card"
            className="nodrag -mr-1 shrink-0 rounded-[5px] p-1 text-ink2 hover:bg-line hover:text-ink focus-visible:outline-2 focus-visible:outline-acc"
          >
            <Lock className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-hidden px-3.5 [mask-image:linear-gradient(to_bottom,black_70%,transparent)]">
        {view.status === "loading" && (
          <div role="status" className="space-y-2 pt-1" aria-label="Loading document">
            {[92, 100, 78, 96, 64].map((pct, i) => (
              <div
                key={i}
                style={{ width: `${pct}%` }}
                className="h-2.5 animate-pulse rounded bg-line motion-reduce:animate-none"
              />
            ))}
          </div>
        )}
        {view.status === "error" && (
          <div className="pt-1 text-[12.5px] text-ink2">
            Couldn&apos;t load this document.{" "}
            <button
              type="button"
              onClick={retry}
              className="nodrag inline-flex items-center gap-1 rounded font-medium text-acc-ink hover:underline focus-visible:outline-2 focus-visible:outline-acc"
            >
              <RotateCcw aria-hidden className="h-3 w-3" /> Retry
            </button>
          </div>
        )}
        {gone && (
          <p className="pt-1 text-[12.5px] leading-relaxed text-ink2">
            This document was deleted in AI Flow. The card no longer opens anything.
          </p>
        )}
        {exists &&
          (lines.length ? (
            <div className="space-y-1 pt-0.5 text-[12.5px] leading-snug text-ink2">
              {lines.map((line, i) => (
                <p
                  key={i}
                  className={`${line.heading ? "font-semibold text-ink" : ""} ${line.bullet ? "flex gap-1.5" : ""}`}
                >
                  {line.bullet && (
                    <span aria-hidden className="text-acc-ink">
                      •
                    </span>
                  )}
                  <span className="min-w-0">
                    <SiteText untrusted size={13}>
                      {line.text}
                    </SiteText>
                  </span>
                </p>
              ))}
            </div>
          ) : (
            <p className="pt-1 text-[12.5px] italic text-ink2">Nothing written yet. Open it to start.</p>
          ))}
      </div>

      <div className="flex shrink-0 items-center gap-1.5 border-t border-line px-3 py-2 dark:border-line2">
        {gone ? (
          <>
            <span className="min-w-0 flex-1 truncate text-[11px] text-ink2">Linked document missing</span>
            <button
              type="button"
              onClick={() => planner.remove(id)}
              className="nodrag rn-btn h-[26px] px-2.5"
            >
              Remove card
            </button>
          </>
        ) : (
          <>
            <span title={meta} className="min-w-0 flex-1 truncate text-[11px] text-ink2">
              {meta}
            </span>
            <button
              type="button"
              onClick={() => planner.openDoc(id)}
              className="nodrag rn-btn rn-btn-pri h-[26px] px-2.5"
            >
              Open
            </button>
            {Number.isFinite(seq) && seq > 0 && (
              <Link
                href={`/flow/${seq}`}
                title="Open this document's canvas in AI Flow"
                className="nodrag rn-btn h-[26px] gap-1 px-2"
              >
                AI Flow <ArrowUpRight aria-hidden className="!h-3 !w-3" />
              </Link>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export const DocNode = memo(DocNodeImpl);

export default DocNode;
