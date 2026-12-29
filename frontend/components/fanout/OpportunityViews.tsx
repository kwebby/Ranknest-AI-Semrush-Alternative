"use client";

import { useCallback } from "react";
import { pathOf } from "@/components/aivis/track/ui";
import { moveBetweenMarks } from "@/components/reports/kit";
import { ENGINES, type CoverageRow, type Opportunity } from "@/lib/geo/fanout/model";
import type { FanoutEngine } from "@/lib/geo/fanout/types";
import { LinkMap, cardCls, type LinkMapLayout } from "./MapStage";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { CardText } from "./QueryViews";
import { MOST_QUERIES, curve, layoutOpportunities, type Box, type Size } from "./maps";
import { CoverageBadge, EngineIcons, EngineKey, SearchText, enginesText } from "./ui";

/** The Opportunities page's Board and Map: the same things to write as its list, with the app's own coverage. */

export type OppPick = { kind: "item"; id: string } | { kind: "query"; query: string };

export const PRIORITY_LABEL: Record<Opportunity["priority"], string> = { high: "High priority", medium: "Medium priority", low: "Low priority" };
export const answersText = (o: Pick<Opportunity, "queries">): string => `Answers ${o.queries.length} fan-out quer${o.queries.length === 1 ? "y" : "ies"}`;
const whereText = (o: Opportunity): string => (o.type === "section" && o.url ? `New section on ${pathOf(o.url)}` : "New article");

interface Props {
  list: Opportunity[];
  rows: ReadonlyMap<string, CoverageRow>;
  picked: OppPick | null;
  onPick: (pick: OppPick) => void;
  /** The AIs that ran a search, by its words. */
  enginesOf: (query: string) => readonly FanoutEngine[];
}

export function OpportunityBoard({ list, picked, onPick }: Props) {
  return (
    <div className="flex h-[clamp(300px,52vh,540px)] gap-3 overflow-x-auto px-4 py-2.5">
      {(["high", "medium", "low"] as const).map((priority) => {
        const items = list.filter((o) => o.priority === priority);
        const anyOn = items.some((o) => picked?.kind === "item" && picked.id === o.id);
        return (
          <section key={priority} aria-label={`${PRIORITY_LABEL[priority]}: ${items.length}`} className="flex w-80 shrink-0 flex-col overflow-hidden rounded-lg border border-line bg-sunk text-xs">
            <div className="flex min-h-10 items-center justify-between gap-2 border-b border-line px-3 py-1.5">
              <h3 className="font-semibold text-ink">{PRIORITY_LABEL[priority]}</h3>
              <span className="text-ink2 tabular-nums">{items.length}</span>
            </div>
            <div role="group" aria-label="Cards. Use the arrow keys to move between them." onKeyDown={moveBetweenMarks} className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2.5">
              {items.length === 0 && <p className="text-ink2">Nothing here.</p>}
              {items.map((o, i) => {
                const on = picked?.kind === "item" && picked.id === o.id;
                return (
                  <button
                    key={o.id}
                    type="button"
                    data-mark
                    tabIndex={on || (!anyOn && i === 0) ? 0 : -1}
                    aria-pressed={on}
                    onClick={() => onPick({ kind: "item", id: o.id })}
                    className={`flex shrink-0 flex-col gap-1.5 rounded-lg px-3 py-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc ${cardCls(on)}`}
                  >
                    <span className="text-[13px] leading-[18px] font-medium [overflow-wrap:anywhere]">
                      <SearchText>{o.title}</SearchText>
                    </span>
                    <span className="flex min-w-0 flex-wrap items-center gap-x-1 text-ink2">
                      {o.type === "section" && o.url ? (
                        <>
                          New section on
                          <span className="inline-flex max-w-full min-w-0 items-center gap-1">
                            <SiteIcon site={o.url} size={14} untrusted />
                            <span className="min-w-0 [overflow-wrap:anywhere]">{pathOf(o.url)}</span>
                          </span>
                        </>
                      ) : (
                        "New article"
                      )}
                    </span>
                    {o.why && (
                      <span className="text-ink2 [overflow-wrap:anywhere]">
                        <SearchText>{o.why}</SearchText>
                      </span>
                    )}
                    <span className="text-[11px] text-ink2">{answersText(o)}</span>
                  </button>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}

export function OpportunityMap({ list, rows, picked, onPick, enginesOf }: Props) {
  const layout = useCallback(
    (box: Size): LinkMapLayout => {
      const pickedQuery = picked?.kind === "query" ? picked.query : null;
      const at = layoutOpportunities(list, box, pickedQuery);
      const onItem = (id: string) => picked?.kind === "item" && picked.id === id;
      const link = (from: Box, id: string) => {
        const item = at.item.get(id)!;
        return curve(from.width, from.y + from.height / 2, item.x, item.y + item.height / 2);
      };
      return {
        width: at.width,
        height: at.height,
        plain: [
          // A search the coverage table no longer has can't be picked, as its details are gone.
          ...at.queries
            .filter((q) => !rows.has(q.query))
            .map((q) => ({
              id: q.id,
              box: q.box,
              children: (
                <CardText
                  title={q.query}
                  sub={
                    <span className="flex min-w-0 items-center gap-1.5">
                      <EngineIcons engines={enginesOf(q.query)} />
                      Not checked
                    </span>
                  }
                />
              ),
            })),
          ...at.more.map((m) => ({ id: m.id, box: m.box, children: <CardText title={`${m.count} more ${m.count === 1 ? "query" : "queries"}`} sub="All of them are in the list below" plain /> })),
        ],
        cards: [
          ...at.queries
            .filter((q) => rows.has(q.query))
            .map((q) => ({
              id: q.id,
              box: q.box,
              name: `${q.query}${enginesOf(q.query).length ? `, searched by ${enginesText(enginesOf(q.query))}` : ""}`,
              on: pickedQuery === q.query,
              pick: () => onPick({ kind: "query" as const, query: q.query }),
              children: (
                <CardText
                  title={q.query}
                  sub={
                    <span className="flex min-w-0 items-center gap-1.5">
                      <EngineIcons engines={enginesOf(q.query)} />
                      <CoverageBadge level={rows.get(q.query)!.level} />
                    </span>
                  }
                />
              ),
            })),
          ...list.map((o) => ({
            id: o.id,
            box: at.item.get(o.id)!,
            name: `${o.title}: ${whereText(o)}, ${PRIORITY_LABEL[o.priority].toLowerCase()}`,
            on: onItem(o.id),
            look: "root" as const,
            pick: () => onPick({ kind: "item" as const, id: o.id }),
            children: <CardText title={o.title} sub={`${PRIORITY_LABEL[o.priority]}, ${whereText(o).replace(/^New/, "new")}`} />,
          })),
        ],
        links: [
          ...at.queries.map((q) => ({ id: q.id, d: link(q.box, q.item), on: onItem(q.item) || pickedQuery === q.query })),
          ...at.more.map((m) => ({ id: m.id, d: link(m.box, m.item), on: onItem(m.item) })),
        ],
      };
    },
    [list, rows, picked, onPick, enginesOf],
  );
  const long = list.some((o) => o.queries.length > MOST_QUERIES);
  const key = <EngineKey engines={ENGINES.filter((e) => list.some((o) => o.queries.some((q) => enginesOf(q).includes(e))))} />;
  return (
    <>
      <LinkMap label="Map from weak and uncovered queries to what to write" layout={layout} note={key} />
      <p className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line px-4 py-2 text-[11px] leading-4 text-ink2">
        {long && <span>Each thing to write shows up to {MOST_QUERIES} cards. The list below has every query.</span>}
        {key}
      </p>
    </>
  );
}
