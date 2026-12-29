"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, ExternalLink, LoaderCircle, Network, RefreshCw, Trash2 } from "lucide-react";
import type { BrainEdgeKind, BrainNeighbor, BrainNode, BrainNodeDetail } from "@/lib/brain/types";
import { EDGE_ORDER, edgeLabel, kindMeta } from "@/components/brain/palette";
import { nodeSite } from "@/components/brain/rows";
import { fetchJson } from "@/components/brain/useBrainGraph";
import { GraphDrawer, GraphFact as Fact } from "@/components/graph/GraphDrawer";
import { RowActions } from "@/components/actions/RowActions";
import type { RowActionItem } from "@/components/actions/actionItems";
import { SiteIcon, SiteText } from "@/components/v2/SiteIcon";

/**
 * The right-hand drawer for one selected node.
 *
 * It slides OVER the canvas rather than squeezing it: resizing the canvas would re-frame the
 * whole layout every time the user clicks a node, which is exactly the jolt a "living"
 * map should not have. Beside the timeline and the list, it's docked instead. The drawer
 * shell is components/graph/GraphDrawer.
 *
 * Detail is fetched per selection (the graph payload carries no meta and no neighbour list)
 * and the previous request is aborted, so clicking quickly through neighbours never shows a
 * stale drawer. A 404 is a normal outcome — a node can be pruned between the graph poll and
 * the click — and gets its own calm message instead of an error.
 *
 * "Ask AI about this" opens the mini chat with the memory filled in, not sent. Names and
 * summaries can hold other people's words (a page, an AI answer), so it's marked `thirdParty`,
 * and no icon here may make the app contact a site (`untrusted`).
 */

type DetailState =
  | { status: "loading" }
  | { status: "ready"; detail: BrainNodeDetail }
  | { status: "gone" }
  | { status: "error"; message: string };

const fmtDate = (iso: string | null | undefined, full = false): string => {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return full ? d.toLocaleString(undefined, { dateStyle: "full", timeStyle: "short" }) : d.toLocaleDateString(undefined, { dateStyle: "medium" });
};

const isExternal = (href: string): boolean => /^https?:\/\//i.test(href);

/** Where "Open in …" goes, named after the tool rather than the node. */
const openLabel = (node: BrainNode): string => {
  const meta = kindMeta(node.kind);
  if (node.href && isExternal(node.href)) return "Open page";
  return meta.family === "activity" ? `Open in ${meta.label}` : "Open";
};

const memoryItem = (node: BrainNode, connections: number): RowActionItem => ({
  source: "Brain",
  title: node.label,
  fields: [
    ["Kind", kindMeta(node.kind).label],
    ["First seen", fmtDate(node.createdAt)],
    ["Last seen", fmtDate(node.lastSeenAt)],
    ["Seen", `${node.hits.toLocaleString()}×`],
    ["Connections", connections],
  ],
  text: node.summary,
  url: node.href && isExternal(node.href) ? node.href : null,
  thirdParty: true,
});

const Bar = ({ className }: { className: string }) => <div className={`animate-pulse rounded bg-raise motion-reduce:animate-none ${className}`} />;

function Skeleton() {
  return (
    <div className="flex flex-col gap-3.5 px-4 pb-4 pt-2" aria-busy="true" aria-label="Loading details">
      <Bar className="h-5 w-4/5" />
      {[0, 1, 2].map((i) => (
        <Bar key={i} className={`h-3 ${["w-11/12", "w-3/4", "w-1/2"][i]}`} />
      ))}
      <div className="grid grid-cols-2 gap-2">
        {[0, 1, 2, 3].map((i) => (
          <Bar key={i} className="h-9" />
        ))}
      </div>
    </div>
  );
}

const Note = ({ title, children }: { title?: string; children: React.ReactNode }) => (
  <div className="flex flex-col items-center gap-2 px-6 py-12 text-center text-ink2">
    {title && <p className="text-[14px] font-semibold leading-5 text-ink">{title}</p>}
    {children}
  </div>
);

export function BrainPanel({
  nodeId,
  version = "",
  fallback,
  bottom,
  docked,
  onClose,
  onNavigate,
  onForgotten,
}: {
  nodeId: string | null;
  /** Changes when the live map learns something new about the node (rows.ts versionOf). */
  version?: string;
  /** What the graph already knows about the node, shown while the detail loads. */
  fallback: BrainNode | null;
  /** How far it stays above the map's bottom edge, in px. */
  bottom: number;
  /** Beside the timeline or the list, not over the map. */
  docked: boolean;
  onClose: () => void;
  onNavigate: (node: BrainNode) => void;
  /** Called after the server forgot the node, so the map can drop it. */
  onForgotten?: (id: string) => void;
}) {
  const [loaded, setLoaded] = useState<{ id: string; state: DetailState } | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [forget, setForget] = useState<"idle" | "confirm" | "busy" | "error">("idle");
  const open = nodeId !== null;
  // The last node shown stays rendered while the drawer slides out, instead of emptying first.
  const [shownId, setShownId] = useState<string | null>(nodeId);
  if (nodeId !== null && nodeId !== shownId) setShownId(nodeId);

  // Loaded when it's picked (or tried again), and checked again whenever the map learns something new
  // about it. The result it came from can be deleted while it's open, and what was deleted must not
  // stay on screen, not even when that check fails. Until it answers, nothing changes: the text stays
  // expanded and an open question stays open.
  const asked = useRef<{ id: string | null; attempt: number }>({ id: null, attempt: 0 });
  useEffect(() => {
    const checking = asked.current.id === nodeId && asked.current.attempt === attempt;
    asked.current = { id: nodeId, attempt };
    if (!nodeId) return;
    const ctl = new AbortController();
    if (!checking) {
      setLoaded({ id: nodeId, state: { status: "loading" } });
      setExpanded(false);
      setForget("idle");
    }
    fetchJson<BrainNodeDetail>(`/api/brain/node/${encodeURIComponent(nodeId)}`, { signal: ctl.signal })
      .then((detail) => setLoaded({ id: nodeId, state: { status: "ready", detail } }))
      .catch((e: Error & { status?: number }) => {
        if (e.name === "AbortError") return;
        setLoaded({
          id: nodeId,
          state: e.status === 404 ? { status: "gone" } : { status: "error", message: e.message || "Could not load this node" },
        });
      });
    return () => ctl.abort();
  }, [nodeId, attempt, version]);

  // Keyed by id so a fresh selection never renders the previous node's detail for a frame.
  const state: DetailState = loaded && loaded.id === shownId ? loaded.state : { status: "loading" };
  const node: BrainNode | null = state.status === "ready" ? state.detail : fallback;

  const groups = useMemo(() => {
    if (state.status !== "ready") return [];
    const map = new Map<BrainEdgeKind, BrainNeighbor[]>();
    for (const n of state.detail.neighbors) {
      const list = map.get(n.edgeKind) ?? [];
      list.push(n);
      map.set(n.edgeKind, list);
    }
    return EDGE_ORDER.filter((k) => map.has(k)).map((k) => ({
      kind: k,
      items: (map.get(k) ?? []).sort((a, b) => b.edgeWeight - a.edgeWeight || b.weight - a.weight),
    }));
  }, [state]);

  // The button that asked is gone. Cancel takes the focus, never the one that deletes.
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (forget === "confirm") cancelRef.current?.focus();
  }, [forget]);

  const meta = node ? kindMeta(node.kind) : null;
  const connections = !node ? 0 : state.status === "ready" ? Math.max(state.detail.neighbors.length, node.degree) : node.degree;
  const linkMapHref =
    node?.kind === "page" && node.href && state.status === "ready" && state.detail.neighbors.some((n) => n.kind === "ilinks")
      ? `/seo/internal-links?${new URLSearchParams({ tab: "map", page: node.href })}`
      : null;
  const summary = node?.summary?.trim() || "";
  const site = node ? nodeSite(node) : null;
  const address = node?.href && isExternal(node.href) ? node.href : null;

  return (
    <GraphDrawer
      open={open}
      show={shownId !== null}
      label="Node details"
      color={meta?.color ?? "var(--line2)"}
      badge={meta ? { label: meta.label, shape: meta.shape } : { label: "Memory" }}
      actions={node && state.status === "ready" ? <RowActions alwaysVisible item={() => memoryItem(node, connections)} /> : null}
      bottom={bottom}
      docked={docked}
      onClose={onClose}
    >
      {state.status === "gone" ? (
        <Note title="This memory is gone">
          <p>It was removed from your brain after this map loaded, so there is nothing left to show here.</p>
        </Note>
      ) : state.status === "error" ? (
        <Note>
          <p role="alert">{state.message}</p>
          <button type="button" onClick={() => setAttempt((a) => a + 1)} className="rn-btn">
            <RefreshCw aria-hidden /> Try again
          </button>
        </Note>
      ) : !node ? (
        <Skeleton />
      ) : (
        <div className="flex flex-col gap-3.5 px-4 pb-4 pt-1">
          <div className="flex flex-col gap-1">
            <h2 className="text-[14px] font-semibold leading-5 text-ink [overflow-wrap:anywhere]">
              {site && !address ? <SiteIcon site={site} untrusted className="mr-1.5" /> : null}
              {site ? node.label : <SiteText untrusted>{node.label}</SiteText>}
            </h2>
            {address && (
              <p className="flex items-start gap-1.5 font-mono text-[11px] leading-4 text-ink2">
                <SiteIcon site={address} size={14} untrusted className="mt-px" />
                <span className="min-w-0 [overflow-wrap:anywhere]">{address}</span>
              </p>
            )}
            {summary ? (
              <div>
                <p className={`whitespace-pre-line leading-[18px] text-ink2 [overflow-wrap:anywhere] ${expanded ? "" : "line-clamp-4"}`}>
                  <SiteText untrusted>{summary}</SiteText>
                </p>
                {summary.length > 220 && (
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => setExpanded((v) => !v)}
                    className="mt-1 cursor-pointer rounded-sm font-medium text-acc-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc"
                  >
                    {expanded ? "Show less" : "Show more"}
                  </button>
                )}
              </div>
            ) : state.status === "loading" ? (
              <Bar className="mt-1 h-3 w-3/4" />
            ) : null}
          </div>

          <dl className="grid grid-cols-2 gap-x-3 gap-y-2.5">
            <Fact label="First seen" value={fmtDate(node.createdAt)} title={fmtDate(node.createdAt, true)} />
            <Fact label="Last seen" value={fmtDate(node.lastSeenAt)} title={fmtDate(node.lastSeenAt, true)} />
            <Fact label="Seen" value={`${node.hits.toLocaleString()}×`} />
            <Fact label="Connections" value={connections.toLocaleString()} />
          </dl>

          <div className="flex flex-col gap-2">
            {node.href &&
              (isExternal(node.href) ? (
                <a href={node.href} target="_blank" rel="noopener noreferrer" className="rn-btn rn-btn-pri w-full">
                  <ExternalLink aria-hidden /> {openLabel(node)}
                </a>
              ) : (
                <Link href={node.href} className="rn-btn rn-btn-pri w-full">
                  <ArrowUpRight aria-hidden /> {openLabel(node)}
                </Link>
              ))}

            {/* A page an internal-link map named (an orphan, a page worth linking to): its place on
                that map, with its details open. Pages no map named have nowhere to go there. */}
            {linkMapHref && (
              <Link href={linkMapHref} className="rn-btn w-full">
                <Network aria-hidden /> See it on the link map
              </Link>
            )}

            {/* Forgetting is the user's right over their own history. Two steps, because it
                cannot be undone, and the text is also removed from what AI chat can recall. */}
            {forget === "confirm" || forget === "busy" ? (
              <div
                role="alertdialog"
                aria-label="Forget this for good?"
                className="flex flex-wrap items-center justify-between gap-2"
                onKeyDown={(e) => {
                  if (e.key !== "Escape" || forget === "busy") return;
                  // Only the question closes. The panel leaves an Escape that's already been used alone.
                  e.preventDefault();
                  setForget("idle");
                }}
              >
                <span className="text-ink2">Forget this for good?</span>
                <span className="flex gap-1.5">
                  <button ref={cancelRef} type="button" onClick={() => setForget("idle")} disabled={forget === "busy"} className="rn-btn rn-btn-sm">
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={forget === "busy"}
                    onClick={async () => {
                      setForget("busy");
                      try {
                        const res = await fetch(`/api/brain/node/${encodeURIComponent(node.id)}`, { method: "DELETE" });
                        if (!res.ok && res.status !== 404) throw new Error(String(res.status));
                        setForget("idle");
                        onForgotten?.(node.id);
                      } catch {
                        setForget("error");
                      }
                    }}
                    className="rn-btn rn-btn-sm rn-btn-danger"
                  >
                    {forget === "busy" && <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden />}
                    Forget
                  </button>
                </span>
              </div>
            ) : (
              <div className="flex items-center justify-end gap-2">
                {forget === "error" && (
                  <span role="alert" className="mr-auto text-ink">
                    Couldn&rsquo;t forget it. Try again.
                  </span>
                )}
                <button type="button" onClick={() => setForget("confirm")} className="rn-btn rn-btn-quiet rn-btn-sm">
                  <Trash2 aria-hidden /> Forget this
                </button>
              </div>
            )}
          </div>

          <div className="flex flex-col gap-2">
            <h3 className="font-semibold text-ink">Connected to</h3>
            {state.status === "loading" ? (
              [0, 1, 2, 3].map((i) => <Bar key={i} className="h-7" />)
            ) : !groups.length ? (
              <p className="text-ink2">No connections yet. They form as you keep working.</p>
            ) : (
              groups.map((g) => (
                <div key={g.kind}>
                  <p className="mb-0.5 flex items-center gap-1.5 text-[11px] text-ink2">
                    {edgeLabel(g.kind)}
                    <span className="text-ink3">{g.items.length}</span>
                  </p>
                  <ul>
                    {g.items.slice(0, 40).map((n) => {
                      const nm = kindMeta(n.kind);
                      const at = nodeSite(n);
                      return (
                        <li key={`${g.kind}-${n.direction}-${n.id}`}>
                          <button type="button" onClick={() => onNavigate(n)} title={n.label} className="rn-pop-item -mx-2 min-h-7! w-[calc(100%+16px)]! px-2! py-1!">
                            <span
                              aria-hidden
                              className={`size-2 shrink-0 ${nm.shape === "square" ? "rounded-[2px]" : "rounded-full"}`}
                              style={{ background: nm.color }}
                            />
                            {at && <SiteIcon site={at} size={14} untrusted />}
                            <span className="min-w-0 flex-1 truncate">{at ? n.label : <SiteText untrusted>{n.label}</SiteText>}</span>
                            <span className="shrink-0 text-[11px] text-ink3">{nm.label}</span>
                          </button>
                        </li>
                      );
                    })}
                    {g.items.length > 40 && <li className="py-1 text-[11px] text-ink2">and {g.items.length - 40} more</li>}
                  </ul>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </GraphDrawer>
  );
}
