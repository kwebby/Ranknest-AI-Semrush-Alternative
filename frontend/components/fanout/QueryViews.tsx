"use client";

import { useCallback, useMemo, useState, type ReactNode } from "react";
import { plural } from "@/components/aivis/track/ui";
import { StatusMark } from "@/components/v2/StatusMark";
import { COVERAGE_LABEL, ENGINES, ENGINE_LABEL, brandText, type FanoutQueryRow } from "@/lib/geo/fanout/model";
import type { FanoutEngine } from "@/lib/geo/fanout/types";
import { LinkedLists, type LinkedItem, type ListLink } from "./LinkedLists";
import { LinkMap, type LinkMapLayout } from "./MapStage";
import { OTHER, curve, keywordsOf, layoutQueryMap, queryMapModel, type Box, type QueryKeyword, type Size } from "./maps";
import { BrandCell, CoverageBadge, EngineIcons, EngineKey, SearchText, enginesText } from "./ui";

/** The Queries page's maps, and its Engines column. All of them show the same searches as the table's page. */

export type QueryPick = { kind: "query" | "keyword"; key: string };

interface MapProps {
  rows: FanoutQueryRow[];
  picked: QueryPick | null;
  onPick: (pick: QueryPick) => void;
  /** Whether the searches' coverage has been worked out. Without it, the cards show your brand. */
  covered: boolean;
}

const aboutRow = (r: FanoutQueryRow, covered: boolean) => (covered ? (r.coverage ? COVERAGE_LABEL[r.coverage.level] : "Not checked") : brandText(r));
/** Which AI ran it, in words, for a card's name. */
const byText = (r: Pick<FanoutQueryRow, "engines">) => (r.engines.length ? `, searched by ${enginesText(r.engines)}` : "");
/** The AIs on a map, in the app's order, for its key. */
export const enginesOn = (rows: readonly Pick<FanoutQueryRow, "engines">[]) => ENGINES.filter((e) => rows.some((r) => r.engines.includes(e)));

/** The map above the table: every keyword behind this page's searches, beside the searches. */
export function SharedSearches({ rows, picked, onPick, covered }: MapProps) {
  const { keywords, of } = useMemo(() => keywordsOf(rows), [rows]);
  // Picking in one list brings what it's joined to up to the top of the other one. The list that was
  // clicked keeps its order, so nothing moves from under the pointer.
  const [lead, setLead] = useState<{ query?: string; keyword?: string }>({});
  const query = rows.some((r) => r.key === lead.query) ? lead.query : rows[0]?.key;
  const isOn = (kind: QueryPick["kind"], key: string) => picked?.kind === kind && picked.key === key;
  const pick = (next: QueryPick) => {
    setLead((was) => ({ ...was, [next.kind]: next.key }));
    onPick(next);
  };

  const lists = useMemo(() => {
    const first = new Set(query ? of.get(query) : []);
    const top = lead.keyword;
    return {
      keywords: [...keywords].sort((a, b) => Number(first.has(b.key)) - Number(first.has(a.key))),
      rows: top ? [...rows].sort((a, b) => Number(of.get(b.key)?.includes(top)) - Number(of.get(a.key)?.includes(top))) : rows,
    };
  }, [keywords, rows, of, query, lead.keyword]);

  const links: ListLink[] = rows.flatMap((r) => (of.get(r.key) ?? []).map((k) => ({ from: k, to: r.key, on: isOn("query", r.key) || isOn("keyword", k) })));
  const keywordItem = (k: QueryKeyword): LinkedItem => ({
    id: k.key,
    name: `${k.name}: led to ${searches(k.searches)}`,
    on: isOn("keyword", k.key),
    look: "root",
    pick: () => pick({ kind: "keyword", key: k.key }),
    children: (
      <>
        <span className="min-w-0 flex-1 truncate font-medium">
          <SearchText>{k.name}</SearchText>
        </span>
        <span className="rn-tag">{k.searches}</span>
      </>
    ),
  });
  const queryItem = (r: FanoutQueryRow): LinkedItem => ({
    id: r.key,
    name: `${r.query}: ${aboutRow(r, covered)}${byText(r)}, from ${plural(r.keywordCount, "keyword")}`,
    on: isOn("query", r.key),
    faded: picked?.kind === "keyword" && !of.get(r.key)?.includes(picked.key),
    look: r.predictedOnly ? "dash" : undefined,
    pick: () => pick({ kind: "query", key: r.key }),
    children: (
      <>
        <span className="min-w-0 flex-1 truncate">
          <SearchText>{r.query}</SearchText>
        </span>
        {covered && <CoverageBadge level={r.coverage?.level} />}
        <EngineIcons engines={r.engines} />
        <span className="rn-tag">{plural(r.keywordCount, "keyword")}</span>
      </>
    ),
  });

  const key = <EngineKey engines={enginesOn(rows)} />;
  return (
    <>
      <LinkedLists
        label="Map from your keywords to the searches they share"
        note={key}
        height={236}
        between={72}
        lists={[
          { name: "Keywords", width: "minmax(150px, 34%)", row: 40, items: lists.keywords.map(keywordItem), show: picked?.kind === "keyword" ? picked.key : null },
          { name: "Searches", width: "minmax(0, 1fr)", row: 36, items: lists.rows.map(queryItem), show: picked?.kind === "query" ? picked.key : null },
        ]}
        links={[links]}
      />
      <p className="border-t border-line px-4 py-1.5 text-[11px] leading-4 text-ink2">{key}</p>
    </>
  );
}

const middle = (b: Box) => b.y + b.height / 2;

/** The most keywords with a card of their own in the Map view. */
const MOST = 11;

/** The Map view: keywords down the middle, and every search on this page on one side or the other. */
export function QueryMap({ rows, picked, onPick, covered }: MapProps) {
  const pickedKeyword = picked?.kind === "keyword" ? picked.key : null;
  const model = useMemo(() => queryMapModel(rows, MOST, pickedKeyword), [rows, pickedKeyword]);

  const layout = useCallback(
    (box: Size): LinkMapLayout => {
      const at = layoutQueryMap(model, rows, box);
      const on = (kind: QueryPick["kind"], key: string) => picked?.kind === kind && picked.key === key;
      return {
        width: at.width,
        height: at.height,
        cards: [
          ...model.keywords.map((k) => ({
            id: `keyword ${k.key}`,
            box: at.keyword.get(k.key)!,
            name: `${k.name}: ${searches(k.searches)}`,
            on: on("keyword", k.key),
            look: "root" as const,
            pick: () => onPick({ kind: "keyword", key: k.key }),
            children: <CardText title={k.name} sub={searches(k.searches)} />,
          })),
          ...rows.map((r) => ({
            id: `query ${r.key}`,
            box: at.query.get(r.key)!,
            name: `${r.query}: ${aboutRow(r, covered)}${byText(r)}`,
            on: on("query", r.key),
            look: r.predictedOnly ? ("dash" as const) : undefined,
            pick: () => onPick({ kind: "query", key: r.key }),
            children: (
              <CardText
                title={r.query}
                sub={
                  <span className="flex min-w-0 items-center gap-1.5">
                    <EngineIcons engines={r.engines} />
                    {covered ? <CoverageBadge level={r.coverage?.level} /> : <BrandCell row={r} />}
                  </span>
                }
              />
            ),
          })),
        ],
        links: rows.flatMap((r) =>
          (model.of.get(r.key) ?? []).map((k) => {
            const q = at.query.get(r.key)!;
            const key = at.keyword.get(k)!;
            const left = q.side === "left";
            return {
              id: `${r.key} ${k}`,
              d: left ? curve(q.x + q.width, middle(q), key.x, middle(key)) : curve(key.x + key.width, middle(key), q.x, middle(q)),
              on: on("query", r.key) || on("keyword", k),
              soft: k === OTHER,
            };
          }),
        ),
        // The shared card isn't a button: it stands for many keywords, so there's nothing to pick.
        ...(model.other ? { plain: [{ id: OTHER, box: at.keyword.get(OTHER)!, children: <CardText title={plural(model.other.keywords, "other keyword")} sub={searches(model.other.searches)} plain /> }] } : {}),
      };
    },
    [model, rows, picked, onPick, covered],
  );

  const key = <EngineKey engines={enginesOn(rows)} />;
  return (
    <>
      <LinkMap label="Map of your keywords and the searches they led to" layout={layout} note={key} />
      <p className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line px-4 py-2 text-[11px] leading-4 text-ink2">
        <span>
          The {searches(rows.length)} on this page of the table, joined to the keywords that led to them
          {model.other ? `. The ${model.keywords.length} keywords that led to the most have their own card, and the other ${model.other.keywords} share one` : ""}. A dashed search is only predicted.
        </span>
        {key}
      </p>
    </>
  );
}

export const searches = (n: number): string => `${n.toLocaleString("en-US")} ${n === 1 ? "search" : "searches"}`;

/** Two lines of text on a map's card, both 12 px. `plain` is for our own words. */
export function CardText({ title, sub, plain = false }: { title: string; sub: ReactNode; plain?: boolean }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="truncate font-medium">{plain ? title : <SearchText>{title}</SearchText>}</span>
      <span className="truncate text-ink2 [&_span]:flex-nowrap">{sub}</span>
    </span>
  );
}

/** One engine's cell in the Engines view. */
export function EngineCell({ row, engine }: { row: FanoutQueryRow; engine: FanoutEngine }) {
  const has = row.engines.includes(engine);
  if (!has)
    return (
      <span className="text-ink3" title={`Not in the searches saved for ${ENGINE_LABEL[engine]}`}>
        No
      </span>
    );
  if (engine === "google_predicted") return <StatusMark tone="off">Predicted</StatusMark>;
  return <StatusMark tone="ok">Searched</StatusMark>;
}
