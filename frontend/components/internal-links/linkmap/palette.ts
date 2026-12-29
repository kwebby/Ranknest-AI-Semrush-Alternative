import { CornerUpRight, File, FileX, House, Link2Off, Network, SearchX, Unlink, type LucideIcon } from "lucide-react";
import type { StatusTone } from "@/components/v2/StatusMark";
import type { LinkMapKind } from "@/lib/internal-links/linkmap";

/**
 * The link map's colour language: one of the design's chart colours per kind. Orphans, broken pages
 * and redirects also have a ring of their own, and every kind is always named beside its colour, so
 * nothing depends on colour alone.
 *
 * Colours are theme tokens. The graph reads their values itself (components/graph/engine.ts).
 *
 * Pure data + icons — safe on client and server.
 */

export interface LinkKindMeta {
  label: string;
  /** What the kind means, for the chip's tooltip and the details panel. */
  hint: string;
  icon: LucideIcon;
  color: string;
  /** The mark beside its name, where the kind is a verdict. */
  tone: StatusTone;
  /** A problem the user can fix (the chip row groups these). */
  problem: boolean;
}

export const LINK_KIND_META: Record<LinkMapKind, LinkKindMeta> = {
  home: { label: "Homepage", hint: "Where click depth is counted from", icon: House, color: "var(--acc)", tone: "ok", problem: false },
  hub: { label: "Hub", hint: "High internal authority — the pages that pass the most link equity", icon: Network, color: "var(--s3)", tone: "ok", problem: false },
  page: { label: "Page", hint: "Linked from enough pages in their body text", icon: File, color: "var(--s1)", tone: "ok", problem: false },
  weak: { label: "Weakly linked", hint: "Fewer than 3 in-content links point here", icon: Link2Off, color: "var(--s4)", tone: "mid", problem: true },
  orphan: { label: "Orphan", hint: "Indexed, but no page links to it in its body text", icon: Unlink, color: "var(--s5)", tone: "bad", problem: true },
  redirect: { label: "Redirect", hint: "The address redirects somewhere else", icon: CornerUpRight, color: "var(--s2)", tone: "mid", problem: true },
  broken: { label: "Broken", hint: "Returned an error, or could not be fetched", icon: FileX, color: "var(--ink)", tone: "bad", problem: true },
  noindex: { label: "Not indexed", hint: "Google has not indexed this page", icon: SearchX, color: "var(--ink3)", tone: "off", problem: true },
};

export const linkKindColor = (kind: LinkMapKind): string => LINK_KIND_META[kind].color;

/**
 * The ring drawn round the pages that need a different fix, so they differ by more than colour:
 * an orphan has a solid ring, a broken page a dashed one, a redirect a dotted one.
 */
export const LINK_KIND_RING: Partial<Record<LinkMapKind, "solid" | "dashed" | "dotted">> = { orphan: "solid", broken: "dashed", redirect: "dotted" };

/** kind → colour and kind → name, in the shape the engine wants. */
export const LINK_MAP_COLORS: Record<string, string> = Object.fromEntries(Object.entries(LINK_KIND_META).map(([kind, meta]) => [kind, meta.color]));
export const LINK_MAP_LABELS: Record<string, string> = Object.fromEntries(Object.entries(LINK_KIND_META).map(([kind, meta]) => [kind, meta.label]));

/** How the hover card names a neighbour, seen from the hovered page. */
export const LINK_LABELS: Record<string, string> = {
  "content:out": "Links to",
  "content:in": "Linked from",
  "boilerplate:out": "Nav link to",
  "boilerplate:in": "Nav link from",
};
