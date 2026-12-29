"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { BookOpen, ChevronDown, Columns3, Download, ExternalLink, FileText, Globe, ListPlus, List, LoaderCircle, Network, PenLine, RefreshCw, ScanEye, Search, Split, TriangleAlert } from "lucide-react";
import { useProperty } from "@/components/providers/PropertyProvider";
import { Empty, Panel, btnGhost, fmt, linkCls, pathOf, pickCls, rowOn } from "@/components/aivis/track/ui";
import { useViewParam } from "@/components/dashboard/useViewParam";
import { useTopOnChange, useWide } from "@/components/reports/kit";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { LlmPromptButton } from "@/components/ui/LlmPromptButton";
import { SortableTh, useTableSort } from "@/components/ui/SortableTh";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { usd } from "@/lib/dataforseo/prices";
import { downloadCsv } from "@/lib/export";
import { answerPlain, type EngineChange, type Market } from "@/lib/geo/fanout/history";
import { COVERAGE_LABEL, ENGINE_ICON, ENGINE_LABEL, noSearchesText, type BrandState, type CoverageRow } from "@/lib/geo/fanout/model";
import type { AnswerLimits } from "@/lib/geo/fanout/runs";
import type { FanoutAnswer, FanoutEngine } from "@/lib/geo/fanout/types";
import { keywordKey } from "@/lib/geo/visibility/keywords";
import { useLocations } from "@/lib/hooks/useLocations";
import { buildFanoutQueriesPrompt } from "@/lib/llm-prompt/fanout";
import { slug } from "@/lib/llm-prompt/md";
import { FanoutPage } from "./FanoutPage";
import { GetFanout } from "./GetFanout";
import { KeywordBox, keywordHref } from "./KeywordBox";
import { KeywordDetails } from "./KeywordDetails";
import { RunBoard, RunMap, RunSummary, type RunPick } from "./KeywordViews";
import { MarkTracked, useSearchTools } from "./SearchTools";
import { brandOfAnswer, type CoverageState, type KeywordData, type SlimRun } from "./keywordData";
import { runModel } from "./maps";
import { BRAND_WORD, BackfillProgress, BrandCell, CoverageBadge, CoveragePage, EngineChip, Loading, PageRef, PredictedBadge, Problem, SearchText, TrackedMark, brandRow, dateTime, fanoutFetch, noteCls, shortDate } from "./ui";
import { useVisit } from "./useVisit";
import { ownsHost } from "@/lib/geo/owns";
import { useSiteOption } from "@/lib/geo/useSiteOption";

/**
 * One keyword's fan-out by itself, per engine: what it searched (real or Predicted, always labelled),
 * your brand in the answer, the answer with its citations and the pages it read, a plain line for an
 * engine that failed or listed no searches, and free Knowledge Base coverage of those searches. The
 * Map and Board views draw the same run, above everything else.
 *
 * Free first: opening a keyword reads what is saved, with dates, and calls nothing. Only "Get fresh
 * fan-out" leads to the price card. A new run is saved beside the earlier ones, never over them, and
 * this page compares each engine with its own previous run.
 *
 * SPENDING: this page's tab gets its name from the address, and opens it again when it's clicked. So
 * nothing here may ever buy anything because of what's in the address. Only GetFanout's card can.
 *
 * Everything here was written by a model or read from the web: it renders as text.
 */

const NO_COVERAGE: CoverageState = { loading: false, kbPages: 0, rows: new Map(), skipped: 0 };
const COVERAGE_RANK = { covered: 3, weak: 2, none: 1 } as const;
const plural = (n: number, one: string, many = `${one}s`) => `${fmt(n)} ${n === 1 ? one : many}`;
const marketText = (m: Market | null, name: (code: string) => string) => (m ? `${m.locationName} · ${name(m.languageCode)}` : "Market not recorded");
const engineNames = (r: SlimRun) => r.engines.map((e) => (e.predicted ? "Google (predicted)" : ENGINE_LABEL[e.engine])).join(", ");

const LAYOUTS = ["answers", "map", "board"] as const;
type Layout = (typeof LAYOUTS)[number];
const VIEWS: PageView<Layout>[] = [
  { value: "answers", label: "Answers", icon: List },
  { value: "map", label: "Map", icon: Network },
  { value: "board", label: "Board", icon: Columns3 },
];

/** What every list of searches on the page needs. */
interface Shared {
  view: KeywordData;
  coverage: CoverageState;
  property: string;
  picked: RunPick | null;
  onPick: (pick: RunPick) => void;
}

/** Everything on the page that's about one keyword of one property. */
interface Held {
  view: KeywordData | null;
  error: string | null;
  freshOpen: boolean;
  coverage: CoverageState;
  chosen: RunPick | null;
}
const START: Held = { view: null, error: null, freshOpen: false, coverage: NO_COVERAGE, chosen: null };

export function KeywordPage() {
  const params = useSearchParams();
  const router = useRouter();
  const q = (params.get("q") ?? "").slice(0, 400);
  const runParam = params.get("run") ?? "";
  const [layout, setLayout] = useViewParam(LAYOUTS, "answers");
  useTopOnChange(layout);
  const wide = useWide();
  const { selected, loading: propertyLoading } = useProperty();
  const property = selected?.siteUrl ?? "";
  // Cleared as soon as the keyword or the property changes: a lookup can't be bought for the old one while
  // the new one is opening, or if it can't be opened.
  const { state, update } = useVisit(JSON.stringify([property, q]), START);
  const { view, error, freshOpen, coverage, chosen } = state;
  const setChosen = useCallback((next: RunPick | null) => update({ chosen: next }), [update]);
  const seq = useRef(0);
  const freshRef = useRef<HTMLDivElement>(null);
  const markTracked = useCallback((key: string) => update(({ view: v }) => (v && !v.tracked.includes(key) ? { view: { ...v, tracked: [...v.tracked, key] } } : {})), [update]);

  const load = useCallback(async () => {
    const id = ++seq.current;
    update({ error: null });
    try {
      const sp = new URLSearchParams({ ...(property ? { property } : {}), q, ...(runParam ? { run: runParam } : {}) });
      const json = await fanoutFetch<KeywordData>(`/api/geo/query-fan-out/keyword?${sp}`);
      if (id !== seq.current) return;
      update({ view: json });
      // Coverage comes after the page: a large Knowledge Base must not hold the saved answers up.
      if (json.key && (json.run?.answers.some((a) => a.fanOut.length) || json.seen.length)) {
        update((now) => ({ coverage: { ...now.coverage, loading: true } }));
        void fanoutFetch<{ kb: { pages: number }; rows: CoverageRow[]; skipped: number }>(`/api/geo/query-fan-out/keyword/coverage?${sp}`)
          .then((c) => id === seq.current && update({ coverage: { loading: false, kbPages: c.kb.pages, rows: new Map(c.rows.map((r) => [r.key, r] as const)), skipped: c.skipped } }))
          .catch(() => id === seq.current && update({ coverage: NO_COVERAGE }));
      } else update({ coverage: NO_COVERAGE });
    } catch (err) {
      if (id === seq.current) update({ error: (err as Error).message });
    }
  }, [update, property, q, runParam]);

  useEffect(() => {
    if (propertyLoading) return;
    void load();
  }, [propertyLoading, load]);

  const answers = view?.run?.answers;
  const model = useMemo(() => runModel(answers ?? [], coverage.rows), [answers, coverage.rows]);

  const openFresh = () => {
    update({ freshOpen: true });
    requestAnimationFrame(() => freshRef.current?.scrollIntoView({ block: "nearest" }));
  };

  // Every state has the same parts around the keyword box, so it isn't made again and keeps the focus.
  if (!q.trim() || !view)
    return (
      <MarkTracked.Provider value={markTracked}>
        {null}
        <FanoutPage title={q.trim() ? <SearchText>{q}</SearchText> : undefined}>
          <KeywordBox property={property} initial={q} />
          {!q.trim() ? (
            <Empty icon={<Search />} title="Type a keyword above">
              <p>You see what is already saved for it, free. Nothing is spent until you ask for a fresh lookup.</p>
            </Empty>
          ) : error ? (
            <Empty icon={<TriangleAlert />} title="Could not read this keyword">
              <p>{error}</p>
              <button type="button" onClick={() => void load()} className={`${btnGhost} mt-3`}>
                <RefreshCw aria-hidden /> Try again
              </button>
            </Empty>
          ) : (
            <Loading>Reading what is saved for this keyword…</Loading>
          )}
        </FanoutPage>
      </MarkTracked.Provider>
    );

  const keyword = view.keyword || q;
  const hasRuns = view.runs.length > 0;
  const nothing = !hasRuns && !view.seen.length;
  const showFresh = freshOpen || !hasRuns;
  const newest = view.runs[0];
  const savedNote =
    hasRuns || view.seen.length
      ? `Already saved for this keyword, free to read: ${[hasRuns ? `${plural(view.runs.length, "earlier lookup")} (latest ${dateTime(newest.at)})` : "", view.seen.length ? plural(view.seen.length, "search", "searches") + " from your checks" : ""].filter(Boolean).join(" and ")}. This run is saved next to them and never replaces them.`
      : null;

  // What's selected, if it's still there. A wide window starts with the keyword itself.
  const exists = (p: RunPick): boolean =>
    p.kind === "search"
      ? model.searches.some((s) => s.key === p.key) || view.seen.some((s) => s.key === p.key)
      : p.kind === "engine"
        ? model.engines.some((e) => e.engine === p.engine)
        : p.kind !== "page" || model.pages.some((x) => x.id === p.id);
  const picked: RunPick | null = chosen && exists(chosen) ? chosen : wide && !nothing ? { kind: "keyword" } : null;
  const shared: Shared = { view, coverage, property, picked, onPick: setChosen };
  const map = { keyword, model, checking: coverage.loading, picked, onPick: setChosen };
  // Nothing to draw without a run that listed searches.
  const drawable = hasRuns && model.searches.length > 0;
  const shown = drawable ? layout : "answers";
  // Another run of the same keyword, in the view that's on screen.
  const hrefOfRun = (run: string) => `${keywordHref(keyword, run)}${layout === "answers" ? "" : `&view=${layout}`}`;

  return (
    <MarkTracked.Provider value={markTracked}>
      <PageTools
        views={drawable ? VIEWS : undefined}
        view={shown}
        onView={setLayout}
        onExport={nothing ? undefined : () => exportCsv(view, coverage)}
        exportLabel="Export CSV"
        ask={nothing ? undefined : `AI ran these searches to answer “${view.keyword}”. Which ones should ${view.site || "my site"} cover first, and what should I write?`}
      />
      <FanoutPage
        title={<SearchText>{keyword}</SearchText>}
        meta={view.run ? `Run of ${dateTime(view.run.at)}` : "Opening a keyword is free"}
        panelFor={showFresh ? view.key : undefined}
        inspectorLabel="Selection"
        inspector={picked && !nothing ? <KeywordDetails picked={picked} view={view} model={model} coverage={coverage} property={property} onPick={setChosen} onClose={wide ? undefined : () => setChosen(null)} /> : null}
      >
        {shown === "answers" && <KeywordBox property={property} initial={keyword} />}
        {error && <Problem onRetry={() => void load()}>Could not refresh this page: {error}</Problem>}

        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <p className="min-w-0 flex-[1_1_16rem] text-xs text-ink2">
            {nothing
              ? "Nothing is saved for this keyword yet."
              : [hasRuns ? `${plural(view.runs.length, "saved lookup")}, latest ${dateTime(newest.at)}` : "", view.seen.length ? `${plural(view.seen.length, "search", "searches")} seen in your AI Visibility checks` : "", "free to read"].filter(Boolean).join(" · ")}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {!nothing && <ExportButtons view={view} coverage={coverage} property={property} />}
            {hasRuns && (
              <button type="button" onClick={() => (freshOpen ? update({ freshOpen: false }) : openFresh())} aria-expanded={freshOpen} className="rn-btn rn-btn-pri">
                <Split aria-hidden /> Get fresh fan-out <ChevronDown aria-hidden className={`transition-transform motion-reduce:transition-none ${freshOpen ? "rotate-180" : ""}`} />
              </button>
            )}
          </div>
        </div>

        {view.runMissing && (
          <p className="rounded-lg border border-line bg-panel px-4 py-2 text-xs text-ink" role="status">
            <StatusMark tone="mid" wrap>
              That saved run is no longer kept, so this shows the newest one for this keyword.
            </StatusMark>
          </p>
        )}

        {/* In every view: it can be waiting for answers. */}
        {showFresh && (
          <div ref={freshRef}>
            <GetFanout
              key={JSON.stringify([property, view.key])}
              data={{ market: view.market, site: view.site }}
              property={property}
              keyword={keyword}
              lookupKey={view.key}
              savedNote={savedNote}
              engines={newest?.engines.map((e) => e.engine)}
              onRan={(runId) => {
                update({ freshOpen: false, chosen: null });
                // A new run id: the address changes, so the page reads the run that was just saved.
                router.replace(hrefOfRun(runId));
              }}
            />
          </div>
        )}

        {!view.backfill.done && <BackfillProgress property={property} start={view.backfill} onDone={() => void load()} />}

        {nothing && view.backfill.done && (
          <Empty icon={<Split />} title="Nothing saved for this keyword yet">
            <p>Get fresh fan-out above asks each engine you pick, after showing the price. Or add it to your AI Visibility keywords, and its checks will record the searches too.</p>
            <Link href="/geo/ai-visibility/keywords" className={`${btnGhost} mt-3`}>
              <ScanEye aria-hidden /> Open AI Visibility keywords
            </Link>
          </Empty>
        )}

        {hasRuns && view.run && (
          <>
            {shown === "answers" ? <RunSummary {...map} /> : shown === "map" ? <RunMap {...map} /> : <RunBoard {...map} />}
            <RunPicker view={view} onPick={(id) => router.replace(hrefOfRun(id))} onRunAgain={openFresh} />
            {view.run.answers.map((a) => (
              <EngineAnswer key={a.id} answer={a} {...shared} />
            ))}
            {view.run.failed.map((f) => (
              <section key={f.engine} aria-label={`${ENGINE_LABEL[f.engine]} failed`} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-line bg-panel px-4 py-2.5 text-xs">
                <EngineChip engine={f.engine} />
                <span className="inline-flex items-start gap-1.5 font-medium text-danger" role="status">
                  <TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0" /> It failed in this run: {f.message}
                </span>
              </section>
            ))}
            {!view.run.answers.length && !view.run.failed.length && <p className="text-xs text-ink2">The answers of this run are no longer kept.</p>}
          </>
        )}

        {view.seen.length > 0 && <SeenPanel {...shared} />}
        {coverage.skipped > 0 && <p className="text-[11px] leading-4 text-ink2">Coverage was checked for the first searches only: {fmt(coverage.skipped)} more are on this page without it.</p>}
        {!nothing && !coverage.loading && !coverage.kbPages && (
          <p className="flex flex-wrap items-center gap-1 text-[11px] leading-4 text-ink2">
            <BookOpen aria-hidden className="size-3.5" /> To see which of these searches your site answers (free),
            <span>
              <Link href={property ? `/kb?kb=${encodeURIComponent(property)}` : "/kb"} className={linkCls}>
                build this site&apos;s Knowledge Base
              </Link>
              .
            </span>
          </p>
        )}
        <LimitsNote limits={view.limits} />
      </FanoutPage>
    </MarkTracked.Provider>
  );
}

/* ───────────────────────────── the saved runs and what changed ───────────────────────────── */

function RunPicker({ view, onPick, onRunAgain }: { view: KeywordData; onPick: (id: string) => void; onRunAgain: () => void }) {
  const run = view.run!;
  const slim = view.runs.find((r) => r.id === run.id);
  const { languages } = useLocations();
  const name = (code: string) => languages.find((l) => l.code === code)?.name ?? (code === "en" ? "English" : code);
  return (
    <Panel
      title={`Saved runs · ${fmt(view.runs.length)}`}
      action={
        <button type="button" onClick={onRunAgain} className="rn-btn rn-btn-sm" title="Asks first, with the price. A new run is saved next to this one and never replaces it.">
          <RefreshCw aria-hidden /> Run again
        </button>
      }
    >
      <div className="flex flex-col gap-3 px-4 py-3">
        <div className="flex flex-col gap-1">
          <label htmlFor="fanout-run" className="rn-label max-w-xl gap-1!">
            Show the run of
            <select id="fanout-run" value={run.id} onChange={(e) => onPick(e.target.value)} className="rn-in">
              {view.runs.map((r) => (
                <option key={r.id} value={r.id}>
                  {dateTime(r.at)} · {engineNames(r) || "no answer"} · {plural(r.searches, "search", "searches")}
                </option>
              ))}
            </select>
          </label>
          <p className="text-[11px] leading-4 text-ink2">
            {dateTime(run.at)} · {marketText(run.market, name)}
            {run.cost > 0 ? ` · DataForSEO reported ${usd(run.cost)}` : ""}
            {run.old ? " · From before this version: the market was not recorded, and engines asked in the same minute are shown as one run." : ""}
            {run.trimmed || slim?.trimmed ? " · The limit on saved answers has removed part of this run." : ""}
          </p>
        </div>
        <Changes changes={view.changes} />
      </div>
    </Panel>
  );
}

function Changes({ changes }: { changes: EngineChange[] }) {
  if (!changes.length) return null;
  // Every engine new: one line, not a list of the same sentence.
  if (changes.every((c) => c.status === "first")) return <p className="text-xs text-ink2">The first saved run of {changes.length === 1 ? "this engine" : "these engines"} for this keyword, so there is nothing to compare yet.</p>;
  return (
    <div className="text-xs">
      <h3 className="font-semibold text-ink">What changed since the previous run</h3>
      <p className="mt-1 max-w-[110ch] text-[11px] leading-4 text-ink2">
        AI answers vary from run to run: the same question can bring different searches. A change here is not proof that anything changed about your site; look for what keeps coming back. Each engine is compared only with itself, and a predicted list only with a predicted list.
      </p>
      <ul className="mt-1 divide-y divide-line">
        {changes.map((c) => (
          <li key={c.engine} className="flex flex-col gap-1 py-2 last:pb-0">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <EngineChip engine={c.engine} />
              <span className="min-w-0 text-ink2">{changeLine(c)}</span>
            </div>
            {c.brandChanged && c.brandBefore && c.brandAfter && (
              <p className="font-medium text-ink">
                Your brand: {BRAND_WORD[c.brandBefore]} → {BRAND_WORD[c.brandAfter]}
              </p>
            )}
            {(c.added.length > 0 || c.gone.length > 0 || c.reworded.length > 0) && (
              <ul className="flex flex-col gap-0.5">
                {[...c.added.map((text) => ["New", text]), ...c.gone.map((text) => ["Gone", text]), ...c.reworded.map((r) => ["Reworded", r.to])].map(([word, text]) => (
                  <li key={`${word} ${text}`} className="[overflow-wrap:anywhere]">
                    <span className="font-semibold text-ink">{word}:</span> <SearchText>{text}</SearchText>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function changeLine(c: EngineChange): string {
  const since = c.previous ? `Since ${shortDate(c.previous.at)}` : "";
  switch (c.status) {
    case "first":
      return "The first saved run of this engine, so there is nothing to compare yet.";
    case "failed":
      return "It failed in this run, so there is nothing to compare.";
    case "not_asked":
      return `Not asked in this run (it was on ${shortDate(c.previous?.at)}).`;
    case "no_searches":
      return `${since}: at least one of the two answers listed no searches, so the searches cannot be compared.`;
    default: {
      const parts = [c.added.length ? `${fmt(c.added.length)} new` : "", c.gone.length ? `${fmt(c.gone.length)} gone` : "", c.reworded.length ? `${fmt(c.reworded.length)} reworded` : "", c.same ? `${fmt(c.same)} the same` : ""].filter(Boolean);
      return `${since}: ${parts.join(" · ") || "no change"}`;
    }
  }
}

/* ───────────────────────────── one engine's answer ───────────────────────────── */

function EngineAnswer({ answer: a, ...shared }: { answer: FanoutAnswer } & Shared) {
  const brand = brandOfAnswer(a);
  const on = shared.picked?.kind === "engine" && shared.picked.engine === a.engine;
  const name = a.predicted ? "Google (predicted)" : ENGINE_LABEL[a.engine];
  return (
    <Panel
      title={
        <button type="button" aria-pressed={on} onClick={() => shared.onPick({ kind: "engine", engine: a.engine })} className={`inline-flex items-center gap-1.5 ${pickCls}`}>
          <BrandIcon name={ENGINE_ICON[a.engine]} size={16} showTitle={false} />
          {name}
        </button>
      }
      className={on ? "border-acc!" : ""}
      action={
        <>
          {a.predicted ? (
            <PredictedBadge />
          ) : (
            <span className="rn-tag" title="The searches this engine really ran">
              Real
            </span>
          )}
          {!a.predicted && <BrandCell row={brandRow(brand)} label={brand === "cited" && a.brand.position ? `Cited, #${a.brand.position}` : BRAND_WORD[brand]} />}
          {a.cost > 0 && <span className="text-xs text-ink2 tabular-nums">{usd(a.cost)}</span>}
        </>
      }
    >
      <p className={noteCls}>{a.predicted ? "Predicted by your AI model. Google does not show the searches AI Mode runs, so no engine actually ran these." : `The searches ${ENGINE_LABEL[a.engine]} ran to write this answer${a.model ? ` (${a.model})` : ""}.`}</p>
      {a.fanOut.length ? (
        <SearchTable searches={a.fanOut} {...shared} />
      ) : (
        <p className="px-4 py-3 text-xs text-ink2" role="status">
          {noSearchesText(a.engine)}.
        </p>
      )}
      {!a.predicted && <AnswerDetail answer={a} site={shared.view.site} />}
    </Panel>
  );
}

function SearchTable({ searches: list, ...shared }: { searches: string[] } & Shared) {
  const { coverage, picked, onPick } = shared;
  const rows = useMemo(() => list.map((query) => ({ query, key: keywordKey(query) })), [list]);
  const sort = useTableSort(rows, {
    query: (r) => r.query.toLowerCase(),
    coverage: {
      value: (r) => {
        const c = coverage.rows.get(r.key);
        return c ? COVERAGE_RANK[c.level] : null;
      },
      first: "asc",
    },
  });
  return (
    <div className="overflow-x-auto">
      <table className="rn-tbl" style={{ minWidth: 600 }}>
        <caption className="sr-only">The searches this engine ran for the keyword</caption>
        <thead>
          <tr>
            <SortableTh sort={sort} col="query">
              Search
            </SortableTh>
            <SortableTh sort={sort} col="coverage" className="w-56">
              Your site
            </SortableTh>
            <th scope="col" className="w-44">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {sort.rows.map((r) => {
            const c = coverage.rows.get(r.key);
            const on = picked?.kind === "search" && picked.key === r.key;
            return (
              <tr key={r.key} className={on ? rowOn : undefined}>
                <td>
                  <SearchName query={r.query} on={on} onPick={() => onPick({ kind: "search", key: r.key })} />
                </td>
                <td className="max-w-56">
                  <CoverageCell c={c} loading={coverage.loading} />
                </td>
                <td className="text-right">
                  <SearchActions query={r.query} rowKey={r.key} page={c?.url ?? null} {...shared} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** One search: as long as the engine wrote it (ChatGPT's real ones run to a dozen words and more), wrapped, never cut. */
function SearchName({ query, on, onPick }: { query: string; on: boolean; onPick: () => void }) {
  return (
    <button type="button" aria-pressed={on} onClick={onPick} className={`${pickCls} font-medium`}>
      <SearchText>{query}</SearchText>
    </button>
  );
}

function CoverageCell({ c, loading }: { c: CoverageRow | undefined; loading: boolean }) {
  if (!c && loading)
    return (
      <span className="inline-flex items-center gap-1.5 text-ink2" role="status">
        <LoaderCircle aria-hidden className="size-3 motion-safe:animate-spin" /> Checking
      </span>
    );
  return (
    <>
      <CoverageBadge level={c?.level} />
      <CoveragePage row={c} className="mt-0.5" />
    </>
  );
}

function SearchActions({ query, rowKey, view, property, page }: { query: string; rowKey: string; page: string | null } & Pick<Shared, "view" | "property">) {
  const tools = useSearchTools({ query, rowKey, view, property, page });
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <span className="inline-flex items-center gap-1">
        {tools.tracked ? (
          <TrackedMark tracked />
        ) : (
          <button
            type="button"
            disabled={tools.busy}
            onClick={tools.track}
            className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm"
            aria-label={`Check “${query}” in AI Visibility`}
            title="Add it to AI Visibility's keywords, so a run checks your brand for it. Free: nothing is checked now."
          >
            {tools.busy ? <LoaderCircle aria-hidden className="motion-safe:animate-spin" /> : <ListPlus aria-hidden />}
          </button>
        )}
        <button type="button" onClick={tools.write} className="rn-btn rn-btn-quiet rn-btn-sm px-2!" title="Write content that answers it, in AI chat">
          <PenLine aria-hidden /> Write
        </button>
      </span>
      {tools.error && (
        <span className="text-[11px] font-medium text-danger" role="alert">
          {tools.error}
        </span>
      )}
    </span>
  );
}

const summaryCls = "flex cursor-pointer items-center gap-1.5 rounded-sm font-medium text-ink select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc [&::-webkit-details-marker]:hidden";

function AnswerDetail({ answer: a, site }: { answer: FanoutAnswer; site: string }) {
  const text = useMemo(() => answerPlain(a.text), [a.text]);
  useSiteOption(site);
  // The site's own host and subdomains, never its parent's (lib/geo/owns.ts).
  const mine = (domain: string) => !!site && ownsHost(site, domain);
  return (
    <div className="divide-y divide-line border-t border-line text-xs">
      {text ? (
        <details className="group px-4 py-2.5">
          <summary className={summaryCls}>
            <FileText aria-hidden className="size-3.5 text-ink3" /> The answer <Turn />
          </summary>
          {/* Focusable, so the keyboard can scroll it. */}
          <p tabIndex={0} aria-label="The answer" className="mt-2 max-h-96 max-w-[90ch] overflow-y-auto rounded-sm pr-1 leading-[19px] whitespace-pre-wrap text-ink2 [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-acc">
            <SearchText>{text}</SearchText>
          </p>
        </details>
      ) : (
        <p className="px-4 py-2.5 text-ink2">No answer text came back.</p>
      )}
      <details className="group px-4 py-2.5">
        <summary className={summaryCls}>
          <ExternalLink aria-hidden className="size-3.5 text-ink3" /> Cited pages · {fmt(a.citations.length)} <Turn />
        </summary>
        {a.citations.length ? (
          <ul className="mt-2 flex flex-col gap-2">
            {dedupe(a.citations).map((c) => (
              <li key={c.url} className="flex min-w-0 flex-col items-start">
                <PageRef url={c.url} domain={c.domain} title={c.title || pathOf(c.url)} />
                <span className="pl-5 text-[11px] text-ink2">
                  {c.domain}
                  {mine(c.domain) ? " · your site" : ""}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1.5 text-ink2">This answer cited no pages.</p>
        )}
      </details>
      <details className="group px-4 py-2.5">
        <summary className={summaryCls}>
          <Globe aria-hidden className="size-3.5 text-ink3" /> Pages read · {a.pool.length ? fmt(a.pool.length) : "not reported"} <Turn />
        </summary>
        {a.pool.length ? (
          <ul className="mt-2 flex flex-col gap-1.5">
            {a.pool.map((p) => (
              <li key={p.url} className="flex min-w-0 flex-wrap items-center gap-x-2">
                <PageRef url={p.url} domain={p.domain} />
                {mine(p.domain) && <span className="rn-tag">Your site</span>}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1.5 text-ink2">This engine does not report which pages it read, beyond the ones it cited.</p>
        )}
      </details>
    </div>
  );
}

const Turn = () => <ChevronDown aria-hidden className="size-3.5 text-ink3 transition-transform group-open:rotate-180 motion-reduce:transition-none" />;

const dedupe = (list: FanoutAnswer["citations"]) => {
  const seen = new Set<string>();
  return list.filter((c) => (seen.has(c.url) ? false : (seen.add(c.url), true)));
};

/* ───────────────────────────── searches seen in checks ───────────────────────────── */

function SeenPanel(shared: Shared) {
  const { view, coverage, picked, onPick } = shared;
  const sort = useTableSort(view.seen, {
    query: (r) => r.query.toLowerCase(),
    engine: (r) => ENGINE_LABEL[r.engine],
    brand: { value: (r) => ({ cited: 3, named: 2, absent: 1, none: 0 })[r.brand], first: "desc" },
    seen: { value: (r) => r.lastSeen, first: "desc" },
    coverage: {
      value: (r) => {
        const c = coverage.rows.get(r.key);
        return c ? COVERAGE_RANK[c.level] : null;
      },
      first: "asc",
    },
  });
  return (
    <Panel title={`Seen in your checks · ${fmt(view.seen.length)}`}>
      <p className={noteCls}>Searches your AI Visibility checks and “Get every mention” recorded for this keyword. No answer text is kept for these, only the searches and your brand in the answer.</p>
      <div className="overflow-x-auto">
        <table className="rn-tbl" style={{ minWidth: 860 }}>
          <caption className="sr-only">Searches recorded for this keyword by your checks</caption>
          <thead>
            <tr>
              <SortableTh sort={sort} col="query">
                Search
              </SortableTh>
              <SortableTh sort={sort} col="engine">
                Engine
              </SortableTh>
              <SortableTh sort={sort} col="brand">
                Your brand
              </SortableTh>
              <SortableTh sort={sort} col="seen">
                Last seen
              </SortableTh>
              <SortableTh sort={sort} col="coverage">
                Your site
              </SortableTh>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {sort.rows.map((r) => {
              const c = coverage.rows.get(r.key);
              const on = picked?.kind === "search" && picked.key === r.key;
              return (
                <tr key={`${r.engine}-${r.key}`} className={on ? rowOn : undefined}>
                  <td>
                    <SearchName query={r.query} on={on} onPick={() => onPick({ kind: "search", key: r.key })} />
                  </td>
                  <td>
                    <EngineChip engine={r.engine} />
                  </td>
                  <td>
                    <BrandCell row={brandRow(r.brand)} label={BRAND_WORD[r.brand]} />
                  </td>
                  <td className="whitespace-nowrap">
                    {shortDate(r.lastSeen)}
                    {r.times > 1 && <span className="block text-[11px] text-ink2">seen {fmt(r.times)} times</span>}
                  </td>
                  <td className="max-w-56">
                    <CoverageCell c={c} loading={coverage.loading} />
                  </td>
                  <td className="text-right">
                    <SearchActions query={r.query} rowKey={r.key} page={c?.url ?? null} {...shared} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

/* ───────────────────────────── exports and the limit ───────────────────────────── */

interface ExportRow {
  source: string;
  engine: FanoutEngine;
  predicted: boolean;
  query: string;
  brand: BrandState;
  at: string;
  market: Market | null;
}

function exportRows(view: KeywordData): ExportRow[] {
  const out: ExportRow[] = [];
  for (const a of view.run?.answers ?? []) for (const q of a.fanOut) out.push({ source: "Lookup", engine: a.engine, predicted: a.predicted, query: q, brand: brandOfAnswer(a), at: a.createdAt, market: a.market ?? null });
  for (const s of view.seen) out.push({ source: "AI Visibility check", engine: s.engine, predicted: s.engine === "google_predicted", query: s.query, brand: s.brand, at: s.lastSeen, market: null });
  return out;
}

function exportCsv(view: KeywordData, coverage: CoverageState): void {
  const keyword = view.keyword;
  downloadCsv(
    `query-fan-out-${slug(keyword, 60)}`,
    ["Keyword", "Source", "Saved", "Engine", "Real or predicted", "Search", "Your brand", "Coverage", "Best page", "Tracked", "Market"],
    exportRows(view).map((r) => {
      const c = coverage.rows.get(keywordKey(r.query));
      return [keyword, r.source, r.at.slice(0, 16).replace("T", " "), ENGINE_LABEL[r.engine], r.predicted ? "Predicted" : "Real", r.query, BRAND_WORD[r.brand], c ? COVERAGE_LABEL[c.level] : "", c?.url ?? "", view.tracked.includes(keywordKey(r.query)) ? "yes" : "no", r.market ? `${r.market.locationName}, ${r.market.languageCode}` : ""];
    }),
  );
}

function ExportButtons({ view, coverage, property }: { view: KeywordData; coverage: CoverageState; property: string }) {
  const keyword = view.keyword;
  return (
    <>
      <button type="button" className="rn-btn rn-btn-sm" onClick={() => exportCsv(view, coverage)}>
        <Download aria-hidden /> CSV
      </button>
      <LlmPromptButton
        siteUrl={view.property}
        hint="A Markdown prompt that writes the passage each of these searches needs — for ChatGPT, Claude, a coding agent or a writer"
        build={() =>
          buildFanoutQueriesPrompt({
            site: view.site || property,
            property: view.property,
            at: view.run?.at ?? new Date().toISOString(),
            filter: `the keyword “${keyword}”`,
            queries: exportRows(view).map((r) => {
              const c = coverage.rows.get(keywordKey(r.query));
              return { query: r.query, engines: [r.predicted ? "Google (predicted)" : ENGINE_LABEL[r.engine]], predictedOnly: r.predicted, keywords: [keyword], keywordCount: 1, brand: BRAND_WORD[r.brand], coverage: c ? COVERAGE_LABEL[c.level] : null, page: c?.url ?? null, heading: c?.heading ?? null };
            }),
          })
        }
      />
    </>
  );
}

/** The limit on saved answers, said where the saved answers are. */
export function LimitsNote({ limits }: { limits: AnswerLimits }) {
  return (
    <p className="text-[11px] leading-4 text-ink2">
      Up to {fmt(limits.paidMax)} answers you paid for and {fmt(limits.predictedMax)} predicted lists are kept per site, the newest first ({fmt(limits.paid)} and {fmt(limits.predicted)} now).
      {limits.paidDropped > 0 && ` ${fmt(limits.paidDropped)} older paid ${limits.paidDropped === 1 ? "answer was" : "answers were"} dropped.`}
      {limits.predictedDropped > 0 && ` ${fmt(limits.predictedDropped)} older predicted ${limits.predictedDropped === 1 ? "list was" : "lists were"} dropped.`}
      {(limits.paidDropped > 0 || limits.predictedDropped > 0) && " Their searches stay in the Queries table."}
    </p>
  );
}
