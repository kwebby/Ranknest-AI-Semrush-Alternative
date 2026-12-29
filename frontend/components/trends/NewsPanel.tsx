"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { LoaderCircle, Newspaper, Search } from "lucide-react";
import { newsSearchCost, usd } from "@/lib/dataforseo/prices";
import type { TrendItem } from "@/lib/trends/types";
import { useCachedRun } from "@/lib/trends/useCachedRun";
import { SearchableSelect } from "@/components/ui/SearchableSelect";
import { Segmented } from "@/components/v2/Segmented";
import { SiteText } from "@/components/v2/SiteIcon";
import { ItemActions, ItemTitle, Lane, LoadMoreButton, Picture, Publisher, TrendBusy, TrendEmpty, TrendNotice, isPicked, itemKey, safeHref, type Picking } from "./parts";
import { timeAgo } from "./timeAgo";

/**
 * The News tab — Google News, with its OWN search box.
 *
 * THREE RULES THIS PANEL ENFORCES
 * -------------------------------
 * 1. LATEST FIRST. The window defaults to the past 24 hours sorted newest, because a news
 *    tab that opens on "any time / relevance" shows week-old articles as though they were
 *    today's. Older material is still reachable by widening the window by hand.
 * 2. NEVER FETCH ON MOUNT. Google News here is DataForSEO, billed per request. The panel
 *    opens on the cached last run, or empty, and only calls upstream when the user asks. The
 *    price is beside the button that asks.
 * 3. LOAD MORE STAYS INSIDE THE WINDOW. Google News has no cursor, so "more" means asking
 *    for a deeper slice of the SAME 24-hour window and merging what comes back — never
 *    silently widening the date range to fill the page.
 */

const DATE_OPTIONS = [
  { v: "today", l: "Past 24h" },
  { v: "hour", l: "Past hour" },
  { v: "week", l: "Past week" },
  { v: "month", l: "Past month" },
  { v: "year", l: "Past year" },
  { v: "", l: "Any time" },
];

const PAGE = 30;
const MAX_DEPTH = 200;

export function NewsPanel({
  country,
  onCountryChange,
  countryOptions,
  onAnalyze,
  lane = false,
  onOpen,
  selected,
  onSelect,
}: Picking & {
  /** A 320 px column in "All". */
  lane?: boolean;
  /** Opens this source on its own (the column's button). */
  onOpen?: () => void;
  country: string;
  onCountryChange: (c: string) => void;
  countryOptions: { value: string; label: string }[];
  onAnalyze: (item: TrendItem) => void;
}) {
  const cache = useCachedRun("news");

  const [input, setInput] = useState("");
  // The search that actually produced the list on screen. Load more must continue THIS,
  // not whatever is currently typed in the box or selected in the filters.
  const applied = useRef({ term: "", date: "today", sort: "newest" });
  const [date, setDate] = useState("today");
  const [sort, setSort] = useState("newest");
  const [depth, setDepth] = useState(PAGE);
  const [items, setItems] = useState<TrendItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [keyword, setKeyword] = useState<string | null>(null);
  const firstRun = useRef(false);

  // Adopt the cached run once it arrives, restoring the controls that produced it so
  // "Load more" continues the same search rather than a different one.
  useEffect(() => {
    if (cache.hydrating || firstRun.current) return;
    if (cache.cachedAt) {
      setItems(cache.items);
      setInput(cache.query);
      const p = cache.params as { date?: string; sort?: string; depth?: number };
      if (typeof p.date === "string") setDate(p.date);
      if (typeof p.sort === "string") setSort(p.sort);
      if (typeof p.depth === "number") setDepth(p.depth);
      const m = cache.meta as { keyword?: string | null };
      setKeyword(m.keyword ?? null);
      applied.current = {
        term: cache.query,
        date: typeof p.date === "string" ? p.date : "today",
        sort: typeof p.sort === "string" ? p.sort : "newest",
      };
    }
  }, [cache.hydrating, cache.cachedAt, cache.items, cache.query, cache.params, cache.meta]);

  const buildUrl = useCallback(
    (term: string, want: number, opts?: { date: string; sort: string }) => {
      const d = opts?.date ?? date;
      const so = opts?.sort ?? sort;
      const params = new URLSearchParams({ source: "news", country });
      if (term.trim()) params.set("q", term.trim());
      if (d) params.set("date", d);
      if (so === "newest") params.set("sort", "newest");
      params.set("depth", String(want));
      return `/api/trends?${params.toString()}`;
    },
    [date, sort, country],
  );

  const run = useCallback(
    async (term: string) => {
      firstRun.current = true;
      setLoading(true);
      setNote(null);
      try {
        const json = await fetch(buildUrl(term, PAGE), { cache: "no-store" }).then((r) => r.json());
        const next: TrendItem[] = json?.items ?? [];
        applied.current = { term, date, sort };
        setItems(next);
        setDepth(PAGE);
        setKeyword(json?.keyword ?? null);
        if (json?.note) setNote(json.note);
        if (json?.error) {
          setNote(String(json.error));
          return; // a failed search must not overwrite a good cached run
        }
        cache.save({
          items: next,
          query: term,
          params: { date, sort, depth: PAGE, country },
          meta: { keyword: json?.keyword ?? null },
        });
      } catch {
        setNote("Couldn't load news.");
      } finally {
        setLoading(false);
      }
    },
    [buildUrl, cache, date, sort, country],
  );

  const loadMore = async () => {
    const next = Math.min(depth + PAGE, MAX_DEPTH);
    setLoadingMore(true);
    try {
      // Deliberately the APPLIED search, not the live controls: otherwise editing the box
      // or the date filter and then pressing Load more merges a different search into the
      // current list, which is exactly what this panel's rules forbid.
      const { term, date: aDate, sort: aSort } = applied.current;
      const json = await fetch(buildUrl(term, next, { date: aDate, sort: aSort }), {
        cache: "no-store",
      }).then((r) => r.json());
      const fetched: TrendItem[] = json?.items ?? [];
      // The deeper request re-returns the articles we already have. Merge on URL so the
      // list only grows and nothing already on screen jumps or duplicates.
      const seen = new Set(items.map((i) => i.url ?? i.id));
      const merged = [...items, ...fetched.filter((i) => !seen.has(i.url ?? i.id))];
      setItems(merged);
      setDepth(next);
      // Persist the new depth WITH the items, or a reload restores depth=30 beneath 60
      // rows and the next Load more re-buys a page we already have.
      cache.extend(merged, {
        params: { date: applied.current.date, sort: applied.current.sort, depth: next, country },
      });
    } catch {
      /* keep the current list */
    } finally {
      setLoadingMore(false);
    }
  };

  const canLoadMore = depth < MAX_DEPTH && items.length >= depth;
  const busy = loading || cache.hydrating;

  const field = (
    <input
      value={input}
      onChange={(e) => setInput(e.target.value)}
      onKeyDown={(e) => e.key === "Enter" && !loading && void run(input)}
      aria-label="Search news"
      placeholder={lane ? "Topic, or blank for today" : "Search news — or leave empty for today's top trend"}
      className="rn-in"
    />
  );
  const search = (
    <button type="button" onClick={() => void run(input)} disabled={loading} className={lane ? "rn-btn" : "rn-btn rn-btn-pri"}>
      {loading ? <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Search aria-hidden />}
      {loading ? "Searching…" : "Search"}
    </button>
  );
  const when = (
    <label className="rn-label">
      When
      <select value={date} onChange={(e) => setDate(e.target.value)} className="rn-in">
        {DATE_OPTIONS.map((option) => (
          <option key={option.v} value={option.v}>
            {option.l}
          </option>
        ))}
      </select>
    </label>
  );
  const where = (
    <div className="rn-label">
      Country
      <SearchableSelect value={country} onChange={onCountryChange} options={countryOptions} placeholder="Country" widthClass={lane ? "w-full" : "w-40"} />
    </div>
  );
  const order = (
    <Segmented
      label="Sort news"
      options={[
        { value: "newest", label: "Newest" },
        { value: "relevance", label: "Relevance" },
      ]}
      value={sort}
      onChange={setSort}
    />
  );
  const status = (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] leading-4 text-ink2">
      {keyword && !input.trim() && (
        <span>
          Showing news for today&apos;s top trend:{" "}
          <span className="font-semibold text-ink">
            <SiteText untrusted>{keyword}</SiteText>
          </span>
        </span>
      )}
      {cache.cachedAt && !loading && <span role="status">Last run {timeAgo(cache.cachedAt)} · saved, not re-fetched</span>}
      <span>A search costs about {usd(newsSearchCost(PAGE))} of your DataForSEO balance.</span>
    </div>
  );
  const unsearched = !cache.cachedAt && !firstRun.current;
  const body = (
    <>
      {note && <TrendNotice>{note}</TrendNotice>}
      {busy && items.length === 0 ? (
        <TrendBusy />
      ) : items.length !== 0 ? (
        <>
          {items.map((item) => (
            <NewsCard key={item.id} item={item} lane={lane} onAnalyze={onAnalyze} selected={selected} onSelect={onSelect} />
          ))}
          {canLoadMore && <LoadMoreButton busy={loadingMore} onClick={loadMore} wide={lane} price={usd(newsSearchCost(Math.min(depth + PAGE, MAX_DEPTH)))} />}
        </>
      ) : (
        <TrendEmpty>{unsearched ? "Nothing saved yet. Press Search for today's news." : "No articles found."}</TrendEmpty>
      )}
    </>
  );

  if (lane) {
    return (
      <Lane
        source="news"
        count={items.length}
        onOpen={onOpen}
        controls={
          <>
            <div className="flex gap-1.5">
              {field}
              {search}
            </div>
            {status}
          </>
        }
        filters={
          <div className="grid grid-cols-2 gap-2">
            {when}
            {where}
            <div className="col-span-2 flex">{order}</div>
          </div>
        }
      >
        {body}
      </Lane>
    );
  }
  return (
    <>
      <section aria-label="Search news" className="flex flex-col gap-2 rounded-lg border border-line bg-panel px-4 py-3">
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-[220px] flex-1">{field}</div>
          {when}
          {where}
          {order}
          {search}
        </div>
        {status}
      </section>
      {body}
    </>
  );
}

function NewsCard({ item, lane, onAnalyze, selected, onSelect }: Picking & { item: TrendItem; lane: boolean; onAnalyze: (item: TrendItem) => void }) {
  const meta = item.metric || timeAgo(item.publishedAt);
  const on = isPicked(item, selected);

  return (
    <article data-key={itemKey(item)} className={`group flex gap-3.5 rounded-lg border p-3 text-xs ${on ? "border-acc bg-tint" : lane ? "border-line bg-sunk" : "border-line bg-panel"}`}>
      {!lane && (
        <a href={safeHref(item.url)} target="_blank" rel="noopener noreferrer" tabIndex={-1} aria-hidden className="shrink-0">
          <Picture src={item.image} className="h-[92px] w-[150px] rounded-md" fallback={<Newspaper className="h-5 w-5" />} />
        </a>
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex min-w-0 items-center justify-between gap-2 text-[11px] text-ink2">
          <Publisher name={item.subtitle} url={item.url} />
          {meta && <span className="shrink-0">{meta}</span>}
        </div>
        <div className="flex items-start gap-2.5">
          <ItemTitle item={item} selected={selected} onSelect={onSelect} className="line-clamp-3 min-w-0 flex-1 text-[13px] leading-[18px] font-semibold" />
          {lane && <Picture src={item.image} className="h-[54px] w-[76px] shrink-0 rounded-[5px]" fallback={null} />}
        </div>
        {item.snippet && (
          <p className="line-clamp-2 leading-[17px] text-ink2">
            <SiteText untrusted>{item.snippet}</SiteText>
          </p>
        )}
        <div className="mt-auto">
          <ItemActions item={item} onAnalyze={onAnalyze} />
        </div>
      </div>
    </article>
  );
}
