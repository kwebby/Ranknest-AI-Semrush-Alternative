"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { LoaderCircle, Search, Video } from "lucide-react";
import type { TrendItem } from "@/lib/trends/types";
import { useCachedRun } from "@/lib/trends/useCachedRun";
import { SearchableSelect } from "@/components/ui/SearchableSelect";
import { ItemActions, ItemTitle, Lane, LoadMoreButton, Picture, TrendBusy, TrendEmpty, TrendNotice, isPicked, itemKey, type Picking } from "./parts";
import { timeAgo } from "./timeAgo";

/**
 * The YouTube tab. With an empty search box this is the region's "most popular"
 * chart, which the Data API only lets you filter by category — so sort/duration/date
 * are hidden until there's a query, because they'd silently do nothing.
 *
 * Its own search box, and it does NOT fetch on mount: the panel opens on the cached last
 * run and only calls the YouTube Data API when the user asks for something new. Quota here
 * is a finite daily allowance, so redrawing a tab the user already saw is a real cost.
 */

export interface YouTubeCategory {
  id: string;
  title: string;
}

const ORDER_OPTIONS = [
  { v: "relevance", l: "Relevance" },
  { v: "date", l: "Newest" },
  { v: "viewCount", l: "Most viewed" },
  { v: "rating", l: "Top rated" },
  { v: "title", l: "Title A–Z" },
];

const DURATION_OPTIONS = [
  { v: "any", l: "Any length" },
  { v: "short", l: "Under 4 min" },
  { v: "medium", l: "4–20 min" },
  { v: "long", l: "Over 20 min" },
];

const PUBLISHED_OPTIONS = [
  { v: "", l: "Any time" },
  { v: "hour", l: "Last hour" },
  { v: "today", l: "Today" },
  { v: "week", l: "This week" },
  { v: "month", l: "This month" },
  { v: "year", l: "This year" },
];

/** The API wants an absolute RFC-3339 timestamp, the UI speaks in windows. */
function publishedAfter(window: string): string | undefined {
  const spans: Record<string, number> = {
    hour: 3600000,
    today: 86400000,
    week: 604800000,
    month: 2592000000,
    year: 31536000000,
  };
  if (spans[window]) return new Date(Date.now() - spans[window]).toISOString();
  return undefined;
}

export function YouTubePanel({
  country,
  onCountryChange,
  countryOptions,
  onAnalyze,
  lane = false,
  onOpen,
  selected,
  onSelect,
}: Picking & {
  /** A 320 px column in "All". It shows the saved run and spends nothing until the user searches. */
  lane?: boolean;
  /** Opens this source on its own (the column's button). */
  onOpen?: () => void;
  country: string;
  onCountryChange: (c: string) => void;
  countryOptions: { value: string; label: string }[];
  onAnalyze: (item: TrendItem) => void;
}) {
  const cache = useCachedRun("youtube");

  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  const [order, setOrder] = useState("relevance");
  const [duration, setDuration] = useState("any");
  const [published, setPublished] = useState("");
  const [category, setCategory] = useState("");
  const [categories, setCategories] = useState<YouTubeCategory[]>([]);
  const [videos, setVideos] = useState<TrendItem[]>([]);
  const [pageToken, setPageToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const firstRun = useRef(false);

  const hasQuery = !!query.trim();

  useEffect(() => {
    if (cache.hydrating || firstRun.current) return;
    if (cache.cachedAt) {
      setVideos(cache.items);
      setInput(cache.query);
      setQuery(cache.query);
      const p = cache.params as {
        order?: string; duration?: string; published?: string; category?: string;
      };
      if (typeof p.order === "string") setOrder(p.order);
      if (typeof p.duration === "string") setDuration(p.duration);
      if (typeof p.published === "string") setPublished(p.published);
      if (typeof p.category === "string") setCategory(p.category);
      const m = cache.meta as { pageToken?: string | null };
      setPageToken(m.pageToken ?? null);
    }
  }, [cache.hydrating, cache.cachedAt, cache.items, cache.query, cache.params, cache.meta]);

  const buildUrl = useCallback(
    (term: string, token?: string | null) => {
      const params = new URLSearchParams({ country });
      if (term.trim()) {
        params.set("q", term.trim());
        if (order) params.set("order", order);
        if (duration !== "any") params.set("duration", duration);
        const after = publishedAfter(published);
        if (after) params.set("publishedAfter", after);
      }
      if (category) params.set("category", category);
      if (token) params.set("pageToken", token);
      return `/api/trends/youtube?${params.toString()}`;
    },
    [country, order, duration, published, category],
  );

  // Category list is cheap metadata and drives the filter, so it always loads on the source's own
  // tab. It still uses a little of the day's YouTube quota, so a column loads it with a search.
  const [searched, setSearched] = useState(false);
  const wantsCategories = !lane || searched;
  useEffect(() => {
    if (!wantsCategories) return;
    let cancelled = false;
    void (async () => {
      try {
        const json = await fetch(`/api/trends/youtube/categories?country=${encodeURIComponent(country)}`, {
          cache: "no-store",
        }).then((r) => r.json());
        if (!cancelled) setCategories(json?.categories ?? []);
      } catch {
        /* filters degrade to "All categories" */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [country, wantsCategories]);

  const run = useCallback(
    async (term: string) => {
      firstRun.current = true;
      setSearched(true);
      setQuery(term.trim());
      setLoading(true);
      setNote(null);
      try {
        const json = await fetch(buildUrl(term), { cache: "no-store" }).then((r) => r.json());
        const items: TrendItem[] = json?.items ?? [];
        setVideos(items);
        setPageToken(json?.nextPageToken ?? null);
        if (json?.note) setNote(json.note);
        if (json?.error) {
          setNote(String(json.error));
          return; // a failure must not replace a good cached run
        }
        cache.save({
          items,
          query: term.trim(),
          params: { order, duration, published, category, country },
          meta: { pageToken: json?.nextPageToken ?? null },
        });
      } catch {
        setNote("Couldn't load videos.");
      } finally {
        setLoading(false);
      }
    },
    [buildUrl, cache, order, duration, published, category, country],
  );

  // First use only: nothing cached, so show the region's trending chart. Never in a column, which
  // would use quota just by opening "All".
  useEffect(() => {
    if (lane || cache.hydrating || firstRun.current || cache.cachedAt) return;
    void run("");
  }, [lane, cache.hydrating, cache.cachedAt, run]);

  const loadMore = async () => {
    if (!pageToken) return;
    setLoadingMore(true);
    try {
      const json = await fetch(buildUrl(query, pageToken), { cache: "no-store" }).then((r) => r.json());
      const seen = new Set(videos.map((v) => v.id));
      const merged = [...videos, ...(json?.items ?? []).filter((v: TrendItem) => !seen.has(v.id))];
      setVideos(merged);
      setPageToken(json?.nextPageToken ?? null);
      // Persist the token with its page — otherwise a reload replays the same page and
      // spends another 100 units of the daily YouTube quota for nothing.
      cache.extend(merged, { meta: { pageToken: json?.nextPageToken ?? null } });
    } catch {
      /* keep what we have */
    } finally {
      setLoadingMore(false);
    }
  };

  const field = (
    <input
      value={input}
      onChange={(e) => setInput(e.target.value)}
      onKeyDown={(e) => e.key === "Enter" && !loading && void run(input)}
      aria-label="Search YouTube"
      placeholder={lane ? "Topic, or blank for trending" : "Search YouTube — or leave empty for what's trending"}
      className="rn-in"
    />
  );
  const search = (
    <button type="button" onClick={() => void run(input)} disabled={loading} className={lane ? "rn-btn" : "rn-btn rn-btn-pri"}>
      {loading ? <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Search aria-hidden />}
      {loading ? "Searching…" : "Search"}
    </button>
  );
  const filters = (
    <>
      <div className="rn-label">
        Region
        <SearchableSelect value={country} onChange={onCountryChange} options={countryOptions} placeholder="Region" widthClass={lane ? "w-full" : "w-40"} />
      </div>
      <Select label="Category" value={category} onChange={setCategory} options={[{ v: "", l: "All categories" }, ...categories.map((c) => ({ v: c.id, l: c.title }))]} />
      {hasQuery && (
        <>
          <Select label="Sort" value={order} onChange={setOrder} options={ORDER_OPTIONS} />
          <Select label="Length" value={duration} onChange={setDuration} options={DURATION_OPTIONS} />
          <Select label="Published" value={published} onChange={setPublished} options={PUBLISHED_OPTIONS} />
        </>
      )}
    </>
  );
  const status = (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] leading-4 text-ink2">
      {!hasQuery && !lane && (
        <span>Trending now{category ? " · filtered by category" : ""} — search a keyword to unlock sort &amp; date filters.</span>
      )}
      {cache.cachedAt && !loading && <span role="status">Last run {timeAgo(cache.cachedAt)} · saved, not re-fetched</span>}
    </div>
  );
  const unsearched = lane && !cache.cachedAt && !searched;
  const body = (
    <>
      {note && <TrendNotice>{note}</TrendNotice>}
      {(loading || cache.hydrating) && videos.length === 0 ? (
        <TrendBusy />
      ) : videos.length !== 0 || note ? (
        <>
          <div className={lane ? "flex flex-col gap-2" : "grid grid-cols-[repeat(auto-fill,minmax(min(230px,100%),1fr))] gap-3"}>
            {videos.map((video) => (
              <VideoCard key={video.id} item={video} lane={lane} onAnalyze={onAnalyze} selected={selected} onSelect={onSelect} />
            ))}
          </div>
          {pageToken && <LoadMoreButton busy={loadingMore} onClick={loadMore} wide={lane} />}
        </>
      ) : (
        <TrendEmpty>{unsearched ? "Nothing saved yet. Search to load videos." : "No videos found."}</TrendEmpty>
      )}
    </>
  );

  if (lane) {
    return (
      <Lane
        source="youtube"
        count={videos.length}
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
        filters={<div className="grid grid-cols-2 gap-2">{filters}</div>}
      >
        {body}
      </Lane>
    );
  }
  return (
    <>
      <section aria-label="Search YouTube" className="flex flex-col gap-2">
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-[220px] flex-1">{field}</div>
          {search}
          {filters}
        </div>
        {status}
      </section>
      {body}
    </>
  );
}

function Select({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: { v: string; l: string }[];
}) {
  return (
    <label className="rn-label min-w-0">
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)} className="rn-in max-w-[180px] truncate">
        {options.map((option) => (
          <option key={option.v} value={option.v}>
            {option.l}
          </option>
        ))}
      </select>
    </label>
  );
}

function VideoCard({ item, lane, onAnalyze, selected, onSelect }: Picking & { item: TrendItem; lane: boolean; onAnalyze: (item: TrendItem) => void }) {
  const on = isPicked(item, selected);
  return (
    <article data-key={itemKey(item)} className={`group flex flex-col overflow-hidden rounded-lg border text-xs ${on ? "border-acc bg-tint" : lane ? "border-line bg-sunk" : "border-line bg-panel"}`}>
      <a href={item.url || undefined} target="_blank" rel="noopener noreferrer" tabIndex={-1} aria-hidden className="relative block aspect-video">
        <Picture src={item.image} className="h-full w-full" fallback={<Video className="h-6 w-6" />} />
        {item.duration && <span className="rn-tag absolute right-2 bottom-2 bg-panel text-ink tabular-nums">{item.duration}</span>}
      </a>
      <div className="flex flex-1 flex-col gap-1.5 px-3 py-2.5">
        <ItemTitle item={item} selected={selected} onSelect={onSelect} className="line-clamp-2 text-[13px] leading-[18px] font-semibold" />
        {item.subtitle && <p className="truncate text-ink2">{item.subtitle}</p>}
        <p className="text-[11px] text-ink2">
          {[item.metric, item.publishedAt ? `${timeAgo(item.publishedAt)} ago` : null].filter(Boolean).join(" · ")}
        </p>
        <div className="mt-auto pt-1">
          <ItemActions item={item} onAnalyze={onAnalyze} />
        </div>
      </div>
    </article>
  );
}
