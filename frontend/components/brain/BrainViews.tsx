"use client";

import { useEffect, useMemo, useState } from "react";
import type { BrainEdge, BrainNode } from "@/lib/brain/types";
import { kindMeta } from "@/components/brain/palette";
import { buildTimeline, joinedTo, nodeSite } from "@/components/brain/rows";
import { Pager } from "@/components/ui/Pager";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { SiteIcon, SiteText } from "@/components/v2/SiteIcon";

/**
 * The same Brain the map draws, as a timeline of what the user did and as a list of everything,
 * strongest first. Both work from the keyboard and with a screen reader, which a canvas can't.
 *
 * Every name can hold words an AI or someone else's page wrote, so every icon is `untrusted`.
 */

/** Rows at a time in the timeline, and connections shown for each. */
const STEP = 50;
const JOINED = 5;
const PER_PAGE = 100;

const FOCUS = "rounded-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";

const Mark = ({ kind }: { kind: string }) => {
  const meta = kindMeta(kind);
  return <span aria-hidden className={`size-[9px] shrink-0 ${meta.shape === "square" ? "rounded-[2px]" : "rounded-full"}`} style={{ background: meta.color }} />;
};

/** A node's name, with its site's icon. */
function Name({ node, size = 14 }: { node: BrainNode; size?: number }) {
  const site = nodeSite(node);
  return site ? (
    <>
      <SiteIcon site={site} size={size} untrusted className="mr-1.5" />
      {node.label}
    </>
  ) : (
    <SiteText untrusted size={size}>
      {node.label}
    </SiteText>
  );
}

interface ViewProps<N extends BrainNode> {
  /** Everything to show: what's on the map, or only a search's matches. */
  nodes: readonly N[];
  edges: readonly BrainEdge[];
  /** Everything on the map, for the connections. */
  all: readonly N[];
  selectedId: string | null;
  onPick: (node: N) => void;
}

const dayName = (day: number, today: number): string => {
  if (day === today) return "Today";
  const d = new Date(day);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(d.getFullYear() !== new Date(today).getFullYear() ? { year: "numeric" } : {}) });
};

export function BrainTimeline<N extends BrainNode>({ nodes, edges, all, selectedId, onPick }: ViewProps<N>) {
  const [shown, setShown] = useState(STEP);
  const items = useMemo(() => {
    const only = nodes === all ? null : new Set(nodes.map((n) => n.id));
    const every = buildTimeline(all, edges);
    return only ? every.filter((item) => only.has(item.node.id)) : every;
  }, [nodes, all, edges]);
  const lit = useMemo(() => joinedTo(selectedId, edges), [selectedId, edges]);
  const today = new Date().setHours(0, 0, 0, 0);
  if (!items.length) return <p className="px-4 py-10 text-center text-xs text-ink2">Only things you did appear on the timeline. Choose All or an activity above.</p>;

  return (
    <>
      <ol className="py-2.5 text-xs">
        {items.slice(0, shown).map((item, i) => {
          const { node, joined } = item;
          const on = node.id === selectedId;
          const same = i > 0 && items[i - 1].day === item.day;
          const day = dayName(item.day, today);
          return (
            <li
              key={node.id}
              className={`grid grid-cols-[64px_20px_minmax(0,1fr)] gap-x-3 px-4 ${lit.has(node.id) ? "bg-tint" : ""}`}
            >
              <span className="py-2 text-right leading-4">
                {/* Read out on every row, shown once a day. */}
                <span className={same ? "sr-only" : "block font-medium text-ink"}>{day}</span>
                <span className="block text-[11px] text-ink2">{new Date(node.lastSeenAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}</span>
              </span>
              <span aria-hidden className="relative flex justify-center">
                <span className="absolute inset-y-0 w-px bg-line2" />
                <span
                  className="relative mt-3 size-3 rounded-[2px] border-2"
                  style={{ background: kindMeta(node.kind).color, borderColor: lit.has(node.id) ? "var(--acc)" : "var(--panel)" }}
                />
              </span>
              <div className="flex flex-wrap items-start gap-x-3 gap-y-1 py-1.5">
                <button type="button" aria-pressed={on} onClick={() => onPick(node)} className={`mt-0.5 flex min-w-0 flex-[1_1_210px] cursor-pointer flex-col text-left leading-4 hover:text-acc-ink ${FOCUS}`}>
                  <span className="max-w-full font-medium [overflow-wrap:anywhere]">
                    <Name node={node} />
                  </span>
                  <span className="text-[11px] text-ink2">{kindMeta(node.kind).label}</span>
                </button>
                {joined.length > 0 && (
                  <ul aria-label={`What ${node.label} is connected to`} className="flex min-w-0 flex-[2_1_340px] flex-wrap gap-1.5">
                    {joined.slice(0, JOINED).map(({ node: other, word }, j) => (
                      <li key={`${other.id} ${j}`} className="flex min-w-0 max-w-full">
                        <button type="button" aria-pressed={other.id === selectedId} onClick={() => onPick(other)} title={other.label} className="rn-chip h-[26px] min-w-0 max-w-64 px-2">
                          <span className="shrink-0 text-ink3">{word}</span>
                          <span className="min-w-0 truncate text-ink">
                            <Name node={other} size={12} />
                          </span>
                        </button>
                      </li>
                    ))}
                    {joined.length > JOINED && (
                      <li>
                        <button type="button" onClick={() => onPick(node)} title="See them all" className="rn-chip h-[26px] border-transparent px-2">
                          +{(joined.length - JOINED).toLocaleString()} more
                        </button>
                      </li>
                    )}
                  </ul>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {items.length > shown && (
        <div className="flex items-center justify-center gap-3 px-4 pb-4 text-xs text-ink2">
          Showing {shown} of {items.length.toLocaleString()}
          <button type="button" onClick={() => setShown((n) => n + STEP)} className="rn-btn rn-btn-sm">
            Show more
          </button>
        </div>
      )}
    </>
  );
}

const SORT: SortColumns<BrainNode> = {
  memory: (n) => n.label,
  kind: (n) => kindMeta(n.kind).label,
  seen: (n) => n.hits,
  connections: (n) => n.degree,
  first: (n) => n.createdAt,
  last: (n) => n.lastSeenAt,
};

const date = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString(undefined, { dateStyle: "medium" });
};

export function BrainList<N extends BrainNode>({ nodes, edges, selectedId, onPick }: Omit<ViewProps<N>, "all">) {
  const [page, setPage] = useState(0);
  const strongest = useMemo(() => [...nodes].sort((a, b) => b.weight - a.weight), [nodes]);
  const sort = useTableSort<N>(strongest, SORT as SortColumns<N>, { onSort: () => setPage(0) });
  const lit = useMemo(() => joinedTo(selectedId, edges), [selectedId, edges]);
  const pages = Math.max(1, Math.ceil(sort.rows.length / PER_PAGE));
  const at = Math.min(page, pages - 1);
  // A shorter list (a search, a filter) starts from the top.
  useEffect(() => setPage(0), [strongest.length]);

  return (
    <>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-2.5">
        <h2 className="text-xs font-semibold text-ink">{sort.key ? "Memories" : "Strongest first"}</h2>
        <p className="text-[11px] text-ink2">
          {strongest.length.toLocaleString()} {strongest.length === 1 ? "memory" : "memories"}
          {pages > 1 ? `, ${(at * PER_PAGE + 1).toLocaleString()} to ${Math.min(strongest.length, (at + 1) * PER_PAGE).toLocaleString()} shown` : ""}
          {selectedId ? ". Rows joined to your selection are shaded." : ""}
        </p>
      </div>
      {strongest.length === 0 ? (
        <p className="px-4 py-8 text-center text-xs text-ink2">Nothing in your brain matches that yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="rn-tbl min-w-[600px]">
            <thead>
              <tr>
                <SortableTh sort={sort} col="memory">Memory</SortableTh>
                <SortableTh sort={sort} col="kind">Kind</SortableTh>
                <SortableTh sort={sort} col="seen" align="right" className="text-right">Seen</SortableTh>
                <SortableTh sort={sort} col="connections" align="right" className="text-right">Connections</SortableTh>
                <SortableTh sort={sort} col="first">First seen</SortableTh>
                <SortableTh sort={sort} col="last">Last seen</SortableTh>
              </tr>
            </thead>
            <tbody>
              {sort.rows.slice(at * PER_PAGE, (at + 1) * PER_PAGE).map((n) => (
                <tr key={n.id} className={lit.has(n.id) ? "[&>td]:bg-tint!" : undefined}>
                  <td className="min-w-52 max-w-96">
                    <button type="button" aria-pressed={n.id === selectedId} onClick={() => onPick(n)} title={n.label} className={`flex max-w-full cursor-pointer text-left font-medium hover:text-acc-ink ${FOCUS}`}>
                      <span className="min-w-0 truncate">
                        <Name node={n} />
                      </span>
                    </button>
                  </td>
                  <td className="whitespace-nowrap">
                    <span className="inline-flex items-center gap-2 text-ink2">
                      <Mark kind={n.kind} />
                      {kindMeta(n.kind).label}
                    </span>
                  </td>
                  <td className="text-right">{n.hits.toLocaleString()}</td>
                  <td className="text-right">{n.degree.toLocaleString()}</td>
                  <td className="whitespace-nowrap text-ink2">{date(n.createdAt)}</td>
                  <td className="whitespace-nowrap text-ink2">{date(n.lastSeenAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pages > 1 && (
        <div className="pb-4">
          <Pager page={at} pageCount={pages} onChange={setPage} />
        </div>
      )}
    </>
  );
}
