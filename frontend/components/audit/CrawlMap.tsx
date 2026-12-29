"use client";

import { useMemo, useState } from "react";
import { Key, MARK, moveBetweenMarks, useTip, useWidth } from "@/components/reports/kit";
import type { LinkGraph, LinkGraphNode } from "@/lib/audit/types";
import { BUCKET_LABELS } from "./AuditParts";
import { clickBands, layoutBands, pathOf } from "./pageMap";
import { BUCKETS, BUCKET_FILL, loadsNormally, pluralOf } from "./reportParts";
import { useReport } from "./reportState";

/**
 * The crawl graph (the crawled pages and the links between them), drawn two ways:
 *
 *   NetworkMap  linked pages pull together, so hubs end up in the middle
 *   ClickMap    a row of pages for each click from the homepage
 *
 * In both, a bigger dot has a higher Link Score, pointing at a dot traces its links, and picking it
 * shows its page in the details panel. The whole map is one Tab stop: the arrow keys move between
 * pages, and Enter picks one.
 */

export function NoGraph() {
  return <p className="py-10 text-center text-xs text-ink2">No crawl graph. Run a live audit to map internal links.</p>;
}

export function BucketKeys() {
  const { report } = useReport();
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {BUCKETS.filter((b) => report.buckets[b] > 0).map((bucket) => (
        <span key={bucket} className="inline-flex items-center gap-1.5 whitespace-nowrap text-[11px] text-ink2">
          {loadsNormally(bucket) ? (
            <Key color={BUCKET_FILL[bucket]} shape="dot">
              {BUCKET_LABELS[bucket]}
            </Key>
          ) : (
            <>
              <span aria-hidden className="size-[10px] rounded-full border-[1.5px] border-dashed border-ink" style={{ backgroundColor: BUCKET_FILL[bucket] }} />
              {BUCKET_LABELS[bucket]}
            </>
          )}
        </span>
      ))}
    </span>
  );
}

function useGraph(graph: LinkGraph) {
  const { picked, pick, pageByUrl } = useReport();
  const { nodes, edges } = graph;
  /** How many of the graph's links each page has in and out, and the pages they join it to. */
  const links = useMemo(() => {
    const out = nodes.map(() => ({ in: 0, out: 0, near: new Set<number>() }));
    for (const e of edges) {
      if (!out[e.s] || !out[e.t]) continue;
      out[e.s].out += 1;
      out[e.t].in += 1;
      out[e.s].near.add(e.t);
      out[e.t].near.add(e.s);
    }
    return out;
  }, [nodes, edges]);
  /** The nine strongest pages are named. */
  const named = useMemo(() => new Set(nodes.map((_, i) => i).sort((a, b) => nodes[b].score - nodes[a].score).slice(0, 9)), [nodes]);
  const chosen = picked?.kind === "page" ? nodes.findIndex((n) => n.id === picked.url) : -1;
  return {
    links,
    named,
    chosen,
    choose: (i: number) => {
      if (pageByUrl.has(nodes[i].id)) pick({ kind: "page", url: nodes[i].id });
    },
    about: (node: LinkGraphNode, i: number) => {
      const page = pageByUrl.get(node.id);
      const inbound = page?.inbound ?? links[i].in;
      const outbound = page?.outbound ?? links[i].out;
      return {
        tip: {
          title: pathOf(node.id),
          rows: [
            ["Link Score", String(node.score)],
            ["Links in", inbound.toLocaleString("en-US")],
            ["Links out", outbound.toLocaleString("en-US")],
            ["Depth", String(node.depth)],
            ["Status", BUCKET_LABELS[node.bucket]],
          ] as [string, string][],
        },
        label: `${pathOf(node.id)}, Link Score ${node.score}, ${pluralOf(inbound, "link", "links")} in, ${BUCKET_LABELS[node.bucket]}`,
      };
    },
  };
}

const short = (url: string, most = 24): string => {
  const path = pathOf(url);
  return path.length > most ? `${path.slice(0, most - 1)}…` : path;
};

/* ---------------------------------------------------------- by network */

const W = 820;

/**
 * Fruchterman–Reingold-ish layout of the crawl graph, seeded on a depth spiral so runs are
 * deterministic, then rescaled to the 5th–95th percentile box so a few stragglers can't shrink the
 * whole map.
 */
function networkLayout({ nodes, edges }: LinkGraph, height: number): { x: number; y: number }[] {
  const n = nodes.length;
  if (!n) return [];
  const maxDepth = Math.max(1, ...nodes.map((node) => Math.min(node.depth, 6)));
  const pos = nodes.map((node, i) => {
    const depth = Math.min(node.depth, 6);
    const angle = 2.39996323 * i;
    const radius = depth === 0 ? 0 : (depth / maxDepth) * (Math.min(W, height) / 2 - 50);
    return {
      x: W / 2 + radius * Math.cos(angle) + ((i % 7) - 3),
      y: height / 2 + radius * Math.sin(angle) + ((i % 5) - 2),
    };
  });
  const k = 0.95 * Math.sqrt((W * height) / n);
  const iterations = n > 180 ? 90 : 150;

  for (let it = 0; it < iterations; it++) {
    const cool = 1 - it / iterations;
    const disp = pos.map(() => ({ x: 0, y: 0 }));

    for (let a = 0; a < n; a++)
      for (let b = a + 1; b < n; b++) {
        let dx = pos[a].x - pos[b].x;
        let dy = pos[a].y - pos[b].y;
        const dist = Math.hypot(dx, dy) || 0.01;
        const force = (k * k) / dist;
        dx = (dx / dist) * force;
        dy = (dy / dist) * force;
        disp[a].x += dx;
        disp[a].y += dy;
        disp[b].x -= dx;
        disp[b].y -= dy;
      }

    for (const edge of edges) {
      const source = pos[edge.s];
      const target = pos[edge.t];
      if (!source || !target) continue;
      let dx = source.x - target.x;
      let dy = source.y - target.y;
      const dist = Math.hypot(dx, dy) || 0.01;
      const force = (dist * dist) / k;
      dx = (dx / dist) * force;
      dy = (dy / dist) * force;
      disp[edge.s].x -= dx;
      disp[edge.s].y -= dy;
      disp[edge.t].x += dx;
      disp[edge.t].y += dy;
    }

    const maxStep = 28 * cool + 2;
    for (let i = 0; i < n; i++) {
      disp[i].x += (W / 2 - pos[i].x) * 0.04;
      disp[i].y += (height / 2 - pos[i].y) * 0.04;
      const len = Math.hypot(disp[i].x, disp[i].y) || 0.01;
      const step = Math.min(len, maxStep);
      pos[i].x += (disp[i].x / len) * step;
      pos[i].y += (disp[i].y / len) * step;
      pos[i].x = Math.max(20, Math.min(W - 20, pos[i].x));
      pos[i].y = Math.max(20, Math.min(height - 20, pos[i].y));
    }
  }

  const xs = pos.map((p) => p.x).sort((a, b) => a - b);
  const ys = pos.map((p) => p.y).sort((a, b) => a - b);
  const percentile = (arr: number[], t: number) => arr[Math.min(arr.length - 1, Math.max(0, Math.floor(t * (arr.length - 1))))];
  const x0 = percentile(xs, 0.05);
  const x1 = percentile(xs, 0.95);
  const y0 = percentile(ys, 0.05);
  const y1 = percentile(ys, 0.95);
  const scale = Math.min((W - 80) / Math.max(60, x1 - x0), (height - 80) / Math.max(60, y1 - y0));
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  return pos.map((p) => ({
    x: Math.max(10, Math.min(W - 10, W / 2 + (p.x - cx) * scale)),
    y: Math.max(10, Math.min(height - 10, height / 2 + (p.y - cy) * scale)),
  }));
}

interface Label {
  node: number;
  x: number;
  y: number;
  anchor: "start" | "middle" | "end";
}

/**
 * Where each name goes: above its dot, or below, right or left of it, wherever it doesn't cover a name
 * already placed. A name with no free place is left out (pointing at its dot still shows it).
 */
function placeLabels(order: readonly number[], at: (node: number) => { x: number; y: number; r: number; text: string }, height: number): Label[] {
  const placed: { left: number; right: number; top: number; bottom: number }[] = [];
  const out: Label[] = [];
  for (const node of order) {
    const { x, y, r, text } = at(node);
    const wide = text.length * 6.2;
    const places: Omit<Label, "node">[] = [
      { x, y: y - r - 4, anchor: "middle" },
      { x, y: y + r + 12, anchor: "middle" },
      { x: x + r + 4, y: y + 4, anchor: "start" },
      { x: x - r - 4, y: y + 4, anchor: "end" },
    ];
    for (const place of places) {
      const left = place.anchor === "start" ? place.x : place.anchor === "end" ? place.x - wide : place.x - wide / 2;
      const box = { left, right: left + wide, top: place.y - 11, bottom: place.y + 3 };
      if (box.left < 0 || box.right > W || box.top < 0 || box.bottom > height) continue;
      if (placed.some((p) => box.left < p.right + 4 && box.right + 4 > p.left && box.top < p.bottom && box.bottom > p.top)) continue;
      placed.push(box);
      out.push({ node, ...place });
      break;
    }
  }
  return out;
}

export function NetworkMap({ graph, height = 440 }: { graph: LinkGraph; height?: number }) {
  const { nodes, edges } = graph;
  const { links, named, chosen, choose, about } = useGraph(graph);
  const tip = useTip();
  const [hover, setHover] = useState<number | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const positions = useMemo(() => networkLayout(graph, height), [graph, height]);
  if (!nodes.length) return <NoGraph />;

  // What's pointed at, then what has the keyboard focus, then what's picked.
  const lit = hover ?? focused ?? (chosen >= 0 ? chosen : null);
  const entry = chosen >= 0 ? chosen : 0;
  const radiusOf = (node: LinkGraphNode) => 4 + (Math.max(0, Math.min(100, node.score)) / 100) * 8;
  // The traced page's name is placed first, so there's always room for it.
  const strongest = [...named].filter((i) => i !== lit);
  const labels = placeLabels(lit === null ? strongest : [lit, ...strongest], (i) => ({ ...positions[i], r: radiusOf(nodes[i]), text: short(nodes[i].id) }), height);
  return (
    <div ref={tip.box} role="group" aria-label={`Crawl map: ${pluralOf(nodes.length, "page", "pages")} and ${pluralOf(edges.length, "internal link", "internal links")}`} onKeyDown={moveBetweenMarks} className="relative">
      <svg viewBox={`0 0 ${W} ${height}`} className="block h-auto max-h-[520px] w-full">
        <g aria-hidden>
          {edges.map((edge, i) => {
            const source = positions[edge.s];
            const target = positions[edge.t];
            if (!source || !target) return null;
            const on = lit !== null && (lit === edge.s || lit === edge.t);
            return (
              <line
                key={i}
                x1={source.x}
                y1={source.y}
                x2={target.x}
                y2={target.y}
                stroke={on ? "var(--acc)" : "var(--line2)"}
                strokeWidth={on ? 1.5 : 0.75}
                strokeOpacity={lit === null ? 0.5 : on ? 0.9 : 0.12}
              />
            );
          })}
        </g>
        {nodes.map((node, i) => {
          const p = positions[i];
          if (!p) return null;
          const info = about(node, i);
          const show = tip.on(info.tip);
          const r = radiusOf(node);
          return (
            <g
              key={node.id}
              role="button"
              data-mark
              tabIndex={i === entry ? 0 : -1}
              aria-label={info.label}
              aria-pressed={i === chosen}
              opacity={lit === null || lit === i || links[lit].near.has(i) ? 1 : 0.3}
              onPointerEnter={(e) => {
                setHover(i);
                show.onPointerEnter(e);
              }}
              onPointerLeave={() => {
                setHover(null);
                show.onPointerLeave();
              }}
              onFocus={(e) => {
                setFocused(i);
                show.onFocus(e);
              }}
              onBlur={() => {
                setFocused(null);
                show.onBlur();
              }}
              onClick={() => choose(i)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" && e.key !== " ") return;
                e.preventDefault();
                choose(i);
              }}
              className="cursor-pointer outline-none"
            >
              {focused === i && <circle cx={p.x} cy={p.y} r={r + 4} fill="none" stroke="var(--acc)" strokeWidth={2} />}
              {/* A wider circle to point at: the smallest dots are 8 px across. */}
              <circle cx={p.x} cy={p.y} r={Math.max(r, 8)} fill="transparent" />
              <circle
                cx={p.x}
                cy={p.y}
                r={r}
                fill={BUCKET_FILL[node.bucket]}
                stroke={i === chosen || i === lit || !loadsNormally(node.bucket) ? "var(--ink)" : "var(--panel)"}
                strokeWidth={i === chosen ? 2.5 : 1.25}
                strokeDasharray={loadsNormally(node.bucket) || i === chosen ? undefined : "2.5 2"}
              />
            </g>
          );
        })}
        {/* After the dots, so no dot covers a name. */}
        <g aria-hidden pointerEvents="none">
          {labels.map(({ node, x, y, anchor }) => (
            <text
              key={nodes[node].id}
              x={x}
              y={y}
              textAnchor={anchor}
              fontSize={11}
              fontWeight={500}
              fill="var(--ink)"
              stroke="var(--panel)"
              strokeWidth={3}
              paintOrder="stroke"
              opacity={lit === null || lit === node || links[lit].near.has(node) ? 1 : 0.35}
            >
              {short(nodes[node].id)}
            </text>
          ))}
        </g>
      </svg>
      {tip.card}
    </div>
  );
}

/* ----------------------------------------------------------- by clicks */

const CELL = 30;
const LEFT = 104;
/** Cells a named page takes, so its name has room beside its dot. */
const WIDE = 6;

export function ClickMap({
  graph,
  fades,
}: {
  graph: LinkGraph;
  /** Pages to fade, such as the ones a filter leaves out. */
  fades?: (url: string) => boolean;
}) {
  const { nodes, edges } = graph;
  const { report, lit: issue, isLit, pageByUrl } = useReport();
  const { links, named, chosen, choose, about } = useGraph(graph);
  const tip = useTip();
  const [box, width] = useWidth();
  const [over, setOver] = useState<number | null>(null);
  const { byLinks, bands } = useMemo(() => clickBands(graph, report.pages.length), [graph, report.pages.length]);
  const perRow = Math.max(WIDE, Math.floor((width - LEFT) / CELL));
  const { spots, tops, height } = useMemo(
    () => layoutBands(bands, (i) => nodes[i].score, named, { perRow, cell: CELL, left: LEFT, wide: WIDE }),
    [bands, nodes, named, perRow],
  );
  if (!nodes.length) return <NoGraph />;

  const lit = over ?? (chosen >= 0 ? chosen : null);
  const curve = (from: number, to: number) => {
    const a = spots.get(from);
    const b = spots.get(to);
    if (!a || !b) return "";
    const middle = (a.y + b.y) / 2;
    // Pages in one row: bend the line below it, or it would run through the dots between them.
    return a.y === b.y
      ? `M${a.x} ${a.y}Q${(a.x + b.x) / 2} ${a.y + 26} ${b.x} ${b.y}`
      : `M${a.x} ${a.y}C${a.x} ${middle} ${b.x} ${middle} ${b.x} ${b.y}`;
  };
  // In reading order, so the arrow keys move along the rows.
  const order = bands.flatMap((band) => [...band.nodes].sort((a, b) => nodes[b].score - nodes[a].score));
  const entry = chosen >= 0 ? chosen : order[0];
  const pagesIn = (count: number) => pluralOf(count, "page", "pages");

  return (
    <div className="flex flex-col gap-2">
      <div ref={box}>
        <div
          ref={tip.box}
          role="group"
          aria-label={`Crawl map. ${bands.map((b) => `${b.label}: ${pagesIn(b.nodes.length)}`).join(". ")}`}
          onKeyDown={moveBetweenMarks}
          className="relative"
          style={{ height }}
        >
          {width > 0 && (
            <>
              <svg aria-hidden width={width} height={height} className="pointer-events-none absolute inset-0 overflow-visible">
                <path d={edges.map((e) => curve(e.s, e.t)).join("")} fill="none" stroke="var(--line2)" strokeWidth={1} opacity={lit === null ? 0.3 : 0.1} />
                {lit !== null &&
                  edges
                    .filter((e) => e.s === lit || e.t === lit)
                    .map((e) => (
                      // Links out are green and links in are grey, as the note under the map says.
                      <path key={`${e.s}-${e.t}`} d={curve(e.s, e.t)} fill="none" stroke={e.s === lit ? "var(--acc)" : "var(--ref)"} strokeWidth={e.s === lit ? 2 : 1.5} />
                    ))}
              </svg>
              {bands.map((band, b) => (
                <span key={band.key} aria-hidden className="absolute left-0 text-[11px] leading-4" style={{ top: tops[b], width: LEFT - 8 }}>
                  <span className="block font-medium text-ink">{band.label}</span>
                  <span className="block text-ink2">{pagesIn(band.nodes.length)}</span>
                </span>
              ))}
              {order.map((i) => {
                const node = nodes[i];
                const at = spots.get(i);
                if (!at) return null;
                const info = about(node, i);
                const show = tip.on(info.tip);
                const size = Math.round(12 + (node.score / 100) * 14);
                const on = i === chosen;
                const normal = loadsNormally(node.bucket);
                const page = pageByUrl.get(node.id);
                const hit = !!issue && !!page && isLit(page);
                const faded = !on && ((fades?.(node.id) ?? false) || (!!issue && !hit));
                return (
                  <button
                    key={node.id}
                    type="button"
                    data-mark
                    tabIndex={i === entry ? 0 : -1}
                    aria-label={`${info.label}${hit ? ", has the highlighted issue" : ""}`}
                    aria-pressed={on}
                    onClick={() => choose(i)}
                    onPointerEnter={(e) => {
                      setOver(i);
                      show.onPointerEnter(e);
                    }}
                    onPointerLeave={() => {
                      setOver(null);
                      show.onPointerLeave();
                    }}
                    onFocus={(e) => {
                      setOver(i);
                      show.onFocus(e);
                    }}
                    onBlur={() => {
                      setOver(null);
                      show.onBlur();
                    }}
                    className={`absolute flex items-center justify-center rounded-full hover:opacity-100! focus-visible:opacity-100! ${MARK}`}
                    style={{ left: at.x - CELL / 2 + 1, top: at.y - CELL / 2 + 1, width: CELL - 2, height: CELL - 2, opacity: faded ? 0.25 : 1 }}
                  >
                    <span
                      aria-hidden
                      className={`rounded-full border-2 ${normal ? "" : "border-dashed"}`}
                      style={{
                        width: size,
                        height: size,
                        backgroundColor: on ? "var(--acc)" : BUCKET_FILL[node.bucket],
                        borderColor: on || hit || !normal ? "var(--ink)" : "var(--panel)",
                      }}
                    />
                  </button>
                );
              })}
              {[...named].map((i) => {
                const at = spots.get(i);
                return (
                  at && (
                    <span
                      key={nodes[i].id}
                      aria-hidden
                      className="pointer-events-none absolute truncate rounded-sm bg-panel/85 px-0.5 text-[11px] leading-[14px] font-medium text-ink"
                      style={{ left: at.x + 16, top: at.y - 7, maxWidth: (WIDE - 1) * CELL - 6, opacity: lit === null || lit === i || links[lit].near.has(i) ? 1 : 0.45 }}
                    >
                      {short(nodes[i].id)}
                    </span>
                  )
                );
              })}
            </>
          )}
          {tip.card}
        </div>
      </div>
      <p className="text-[11px] leading-4 text-ink2">
        {byLinks
          ? "Clicks are counted along the links the crawl found, starting at the homepage. Following those links never reaches the pages under No path."
          : "Depth is counted from the pages the crawl started at: the homepage and your sitemap's pages."}{" "}
        Point at a page to see its links: green lines go out, grey lines come in.
      </p>
    </div>
  );
}
