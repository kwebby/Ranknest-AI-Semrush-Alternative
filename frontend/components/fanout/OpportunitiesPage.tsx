"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { BookOpen, ChevronDown, ChevronRight, Columns3, ExternalLink, List, LoaderCircle, Network, PenLine, RefreshCw, Search, Sparkles, Split, TriangleAlert } from "lucide-react";
import { useProperty } from "@/components/providers/PropertyProvider";
import { Empty, Panel, btnGhost, btnPrimary, fmt, linkCls, pathOf, pickCls, rowOn } from "@/components/aivis/track/ui";
import { useViewParam } from "@/components/dashboard/useViewParam";
import { Facts, InspectorHead, InspectorSection, useTopOnChange, useWide } from "@/components/reports/kit";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { LlmPromptButton } from "@/components/ui/LlmPromptButton";
import { Pager } from "@/components/ui/Pager";
import { SortableTh, useTableSort } from "@/components/ui/SortableTh";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { aiCallsText } from "@/lib/geo/fanout/answers";
import type { HeldAnalysis } from "@/lib/geo/fanout/analyze";
import { COVERAGE_LABEL, PRIORITY_RANK, type CoverageAnalysis, type CoverageLevel, type CoverageRow, type Opportunity, type OpportunityAnalysis } from "@/lib/geo/fanout/model";
import type { FanoutEngine } from "@/lib/geo/fanout/types";
import { keywordKey } from "@/lib/geo/visibility/keywords";
import { opportunityPrompt } from "@/lib/geo/fanout/write";
import { hrefOf } from "@/lib/geo/grounding/url";
import { buildFanoutOpportunitiesPrompt } from "@/lib/llm-prompt/fanout";
import { FanoutPage } from "./FanoutPage";
import { DiscardAnalysis, KeptAnalysis, missingText } from "./KeptAnalyses";
import { OpportunityBoard, OpportunityMap, PRIORITY_LABEL, answersText, type OppPick } from "./OpportunityViews";
import { notDone } from "./lookups";
import { RunningElsewhere } from "./PaidLookups";
import { BackfillProgress, CoverageBadge, EngineChip, Loading, PageRef, Problem, SearchText, enginesText, fanoutFetch, noteCls, shortDate, useWriteHandoff, type BackfillState } from "./ui";
import { useVisit } from "./useVisit";

/**
 * GEO → Query Fan-Out → Opportunities. Two steps, the first free:
 *   1. Search every fan-out query in the user's Knowledge Base (keywords only, no embeddings key
 *      spent): covered / weak / not covered, with the best page and heading. Shown at once.
 *   2. "Analyze with AI" — asks first, naming its AI calls (free on a plan, the key's price on a
 *      key): the weak and uncovered queries grouped into at most 15 things to write. Saved, and
 *      reopened on the next visit. Each has Write (the AI chat hand-off) and the list exports as an
 *      LLM prompt.
 * The Board and Map views show the same things to write, above the list and the coverage table.
 *
 * SPENDING: `analyze` is the only thing here that spends, and only its question's own button calls it.
 * It sends exactly what the question showed: its property, its calls, its size and its AI model. With a
 * stopped analysis, that's only the calls it still needs. `search` is free, and only its own button
 * calls it. So is saving or discarding a stopped analysis (./KeptAnalyses).
 *
 * Everything about one property is in `useVisit`, so it's cleared as soon as the property changes: a
 * price shown for one can't be approved for another.
 *
 * The Knowledge Base is the site's own, or the same website's built under another form of its property
 * (sc-domain: or https://, with or without www.): the page then says which one it searched. With none, it
 * says so for this site, links to building this site's, and looks again when the user comes back to it.
 * Every query says which AI ran it (`engines`), with its logo and its name.
 */

interface State {
  property: string | null;
  site: string;
  queries: number;
  /** The Knowledge Base searched: `insteadOf` when it was built under another form of this site's property. */
  kb: { property: string | null; pages: number; insteadOf?: string; lastSync?: string | null };
  /** The AIs that ran each searched query, by its key. */
  engines?: Record<string, FanoutEngine[]>;
  ai: { ready: boolean; label: string; plan: boolean };
  coverage: CoverageAnalysis | null;
  opportunities: OpportunityAnalysis | null;
  plan: { calls: number; queries: number; skipped: number; tokens: number; maxOut: number };
  backfill: BackfillState;
  /** Analyses that are running, or stopped and waiting for a person. */
  held?: HeldAnalysis[];
  /** The price card's token: with it, the server can tell whether this analysis has been made since. */
  card?: string;
}

/** An open price question, with everything it shows. Nothing else is ever sent. */
interface Ask {
  /** The stopped analysis it finishes, or null for a whole one. */
  finish: HeldAnalysis | null;
  property: string;
  calls: number;
  queries: number;
  skipped: number;
  tokens: number;
  maxOut: number;
  ai: State["ai"];
  card?: string;
}

/** Everything on the page that's about one property. */
interface Held {
  state: State | null;
  /** Which load is the newest. */
  load: number;
  error: string | null;
  searching: boolean;
  asking: Ask | null;
  /** What this window is paying for: a whole analysis, or the rest of the one with this id. */
  analyzing: "all" | { finish: string } | null;
  /** A stopped analysis being saved or discarded, and how that went. */
  changing: { id: string; what: "keep" | "discard" } | null;
  keptError: { id: string; message: string } | null;
  /** The stopped analysis that discarding is being asked about. */
  discarding: string | null;
  stepError: string | null;
  note: string | null;
  chosen: OppPick | null;
  /** The thing to write that's too long to hand to AI chat, and whether its details panel's button was pressed. */
  tooLong: "list" | "details" | null;
}
const START: Held = {
  state: null, load: 0, error: null, searching: false, asking: null, analyzing: null, changing: null, keptError: null, discarding: null, stepError: null, note: null, chosen: null, tooLong: null,
};

const API = "/api/geo/query-fan-out/opportunities";
const PAGE = 50;
const NO_ENGINES: readonly FanoutEngine[] = [];

const LAYOUTS = ["list", "board", "map"] as const;
type Layout = (typeof LAYOUTS)[number];
const VIEWS: PageView<Layout>[] = [
  { value: "list", label: "List", icon: List },
  { value: "board", label: "Board", icon: Columns3 },
  { value: "map", label: "Map", icon: Network },
];

export function OpportunitiesPage() {
  const { selected, loading: propertyLoading } = useProperty();
  const property = selected?.siteUrl ?? "";
  const [layout, setLayout] = useViewParam(LAYOUTS, "list");
  useTopOnChange(layout);
  const wide = useWide();
  const { state: held, update, isCurrent } = useVisit(property, START);
  const { state, error, searching, asking, analyzing, changing, keptError, stepError, note, chosen, tooLong } = held;
  const setChosen = useCallback((next: OppPick | null) => update({ chosen: next }), [update]);
  const { fits, send } = useWriteHandoff();
  const loads = useRef(0);
  // The visit that's sending something, known before the page draws again: a double click sends one request.
  const sending = useRef<typeof update | null>(null);
  /** The last question that was answered yes. Each one's yes works once, whenever it's pressed. */
  const answered = useRef<Ask | null>(null);

  const load = useCallback(async () => {
    const id = (loads.current += 1);
    update({ load: id });
    try {
      const json = await fanoutFetch<State>(`${API}?${new URLSearchParams(property ? { property } : {})}`);
      // Only the newest one counts: an older reply can come back after it.
      update((now) => (now.load !== id ? {} : { state: json, error: null }));
    } catch (err) {
      update((now) => (now.load !== id ? {} : { error: (err as Error).message }));
    }
  }, [update, property]);

  useEffect(() => {
    if (propertyLoading) return;
    void load();
  }, [propertyLoading, load]);

  const list = useMemo(
    () => [...(state?.opportunities?.opportunities ?? [])].sort((a, b) => PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority] || b.queries.length - a.queries.length),
    [state?.opportunities],
  );
  const byQuery = useMemo(() => new Map((state?.coverage?.rows ?? []).map((r) => [r.query, r] as const)), [state?.coverage]);
  // Stable, so the map is only laid out again when what it shows changes.
  const engines = state?.engines;
  const enginesOf = useCallback((query: string): readonly FanoutEngine[] => engines?.[byQuery.get(query)?.key ?? keywordKey(query)] ?? NO_ENGINES, [engines, byQuery]);

  // No Knowledge Base yet: built in another window, or while this one was open, it shows when the user comes back.
  const noKb = !!state && !!state.property && state.backfill?.done !== false && state.queries > 0 && !state.kb.pages;
  useEffect(() => {
    if (!noKb) return;
    const again = () => {
      if (document.visibilityState !== "hidden") void load();
    };
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.removeEventListener("focus", again);
      document.removeEventListener("visibilitychange", again);
    };
  }, [noKb, load]);

  const search = async () => {
    if (!state?.property) return;
    update({ searching: true, stepError: null });
    try {
      await fanoutFetch(API, { method: "POST", body: JSON.stringify({ property: state.property, action: "coverage" }) });
      if (isCurrent()) await load();
    } catch (err) {
      update({ stepError: (err as Error).message });
    } finally {
      update({ searching: false });
    }
  };

  const analyze = async () => {
    // Only what the question showed, and only while it's still the one on the page.
    if (!asking || answered.current === asking || sending.current === update || !isCurrent()) return;
    answered.current = asking;
    sending.current = update;
    const { finish, property: site, calls, tokens, ai: model, card } = asking;
    update({ analyzing: finish ? { finish: finish.id } : "all", stepError: null, keptError: null, note: null });
    const order = { property: site, approvedCalls: calls, approvedTokens: tokens, approvedModel: model.label };
    try {
      const json = await fanoutFetch<{ joined?: boolean }>(API, { method: "POST", body: JSON.stringify(finish ? { ...order, action: "finish", id: finish.id } : { ...order, action: "analyze", card }) });
      update({ note: json.joined ? "This analysis was already running, or had just finished, so that one was opened. You weren't charged again." : null });
    } catch (err) {
      const e = err as Error & { code?: string };
      const message = e.code === "network" ? `${e.message} The analysis may still be running, and may have been paid for. If it is, it shows on this page: check before you start another.` : e.message;
      update(finish ? { keptError: { id: finish.id, message } } : { stepError: message });
    }
    update({ asking: null });
    // Whatever happened: what's saved, what's kept, and any new price. A new price needs a new yes.
    if (isCurrent()) await load();
    if (sending.current === update) sending.current = null;
    update({ analyzing: null });
  };

  /** Saves or discards a stopped analysis. Free. If it fails, the analysis stays as it was. */
  const settle = async (id: string, what: "keep" | "discard") => {
    if (!state?.property || sending.current === update || !isCurrent()) return;
    sending.current = update;
    update({ changing: { id, what }, keptError: null, discarding: null });
    try {
      await fanoutFetch(API, { method: "POST", body: JSON.stringify({ property: state.property, action: what, id, ...(what === "discard" ? { confirmed: true } : {}) }) });
    } catch (err) {
      update({ keptError: { id, message: notDone(err, what === "keep" ? "save" : what) } });
    }
    if (isCurrent()) await load();
    if (sending.current === update) sending.current = null;
    update({ changing: null });
  };

  if (!state && !error)
    return (
      <FanoutPage ownNotice>
        <Loading>Loading…</Loading>
      </FanoutPage>
    );
  if (!state)
    return (
      <FanoutPage ownNotice>
        <Empty icon={<TriangleAlert />} title="Could not load the opportunities">
          <p>{error}</p>
          <button type="button" onClick={() => void load()} className={`${btnGhost} mt-3`}>
            <RefreshCw aria-hidden /> Try again
          </button>
        </Empty>
      </FanoutPage>
    );

  if (!state.site || !state.property)
    return (
      <FanoutPage ownNotice>
        <Empty icon={<Split />} title="No property selected">
          <p>Pick a property with the picker at the top: its fan-out queries are compared with its own pages.</p>
        </Empty>
      </FanoutPage>
    );

  const { coverage, opportunities, plan, ai, property: shownProperty } = state;
  const site = state.site;

  // Paid work that isn't saved comes first, whatever else the page can show.
  const works = (state.held ?? []).filter((a) => !(analyzing && a.state === "running"));
  const asked = works.find((a) => a.id === held.discarding && a.state === "waiting");
  const kept = works.length > 0 && (
    <section aria-label="Paid analyses" className="flex flex-col gap-3">
      {works.map((a) =>
        a.state === "running" ? (
          <RunningElsewhere key={a.id} onCheck={() => void load()}>
            {`The AI analysis of ${site}`}
          </RunningElsewhere>
        ) : (
          <KeptAnalysis
            key={a.id}
            analysis={a}
            site={site}
            canFinish={ai.ready}
            busy={changing?.id === a.id ? changing.what : analyzing && analyzing !== "all" && analyzing.finish === a.id ? "finish" : null}
            locked={!!changing || !!analyzing}
            error={keptError?.id === a.id ? keptError.message : null}
            onFinish={() => update({ asking: { finish: a, property: shownProperty, calls: a.calls, queries: a.missing.queries, skipped: 0, tokens: a.tokens, maxOut: a.maxOut, ai } })}
            onKeep={() => void settle(a.id, "keep")}
            onDiscard={() => update({ discarding: a.id })}
          />
        ),
      )}
    </section>
  );
  const said = (
    <>
      {note && (
        <p role="status" className="rounded-lg border border-line bg-panel px-4 py-2 text-xs text-ink">
          {note}
        </p>
      )}
      {keptError && !works.some((a) => a.id === keptError.id) && <Problem>{keptError.message}</Problem>}
    </>
  );
  const dialogs = (
    <>
      {asked && <DiscardAnalysis analysis={asked} site={site} onDiscard={() => void settle(asked.id, "discard")} onClose={() => update({ discarding: null })} />}
      {asking && <PriceQuestion ask={asking} site={site} busy={!!analyzing} onYes={() => void analyze()} onNo={() => update({ asking: null })} />}
    </>
  );
  /** A state with nothing to analyze yet. Paid work still shows in it. */
  const only = (content: ReactNode, ownNotice = false) => (
    <>
      <FanoutPage ownNotice={ownNotice}>
        {kept}
        {said}
        {content}
      </FanoutPage>
      {dialogs}
    </>
  );

  // The one-time copy of earlier AI Visibility checks: until it is in, "no fan-out queries" would be wrong.
  if (state.backfill && !state.backfill.done) return only(<BackfillProgress key={shownProperty} property={shownProperty} start={state.backfill} onDone={() => void load()} />, true);

  if (!state.queries)
    return only(
      <Empty icon={<Split />} title="No fan-out queries to analyze yet">
        <p>Collect them first: check your keywords on ChatGPT in AI Visibility, or get the fan-out for a keyword on the Queries tab.</p>
        <Link href="/geo/query-fan-out" className={`${btnPrimary} mt-4`}>
          <Split aria-hidden /> Go to Queries
        </Link>
      </Empty>,
    );

  if (!state.kb.pages)
    return only(
      <Empty icon={<BookOpen />} title={`No Knowledge Base for ${site} yet`}>
        <p>
          Opportunities compare the {fmt(state.queries)} fan-out queries with your own pages, which come from the Knowledge Base. A Knowledge Base is built for one site at a time, and none has pages for{" "}
          <span className="inline-flex items-center gap-1 align-bottom font-medium text-ink">
            <SiteIcon site={shownProperty} size={14} />
            {shownProperty}
          </span>{" "}
          yet, under this property or another form of it in Search Console (sc-domain:, https://, with or without www.).
        </p>
        <p className="mt-2">Build it once: it reads your site&apos;s pages, and asks first if it would use your embeddings key. This page looks again when you come back to it.</p>
        <Link href={`/kb?kb=${encodeURIComponent(shownProperty)}`} className={`${btnPrimary} mt-4`}>
          <BookOpen aria-hidden /> Build the Knowledge Base for {site}
        </Link>
      </Empty>,
    );

  const stale = !!(opportunities && coverage && opportunities.coverageId !== coverage.id);
  // The Knowledge Base the last search used, when it isn't this property's own.
  const searchedIn = coverage && coverage.property !== shownProperty ? coverage.property : null;
  const view = list.length ? layout : "list";

  // What's selected, if it's still there. A wide window starts with the first thing to write, or the first search.
  const item = chosen?.kind === "item" ? list.find((o) => o.id === chosen.id) : undefined;
  const row = chosen?.kind === "query" ? byQuery.get(chosen.query) : undefined;
  const picked: OppPick | null =
    item || row ? chosen : !wide ? null : list[0] ? { kind: "item", id: list[0].id } : coverage?.rows[0] ? { kind: "query", query: coverage.rows[0].query } : null;
  const shownItem = picked?.kind === "item" ? list.find((o) => o.id === picked.id) : undefined;
  const shownRow = picked?.kind === "query" ? byQuery.get(picked.query) : undefined;
  const close = wide ? undefined : () => setChosen(null);

  const write = (o: Opportunity, from: "list" | "details") => {
    // An article's closest existing page: the best (even weak) match among its queries.
    const related = o.queries.map((q) => byQuery.get(q)).find((r) => r?.url)?.url ?? null;
    update({ tooLong: send(opportunityPrompt(o, site, fits, related)) ? null : from });
  };

  // In the Board and Map views, these come after what to write.
  const steps = (
    <Panel title="Find what to cover next">
      <ol className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,300px),1fr))] gap-3 px-4 py-3 text-xs">
        <li className="flex flex-col items-start gap-2 rounded-md border border-line bg-sunk px-3.5 py-3">
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold text-ink">Search your Knowledge Base</h3>
            <span className="rn-tag">Step 1 · free</span>
          </div>
          <p className="leading-[18px] text-ink2">
            Every one of the {fmt(state.queries)} fan-out queries is looked up in your {fmt(state.kb.pages)} indexed pages, by its words: covered, weak or not covered, with your best page. No AI, no credits.
          </p>
          {state.kb.insteadOf && state.kb.property && (
            <p className="leading-[18px] text-ink2" data-kb-used={state.kb.property}>
              Searched in the knowledge base of{" "}
              <span className="inline-flex items-center gap-1 align-bottom font-medium text-ink">
                <SiteIcon site={state.kb.property} size={14} />
                {state.kb.property}
              </span>{" "}
              — {fmt(state.kb.pages)} pages. It was built under that form of this site in Search Console.
            </p>
          )}
          <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <button type="button" onClick={() => void search()} disabled={searching || !!analyzing} className={coverage ? btnGhost : btnPrimary}>
              {searching ? <LoaderCircle aria-hidden className="motion-safe:animate-spin" /> : <Search aria-hidden />}
              {searching ? "Searching…" : coverage ? "Search again" : "Search your Knowledge Base"}
            </button>
            {searching ? (
              <span className="text-[11px] text-ink2" role="status">
                Looking up {fmt(state.queries)} queries{state.queries > 500 ? " — this takes a few seconds per few hundred" : ""}…
              </span>
            ) : coverage ? (
              <span className="text-[11px] text-ink2">
                Last searched {shortDate(coverage.createdAt)} in {fmt(coverage.kbPages)} pages{searchedIn ? ` of ${searchedIn}` : ""}.
              </span>
            ) : null}
          </div>
        </li>
        <li className="flex flex-col items-start gap-2 rounded-md border border-line bg-sunk px-3.5 py-3">
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold text-ink">Analyze with AI</h3>
            <span className="rn-tag">Step 2 · asks first</span>
          </div>
          <p className="leading-[18px] text-ink2">
            Your AI model groups the weak and uncovered queries into at most 15 things to write — a new article, or a new section on a page you have — and says why.
            {coverage && plan.calls > 0 && ` ${aiCallsText(plan.calls, ai, { tokens: plan.tokens, out: plan.maxOut })}, for ${fmt(plan.queries)} queries.`}
          </p>
          <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <button
              type="button"
              onClick={() => update({ asking: { finish: null, property: shownProperty, calls: plan.calls, queries: plan.queries, skipped: plan.skipped, tokens: plan.tokens, maxOut: plan.maxOut, ai, card: state.card } })}
              disabled={!coverage || !plan.calls || !ai.ready || !!analyzing || !!changing || searching}
              className={coverage && plan.calls ? btnPrimary : btnGhost}
            >
              {analyzing ? <LoaderCircle aria-hidden className="motion-safe:animate-spin" /> : <Sparkles aria-hidden />}
              {analyzing ? "Analyzing…" : opportunities ? "Analyze again" : "Analyze with AI"}
            </button>
            {analyzing ? (
              <span className="text-[11px] text-ink2" role="status">
                Your AI model is reading {fmt(plan.queries)} queries…
              </span>
            ) : (
              <span className="text-[11px] text-ink2">
                {!coverage
                  ? "Search your Knowledge Base first."
                  : !plan.calls
                    ? "Every fan-out query is covered: nothing to analyze."
                    : !ai.ready
                      ? "Pick an AI model or plan in Settings → API keys & models."
                      : opportunities
                        ? `Last analyzed ${shortDate(opportunities.createdAt)} with ${opportunities.model}.`
                        : ""}
              </span>
            )}
            {coverage && plan.calls > 0 && !ai.ready && (
              <Link href="/settings/keys" className={`text-[11px] ${linkCls}`}>
                Open API keys
              </Link>
            )}
          </div>
        </li>
      </ol>
      {stepError && (
        <p className="border-t border-line px-4 py-2 text-xs font-medium text-danger" role="alert">
          {stepError}
        </p>
      )}
    </Panel>
  );

  return (
    <>
      {coverage && <PageTools views={list.length ? VIEWS : undefined} view={view} onView={setLayout} ask={`What should ${site} write first to cover the searches AI runs for its keywords?`} />}
      <FanoutPage
        meta={coverage ? `Last searched ${shortDate(coverage.createdAt)} in ${fmt(coverage.kbPages)} pages${searchedIn ? ` of ${searchedIn}` : ""}` : undefined}
        inspectorLabel="Selection"
        inspector={
          shownItem ? (
            <ItemDetails item={shownItem} rows={byQuery} enginesOf={enginesOf} tooLong={tooLong === "details"} onWrite={() => write(shownItem, "details")} onPick={setChosen} onClose={close} />
          ) : shownRow ? (
            <RowDetails row={shownRow} engines={enginesOf(shownRow.query)} items={list.filter((o) => o.queries.includes(shownRow.query))} onPick={setChosen} onClose={close} />
          ) : null
        }
      >
        {error && <Problem onRetry={() => void load()}>Could not refresh this page: {error}</Problem>}
        {kept}
        {said}

        {view === "list" && steps}
        {opportunities && list.length > 0 && (
          <OpportunityList
            state={state}
            analysis={opportunities}
            list={list}
            stale={stale}
            layout={view}
            rows={byQuery}
            picked={picked}
            onPick={setChosen}
            enginesOf={enginesOf}
            tooLong={tooLong === "list"}
            onWrite={(o) => write(o, "list")}
          />
        )}
        {view !== "list" && steps}
        {coverage && <CoverageTable coverage={coverage} enginesOf={enginesOf} picked={picked?.kind === "query" ? picked.query : null} onPick={(query) => setChosen({ kind: "query", query })} />}
      </FanoutPage>

      {dialogs}
    </>
  );
}

/** Asks before the AI calls, and says what they cost. `onYes` is the only thing that spends. */
function PriceQuestion({ ask, site, busy, onYes, onNo }: { ask: Ask; site: string; busy: boolean; onYes: () => void; onNo: () => void }) {
  const { finish, calls, queries, skipped } = ask;
  const price = <span className="block font-semibold text-ink">{aiCallsText(calls, ask.ai, { tokens: ask.tokens, out: ask.maxOut })}.</span>;
  return (
    <ConfirmDialog
      title={finish ? `Finish the AI analysis of ${site}?` : `Group ${fmt(queries)} weak and uncovered queries with AI?`}
      tone="primary"
      busy={busy}
      confirmLabel={`${finish ? "Finish" : "Analyze"} · ${calls} AI call${calls === 1 ? "" : "s"}`}
      onConfirm={onYes}
      onCancel={onNo}
      detail={
        finish ? (
          <span className="block text-left">
            {price}
            <span className="mt-1 block">
              Only for what&apos;s missing: {missingText(finish.missing)}. What it already found is kept, and isn&apos;t paid for again.
            </span>
            {finish.cutOff > 0 && (
              <span className="mt-1 block">
                {`This includes ${finish.cutOff} AI call${finish.cutOff === 1 ? "" : "s"} that had been sent when the app stopped. ${finish.cutOff === 1 ? "It" : "They"} may already have been charged, and would be sent again.`}
              </span>
            )}
          </span>
        ) : (
          <span className="block text-left">
            {price}
            <span className="mt-1 block">
              It reads {fmt(queries)} fan-out queries your site covers weakly or not at all, with your closest pages
              {calls > 1 ? `, in ${calls - 1} batches and one call that merges them` : ""}.
              {skipped > 0 && ` ${fmt(skipped)} more are left out: the ones the most keywords led to go first.`}
            </span>
            <span className="mt-1 block">Suggestions only — nothing on your site changes. The result is saved here.</span>
          </span>
        )
      }
    />
  );
}

/* ───────────────────────────── the opportunities ───────────────────────────── */

/** The AIs that ran a query: each one's logo and name. */
function Engines({ engines, className = "" }: { engines: readonly FanoutEngine[]; className?: string }) {
  if (!engines.length) return null;
  return (
    <span className={`inline-flex flex-wrap items-center gap-x-2.5 gap-y-1 ${className}`}>
      <span className="sr-only">Searched by</span>
      {engines.map((e) => (
        <EngineChip key={e} engine={e} />
      ))}
    </span>
  );
}

/** Where a thing to write goes. The address came from an AI, so its icon is only ever one the app already has. */
function Where({ item: o }: { item: Opportunity }) {
  if (o.type !== "section" || !o.url) return <span>New article</span>;
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-1">
      New section on
      <SiteIcon site={o.url} size={14} untrusted />
      <a href={hrefOf(o.url) ?? undefined} target="_blank" rel="noopener noreferrer" className={`[overflow-wrap:anywhere] ${linkCls}`}>
        {pathOf(o.url)}
      </a>
    </span>
  );
}

function OpportunityList({
  state,
  analysis,
  list,
  stale,
  layout,
  rows,
  picked,
  onPick,
  enginesOf,
  tooLong,
  onWrite,
}: {
  state: State;
  analysis: OpportunityAnalysis;
  list: Opportunity[];
  stale: boolean;
  layout: Layout;
  rows: ReadonlyMap<string, CoverageRow>;
  picked: OppPick | null;
  onPick: (pick: OppPick) => void;
  enginesOf: (query: string) => readonly FanoutEngine[];
  tooLong: boolean;
  onWrite: (o: Opportunity) => void;
}) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const views = { list, rows, picked, onPick, enginesOf };
  return (
    <Panel
      title={`What to write next · ${list.length}`}
      action={
        <LlmPromptButton
          siteUrl={state.property}
          hint="A Markdown prompt that writes every opportunity — for ChatGPT, Claude or a writer"
          build={() =>
            buildFanoutOpportunitiesPrompt({
              site: state.site || state.property || "",
              property: state.property,
              at: analysis.createdAt,
              // The prompt has nowhere else to say it.
              model: analysis.missing ? `${analysis.model} (not complete: ${missingText(analysis.missing)})` : analysis.model,
              opportunities: list.map((o) => ({ title: o.title, type: o.type, url: o.url, queries: o.queries, why: o.why, priority: o.priority })),
            })
          }
        />
      }
    >
      <p className={noteCls}>
        Grouped by {analysis.model} on {shortDate(analysis.createdAt)} from {fmt(analysis.queries)} weak and uncovered queries
        {analysis.skipped ? ` (${fmt(analysis.skipped)} left out)` : ""}. Write hands a prompt to AI chat, which asks before anything it spends.
        {analysis.missing && <span className="font-medium text-ink"> This analysis isn&apos;t complete: {missingText(analysis.missing)}.</span>}
        {stale && <span className="font-medium text-ink"> Your Knowledge Base was searched again since: analyze again to bring this up to date.</span>}
      </p>
      {tooLong && (
        <p className="border-b border-line px-4 py-2 text-xs font-medium text-danger" role="alert">
          That opportunity is too long to hand to AI chat. Export the LLM prompt instead.
        </p>
      )}
      {layout === "board" && (
        <div className="border-b border-line">
          <OpportunityBoard {...views} />
        </div>
      )}
      {layout === "map" && (
        <div className="border-b border-line">
          <OpportunityMap {...views} />
        </div>
      )}
      <ol className="divide-y divide-line">
        {list.map((o, i) => {
          const expanded = open.has(o.id);
          const on = picked?.kind === "item" && picked.id === o.id;
          return (
            <li key={o.id} className={`flex items-start gap-3 px-4 py-2.5 text-xs ${on ? "bg-tint" : ""}`}>
              <span className="w-5 shrink-0 pt-px text-right font-semibold text-ink2 tabular-nums">{i + 1}.</span>
              <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
                <h3 className="text-[13px] leading-[18px] font-semibold">
                  <button type="button" aria-pressed={on} onClick={() => onPick({ kind: "item", id: o.id })} className={pickCls}>
                    <SearchText>{o.title}</SearchText>
                  </button>
                </h3>
                <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-ink2">
                  <span className="rn-tag">{PRIORITY_LABEL[o.priority]}</span>
                  <Where item={o} />
                </p>
                {o.why && (
                  <p className="max-w-[90ch] leading-[18px] text-ink2">
                    <SearchText>{o.why}</SearchText>
                  </p>
                )}
                <button
                  type="button"
                  onClick={() =>
                    setOpen((s) => {
                      const next = new Set(s);
                      if (next.has(o.id)) next.delete(o.id);
                      else next.add(o.id);
                      return next;
                    })
                  }
                  aria-expanded={expanded}
                  className={`inline-flex min-h-6 cursor-pointer items-center gap-1 ${linkCls}`}
                >
                  {expanded ? <ChevronDown aria-hidden className="size-3" /> : <ChevronRight aria-hidden className="size-3" />}
                  {answersText(o)}
                </button>
                {expanded && (
                  <ul className="flex flex-col gap-1 pl-4">
                    {o.queries.map((q) => (
                      <li key={q} className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                        {rows.has(q) ? (
                          <>
                            <button type="button" onClick={() => onPick({ kind: "query", query: q })} className={pickCls}>
                              <SearchText>{q}</SearchText>
                            </button>
                            <CoverageBadge level={rows.get(q)!.level} />
                          </>
                        ) : (
                          <SearchText>{q}</SearchText>
                        )}
                        <Engines engines={enginesOf(q)} />
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <button type="button" onClick={() => onWrite(o)} className="rn-btn rn-btn-sm" title="Opens AI chat with a writing prompt for this; it asks before anything it spends">
                <PenLine aria-hidden /> Write
              </button>
            </li>
          );
        })}
      </ol>
    </Panel>
  );
}

/* ───────────────────────────── coverage ───────────────────────────── */

function CoverageTable({ coverage, enginesOf, picked, onPick }: { coverage: CoverageAnalysis; enginesOf: (query: string) => readonly FanoutEngine[]; picked: string | null; onPick: (query: string) => void }) {
  const [level, setLevel] = useState<CoverageLevel | "">("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return coverage.rows.filter((r) => (!level || r.level === level) && (!s || r.query.toLowerCase().includes(s) || (r.url ?? "").toLowerCase().includes(s)));
  }, [coverage.rows, level, search]);
  const sort = useTableSort(
    rows,
    {
      query: (r) => r.query.toLowerCase(),
      engines: (r) => enginesText(enginesOf(r.query)),
      level: { value: (r) => ({ covered: 3, weak: 2, none: 1 })[r.level], first: "asc" },
      page: (r) => r.url,
      score: { value: (r) => r.score, first: "desc" },
    },
    { onSort: () => setPage(0) },
  );
  useEffect(() => setPage(0), [level, search]);
  // A search picked somewhere else brings its page of the table up.
  const order = useRef(sort.rows);
  useEffect(() => {
    order.current = sort.rows;
  });
  useEffect(() => {
    const at = picked ? order.current.findIndex((r) => r.query === picked) : -1;
    if (at >= 0) setPage(Math.floor(at / PAGE));
  }, [picked]);
  const pages = Math.max(1, Math.ceil(sort.rows.length / PAGE));
  const shown = sort.rows.slice(page * PAGE, page * PAGE + PAGE);

  return (
    <Panel title="Coverage in your Knowledge Base" action={<span className="text-xs text-ink2">{fmt(rows.length)}</span>}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2">
        <div role="group" aria-label="Show" className="flex flex-wrap gap-1.5">
          {(["", "none", "weak", "covered"] as const).map((l) => (
            <button key={l || "all"} type="button" onClick={() => setLevel(l)} aria-pressed={level === l} className="rn-chip">
              {l ? `${COVERAGE_LABEL[l]} · ${fmt(coverage.counts[l])}` : `All · ${fmt(coverage.rows.length)}`}
            </button>
          ))}
        </div>
        <label className="w-56">
          <span className="sr-only">Search queries and pages</span>
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search queries or pages" className="rn-in" />
        </label>
      </div>
      <p className={noteCls}>
        Matched by words, not meaning: “covered” means your best passage has most of the query&apos;s words, “weak” some of them. A page can answer a query in other words — open it to judge.
        {coverage.skipped > 0 && ` ${fmt(coverage.skipped)} queries were not searched (the most-searched ${fmt(coverage.rows.length)} went first).`}
      </p>
      {shown.length === 0 ? (
        <p className="px-4 py-10 text-center text-xs text-ink2" role="status">
          Nothing matches.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="rn-tbl" style={{ minWidth: 800 }}>
            <caption className="sr-only">Each fan-out query, the AI that ran it, and the page of your site that answers it best</caption>
            <thead>
              <tr>
                <SortableTh sort={sort} col="query">
                  Fan-out query
                </SortableTh>
                <SortableTh sort={sort} col="engines" className="w-[120px]">
                  Searched by
                </SortableTh>
                <SortableTh sort={sort} col="level">
                  Coverage
                </SortableTh>
                <SortableTh sort={sort} col="page">
                  Your best page
                </SortableTh>
                <SortableTh sort={sort} col="score" align="right" className="text-right">
                  Words matched
                </SortableTh>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const on = picked === r.query;
                return (
                  <tr key={r.key} className={on ? rowOn : undefined}>
                    <td className="max-w-[22rem]">
                      <button type="button" aria-pressed={on} onClick={() => onPick(r.query)} className={`${pickCls} font-medium`}>
                        <SearchText>{r.query}</SearchText>
                      </button>
                    </td>
                    <td>
                      {enginesOf(r.query).length ? (
                        <span className="flex flex-col gap-1 py-0.5">
                          {enginesOf(r.query).map((e) => (
                            <EngineChip key={e} engine={e} />
                          ))}
                        </span>
                      ) : (
                        <span className="text-ink2" title="Its fan-out rows are no longer kept">
                          Not known
                        </span>
                      )}
                    </td>
                    <td>
                      <CoverageBadge level={r.level} />
                    </td>
                    <td className="max-w-[22rem]">
                      {r.url ? (
                        <span className="flex min-w-0 flex-col">
                          <PageRef url={r.url} />
                          {r.heading && <span className="truncate pl-5 text-[11px] text-ink2">{r.heading}</span>}
                        </span>
                      ) : (
                        <span className="text-ink2">No page matches</span>
                      )}
                    </td>
                    <td className="text-right tabular-nums">{r.terms ? `${r.matched} of ${r.terms}` : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="px-4 pb-4 empty:hidden">
        <Pager page={page} pageCount={pages} onChange={setPage} />
      </div>
    </Panel>
  );
}

/* ───────────────────────────── what's selected ───────────────────────────── */

const WRITE_NOTE = "Write hands a prompt to AI chat, which asks before anything it spends.";

function ItemDetails({
  item: o,
  rows,
  enginesOf,
  tooLong,
  onWrite,
  onPick,
  onClose,
}: {
  item: Opportunity;
  rows: ReadonlyMap<string, CoverageRow>;
  enginesOf: (query: string) => readonly FanoutEngine[];
  tooLong: boolean;
  onWrite: () => void;
  onPick: (pick: OppPick) => void;
  onClose?: () => void;
}) {
  const url = o.type === "section" ? hrefOf(o.url) : null;
  return (
    <>
      <InspectorHead kind={url ? "New section" : "New article"} onClose={onClose}>
        <SearchText>{o.title}</SearchText>
      </InspectorHead>
      <InspectorSection title="Details">
        <Facts
          rows={[
            ["Priority", PRIORITY_LABEL[o.priority]],
            ["Queries it answers", fmt(o.queries.length)],
          ]}
        />
        {url && (
          <div className="flex flex-col gap-1 rounded-md bg-raise px-2.5 py-2">
            <span className="text-[11px] text-ink2">Add it to</span>
            <span className="flex items-start gap-1.5">
              <SiteIcon site={url} size={14} untrusted className="mt-px" />
              <span className="min-w-0 [overflow-wrap:anywhere]">{pathOf(url)}</span>
            </span>
          </div>
        )}
      </InspectorSection>
      {o.why && (
        <InspectorSection title="Why">
          <p className="leading-[18px] text-ink2">
            <SearchText>{o.why}</SearchText>
          </p>
        </InspectorSection>
      )}
      <InspectorSection title="Actions">
        <button type="button" onClick={onWrite} className="rn-btn rn-btn-pri w-full">
          <PenLine aria-hidden /> Write
        </button>
        {url && (
          <a href={url} target="_blank" rel="noopener noreferrer" className="rn-btn w-full">
            <ExternalLink aria-hidden /> Open your page
          </a>
        )}
        {tooLong && (
          <p role="alert" className="font-medium text-danger">
            That opportunity is too long to hand to AI chat. Export the LLM prompt instead.
          </p>
        )}
        <p className="text-[11px] leading-4 text-ink2">{WRITE_NOTE}</p>
      </InspectorSection>
      <InspectorSection title="Queries it answers">
        <ul className="flex flex-col gap-1.5">
          {o.queries.map((q) => {
            const row = rows.get(q);
            if (!row)
              return (
                <li key={q} className="flex flex-col items-start gap-1 rounded-md bg-raise px-2.5 py-2 [overflow-wrap:anywhere]">
                  <SearchText>{q}</SearchText>
                  <Engines engines={enginesOf(q)} />
                </li>
              );
            return (
              <li key={q}>
                <button type="button" onClick={() => onPick({ kind: "query", query: q })} className={`flex w-full flex-col items-start gap-1 rounded-md bg-raise px-2.5 py-2 ${pickCls}`}>
                  <SearchText>{q}</SearchText>
                  <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    <CoverageBadge level={row.level} />
                    <Engines engines={enginesOf(q)} />
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </InspectorSection>
    </>
  );
}

function RowDetails({ row: r, engines, items, onPick, onClose }: { row: CoverageRow; engines: readonly FanoutEngine[]; items: Opportunity[]; onPick: (pick: OppPick) => void; onClose?: () => void }) {
  return (
    <>
      <InspectorHead kind="Fan-out query" onClose={onClose}>
        <SearchText>{r.query}</SearchText>
      </InspectorHead>
      <InspectorSection title="Details">
        <Facts
          rows={[
            ["Coverage", <CoverageBadge key="coverage" level={r.level} />],
            ["Searched by", engines.length ? <Engines key="engines" engines={engines} /> : "Not known"],
            ["Words matched", r.terms ? `${r.matched} of ${r.terms}` : "—"],
            ["Best page", r.url ? "" : "No page matches"],
            ["Heading", r.heading ?? ""],
          ]}
        />
        {r.url && (
          <div className="flex flex-col gap-1 rounded-md bg-raise px-2.5 py-2">
            <span className="text-[11px] text-ink2">Your best page</span>
            <PageRef url={r.url} />
          </div>
        )}
      </InspectorSection>
      {items.length > 0 && (
        <InspectorSection title="What to write for it">
          <ul className="flex flex-col gap-1.5">
            {items.map((o) => (
              <li key={o.id}>
                <button type="button" onClick={() => onPick({ kind: "item", id: o.id })} className={`w-full rounded-md bg-raise px-2.5 py-2 ${pickCls}`}>
                  <SearchText>{o.title}</SearchText>
                </button>
              </li>
            ))}
          </ul>
        </InspectorSection>
      )}
      {r.url && (
        <InspectorSection title="Actions">
          <a href={r.url} target="_blank" rel="noopener noreferrer" className="rn-btn w-full">
            <ExternalLink aria-hidden /> Open your page
          </a>
        </InspectorSection>
      )}
      {r.passage && (
        <InspectorSection title="Your closest passage">
          <p className="leading-[18px] text-ink2 [overflow-wrap:anywhere]">{r.passage}</p>
        </InspectorSection>
      )}
    </>
  );
}
