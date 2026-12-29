"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import Link from "next/link";
import { CalendarDays, Columns3, LayoutGrid, ListTree, LoaderCircle, Search, SquareStack, Table2 } from "lucide-react";
import { Frame } from "@/components/v2/Frame";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { Segmented } from "@/components/v2/Segmented";
import { SearchableSelect } from "@/components/ui/SearchableSelect";
import { COUNTRIES } from "@/lib/trends/countries";
import type { TrendGraphPoint, TrendItem } from "@/lib/trends/types";
import { TrendAnalysisModal } from "@/components/trends/TrendAnalysisModal";
import { TrendsTable } from "@/components/trends/TrendsTable";
import { NewsPanel } from "@/components/trends/NewsPanel";
import { RssPanel, useRssView } from "@/components/trends/RssPanel";
import { XPanel } from "@/components/trends/XPanel";
import { YouTubePanel } from "@/components/trends/YouTubePanel";
import { InterestChart } from "@/components/trends/InterestChart";
import { MomentumView } from "@/components/trends/MomentumView";
import { StreamView } from "@/components/trends/StreamView";
import { TrendDetails } from "@/components/trends/TrendDetails";
import { TrendCard } from "@/components/trends/TrendCard";
import { Lane, SourceLogo, TrendBusy, TrendEmpty, TrendError, TrendNotice, itemKey } from "@/components/trends/parts";
import { StripButtons, useStrip } from "@/components/trends/useStrip";
import { SOURCES, type TrendsMode } from "@/components/trends/extra";
import { timeAgo } from "@/components/trends/timeAgo";
import { trendActionItem, type TrendContext } from "@/components/trends/trendActions";
import { useCachedRun } from "@/lib/trends/useCachedRun";
import { useXData } from "@/lib/x/useXData";
import { useNarrow } from "./useNarrow";

/**
 * /dashboard/trends — one search box over very different sources. X is only one of them with live X
 * data (lib/x/data-provider).
 *
 * Only the Trends tab fetches from here; News, X, YouTube and RSS each own their
 * request lifecycle (their filters and paging differ too much to share).
 *
 * The request-id ref guards against out-of-order responses: typing quickly through
 * several terms used to leave the slowest response on screen.
 *
 * Three more views show the same sources together: All (one 320 px column each), Stream (one list,
 * newest first) and Momentum (a map of today's searches). THEY NEVER SPEND ANYTHING BY THEMSELVES.
 * Exploring a keyword, News, X and YouTube all use paid or limited services. So opening a view, or
 * changing the country in one, loads only today's trending list, which is free; everything else
 * comes from each source's saved run until the user presses Search. The last keyword explored is
 * saved too: for a day the page opens on it, and after that on today's list, with the keyword one
 * press away.
 */

type TabKey = TrendItem["source"];
/** What the tabs switch between: a source on its own, or all of them. */
type Place = "all" | TabKey;
const placesFor = (live: boolean): Place[] => ["all", ...SOURCES.filter((s) => live || s.key !== "x").map((s) => s.key)];

const VIEWS: PageView<TrendsMode>[] = [
  { value: "source", label: "One source", icon: Table2 },
  { value: "all", label: "All", icon: Columns3 },
  { value: "stream", label: "Stream", icon: ListTree },
  { value: "momentum", label: "Momentum", icon: SquareStack },
];

const RANGE_OPTIONS = [
  { value: "", label: "Past 30 days" },
  { value: "today", label: "Past 24 hours" },
];

const CHANGED = "Press Search to use these settings.";
const SEARCH_HINT = "Search a keyword (or leave blank for what's trending today)";
/** How long the page opens on the last keyword instead of today's list. */
const OPENS_ON_IT_MS = 24 * 60 * 60_000;

export function TrendsView() {
  const [tab, setTab] = useState<TabKey>("trends");
  const [mode, setMode] = useState<TrendsMode>("source");
  const [view, setView] = useState<"table" | "cards">("table");
  const [rssView, setRssView] = useRssView();
  const strip = useStrip();
  const live = !!useXData()?.on;
  const places = placesFor(live);
  const narrow = useNarrow();
  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  const [country, setCountry] = useState("United States");
  const [range, setRange] = useState("");
  const [items, setItems] = useState<TrendItem[]>([]);
  // The search behind `items`, set with them: the row actions describe what is on screen,
  // not a keyword or country picked since and still loading.
  const [context, setContext] = useState<TrendContext>({});
  const [graph, setGraph] = useState<TrendGraphPoint[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [notes, setNotes] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [analyzing, setAnalyzing] = useState<TrendItem | null>(null);
  const [picked, setPicked] = useState<TrendItem | null>(null);
  // The panel was closed, so it stays closed until something is picked.
  const [closed, setClosed] = useState(false);
  const requestId = useRef(0);
  // The country whose free list was asked for last. Null after a keyword, or when the list couldn't be read.
  const listed = useRef<string | null>(null);
  const saved = useCachedRun("trends");
  const { save } = saved;
  // Nothing is loaded before it's known what was saved.
  const [ready, setReady] = useState(false);

  const countryOptions = useMemo(() => COUNTRIES.map((c) => ({ value: c.name, label: c.name })), []);

  /** Today's list, or with `q` a keyword's, which is paid for: only runSearch asks for one. */
  const load = useCallback(async (q: string, forCountry: string, date: string) => {
    const id = ++requestId.current;
    listed.current = q ? null : forCountry;
    setLoading(true);
    setError(null);
    setNotes([]);
    setGraph(null);

    const params = new URLSearchParams({ source: "trends" });
    if (q) params.set("q", q);
    if (forCountry) params.set("country", forCountry);
    if (q && date) params.set("date", date);

    try {
      const json = await fetch(`/api/trends?${params.toString()}`, { cache: "no-store" }).then((r) => r.json());
      if (q && !json?.error) save({ items: json?.items ?? [], query: q, params: { country: forCountry, date }, meta: { graph: json?.graph ?? null, note: json?.note ?? null } });
      if (id !== requestId.current) return;
      if (json?.error) listed.current = null;
      setItems(json?.items ?? []);
      setContext({ keyword: q || null, range: date, country: forCountry });
      setNotes(Array.isArray(json?.notes) ? json.notes : json?.note ? [json.note] : []);
      setError(json?.error ?? null);
      setGraph(Array.isArray(json?.graph) && json.graph.length ? json.graph : null);
    } catch {
      if (id !== requestId.current) return;
      listed.current = null;
      setError("failed");
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [save]);

  /** The last keyword explored, as it was. */
  const openSaved = useCallback(() => {
    const p = saved.params as { country?: string; date?: string };
    const m = saved.meta as { graph?: TrendGraphPoint[] | null; note?: string | null };
    const at = { keyword: saved.query, country: p.country || "United States", range: p.date ?? "" };
    requestId.current++;
    listed.current = null;
    setLoading(false);
    setError(null);
    setInput(at.keyword);
    setQuery(at.keyword);
    setCountry(at.country);
    setRange(at.range);
    setItems(saved.items);
    setContext(at);
    setNotes(m.note ? [m.note] : []);
    setGraph(m.graph?.length ? m.graph : null);
  }, [saved]);
  useEffect(() => {
    if (ready || saved.hydrating) return;
    setReady(true);
    if (saved.cachedAt && Date.now() - Date.parse(saved.cachedAt) < OPENS_ON_IT_MS) openSaved();
  }, [ready, saved.hydrating, saved.cachedAt, openSaved]);

  // Today's list follows the country, because it's free. A keyword's results stay until Search is pressed.
  useEffect(() => {
    if (!ready || query || listed.current === country || (mode === "source" && tab !== "trends")) return;
    void Promise.resolve().then(() => load("", country, ""));
  }, [ready, mode, tab, query, country, load]);

  /** The Search button and Enter, the only things that explore a keyword. */
  const runSearch = () => {
    if (loading) return;
    const q = input.trim();
    setReady(true);
    setQuery(q);
    void load(q, country, q ? range : "");
  };
  const openToday = () => {
    setInput("");
    setQuery("");
    void load("", country, "");
  };

  const place: Place = mode === "source" ? tab : "all";
  const go = (next: Place) => {
    if (next === "all") setMode("all");
    else {
      setTab(next);
      setMode("source");
    }
  };
  const tabs = useRef<HTMLDivElement>(null);
  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const now = places.indexOf(place);
    const to = { ArrowRight: now + 1, ArrowLeft: now - 1, Home: 0, End: places.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    // Focus only: a source opens with Enter or a click.
    const buttons = tabs.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    const from = buttons ? [...buttons].indexOf(document.activeElement as HTMLButtonElement) : -1;
    const target = from < 0 ? to : { ArrowRight: from + 1, ArrowLeft: from - 1, Home: 0, End: places.length - 1 }[e.key];
    buttons?.[((target ?? 0) + places.length) % places.length]?.focus();
  };

  const select = useCallback((item: TrendItem) => {
    setPicked(item);
    setClosed(false);
  }, []);
  // The details panel opens once something is picked. Alone, a wide Trends list starts on its first item.
  const first = !narrow && !closed && mode === "source" && tab === "trends" ? (items[0] ?? null) : null;
  const shown = closed ? null : (picked ?? first);
  const selected = shown ? itemKey(shown) : null;
  const rank = shown?.source === "trends" ? items.findIndex((i) => i.id === shown.id) + 1 || undefined : undefined;

  // Keep the picked item in view when the panel opens over part of a small window.
  useEffect(() => {
    if (narrow && picked) document.querySelector(`[data-key="${CSS.escape(itemKey(picked))}"]`)?.scrollIntoView({ block: "nearest" });
  }, [narrow, picked]);

  const panel = { country, onCountryChange: setCountry, countryOptions, onAnalyze: setAnalyzing, selected, onSelect: select };
  const inColumn = { ...panel, lane: true } as const;

  const field = (inLane: boolean) => (
    <input
      value={input}
      onChange={(e) => setInput(e.target.value)}
      onKeyDown={(e) => e.key === "Enter" && runSearch()}
      aria-label="Search Google Trends"
      placeholder={inLane ? "Keyword, or blank for today" : SEARCH_HINT}
      className="rn-in"
    />
  );
  const searchButton = (inLane: boolean) => (
    <button type="button" onClick={runSearch} disabled={loading} className={inLane ? "rn-btn" : "rn-btn rn-btn-pri"}>
      {loading ? <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Search aria-hidden />} Search
    </button>
  );
  const filters = (inLane: boolean) => (
    <>
      <div className="rn-label">
        Country
        <SearchableSelect value={country} onChange={setCountry} options={countryOptions} placeholder="Country" widthClass={inLane ? "w-full" : "w-48"} />
      </div>
      <div className="rn-label">
        Range
        <SearchableSelect value={range} onChange={setRange} options={RANGE_OPTIONS} placeholder="Past 30 days" widthClass={inLane ? "w-full" : "w-40"} />
      </div>
    </>
  );
  const cards = (inLane: boolean) =>
    items.map((item, i) => (
      <TrendCard key={item.id} item={item} lane={inLane} country={country} onAnalyze={setAnalyzing} actionItem={() => trendActionItem(item, context, i + 1)} selected={selected} onSelect={select} />
    ));
  const messages = (
    <>
      {notes.map((note, i) => (
        <TrendNotice key={i}>{note}</TrendNotice>
      ))}
      {error && !notes.length && <TrendError>Couldn&apos;t load this source ({error}).</TrendError>}
    </>
  );
  // A country or range that's been changed since the keyword on screen was searched.
  const unsearched = !!query && (country !== context.country || range !== (context.range ?? ""));
  const cost = (
    <>
      <p className="text-[11px] leading-4 text-ink2">Today&apos;s list is free. Exploring a keyword is one paid DataForSEO call.</p>
      {saved.cachedAt && !loading && (
        <p className="flex flex-wrap items-center gap-x-2 text-[11px] leading-4 text-ink2">
          {context.keyword ? (
            <>
              <span role="status">Last run {timeAgo(saved.cachedAt)} · saved, not re-fetched</span>
              <button type="button" onClick={openToday} className="rn-btn rn-btn-quiet rn-btn-sm">Open today&apos;s list</button>
            </>
          ) : (
            <>
              <span>Last keyword {timeAgo(saved.cachedAt)} · saved</span>
              <button type="button" onClick={openSaved} className="rn-btn rn-btn-quiet rn-btn-sm max-w-full overflow-hidden">Open {saved.query}</button>
            </>
          )}
        </p>
      )}
    </>
  );

  const rssColumns = mode === "source" && tab === "rss" && rssView === "columns";
  return (
    <>
      <PageTools views={VIEWS} view={mode} onView={setMode} ask="What's trending today that fits my site, and what should I publish about it?" />
      <Frame
        title="Trends"
        subtitle={`What's trending today — across Google Trends, News,${live ? " X," : ""} YouTube and any RSS feed. Each source searches on its own and remembers your last run; analyze any item into ready-to-use content.`}
        flush={mode === "all" || rssColumns}
        tabs={
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <div className="flex min-w-0 items-center gap-1 overflow-x-auto p-0.5">
              <div ref={tabs} role="tablist" aria-label="Trends sources" onKeyDown={onTabKey} className="flex gap-1">
                {places.map((key) => {
                  const on = key === place;
                  return (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      aria-selected={on}
                      tabIndex={on ? 0 : -1}
                      onClick={() => go(key)}
                      className={`inline-flex h-8 cursor-pointer items-center gap-[7px] rounded-md px-2.5 text-xs whitespace-nowrap focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-acc ${on ? "bg-raise font-semibold text-ink" : "text-ink2 hover:text-ink"}`}
                    >
                      {key === "all" ? <Columns3 className="h-[15px] w-[15px]" aria-hidden /> : <SourceLogo source={key} />}
                      {key === "all" ? "All" : SOURCES.find((s) => s.key === key)?.label}
                    </button>
                  );
                })}
              </div>
              {/* The planner is a full-screen board with its own route, so this navigates rather than switching. */}
              <Link href="/dashboard/planner" className="inline-flex h-8 items-center gap-[7px] rounded-md px-2.5 text-xs text-ink2 hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-acc">
                <CalendarDays className="h-[15px] w-[15px]" aria-hidden /> Planner
              </Link>
            </div>
            {mode === "source" && tab === "trends" ? (
              <Segmented
                label="Layout"
                options={[
                  { value: "table", label: "Table", icon: Table2 },
                  { value: "cards", label: "Cards", icon: LayoutGrid },
                ]}
                value={view}
                onChange={setView}
              />
            ) : (
              (mode === "all" || rssColumns) && <StripButtons strip={strip} />
            )}
          </div>
        }
        inspector={
          shown ? (
            <TrendDetails
              item={shown}
              context={context}
              rank={rank}
              onAnalyze={setAnalyzing}
              onClose={() => {
                setClosed(true);
                setPicked(null);
              }}
            />
          ) : null
        }
        inspectorLabel="Details"
      >
        {mode === "all" && (
          // The columns fill the window. They keep a useful height when the details panel opens below
          // them in a small one, and only then does this box scroll.
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <div
            ref={strip.ref}
            role="group"
            aria-label="All sources side by side"
            tabIndex={0}
            className="flex min-h-88 flex-1 gap-3 overflow-x-auto px-4 pb-(--tools-room) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc"
          >
            <Lane
              source="trends"
              count={items.length}
              onOpen={() => go("trends")}
              controls={
                <>
                  <div className="flex gap-1.5">
                    {field(true)}
                    {searchButton(true)}
                  </div>
                  <p role="status" className="text-[11px] leading-4 text-ink2">
                    {loading ? "Searching…" : unsearched ? CHANGED : context.keyword ? `Related to ${context.keyword}` : `What's trending today in ${context.country ?? country}`}
                  </p>
                </>
              }
              filters={<div className="grid grid-cols-2 gap-2">{filters(true)}</div>}
            >
              {messages}
              {loading && items.length === 0 ? <TrendBusy /> : items.length ? cards(true) : !notes.length && !error && <TrendEmpty>Nothing to show yet.</TrendEmpty>}
            </Lane>
            <NewsPanel {...inColumn} onOpen={() => go("news")} />
            {live && <XPanel {...inColumn} onOpen={() => go("x")} />}
            <YouTubePanel {...inColumn} onOpen={() => go("youtube")} />
            <RssPanel lane onAnalyze={setAnalyzing} selected={selected} onSelect={select} onOpen={() => go("rss")} />
          </div>
          </div>
        )}

        {mode === "stream" && <StreamView trends={items} loading={loading} selected={selected} onSelect={select} />}
        {mode === "momentum" && (
          <>
            {messages}
            <MomentumView items={items} loading={loading} context={context} onAnalyze={setAnalyzing} selected={selected} onSelect={select} />
          </>
        )}

        {/* Country lives INSIDE each panel's own form now. Floating alone above the panel it
            read as an orphaned control belonging to nothing, and it is part of the search —
            not a page-level setting. Each panel renders it beside its own search box. */}
        {mode === "source" && tab === "news" && <NewsPanel {...panel} />}
        {live && mode === "source" && tab === "x" && <XPanel {...panel} />}
        {mode === "source" && tab === "youtube" && <YouTubePanel {...panel} />}
        {mode === "source" && tab === "rss" && <RssPanel onAnalyze={setAnalyzing} view={rssView} onView={setRssView} strip={strip} selected={selected} onSelect={select} />}

        {mode === "source" && tab === "trends" && (
          <>
            <section aria-label="Search Google Trends" className="flex flex-col gap-2">
              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-[220px] flex-1">{field(false)}</div>
                {filters(false)}
                {searchButton(false)}
              </div>
              {unsearched && !loading ? <p role="status" className="text-[11px] leading-4 text-ink2">{CHANGED}</p> : cost}
            </section>
            {messages}
            {graph && graph.length > 1 && <InterestChart points={graph} keyword={context.keyword ?? query} range={context.range} />}

            {loading && items.length === 0 ? (
              <TrendBusy />
            ) : items.length !== 0 ? (
              view === "table" ? (
                <TrendsTable items={items} country={country} showSource={false} onAnalyze={setAnalyzing} context={context} selected={selected} onSelect={select} />
              ) : (
                <div className="grid grid-cols-[repeat(auto-fill,minmax(min(250px,100%),1fr))] gap-3">{cards(false)}</div>
              )
            ) : (
              !notes.length && <TrendEmpty>Nothing to show yet.</TrendEmpty>
            )}
          </>
        )}
      </Frame>

      {analyzing && <TrendAnalysisModal item={analyzing} country={country} onClose={() => setAnalyzing(null)} />}
    </>
  );
}
