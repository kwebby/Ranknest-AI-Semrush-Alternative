"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { BadgeCheck, Eye, Heart, LoaderCircle, MessageCircle, Repeat2, Search, TrendingUp, type LucideIcon } from "lucide-react";
import type { TrendItem } from "@/lib/trends/types";
import { useCachedRun } from "@/lib/trends/useCachedRun";
import { SearchableSelect } from "@/components/ui/SearchableSelect";
import { Segmented } from "@/components/v2/Segmented";
import { SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { AuthorLink, ViewOnX } from "@/components/xmaster/XLinks";
import { SEARCH_POSTS, searchUsd, upToUsd, usdWords, type XTrend } from "@/lib/x/shapes";
import { useXData } from "@/lib/x/useXData";
import { FOCUS, ItemActions, ItemTitle, Lane, LoadMoreButton, Picture, TrendBusy, TrendEmpty, TrendNotice, isPicked, itemKey, type Picking } from "./parts";
import { trendPicture } from "./picture";
import { timeAgo } from "./timeAgo";

/** The filters a search was made with, as the saved run keeps them. */
interface Filters {
  type?: string;
  media?: boolean;
  noReplies?: boolean;
  verified?: boolean;
}

const urlFor = (term: string, f: Filters, cursor?: string): string => {
  const params = new URLSearchParams({ q: term, type: f.type ?? "Top" });
  if (f.media) params.set("media", "1");
  if (f.noReplies) params.set("noreplies", "1");
  if (f.verified) params.set("verified", "1");
  if (cursor) params.set("cursor", cursor);
  return `/api/trends/x?${params.toString()}`;
};

/**
 * The X tab: the country's trending topics as chips, plus results for the selected one.
 *
 * This panel has its OWN search box. It used to take the dashboard's shared query, which
 * meant searching in one tab silently re-ran every other tab against a term that made no
 * sense there.
 *
 * It's only shown with live X data (lib/x/data-provider).
 *
 * NOTHING IS READ UNTIL A BUTTON IS PRESSED. Every post, and the list of topics, is paid for, so
 * opening this only shows the saved run, and each button says the most it can cost. The filters
 * change nothing by themselves: Search, or a topic, applies them.
 *
 * Paging stays cursor-based, so "Load more" genuinely appends.
 */

export function XPanel({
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
  const cache = useCachedRun("x");
  const savedTopics = useCachedRun("x-topics");
  const x = useXData();
  const price = x?.on ? upToUsd(searchUsd(x, Math.max(SEARCH_POSTS, x.pages.minSearch))) : "";

  const [input, setInput] = useState("");
  const [type, setType] = useState("Top");
  const [mediaOnly, setMediaOnly] = useState(false);
  const [noReplies, setNoReplies] = useState(false);
  const [verifiedOnly, setVerifiedOnly] = useState(false);
  const [topicList, setTopicList] = useState<XTrend[]>([]);
  const [loadingTopics, setLoadingTopics] = useState(false);
  const [spent, setSpent] = useState<{ posts: number; usd: number } | null>(null);
  const [posts, setPosts] = useState<TrendItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasNext, setHasNext] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const firstRun = useRef(false);

  // Restore the cached run and the controls that produced it, so Load more continues the
  // same search rather than silently starting a different one.
  useEffect(() => {
    if (cache.hydrating || firstRun.current) return;
    if (cache.cachedAt) {
      setPosts(cache.items);
      setInput(cache.query);
      const p = cache.params as Filters;
      if (typeof p.type === "string") setType(p.type);
      if (typeof p.media === "boolean") setMediaOnly(p.media);
      if (typeof p.noReplies === "boolean") setNoReplies(p.noReplies);
      if (typeof p.verified === "boolean") setVerifiedOnly(p.verified);
      const m = cache.meta as { cursor?: string | null; hasNext?: boolean };
      setCursor(m.cursor ?? null);
      setHasNext(!!m.hasNext);
    }
  }, [cache.hydrating, cache.cachedAt, cache.items, cache.query, cache.params, cache.meta]);

  // The topics are one country's, so another country starts without any.
  const place = useRef(country);
  useEffect(() => {
    if (place.current === country) return;
    place.current = country;
    setTopicList([]);
  }, [country]);
  // The last list bought is saved like a search is, and shown again for its country until a new one is asked for.
  const trends = topicList.length ? topicList : savedTopics.query === country ? ((savedTopics.meta.topics as XTrend[] | undefined) ?? []) : [];
  const loadTopics = async () => {
    setLoadingTopics(true);
    setNote(null);
    try {
      const json = await fetch(`/api/trends/x/trends?country=${encodeURIComponent(country)}`, { cache: "no-store" }).then((r) => r.json());
      if (json?.trends?.length) savedTopics.save({ items: [], query: country, meta: { topics: json.trends } });
      if (place.current !== country) return;
      setTopicList(json?.trends ?? []);
      setNote(json?.error ?? json?.note ?? (json?.trends?.length ? null : "X sent no topics for this country."));
    } catch {
      setNote("Couldn't load the topics.");
    } finally {
      setLoadingTopics(false);
    }
  };

  const run = useCallback(
    async (searchTerm: string) => {
      const clean = searchTerm.trim();
      if (!clean) return;
      firstRun.current = true;
      setInput(clean);
      setLoading(true);
      setNote(null);
      try {
        const params = { type, media: mediaOnly, noReplies, verified: verifiedOnly };
        const json = await fetch(urlFor(clean, params), { cache: "no-store" }).then((r) => r.json());
        // A search that failed, or never ran, leaves the saved run on screen.
        if (json?.error || json?.note) return setNote(String(json.error ?? json.note));
        const items: TrendItem[] = json?.items ?? [];
        setPosts(items);
        setCursor(json?.nextCursor ?? null);
        setHasNext(!!json?.hasNext);
        setSpent({ posts: json?.read ?? items.length, usd: json?.usd ?? 0 });
        cache.save({
          items,
          query: clean,
          params,
          meta: { cursor: json?.nextCursor ?? null, hasNext: !!json?.hasNext },
        });
      } catch {
        setNote("Couldn't load posts.");
      } finally {
        setLoading(false);
      }
    },
    [cache, type, mediaOnly, noReplies, verifiedOnly],
  );

  const loadMore = async () => {
    if (!cursor) return;
    // More of the search on screen, whatever has been typed, picked or tried in vain since.
    setLoadingMore(true);
    setNote(null);
    try {
      const json = await fetch(urlFor(cache.query, cache.params as Filters, cursor), { cache: "no-store" }).then((r) => r.json());
      if (json?.error || json?.note) return setNote(String(json.error ?? json.note));
      // Dedupe: a stale cursor (or an upstream repeat) would otherwise show the same
      // post twice.
      const seen = new Set(posts.map((p) => p.id));
      const merged = [...posts, ...(json?.items ?? []).filter((p: TrendItem) => !seen.has(p.id))];
      setPosts(merged);
      setSpent((s) => ({ posts: (s?.posts ?? 0) + (json?.read ?? 0), usd: (s?.usd ?? 0) + (json?.usd ?? 0) }));
      setCursor(json?.nextCursor ?? null);
      setHasNext(!!json?.hasNext);
      // The cursor MUST be persisted with these items, or a reload restores page 1's
      // cursor and the next Load more re-buys a page.
      cache.extend(merged, {
        meta: { cursor: json?.nextCursor ?? null, hasNext: !!json?.hasNext },
      });
    } catch {
      setNote("Couldn't load more posts.");
    } finally {
      setLoadingMore(false);
    }
  };

  const field = (
    <input
      value={input}
      onChange={(e) => setInput(e.target.value)}
      onKeyDown={(e) => e.key === "Enter" && !loading && void run(input)}
      aria-label="Search X"
      placeholder={lane ? "Keyword, #hashtag, @handle" : "Search X — keyword, #hashtag or @handle"}
      className="rn-in"
    />
  );
  const search = (
    <button type="button" onClick={() => void run(input)} disabled={loading || !input.trim()} className={lane ? "rn-btn" : "rn-btn rn-btn-pri"}>
      {loading ? <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Search aria-hidden />}
      {loading ? "Searching…" : "Search"}
    </button>
  );
  const filters = (
    <>
      <div className="rn-label">
        Country
        <SearchableSelect value={country} onChange={onCountryChange} options={countryOptions} placeholder="Country" widthClass={lane ? "w-full" : "w-40"} />
      </div>
      <Segmented
        label="Kind of results"
        options={[
          { value: "Top", label: "Top" },
          { value: "Latest", label: "Latest" },
        ]}
        value={type}
        onChange={setType}
        className="self-end"
      />
      <div role="group" aria-label="Filters" className="flex min-h-8 flex-wrap items-center gap-1.5 self-end">
        <Toggle on={mediaOnly} set={setMediaOnly} label="Media only" />
        <Toggle on={noReplies} set={setNoReplies} label="No replies" />
        <Toggle on={verifiedOnly} set={setVerifiedOnly} label="Verified" />
      </div>
    </>
  );
  const topicsButton = (label: string) =>
    x?.on && (
      <button type="button" onClick={() => void loadTopics()} disabled={loadingTopics} className={`rn-btn rn-btn-sm ${lane && !trends.length ? "w-full" : "self-start"}`}>
        {loadingTopics ? <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden /> : <TrendingUp aria-hidden />} {label}, {upToUsd(x.prices.trends)}
      </button>
    );
  const topics =
    trends.length > 0 ? (
      <div>
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <h3 className="text-[11px] text-ink2">Trending on X{savedTopics.query === country && savedTopics.cachedAt ? ` · read ${timeAgo(savedTopics.cachedAt)}` : ""}</h3>
          {topicsButton("Read a new list")}
        </div>
        <div role="group" aria-label="Trending topics" className="flex flex-wrap gap-1.5">
          {trends.slice(0, 16).map((trend) => (
            <button key={trend.name} type="button" aria-pressed={trend.query === cache.query} onClick={() => void run(trend.query)} title={trend.volume ?? undefined} className="rn-chip max-w-full">
              <span className="max-w-[160px] truncate">{trend.name}</span>
              {trend.volume && <span className="text-ink3">{trend.volume.replace(/\s*posts?$/i, "")}</span>}
            </button>
          ))}
        </div>
      </div>
    ) : (
      topicsButton("Show trending topics")
    );
  const costs = x?.on && (
    <p className="text-[11px] leading-4 text-ink2">
      Data from X. A search, or a topic, reads {Math.max(SEARCH_POSTS, x.pages.minSearch)} posts through <SiteIcon site={x.site} size={14} className="mr-1" />
      {x.label}, for {price}.{x.searchDays ? ` It covers the last ${x.searchDays} days.` : ""}
    </p>
  );
  const status = cache.cachedAt && !loading && (
    <p role="status" className="text-[11px] leading-4 text-ink2">
      Last run {timeAgo(cache.cachedAt)} · saved, not re-fetched
      {spent ? ` · read ${spent.posts} ${spent.posts === 1 ? "post" : "posts"} for ${usdWords(spent.usd)}` : ""}
      {cache.query ? (
        <>
          {" "}
          · <span className="font-semibold text-ink">{cache.query}</span>
        </>
      ) : null}
    </p>
  );
  const unsearched = !cache.cachedAt && !firstRun.current;
  const body = (
    <>
      {note && <TrendNotice>{note}</TrendNotice>}
      {lane && topics}
      {(loading || cache.hydrating) && posts.length === 0 ? (
        <TrendBusy />
      ) : posts.length !== 0 || note ? (
        <>
          <div className={lane ? "flex flex-col gap-2" : "columns-[250px] gap-3 [&>*]:mb-3 [&>*]:break-inside-avoid"}>
            {posts.map((post) => (
              <PostCard key={post.id} item={post} lane={lane} onAnalyze={onAnalyze} selected={selected} onSelect={onSelect} />
            ))}
          </div>
          {hasNext && <LoadMoreButton busy={loadingMore} onClick={loadMore} wide={lane} price={price} />}
        </>
      ) : (
        <TrendEmpty>{unsearched ? "Nothing saved yet. Search to load posts." : `No posts found${x?.on && x.searchDays ? ` in the last ${x.searchDays} days` : ""}. Try another word or filter.`}</TrendEmpty>
      )}
    </>
  );

  if (lane) {
    return (
      <Lane
        source="x"
        count={posts.length}
        onOpen={onOpen}
        controls={
          <>
            <div className="flex gap-1.5">
              {field}
              {search}
            </div>
            {costs}
            {status}
          </>
        }
        filters={<div className="flex flex-col items-start gap-2 [&>.rn-label]:w-full [&>[role=group]]:self-start [&>[role=radiogroup]]:self-start">{filters}</div>}
      >
        {body}
      </Lane>
    );
  }
  return (
    <>
      <section aria-label="Search X" className="flex flex-col gap-2.5">
        {topics}
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-[220px] flex-1">{field}</div>
          {search}
          {filters}
        </div>
        {costs}
        {status}
      </section>
      {body}
    </>
  );
}

function Toggle({ on, set, label }: { on: boolean; set: (value: boolean) => void; label: string }) {
  return (
    <button type="button" aria-pressed={on} onClick={() => set(!on)} className="rn-chip">
      {label}
    </button>
  );
}

/** Engagement counter — blank (not "0") when the API didn't give us the number. */
function Stat({ icon: Icon, value, label }: { icon: LucideIcon; value?: number; label: string }) {
  return (
    <span title={label} className="inline-flex min-w-0 items-center gap-1 text-[11px] text-ink2 tabular-nums">
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
      <span className="sr-only">{label} </span>
      {value && value != null && Number.isFinite(value)
        ? value >= 1e9
          ? `${(value / 1e9).toFixed(1).replace(/\.0$/, "")}B`
          : value >= 1e6
            ? `${(value / 1e6).toFixed(1).replace(/\.0$/, "")}M`
            : value >= 1e3
              ? `${(value / 1e3).toFixed(1).replace(/\.0$/, "")}K`
              : String(value)
        : ""}
    </span>
  );
}

/** Someone's post, shown the way X asks: who wrote it, their words unchanged, and links to both on X. */
function PostCard({ item, lane, onAnalyze, selected, onSelect }: Picking & { item: TrendItem; lane: boolean; onAnalyze: (item: TrendItem) => void }) {
  const stats = item.stats ?? {};
  const media = (item.media ?? []).filter((src) => trendPicture(src));
  const handle = item.subtitle ?? "";
  const on = isPicked(item, selected);

  return (
    <article data-key={itemKey(item)} className={`group flex flex-col gap-2.5 rounded-lg border p-3 text-xs ${on ? "border-acc bg-tint" : lane ? "border-line bg-sunk" : "border-line bg-panel"}`}>
      <div className="flex items-center gap-2.5">
        <AuthorLink handle={handle} label={`${item.authorName || handle}'s profile on X`}>
          <Picture
            src={item.avatar}
            className="h-8 w-8 shrink-0 rounded-full text-xs font-semibold"
            fallback={<span className="text-ink">{(item.authorName ?? handle).replace(/^@/, "").slice(0, 1).toUpperCase()}</span>}
          />
        </AuthorLink>
        <div className="min-w-0 flex-1 leading-4">
          <p className="flex min-w-0 items-center gap-1">
            <AuthorLink handle={handle}>
              <span className="block truncate font-medium text-ink">{item.authorName || handle}</span>
            </AuthorLink>
            {item.verified && (
              <span title="Verified" className="inline-flex shrink-0 text-ok">
                <BadgeCheck className="h-3.5 w-3.5" aria-hidden />
                <span className="sr-only">Verified</span>
              </span>
            )}
          </p>
          <p className="truncate text-[11px] text-ink2">
            {item.authorName && <AuthorLink handle={handle}>{handle}</AuthorLink>}
            {item.authorName && item.publishedAt && " · "}
            {item.publishedAt && (
              <a href={item.url} target="_blank" rel="noopener noreferrer" className={`hover:underline ${FOCUS}`}>
                {timeAgo(item.publishedAt)}
              </a>
            )}
          </p>
        </div>
      </div>

      {onSelect ? (
        <ItemTitle item={item} selected={selected} onSelect={onSelect} text={item.snippet ?? item.title} className="leading-[18px] whitespace-pre-wrap" />
      ) : (
        <p className="leading-[18px] whitespace-pre-wrap text-ink [overflow-wrap:anywhere]">
          <SiteText untrusted>{item.snippet ?? item.title}</SiteText>
        </p>
      )}

      {media.length > 0 && (
        <div className={`grid gap-1 ${media.length === 1 ? "grid-cols-1" : "grid-cols-2"}`}>
          {media.map((src, i) => (
            <Picture key={i} src={src} className={`w-full rounded-md ${media.length === 1 ? "max-h-64" : "h-28"}`} fallback={null} />
          ))}
        </div>
      )}

      <div className="grid grid-cols-4 gap-1.5">
        <Stat icon={MessageCircle} value={stats.replies} label="Replies" />
        <Stat icon={Repeat2} value={stats.retweets} label="Reposts" />
        <Stat icon={Heart} value={stats.likes} label="Likes" />
        <Stat icon={Eye} value={stats.views} label="Views" />
      </div>
      <ViewOnX url={item.url} className="self-start" />
      <ItemActions item={item} onAnalyze={onAnalyze} />
    </article>
  );
}
