import type { BrainEdge, BrainNode } from "@/lib/brain/types";
import { edgeWord, kindMeta } from "./palette";

/**
 * The Brain as a timeline and a list: what its Timeline and List views show, worked out from the
 * same nodes and connections the map draws.
 *
 * Pure: no React, so it's tested on its own.
 */

export interface Joined<N extends BrainNode = BrainNode> {
  node: N;
  /** How this connection reads from the item ("About", "Led to"). */
  word: string;
}

export interface TimelineItem<N extends BrainNode = BrainNode> {
  node: N;
  /** Its day, at local midnight. Items of one day come one after another. */
  day: number;
  /** Its connections, the strongest first. */
  joined: Joined<N>[];
}

/**
 * Text that changes whenever the live map learns something new about an item: what it says, its dates
 * and visits, its connections, or that it's gone.
 */
export function versionOf(id: string, nodes: readonly BrainNode[], edges: readonly BrainEdge[]): string {
  const n = nodes.find((node) => node.id === id);
  const links = edges.filter((e) => e.source === id || e.target === id).map((e) => [e.source, e.target, e.kind].join("\n"));
  return JSON.stringify([n ? [n.label, n.summary, n.href, n.hits, n.createdAt, n.lastSeenAt] : null, links.sort()]);
}

const time = (iso: string): number => {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
};

/** What the user did, newest first, each with what it's connected to. */
export function buildTimeline<N extends BrainNode>(nodes: readonly N[], edges: readonly BrainEdge[]): TimelineItem<N>[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const around = new Map<string, { node: N; word: string; weight: number }[]>();
  const add = (self: string, other: N, word: string, weight: number) =>
    (around.get(self) ?? around.set(self, []).get(self)!).push({ node: other, word, weight });
  for (const e of edges) {
    const source = byId.get(e.source);
    const target = byId.get(e.target);
    // An edge whose other end isn't on the map has nothing to show.
    if (!source || !target || source === target) continue;
    add(source.id, target, edgeWord(e.kind, "out"), e.weight);
    add(target.id, source, edgeWord(e.kind, "in"), e.weight);
  }
  return nodes
    .filter((n) => kindMeta(n.kind).family === "activity")
    .sort((a, b) => time(b.lastSeenAt) - time(a.lastSeenAt) || a.label.localeCompare(b.label))
    .map((node) => ({
      node,
      day: new Date(time(node.lastSeenAt)).setHours(0, 0, 0, 0),
      joined: (around.get(node.id) ?? [])
        .sort((a, b) => b.weight - a.weight || b.node.weight - a.node.weight)
        .map(({ node: other, word }) => ({ node: other, word })),
    }));
}

/** The ids joined to a node, itself included. */
export function joinedTo(id: string | null, edges: readonly Pick<BrainEdge, "source" | "target">[]): ReadonlySet<string> {
  const out = new Set<string>();
  if (!id) return out;
  out.add(id);
  for (const e of edges) {
    if (e.source === id) out.add(e.target);
    else if (e.target === id) out.add(e.source);
  }
  return out;
}

/** The website a node is, or is on, for its icon. null for everything else, whatever its name looks like. */
export function nodeSite(node: Pick<BrainNode, "kind" | "label" | "href">): string | null {
  switch (node.kind) {
    case "site":
    case "property":
    case "domain":
    case "backlinks":
      return node.label;
    case "page":
      return /^https?:\/\//i.test(node.href ?? "") ? node.href : node.label;
    default:
      return null;
  }
}
