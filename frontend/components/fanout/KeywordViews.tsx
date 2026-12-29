"use client";

import { useCallback, useMemo } from "react";
import { Panel, pathOf } from "@/components/aivis/track/ui";
import { moveBetweenMarks } from "@/components/reports/kit";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { COVERAGE_LABEL, ENGINE_ICON, ENGINE_LABEL, type CoverageLevel } from "@/lib/geo/fanout/model";
import type { FanoutEngine } from "@/lib/geo/fanout/types";
import { LinkedLists } from "./LinkedLists";
import { LinkMap, cardCls, type LinkMapLayout } from "./MapStage";
import { CardText, searches } from "./QueryViews";
import { GAP, UNCHECKED, curve, layoutRun, pageIdOf, type Box, type RunModel, type RunPage, type RunSearch, type Size } from "./maps";
import { COVERAGE_TONE, CoverageBadge, EngineIcons, SearchText, enginesText, pagePath } from "./ui";

/** One run of a keyword as a map and as a board: its engines, their searches and the pages of yours that cover them. */

export type RunPick = { kind: "keyword" } | { kind: "search"; key: string } | { kind: "engine"; engine: FanoutEngine } | { kind: "page"; id: string };

/** A search's coverage in words. `checking` is while the free Knowledge Base search is still running. */
export function SearchCoverage({ search, checking }: { search: Pick<RunSearch, "coverage">; checking: boolean }) {
  if (!search.coverage && checking)
    return (
      <StatusMark tone="off" className="text-xs">
        Checking
      </StatusMark>
    );
  return <CoverageBadge level={search.coverage?.level} />;
}

export const coverageWord = (search: Pick<RunSearch, "coverage">, checking: boolean): string => (search.coverage ? COVERAGE_LABEL[search.coverage.level] : checking ? "Checking" : "Not checked");

export const shortEngine = (e: FanoutEngine): string => (e === "google_predicted" ? "Google" : ENGINE_LABEL[e]);
const listedText = (e: RunModel["engines"][number]): string => (e.predicted ? `${e.searches} predicted` : e.searches ? searches(e.searches) : e.engine === "perplexity" ? "Not reported" : "None listed");
export const pageName = (id: string, checking: boolean): string => (id === GAP ? "No page yet" : id === UNCHECKED ? (checking ? "Checking" : "Not checked") : pathOf(id));
const isPage = (p: RunPage) => p.id !== GAP && p.id !== UNCHECKED;

interface Props {
  keyword: string;
  model: RunModel;
  checking: boolean;
  picked: RunPick | null;
  onPick: (pick: RunPick) => void;
}

/** A search's name on a map: its words, its coverage and the AIs that ran it. */
const searchName = (s: RunSearch, checking: boolean): string => `${s.text}: ${coverageWord(s, checking)}, searched by ${enginesText(s.engines)}`;

/** Whether a search is part of the search, engine or page that's selected. */
function lit(picked: RunPick | null, s: RunSearch): boolean {
  if (!picked || picked.kind === "keyword") return false;
  if (picked.kind === "search") return s.key === picked.key;
  return picked.kind === "engine" ? s.engines.includes(picked.engine) : pageIdOf(s.coverage) === picked.id;
}
/** The same for the line from an engine to a search. */
const litFrom = (picked: RunPick | null, s: RunSearch, engine: FanoutEngine): boolean => lit(picked, s) && (picked?.kind !== "engine" || picked.engine === engine);

/** "13 searches, 2 predicted. Your site covers 5 of the 12 different ones." */
export function runTitle(model: RunModel, checking: boolean): string {
  const { covered, unchecked } = model.counts;
  const different = model.searches.length;
  const listed = `${searches(model.listed)}${model.predicted ? `, ${model.predicted} predicted` : ""}.`;
  if (!different) return listed;
  if (unchecked === different) return `${listed} ${checking ? "Checking which ones your site covers…" : "Coverage is not checked yet."}`;
  return `${listed} Your site covers ${covered} of ${different === model.listed ? "them" : `the ${different} different ones`}.`;
}

export function CoverageCounts({ model }: { model: RunModel }) {
  const { covered, weak, none, unchecked } = model.counts;
  const list: [CoverageLevel, number][] = [["covered", covered], ["weak", weak], ["none", none]];
  if (unchecked === model.searches.length) return null;
  return (
    <span className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink2">
      {list.map(([level, n]) => (
        <StatusMark key={level} tone={COVERAGE_TONE[level]}>
          {`${n} ${COVERAGE_LABEL[level].toLowerCase()}`}
        </StatusMark>
      ))}
      {unchecked > 0 && <StatusMark tone="off">{`${unchecked} not checked`}</StatusMark>}
    </span>
  );
}

/** The map above the answers: engines, searches and your pages, side by side. */
export function RunSummary({ model, checking, picked, onPick }: Props) {
  if (!model.searches.length) return null;
  const on = (pick: RunPick) => JSON.stringify(pick) === JSON.stringify(picked);
  const some = !!picked && picked.kind !== "keyword";
  return (
    <Panel title={runTitle(model, checking)} action={<CoverageCounts model={model} />}>
      <LinkedLists
        label="Map of this run: from each engine to its searches, and the pages of yours that cover them"
        height={220}
        between={44}
        lists={[
          {
            name: "Engines",
            width: "136px",
            row: 36,
            show: picked?.kind === "engine" ? picked.engine : null,
            items: model.engines.map((e) => ({
              id: e.engine,
              name: `${ENGINE_LABEL[e.engine]}: ${listedText(e)}`,
              on: on({ kind: "engine", engine: e.engine }),
              look: e.predicted || !e.searches ? "dash" : undefined,
              pick: () => onPick({ kind: "engine", engine: e.engine }),
              children: (
                <>
                  <BrandIcon name={ENGINE_ICON[e.engine]} size={16} showTitle={false} />
                  <span className="min-w-0 flex-1 truncate">{shortEngine(e.engine)}</span>
                  {e.searches > 0 && <span className="text-ink2 tabular-nums">{e.searches}</span>}
                </>
              ),
            })),
          },
          {
            name: "Searches",
            width: "minmax(0, 1fr)",
            row: 36,
            show: picked?.kind === "search" ? picked.key : null,
            items: model.searches.map((s) => ({
              id: s.key,
              name: searchName(s, checking),
              on: on({ kind: "search", key: s.key }),
              faded: some && !lit(picked, s),
              look: s.engines.every((e) => e === "google_predicted") ? "dash" : undefined,
              pick: () => onPick({ kind: "search", key: s.key }),
              children: (
                <>
                  <span className="min-w-0 flex-1 truncate">
                    <SearchText>{s.text}</SearchText>
                  </span>
                  <EngineIcons engines={s.engines} />
                  <SearchCoverage search={s} checking={checking} />
                </>
              ),
            })),
          },
          {
            name: "Your pages",
            width: "minmax(150px, 26%)",
            row: 46,
            show: picked?.kind === "page" ? picked.id : null,
            items: model.pages.map((p) => ({
              id: p.id,
              name: `${pageName(p.id, checking)}: ${searches(p.searches.length)}`,
              title: isPage(p) ? p.id : undefined,
              on: on({ kind: "page", id: p.id }),
              look: isPage(p) ? undefined : "dash",
              pick: () => onPick({ kind: "page", id: p.id }),
              children: (
                <>
                  {isPage(p) && <SiteIcon site={p.id} />}
                  <PageText page={p} checking={checking} />
                </>
              ),
            })),
          },
        ]}
        links={[
          model.searches.flatMap((s) => s.engines.map((engine) => ({ from: engine, to: s.key, on: litFrom(picked, s, engine) }))),
          model.searches.map((s) => ({ from: s.key, to: pageIdOf(s.coverage), on: lit(picked, s) })),
        ]}
      />
    </Panel>
  );
}

function PageText({ page: p, checking }: { page: RunPage; checking: boolean }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="truncate font-medium">{isPage(p) ? pagePath(p.id) : pageName(p.id, checking)}</span>
      <span className="truncate text-ink2">{searches(p.searches.length)}</span>
    </span>
  );
}

const middle = (b: Box) => b.y + b.height / 2;
const join = (a: Box, b: Box) => curve(a.x + a.width, middle(a), b.x, middle(b));

/** The Map view: the keyword, its engines, their searches and your pages. */
export function RunMap({ keyword, model, checking, picked, onPick }: Props) {
  const layout = useCallback(
    (box: Size): LinkMapLayout => {
      const at = layoutRun(model, box);
      const on = (pick: RunPick) => JSON.stringify(pick) === JSON.stringify(picked);
      return {
        width: at.width,
        height: at.height,
        cards: [
          {
            id: "keyword",
            box: at.keyword,
            name: `${keyword}: ${searches(model.listed)}`,
            on: on({ kind: "keyword" }),
            look: "root",
            pick: () => onPick({ kind: "keyword" }),
            children: (
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="line-clamp-3 font-medium [overflow-wrap:anywhere]">
                  <SearchText>{keyword}</SearchText>
                </span>
                <span className="truncate text-ink2">{searches(model.listed)}</span>
              </span>
            ),
          },
          ...model.engines.map((e) => ({
            id: `engine ${e.engine}`,
            box: at.engine.get(e.engine)!,
            name: `${ENGINE_LABEL[e.engine]}: ${listedText(e)}`,
            on: on({ kind: "engine", engine: e.engine }),
            look: e.predicted || !e.searches ? ("dash" as const) : undefined,
            pick: () => onPick({ kind: "engine" as const, engine: e.engine }),
            children: (
              <>
                <BrandIcon name={ENGINE_ICON[e.engine]} size={16} showTitle={false} />
                <CardText title={shortEngine(e.engine)} sub={listedText(e)} plain />
              </>
            ),
          })),
          ...model.searches.map((s) => ({
            id: `search ${s.key}`,
            box: at.search.get(s.key)!,
            name: searchName(s, checking),
            on: on({ kind: "search", key: s.key }),
            look: s.engines.every((e) => e === "google_predicted") ? ("dash" as const) : undefined,
            pick: () => onPick({ kind: "search" as const, key: s.key }),
            children: (
              <CardText
                title={s.text}
                sub={
                  <span className="flex min-w-0 items-center gap-1.5">
                    <EngineIcons engines={s.engines} />
                    <SearchCoverage search={s} checking={checking} />
                  </span>
                }
              />
            ),
          })),
          ...model.pages.map((p) => ({
            id: `page ${p.id}`,
            box: at.page.get(p.id)!,
            name: `${pageName(p.id, checking)}: ${searches(p.searches.length)}`,
            title: isPage(p) ? p.id : undefined,
            on: on({ kind: "page", id: p.id }),
            look: isPage(p) ? undefined : ("dash" as const),
            pick: () => onPick({ kind: "page" as const, id: p.id }),
            children: (
              <>
                {isPage(p) && <SiteIcon site={p.id} />}
                <PageText page={p} checking={checking} />
              </>
            ),
          })),
        ],
        links: [
          ...model.engines.map((e) => ({
            id: `keyword ${e.engine}`,
            d: join(at.keyword, at.engine.get(e.engine)!),
            on: picked?.kind === "keyword" || (picked?.kind === "engine" ? picked.engine === e.engine : model.searches.some((s) => s.engines.includes(e.engine) && lit(picked, s))),
          })),
          ...model.searches.flatMap((s) => s.engines.map((engine) => ({ id: `${engine} ${s.key}`, d: join(at.engine.get(engine)!, at.search.get(s.key)!), on: litFrom(picked, s, engine) }))),
          ...model.searches.map((s) => ({ id: `${s.key} page`, d: join(at.search.get(s.key)!, at.page.get(pageIdOf(s.coverage))!), on: lit(picked, s) })),
        ],
      };
    },
    [keyword, model, checking, picked, onPick],
  );
  return (
    <Panel title={runTitle(model, checking)} action={<CoverageCounts model={model} />}>
      <LinkMap label="Map from the keyword to its engines, their searches and your pages" layout={layout} />
    </Panel>
  );
}

/** The Board view: the same searches by their coverage, so what to write for comes first. */
export function RunBoard({ model, checking, picked, onPick }: Props) {
  const lanes = useMemo(() => {
    const of = (level: CoverageLevel | null) => model.searches.filter((s) => (s.coverage?.level ?? null) === level);
    const all: { level: CoverageLevel | null; searches: RunSearch[] }[] = (["none", "weak", "covered"] as const).map((level) => ({ level, searches: of(level) }));
    const unchecked = of(null);
    if (unchecked.length) all.push({ level: null, searches: unchecked });
    return all;
  }, [model]);
  return (
    <Panel title={runTitle(model, checking)}>
      <div className="flex h-[clamp(300px,52vh,540px)] gap-3 overflow-x-auto px-4 py-2.5">
        {lanes.map((lane) => {
          const title = lane.level ? COVERAGE_LABEL[lane.level] : checking ? "Checking" : "Not checked";
          const anyOn = lane.searches.some((s) => picked?.kind === "search" && picked.key === s.key);
          return (
            <section key={title} aria-label={`${title}: ${searches(lane.searches.length)}`} className="flex w-80 shrink-0 flex-col overflow-hidden rounded-lg border border-line bg-sunk text-xs">
              <div className="flex min-h-10 items-center justify-between gap-2 border-b border-line px-3 py-1.5">
                <h3 className="font-semibold text-ink">
                  <StatusMark tone={lane.level ? COVERAGE_TONE[lane.level] : "off"}>{title}</StatusMark>
                </h3>
                <span className="text-ink2 tabular-nums">{lane.searches.length}</span>
              </div>
              <div role="group" aria-label="Cards. Use the arrow keys to move between them." onKeyDown={moveBetweenMarks} className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2.5">
                {lane.searches.length === 0 && <p className="text-ink2">Nothing here.</p>}
                {lane.searches.map((s, i) => {
                  const on = picked?.kind === "search" && picked.key === s.key;
                  return (
                    <button
                      key={s.key}
                      type="button"
                      data-mark
                      tabIndex={on || (!anyOn && i === 0) ? 0 : -1}
                      aria-pressed={on}
                      onClick={() => onPick({ kind: "search", key: s.key })}
                      className={`flex shrink-0 flex-col items-start gap-1.5 rounded-lg px-3 py-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc ${cardCls(on)}`}
                    >
                      <span className="font-medium [overflow-wrap:anywhere]">
                        <SearchText>{s.text}</SearchText>
                      </span>
                      <span className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-ink2">
                        {s.engines.map((e) => (
                          <span key={e} className="inline-flex items-center gap-1">
                            <BrandIcon name={ENGINE_ICON[e]} size={14} showTitle={false} />
                            {e === "google_predicted" ? "Google (predicted)" : ENGINE_LABEL[e]}
                          </span>
                        ))}
                      </span>
                      {s.coverage?.url && (
                        <span className="flex max-w-full min-w-0 items-center gap-1 text-[11px] text-ink2">
                          {s.coverage.level === "none" && <span className="shrink-0">Closest:</span>}
                          <SiteIcon site={s.coverage.url} size={14} />
                          <span className="min-w-0 truncate">{pathOf(s.coverage.url)}</span>
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
    </Panel>
  );
}
