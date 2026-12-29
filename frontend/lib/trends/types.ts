/**
 * The one shape every Trends source normalises to.
 *
 * Google Trends, Google News, RSS, X and YouTube all return wildly different payloads,
 * but the Trends dashboard renders them in a single card list and POSTs any one of them
 * to /api/trends/analyze. So every fetcher in lib/trends maps its upstream into
 * `TrendItem` and only the source-specific extras stay optional.
 *
 * Client-safe (no server imports) — the dashboard imports these types too.
 */

export type TrendSource = "trends" | "news" | "rss" | "x" | "youtube";

/** A news story attached to a trending search — also what analyze() cites as sources. */
export interface RelatedNews {
  title: string;
  url?: string;
  source?: string;
  image?: string | null;
}

/** X engagement counters, passed straight through from the X data provider. */
export interface TweetStats {
  likes?: number;
  retweets?: number;
  replies?: number;
  quotes?: number;
  views?: number;
}

export interface TrendItem {
  id: string;
  source: TrendSource;
  title: string;
  /** Channel / publisher / @handle, depending on the source. */
  subtitle?: string;
  url?: string;
  image?: string | null;
  snippet?: string | null;
  /** ISO timestamp where the upstream gives one. */
  publishedAt?: string | null;
  /** Human-readable signal: "12,000+ searches", "3.2M views", "1,204 likes". */
  metric?: string | null;
  /** The same signal as a number so the UI can sort by it. */
  metricValue?: number | null;
  /** Google Trends only — the news stories behind the spike. */
  related?: RelatedNews[];
  /** X only. */
  authorId?: string;
  authorName?: string;
  avatar?: string | null;
  verified?: boolean;
  media?: string[];
  stats?: TweetStats;
  /** YouTube only — "12:04" / "1:02:11". */
  duration?: string | null;
  /** RSS only — which saved subscription this item came from, so a cached merged list
   *  can be grouped back into per-feed columns without re-parsing ids. */
  feedId?: string;
}

/** One point of the Google Trends interest-over-time curve (0-100, relative). */
export interface TrendGraphPoint {
  date: string;
  value: number;
  /**
   * The bucket's start as Unix seconds, where the upstream gives one. `date` is a day only, so the
   * hourly points of a past-day or past-week window would otherwise all read as the same date.
   */
  time?: number;
}

/** A saved RSS subscription (table `rss_feeds`). */
export interface RssFeed {
  id: string;
  url: string;
  title: string;
  createdAt: string;
}

/**
 * Paging state for one saved feed, as the RSS panel sees it.
 *
 * `total` counts what the local archive holds, not what the publisher has — a feed's
 * history only exists here because we kept every entry we ever fetched. `hasMore` is true
 * while either more archived rows exist or older remote pages might (the feed is not yet
 * marked exhausted), so the button stays honest in both directions.
 */
export interface RssFeedTotals {
  total: number;
  hasMore: boolean;
}

/** GET /api/trends/rss/items → one newest-first page of a single feed's archive. */
export interface RssItemsPage {
  items: TrendItem[];
  total: number;
  hasMore: boolean;
  /** "remote" when this request had to fetch an older page from the publisher. */
  source: "archive" | "remote";
}
