"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, LoaderCircle, Plus, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import type { RssFeed, RssFeedTotals, RssItemsPage, TrendItem } from "@/lib/trends/types";
import { siteHost } from "@/lib/site-icons/host";
import { useCachedRun } from "@/lib/trends/useCachedRun";
import { Segmented } from "@/components/v2/Segmented";
import { SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { FOCUS, ItemActions, ItemTitle, Lane, Picture, Publisher, TrendBusy, TrendEmpty, TrendError, isPicked, itemKey, safeHref, type Picking } from "./parts";
import { timeAgo } from "./timeAgo";
import type { Strip } from "./useStrip";

/**
 * The RSS tab: saved feeds rendered either as horizontally scrolling columns or stacked
 * full-width sections, each with its own Load more.
 *
 * Subscriptions live in the `rss_feeds` table, and the POSTS are cached too.
 *
 * WHY THE POSTS ARE CACHED
 * ------------------------
 * Each column used to fetch its own feed on every mount. Nothing was stored, so reopening
 * the tab re-hit every publisher over the network, and any feed that was slow, rate-limited
 * or briefly down rendered as "No posts found in this feed" — indistinguishable from the
 * feed having been deleted. That is the bug behind "my RSS keeps disappearing".
 *
 * Now the merged run is saved after every successful refresh and restored instantly on
 * load, so the tab always opens with content. Refresh is an explicit action.
 *
 * WHY LOAD MORE IS NOT CACHED
 * ---------------------------
 * The cached run holds each feed's FIRST page (15 posts, from the server-side archive) and
 * the per-feed totals. Pages loaded after that live only in component state: they are cheap
 * to re-read from the archive, and persisting them would mean the next Refresh all has to
 * reconcile a stale tail against a new head. Refresh all simply drops them.
 *
 * Paging advances by an explicit per-feed offset rather than "how many are on screen",
 * because de-duplication can swallow rows (a refresh inserting newer posts shifts the
 * archive under us) and a count-based offset would then request the same page forever.
 *
 * Removal is optimistic; the DELETE is fire-and-forget.
 */

export type RssView = "columns" | "stacked";

interface Paging {
  /** Archive rows consumed so far — the next request's offset. */
  offset: number;
  loading: boolean;
  error: string | null;
}

interface FeedSlice {
  items: TrendItem[];
  total: number | null;
  hasMore: boolean;
  paging: Paging | undefined;
  failed: boolean;
}

const PAGE_SIZE = 15;
const VIEW_KEY = "seofy.rss.view";
const COLLAPSED_KEY = "seofy.rss.collapsed";

// Cached runs from before the archive carry no totals; anything malformed is treated the same.
const readTotals = (meta: Record<string, unknown>): Record<string, RssFeedTotals> => {
  const raw = meta?.totals;
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, RssFeedTotals> = {};
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    const v = value as Partial<RssFeedTotals> | null;
    if (v && typeof v.total === "number") out[id] = { total: v.total, hasMore: Boolean(v.hasMore) };
  }
  return out;
};

// Id is the real key; the URL catches the same post arriving under a legacy cached id.
const itemKeys = (item: TrendItem): string[] => (item.url ? [item.id, `u:${item.url}`] : [item.id]);

const persist = (key: string, value: string) => {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* private mode / blocked storage: the preference just won't stick */
  }
};

/** The layout the user chose, remembered in this browser. The page needs it too, to fit the window. */
export function useRssView(): [RssView, (next: RssView) => void] {
  const [view, setView] = useState<RssView>("columns");
  // Deferred to a microtask so the first paint matches the server HTML (localStorage is not
  // available during SSR).
  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      try {
        const stored = window.localStorage.getItem(VIEW_KEY);
        if (stored === "stacked" || stored === "columns") setView(stored);
      } catch {
        /* the default stands */
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);
  const change = useCallback((next: RssView) => {
    setView(next);
    persist(VIEW_KEY, next);
  }, []);
  return [view, change];
}

export function RssPanel({
  onAnalyze,
  view = "columns",
  onView,
  strip,
  lane = false,
  onOpen,
  selected,
  onSelect,
}: Picking & {
  onAnalyze: (item: TrendItem) => void;
  view?: RssView;
  onView?: (next: RssView) => void;
  /** Follows the feed columns, for the page's buttons that move them. */
  strip?: Strip;
  /** A 320 px column in "All": every feed's saved posts together, newest first. */
  lane?: boolean;
  onOpen?: () => void;
}) {
  const cache = useCachedRun("rss");

  const [feeds, setFeeds] = useState<RssFeed[]>([]);
  const [items, setItems] = useState<TrendItem[]>([]);
  const [totals, setTotals] = useState<Record<string, RssFeedTotals>>({});
  const [failed, setFailed] = useState<string[]>([]);
  const [extra, setExtra] = useState<Record<string, TrendItem[]>>({});
  const [paging, setPaging] = useState<Record<string, Paging>>({});
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [url, setUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refreshed = useRef(false);
  // Bumped by Refresh all and by removals, so a Load more that was in flight can't append
  // a page from a list that no longer exists.
  const generation = useRef(0);
  // `paging` in the closure lags a render behind, so a fast double-click would pass the
  // loading check twice and send two requests for the same offset. This ref does not lag.
  const inFlight = useRef(new Set<string>());

  // Deferred to a microtask so the first paint matches the server HTML (localStorage
  // is not available during SSR).
  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      try {
        const storedCollapsed = JSON.parse(window.localStorage.getItem(COLLAPSED_KEY) ?? "[]");
        if (Array.isArray(storedCollapsed)) setCollapsed(storedCollapsed.filter((id) => typeof id === "string"));
      } catch {
        /* defaults stand */
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const toggleCollapsed = (id: string) => {
    setCollapsed((current) => {
      const next = current.includes(id) ? current.filter((c) => c !== id) : [...current, id];
      persist(COLLAPSED_KEY, JSON.stringify(next));
      return next;
    });
  };

  const loadFeeds = useCallback(async () => {
    try {
      const json = await fetch("/api/trends/rss/feeds", { cache: "no-store" }).then((r) => r.json());
      setFeeds(json?.feeds ?? []);
      return (json?.feeds ?? []) as RssFeed[];
    } catch {
      return [] as RssFeed[]; // keep whatever is on screen
    }
  }, []);

  // Cached posts first — the tab must never open empty just because a publisher is slow.
  useEffect(() => {
    if (cache.hydrating || refreshed.current) return;
    if (!cache.cachedAt) return;
    setItems(cache.items);
    setTotals(readTotals(cache.meta));
  }, [cache.hydrating, cache.cachedAt, cache.items, cache.meta]);

  /** Refresh every subscription in one server round-trip and save the merged result. */
  const refreshAll = useCallback(async () => {
    refreshed.current = true;
    generation.current += 1;
    setRefreshing(true);
    setError(null);
    try {
      const res = await fetch("/api/trends/rss/posts", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error("refresh_failed");
      const next: TrendItem[] = json?.items ?? [];
      const nextTotals: Record<string, RssFeedTotals> = json?.totals ?? {};
      if (json?.feeds) setFeeds(json.feeds);
      setItems(next);
      setTotals(nextTotals);
      setFailed(Array.isArray(json?.failed) ? json.failed : []);
      // The first pages just changed underneath any loaded tail; start paging over.
      setExtra({});
      setPaging({});
      // Save even an empty result: with zero subscriptions that IS the correct state, and
      // it stops the next load from re-hitting every publisher to learn the same thing.
      cache.save({
        items: next,
        query: "",
        params: {},
        meta: { feedCount: (json?.feeds ?? []).length, totals: nextTotals },
      });
    } catch {
      setError("Couldn't refresh feeds.");
    } finally {
      setRefreshing(false);
    }
  }, [cache]);

  // Two separate effects on purpose. Listing subscriptions must NOT depend on
  // refreshAll's identity: refreshAll closes over `cache`, and any change there would
  // re-run this effect, call setFeeds with a fresh array, and re-render — a loop that
  // measured 6,254 feed requests in 10 seconds against a single-connection database.
  useEffect(() => {
    void loadFeeds();
  }, [loadFeeds]);

  const refreshRef = useRef(refreshAll);
  refreshRef.current = refreshAll;

  useEffect(() => {
    // First use only: subscriptions exist but nothing has ever been cached. Never in a column: just
    // opening "All" contacts nobody.
    if (lane || cache.hydrating || cache.cachedAt || refreshed.current || !feeds.length) return;
    void refreshRef.current();
  }, [lane, cache.hydrating, cache.cachedAt, feeds.length]);

  const baseByFeed = useMemo(() => {
    const map = new Map<string, TrendItem[]>();
    for (const item of items) {
      if (!item.feedId) continue;
      const bucket = map.get(item.feedId);
      if (bucket) bucket.push(item);
      else map.set(item.feedId, [item]);
    }
    return map;
  }, [items]);

  const slices = useMemo(() => {
    const map = new Map<string, FeedSlice>();
    for (const feed of feeds) {
      const base = baseByFeed.get(feed.id) ?? [];
      const more = extra[feed.id] ?? [];
      const seen = new Set<string>();
      const merged: TrendItem[] = [];
      for (const item of [...base, ...more]) {
        const keys = itemKeys(item);
        if (keys.some((k) => seen.has(k))) continue;
        keys.forEach((k) => seen.add(k));
        merged.push(item);
      }
      const known = totals[feed.id];
      map.set(feed.id, {
        items: merged,
        total: known ? Math.max(known.total, merged.length) : null,
        // No totals = a legacy cached run; let the user try, the server knows the truth.
        hasMore: known ? known.hasMore : true,
        paging: paging[feed.id],
        failed: failed.includes(feed.id),
      });
    }
    return map;
  }, [feeds, baseByFeed, extra, totals, paging, failed]);

  const shownCount = useMemo(() => {
    let n = 0;
    for (const slice of slices.values()) n += slice.items.length;
    return n;
  }, [slices]);

  const loadMore = async (feedId: string) => {
    const current = paging[feedId];
    // Keyed by generation so a request orphaned by Refresh all can't block the next click.
    const gen = generation.current;
    const flightKey = `${gen}:${feedId}`;
    if (current?.loading || inFlight.current.has(flightKey)) return;
    const offset = current?.offset ?? baseByFeed.get(feedId)?.length ?? 0;
    inFlight.current.add(flightKey);
    setPaging((p) => ({ ...p, [feedId]: { offset, loading: true, error: null } }));

    try {
      const res = await fetch(
        `/api/trends/rss/items?feed=${encodeURIComponent(feedId)}&offset=${offset}&limit=${PAGE_SIZE}`,
        { cache: "no-store" },
      );
      const json = (await res.json().catch(() => null)) as (RssItemsPage & { error?: string }) | null;
      if (gen !== generation.current) return;
      if (!res.ok || !json) {
        const message =
          res.status === 404 ? "This feed was removed." : json?.error || "Couldn't load older posts.";
        setPaging((p) => ({ ...p, [feedId]: { offset, loading: false, error: message } }));
        return;
      }
      const page = Array.isArray(json.items) ? json.items : [];
      setExtra((e) => ({ ...e, [feedId]: [...(e[feedId] ?? []), ...page] }));
      setTotals((t) => ({ ...t, [feedId]: { total: json.total, hasMore: json.hasMore } }));
      setPaging((p) => ({ ...p, [feedId]: { offset: offset + page.length, loading: false, error: null } }));
    } catch {
      if (gen !== generation.current) return;
      // fetch itself threw: the app's server is unreachable or the machine is offline.
      setPaging((p) => ({
        ...p,
        [feedId]: {
          offset,
          loading: false,
          error:
            typeof navigator !== "undefined" && !navigator.onLine
              ? "You appear to be offline."
              : "Couldn't reach the app's server.",
        },
      }));
    } finally {
      inFlight.current.delete(flightKey);
    }
  };

  const addFeed = async () => {
    const trimmed = url.trim();
    if (!trimmed) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/trends/rss/feeds", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: trimmed }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json?.error ?? "Couldn't add that feed.");
        return;
      }
      setUrl("");
      await loadFeeds();
      await refreshAll();
    } catch {
      setError("Couldn't add that feed.");
    } finally {
      setSaving(false);
    }
  };

  const removeFeed = async (id: string) => {
    const drop = <T,>(record: Record<string, T>) => {
      if (!(id in record)) return record;
      const next = { ...record };
      delete next[id];
      return next;
    };
    setFeeds((current) => current.filter((f) => f.id !== id));
    setItems((current) => current.filter((item) => item.feedId !== id));
    setExtra(drop);
    setPaging(drop);
    setTotals(drop);
    setFailed((current) => current.filter((f) => f !== id));
    if (collapsed.includes(id)) toggleCollapsed(id);
    try {
      await fetch(`/api/trends/rss/feeds/${encodeURIComponent(id)}`, { method: "DELETE" });
    } catch {
      /* the row is already gone from the UI */
    }
  };

  const sectionProps = (feed: RssFeed) => {
    const slice = slices.get(feed.id) ?? { items: [], total: null, hasMore: true, paging: undefined, failed: false };
    return {
      feed,
      slice,
      refreshing,
      onAnalyze,
      selected,
      onSelect,
      onRefresh: () => void refreshAll(),
      onRemove: () => void removeFeed(feed.id),
      onLoadMore: () => void loadMore(feed.id),
    };
  };

  const addField = (
    <span className="relative block min-w-0 flex-1">
      {/* Still being typed, so only an icon the app already has: half an address may be somebody else's site. */}
      <SiteIcon site={url} untrusted className="absolute top-2 left-2.5" />
      <input
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && addFeed()}
        aria-label="Add an RSS / Atom feed"
        placeholder={lane ? "Feed address" : "https://example.com/feed.xml — blog, news, YouTube channel, or an Instagram RSS-bridge URL"}
        className={`rn-in text-ellipsis ${siteHost(url) ? "pl-9" : ""}`}
      />
    </span>
  );
  const addButton = (
    <button type="button" onClick={addFeed} disabled={saving || !url.trim()} className={lane ? "rn-btn" : "rn-btn rn-btn-pri"}>
      {saving ? <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Plus aria-hidden />}
      Add &amp; save
    </button>
  );
  const refreshButton = (
    <button type="button" onClick={() => void refreshAll()} disabled={refreshing || feeds.length === 0} className={lane ? "rn-btn rn-btn-sm" : "rn-btn"}>
      <RefreshCw className={refreshing ? "animate-spin motion-reduce:animate-none" : undefined} aria-hidden />
      Refresh all
    </button>
  );
  const saved = cache.cachedAt && !refreshing && (
    <p role="status" className="text-[11px] leading-4 text-ink2">
      Showing saved posts from {timeAgo(cache.cachedAt)} · {shownCount} item{shownCount === 1 ? "" : "s"}
    </p>
  );
  const problem = error && <TrendError>{error}</TrendError>;

  if (lane) {
    const names = new Map(feeds.map((f) => [f.id, f]));
    const merged = feeds
      .flatMap((f) => slices.get(f.id)?.items ?? [])
      .sort((a, b) => (Date.parse(b.publishedAt ?? "") || 0) - (Date.parse(a.publishedAt ?? "") || 0))
      .slice(0, 60);
    return (
      <Lane
        source="rss"
        count={shownCount}
        onOpen={onOpen}
        controls={
          <>
            <div className="flex gap-1.5">
              {addField}
              {addButton}
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="min-w-0">{saved}</span>
              {refreshButton}
            </div>
            {problem}
          </>
        }
      >
        {refreshing && merged.length === 0 ? (
          <TrendBusy />
        ) : merged.length === 0 ? (
          <TrendEmpty>{feeds.length ? "No saved posts yet. Refresh all to load them." : "No feeds yet — add one above."}</TrendEmpty>
        ) : (
          merged.map((item) => <FeedItem key={itemKey(item)} item={item} feed={item.feedId ? names.get(item.feedId) : undefined} onAnalyze={onAnalyze} selected={selected} onSelect={onSelect} />)
        )}
      </Lane>
    );
  }

  const columns = view === "columns";
  return (
    // In columns the page itself doesn't scroll: this fills it, and each column scrolls. It scrolls
    // only when the window is too short for both the form and a useful column.
    <div className={`flex flex-col gap-3 ${columns ? "min-h-0 flex-1 overflow-y-auto px-4 pb-(--tools-room)" : ""}`}>
      <section aria-label="RSS feeds" className="flex shrink-0 flex-col gap-2 rounded-lg border border-line bg-panel px-4 py-3 text-xs">
        <div className="flex flex-wrap items-end gap-2">
          <div className="rn-label min-w-[260px] flex-1">
            <span aria-hidden>Add an RSS / Atom feed</span>
            {addField}
          </div>
          {addButton}
          {refreshButton}
          {onView && (
            <Segmented
              label="Layout"
              options={[
                { value: "columns", label: "Columns", title: "Columns view" },
                { value: "stacked", label: "Stacked", title: "Stacked view" },
              ]}
              value={view}
              onChange={onView}
            />
          )}
        </div>
        {saved}

        <details className="text-ink2">
          <summary className={`w-fit cursor-pointer select-none hover:text-ink ${FOCUS}`}>Track a YouTube channel or an Instagram profile?</summary>
          <div className="mt-1.5 flex flex-col gap-1.5 rounded-md bg-raise px-2.5 py-2 leading-[18px]">
            <p>
              <b className="font-semibold text-ink">YouTube channel:</b> paste{" "}
              <code className="font-mono text-[11px] [overflow-wrap:anywhere]">https://www.youtube.com/feeds/videos.xml?channel_id=CHANNEL_ID</code> — fully open, no key.
            </p>
            <p>
              <b className="font-semibold text-ink">Instagram:</b> there&apos;s no official open feed. Run a self-hosted{" "}
              <a href="https://docs.rsshub.app/" target="_blank" rel="noopener noreferrer" className={`text-acc-ink hover:underline ${FOCUS}`}>
                <SiteIcon site="docs.rsshub.app" size={14} className="mr-1" />
                RSSHub
              </a>{" "}
              or{" "}
              <a href="https://rss-bridge.github.io/rss-bridge/" target="_blank" rel="noopener noreferrer" className={`text-acc-ink hover:underline ${FOCUS}`}>
                <SiteIcon site="rss-bridge.github.io" size={14} className="mr-1" />
                RSS-Bridge
              </a>{" "}
              and paste the per-<b className="font-semibold text-ink">profile</b> RSS URL it generates. Treat it as best-effort (it can break when Instagram changes);{" "}
              <b className="font-semibold text-ink">hashtag</b>{" "}feeds aren&apos;t possible without login.
            </p>
          </div>
        </details>

        {problem}
      </section>

      {feeds.length === 0 ? (
        <TrendEmpty>No feeds yet — add a blog, news, or YouTube-channel RSS feed above to start tracking its latest posts.</TrendEmpty>
      ) : columns ? (
        <div
          ref={strip?.ref}
          role="group"
          aria-label="Feeds side by side"
          tabIndex={0}
          className="flex min-h-60 flex-1 gap-3 overflow-x-auto rounded-lg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc"
        >
          {feeds.map((feed) => (
            <FeedColumn key={feed.id} {...sectionProps(feed)} />
          ))}
        </div>
      ) : (
        <>
          <JumpBar feeds={feeds} slices={slices} />
          {feeds.map((feed) => (
            <FeedSection key={feed.id} {...sectionProps(feed)} collapsed={collapsed.includes(feed.id)} onToggle={() => toggleCollapsed(feed.id)} />
          ))}
        </>
      )}
    </div>
  );
}

interface SectionProps extends Picking {
  feed: RssFeed;
  slice: FeedSlice;
  refreshing: boolean;
  onAnalyze: (item: TrendItem) => void;
  onRefresh: () => void;
  onRemove: () => void;
  onLoadMore: () => void;
}

const countLabel = (slice: FeedSlice) =>
  slice.total === null ? `${slice.items.length}` : `${slice.items.length} / ${slice.total}`;

const domId = (feedId: string) => `rss-feed-${feedId}`;

function FeedName({ feed }: { feed: RssFeed }) {
  return (
    <a href={safeHref(feed.url)} target="_blank" rel="noopener noreferrer" title={feed.url} className={`inline-flex max-w-full min-w-0 items-center gap-2 text-ink hover:text-acc-ink ${FOCUS}`}>
      <SiteIcon site={feed.url} />
      <span className="truncate">{feed.title}</span>
    </a>
  );
}

function FeedActions({ feed, refreshing, onRefresh, onRemove }: Pick<SectionProps, "feed" | "refreshing" | "onRefresh" | "onRemove">) {
  return (
    <span className="flex shrink-0 items-center">
      <button type="button" onClick={onRefresh} disabled={refreshing} title="Refresh feeds" aria-label="Refresh feeds" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
        <RefreshCw className={refreshing ? "animate-spin motion-reduce:animate-none" : undefined} aria-hidden />
      </button>
      <button type="button" onClick={onRemove} title="Stop tracking" aria-label={`Stop tracking ${feed.title}`} className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
        <Trash2 aria-hidden />
      </button>
    </span>
  );
}

function FailedNote() {
  return (
    <p className="shrink-0 border-b border-line px-3 py-1.5 text-[11px] leading-4 text-ink">
      <StatusMark tone="mid" wrap>
        Couldn&apos;t reach this feed just now — showing saved posts.
      </StatusMark>
    </p>
  );
}

/** The bottom of every feed: Load more, its spinner, its retry, or the honest end. */
function LoadMore({ slice, onLoadMore }: { slice: FeedSlice; onLoadMore: () => void }) {
  const { paging } = slice;
  if (paging?.error) {
    return (
      <div role="alert" className="flex flex-wrap items-center justify-center gap-2 py-1.5 text-xs text-ink">
        <StatusMark tone="bad" wrap>
          {paging.error}
        </StatusMark>
        <button type="button" onClick={onLoadMore} className="rn-btn rn-btn-sm">
          <RotateCcw aria-hidden /> Retry
        </button>
      </div>
    );
  }
  if (!slice.hasMore) {
    return slice.items.length ? <p className="py-1.5 text-center text-[11px] text-ink2">No older posts</p> : null;
  }
  return (
    <button type="button" onClick={onLoadMore} disabled={paging?.loading} className="rn-btn rn-btn-sm self-center">
      {paging?.loading && <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden />}
      {paging?.loading ? "Loading…" : slice.items.length ? "Load more" : "Load posts"}
    </button>
  );
}

function FeedColumn({ feed, slice, refreshing, onAnalyze, selected, onSelect, onRefresh, onRemove, onLoadMore }: SectionProps) {
  const { items } = slice;
  return (
    <section aria-label={feed.title} className="flex w-80 shrink-0 flex-col overflow-clip rounded-lg border border-line bg-panel text-xs">
      <header className="flex min-h-10 shrink-0 items-center gap-2 border-b border-line py-1 pr-1.5 pl-3">
        <h2 className="flex min-w-0 flex-1 font-semibold">
          <FeedName feed={feed} />
        </h2>
        <span className="shrink-0 text-[11px] text-ink2 tabular-nums" title="Shown / archived">
          {countLabel(slice)}
        </span>
        <FeedActions feed={feed} refreshing={refreshing} onRefresh={onRefresh} onRemove={onRemove} />
      </header>
      {slice.failed && <FailedNote />}
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2.5 [&>*]:shrink-0">
        {refreshing && items.length === 0 ? (
          <TrendBusy label="Loading posts" />
        ) : (
          <>
            {items.length === 0 && <p className="py-6 text-center text-ink2">No posts found in this feed.</p>}
            {items.map((item) => (
              <FeedItem key={item.id} item={item} onAnalyze={onAnalyze} selected={selected} onSelect={onSelect} />
            ))}
            <LoadMore slice={slice} onLoadMore={onLoadMore} />
          </>
        )}
      </div>
    </section>
  );
}

/** Sticky row of feed names for the stacked view — eight full-width sections is a long page. */
function JumpBar({ feeds, slices }: { feeds: RssFeed[]; slices: Map<string, FeedSlice> }) {
  if (feeds.length < 2) return null;
  const jump = (id: string) => {
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    document.getElementById(domId(id))?.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "start" });
  };
  return (
    <nav aria-label="Jump to feed" className="sticky top-0 z-[6] flex gap-1.5 overflow-x-auto rounded-lg border border-line bg-panel p-2">
      {feeds.map((feed) => (
        <button key={feed.id} type="button" onClick={() => jump(feed.id)} title={feed.url} className="rn-chip max-w-[14rem] shrink-0">
          <SiteIcon site={feed.url} size={14} />
          <span className="truncate">{feed.title}</span>
          <span className="shrink-0 text-ink3 tabular-nums">{slices.get(feed.id)?.items.length ?? 0}</span>
        </button>
      ))}
    </nav>
  );
}

function FeedSection({ feed, slice, refreshing, onAnalyze, selected, onSelect, onRefresh, onRemove, onLoadMore, collapsed, onToggle }: SectionProps & { collapsed: boolean; onToggle: () => void }) {
  const { items } = slice;
  return (
    <section id={domId(feed.id)} aria-label={feed.title} className="scroll-mt-16 rounded-lg border border-line bg-panel text-xs">
      <header className="flex min-h-10 items-center gap-2 border-b border-line px-2 py-1">
        <button type="button" onClick={onToggle} aria-expanded={!collapsed} aria-label={`${collapsed ? "Expand" : "Collapse"} ${feed.title}`} title={collapsed ? "Expand" : "Collapse"} className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
          <ChevronDown className={`transition-transform motion-reduce:transition-none ${collapsed ? "-rotate-90" : ""}`} aria-hidden />
        </button>
        <h2 className="flex min-w-0 flex-1 text-[13px] font-semibold">
          <FeedName feed={feed} />
        </h2>
        <span className="shrink-0 text-[11px] text-ink2 tabular-nums" title="Shown / archived">
          {countLabel(slice)}
        </span>
        <FeedActions feed={feed} refreshing={refreshing} onRefresh={onRefresh} onRemove={onRemove} />
      </header>
      {!collapsed && (
        <>
          {slice.failed && <FailedNote />}
          <div className="flex flex-col gap-3 p-3">
            {refreshing && items.length === 0 ? (
              <TrendBusy label="Loading posts" />
            ) : (
              <>
                {items.length === 0 ? (
                  <p className="py-6 text-center text-ink2">No posts found in this feed.</p>
                ) : (
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(min(280px,100%),1fr))] gap-3">
                    {items.map((item) => (
                      <StackCard key={item.id} item={item} onAnalyze={onAnalyze} selected={selected} onSelect={onSelect} />
                    ))}
                  </div>
                )}
                <LoadMore slice={slice} onLoadMore={onLoadMore} />
              </>
            )}
          </div>
        </>
      )}
    </section>
  );
}

type ItemProps = Picking & { item: TrendItem; onAnalyze: (item: TrendItem) => void };

/** A post in a column. `feed` names where it came from when the column holds more than one feed. */
function FeedItem({ item, feed, onAnalyze, selected, onSelect }: ItemProps & { feed?: RssFeed }) {
  const on = isPicked(item, selected);
  return (
    <article data-key={itemKey(item)} className={`group flex flex-col gap-1.5 rounded-lg border px-3 py-2.5 ${on ? "border-acc bg-tint" : "border-line bg-sunk"}`}>
      {feed && (
        <div className="flex min-w-0 text-[11px] text-ink2">
          <Publisher name={feed.title} url={feed.url} />
        </div>
      )}
      <ItemTitle item={item} selected={selected} onSelect={onSelect} className="line-clamp-2 leading-[18px] font-medium" />
      {item.snippet && (
        <p className="line-clamp-2 leading-[17px] text-ink2">
          <SiteText untrusted>{item.snippet}</SiteText>
        </p>
      )}
      <ItemActions item={item} onAnalyze={onAnalyze} before={item.publishedAt && <span className="text-[11px] text-ink2">{timeAgo(item.publishedAt)}</span>} />
    </article>
  );
}

function StackCard({ item, onAnalyze, selected, onSelect }: ItemProps) {
  const on = isPicked(item, selected);
  const meta = [item.authorName, item.publishedAt ? timeAgo(item.publishedAt) : null].filter(Boolean).join(" · ");
  return (
    <article data-key={itemKey(item)} className={`group flex flex-col overflow-hidden rounded-lg border ${on ? "border-acc bg-tint" : "border-line bg-sunk"}`}>
      <Picture src={item.image} className="h-28 w-full" fallback={null} />
      <div className="flex flex-1 flex-col gap-1.5 px-3 py-2.5">
        <ItemTitle item={item} selected={selected} onSelect={onSelect} className="line-clamp-2 leading-[18px] font-medium" />
        {item.snippet && (
          <p className="line-clamp-3 leading-[17px] text-ink2">
            <SiteText untrusted>{item.snippet}</SiteText>
          </p>
        )}
        {meta && <p className="truncate text-[11px] text-ink2">{meta}</p>}
        <div className="mt-auto">
          <ItemActions item={item} onAnalyze={onAnalyze} />
        </div>
      </div>
    </article>
  );
}
