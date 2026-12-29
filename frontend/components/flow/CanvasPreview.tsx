"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { createQueue } from "./queue";
import type { FlowNodeData, NodeKind } from "./types";

/**
 * A small drawing of a document's canvas for the list's Canvases view: each card where it really is, at
 * its real size and coloured by kind, with its connections.
 *
 * The list only has each document's number of cards. So a preview reads its document when it comes into
 * view, three at a time, and keeps the result until the document changes.
 */

export const KINDS: { label: string; tone: string; kinds: NodeKind[]; words: [string, string] }[] = [
  { label: "Research", tone: "var(--s1)", kinds: ["research"], words: ["research", "research"] },
  { label: "Outline", tone: "var(--s2)", kinds: ["outline"], words: ["outline", "outlines"] },
  { label: "Documents", tone: "var(--s3)", kinds: ["content"], words: ["document", "documents"] },
  { label: "Social posts", tone: "var(--s4)", kinds: ["social"], words: ["social post", "social posts"] },
  { label: "Notes, shapes and images", tone: "var(--s5)", kinds: ["note", "shape", "text", "sticky", "icon", "draw", "image"], words: ["note, shape or image", "notes, shapes and images"] },
];
const groupOf = (kind: NodeKind) => Math.max(0, KINDS.findIndex((k) => k.kinds.includes(kind)));

/** About how big each kind is, for a card whose size was never saved. */
const SIZE: Partial<Record<NodeKind, [number, number]>> = {
  content: [380, 620],
  social: [320, 260],
  research: [300, 220],
  outline: [300, 200],
  note: [240, 130],
  text: [220, 40],
  sticky: [180, 180],
  icon: [64, 64],
  image: [280, 200],
};

interface SavedNode {
  id: string;
  position?: { x?: number; y?: number };
  measured?: { width?: number; height?: number };
  data?: Partial<FlowNodeData>;
}

interface Drawing {
  box: { x: number; y: number; w: number; h: number };
  cards: { id: string; x: number; y: number; w: number; h: number; tone: string }[];
  lines: string[];
  /** "1 research, 1 document, 2 social posts" */
  words: string;
}

function draw(nodes: SavedNode[], edges: { source: string; target: string }[]): Drawing {
  const counts = KINDS.map(() => 0);
  const cards = nodes.map((n) => {
    const kind = n.data?.kind ?? "content";
    const unwritten = (kind === "content" || kind === "social") && n.data?.markdown === undefined;
    const [w, full] = SIZE[kind] ?? [150, 120];
    // A document or post with no text yet is only its header.
    const h = unwritten ? 90 : full;
    const group = groupOf(kind);
    counts[group] += 1;
    return {
      id: n.id,
      x: Number(n.position?.x) || 0,
      y: Number(n.position?.y) || 0,
      w: Math.max(8, Number(n.measured?.width ?? n.data?.w) || w),
      h: Math.max(8, Number(n.measured?.height ?? n.data?.h) || h),
      tone: KINDS[group].tone,
    };
  });
  const left = Math.min(...cards.map((c) => c.x));
  const top = Math.min(...cards.map((c) => c.y));
  const at = new Map(cards.map((c) => [c.id, c]));
  return {
    box: { x: left, y: top, w: Math.max(...cards.map((c) => c.x + c.w)) - left, h: Math.max(...cards.map((c) => c.y + c.h)) - top },
    cards,
    lines: edges.flatMap((e) => {
      const a = at.get(e.source);
      const b = at.get(e.target);
      if (!a || !b) return [];
      const [x1, y1, x2, y2] = [a.x + a.w, a.y + a.h / 2, b.x, b.y + b.h / 2];
      const bend = Math.max(40, Math.abs(x2 - x1) / 2);
      return [`M${x1} ${y1}C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`];
    }),
    words: counts.map((n, i) => (n ? `${n} ${KINDS[i].words[n === 1 ? 0 : 1]}` : "")).filter(Boolean).join(", "),
  };
}

/** null: an empty canvas. Kept per document and the time it last changed. */
const drawn = new Map<string, Drawing | null>();
/** Documents being read now, so a preview that closes and opens again waits for the same one. */
const reading = new Map<string, Promise<void>>();

const inTurn = createQueue(3);

/** Reads a document and keeps its drawing. Rejects if it can't be read, so it can be tried again. */
function read(id: string, key: string): Promise<void> {
  const already = reading.get(key);
  if (already) return already;
  const job = inTurn(async () => {
    const res = await fetch(`/api/flow?id=${encodeURIComponent(id)}`);
    if (!res.ok) throw new Error("preview");
    const { flow } = (await res.json()) as { flow: { nodes?: SavedNode[]; edges?: { source: string; target: string }[] } };
    drawn.set(key, flow.nodes?.length ? draw(flow.nodes, flow.edges ?? []) : null);
  }).finally(() => reading.delete(key));
  reading.set(key, job);
  return job;
}

export function CanvasPreview({ id, version }: { id: string; version: string }) {
  const key = `${id} ${version}`;
  const ref = useRef<HTMLDivElement>(null);
  const [, redraw] = useState(0);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || drawn.has(key)) return;
    let gone = false;
    const seen = new IntersectionObserver(
      (entries) => {
        // One update can say "not in view" and then "in view": any of them counts, not only the first.
        if (!entries.some((entry) => entry.isIntersecting)) return;
        seen.disconnect();
        read(id, key)
          .then(() => {
            if (!gone) redraw((n) => n + 1);
          })
          .catch(() => {
            if (!gone) setFailed(key);
          });
      },
      { rootMargin: "200px" },
    );
    seen.observe(el);
    return () => {
      gone = true;
      seen.disconnect();
    };
  }, [id, key]);

  const drawing = drawn.get(key);
  return (
    <div
      ref={ref}
      className="flex h-[140px] items-center justify-center bg-bg bg-[radial-gradient(var(--dots)_1px,transparent_1px)] bg-[size:18px_18px] p-3.5 text-[11px] text-ink2"
    >
      {drawing ? (
        <svg
          role="img"
          aria-label={drawing.words}
          viewBox={`${drawing.box.x} ${drawing.box.y} ${drawing.box.w} ${drawing.box.h}`}
          className="h-full w-full overflow-visible"
        >
          {drawing.lines.map((d, i) => (
            <path key={i} d={d} fill="none" stroke="var(--ink3)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          ))}
          {drawing.cards.map((c) => (
            <rect key={c.id} x={c.x} y={c.y} width={c.w} height={c.h} rx={Math.min(16, c.w / 8, c.h / 8)} fill={c.tone} />
          ))}
        </svg>
      ) : drawing === null ? (
        "Empty canvas"
      ) : failed === key ? (
        "Couldn’t draw this canvas"
      ) : (
        <Loader2 role="status" aria-label="Drawing this canvas" className="h-4 w-4 animate-spin text-ink3 motion-reduce:animate-none" />
      )}
    </div>
  );
}
