import type { RowActionItem } from "@/components/actions/actionItems";
import type { TrendItem } from "@/lib/trends/types";

/**
 * A Trends item as a row-action item (Add to notes / Copy / Ask AI), for every surface of the
 * Trends dashboard: the Trends table and cards, and the News, X, YouTube and RSS feeds.
 *
 * Only a Trends row is the user's own research — a search term, nobody's words. News
 * stories, posts, videos and feed items are somebody else's content, so they are marked
 * `thirdParty` and their note opens with "Saved from News" rather than the headline.
 *
 * Dates are written out in full ("Sep 24, 2026, 3:15 PM"): the feeds show "5h", which means
 * nothing once the note is read next week.
 */

/** What produced the Trends list on screen. Captured with the items, not read from the live controls. */
export interface TrendContext {
  /** The keyword the user explored; absent for today's trending searches. */
  keyword?: string | null;
  /** The Explore window: "" is the past 30 days, "today" the past 24 hours. */
  range?: string;
  country?: string;
}

const RANGE_LABELS: Record<string, string> = { "": "Past 30 days", today: "Past 24 hours" };

const SOURCE_LABELS: Record<string, string> = {
  trends: "Trends",
  news: "News",
  x: "X post",
  youtube: "YouTube video",
  rss: "RSS",
};

export const trendSourceLabel = (item: TrendItem) => SOURCE_LABELS[item.source] ?? "Trends";

export const httpsUrl = (url?: string | null): string | null => {
  const u = (url ?? "").trim();
  return /^https:\/\//i.test(u) ? u : null;
};

const fullDate = (iso?: string | null): string | null => {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : null;
};

const count = (n?: number | null) => (typeof n === "number" && Number.isFinite(n) ? n : null);

const flat = (s: string) => s.replace(/\s+/g, " ").trim();

/** A post's first line, short enough to head a note. */
const firstLine = (text: string, max = 120) => {
  const line = text.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
};

/** The excerpt, unless it only repeats the headline. */
const excerpt = (text: string | null | undefined, title: string) => (text && flat(text) !== flat(title) ? text : null);

/**
 * @param ctx  Trends rows only: the explored keyword, window and country behind the list.
 * @param rank Trends rows only: the 1-based position in today's trending list.
 */
export function trendActionItem(item: TrendItem, ctx: TrendContext = {}, rank?: number): RowActionItem {
  const url = httpsUrl(item.url);

  switch (item.source) {
    case "trends": {
      const explored = !!ctx.keyword;
      const kind = item.id.startsWith("q-rising-") ? "Rising query" : item.id.startsWith("q-top-") ? "Top query" : null;
      const related = (item.related ?? [])
        .slice(0, 3)
        .map((news) => (news.source ? `${news.title} (${news.source})` : news.title))
        .join("; ");
      return {
        source: "Trends",
        title: item.title,
        fields: [
          ["Rank", explored ? null : rank],
          ["Signal", item.metric],
          ["Type", explored ? kind : null],
          ["Related to", explored ? ctx.keyword : null],
          ["Started", explored ? null : fullDate(item.publishedAt)],
          ["Range", explored ? RANGE_LABELS[ctx.range ?? ""] : null],
          ["Country", ctx.country],
          ["Why it's popular", related],
        ],
        url,
        // The search term is nobody's words, but "why it's popular" quotes news headlines: with them
        // in the row, it is treated as somebody else's content (quoted for AI, kept from the Brain).
        thirdParty: !!related,
      };
    }

    case "news":
      return {
        source: "News",
        title: item.title,
        fields: [
          ["Publisher", item.subtitle],
          ["Published", fullDate(item.publishedAt) ?? item.metric],
        ],
        text: excerpt(item.snippet, item.title),
        url,
        thirdParty: true,
      };

    case "x": {
      const stats = item.stats ?? {};
      const post = item.snippet ?? item.title;
      const title = firstLine(post) || item.title;
      const author =
        item.authorName && item.subtitle ? `${item.authorName} (${item.subtitle})` : item.authorName || item.subtitle;
      return {
        source: "X post",
        title,
        fields: [
          ["Author", author],
          ["Verified", item.verified ? true : null],
          ["Posted", fullDate(item.publishedAt)],
          ["Replies", count(stats.replies)],
          ["Reposts", count(stats.retweets)],
          ["Likes", count(stats.likes)],
          ["Views", count(stats.views)],
        ],
        text: excerpt(post, title),
        url,
        thirdParty: true,
      };
    }

    case "youtube":
      return {
        source: "YouTube video",
        title: item.title,
        fields: [
          ["Channel", item.subtitle],
          ["Views", count(item.metricValue) ?? item.metric],
          ["Published", fullDate(item.publishedAt)],
          ["Duration", item.duration],
        ],
        text: excerpt(item.snippet, item.title),
        url,
        thirdParty: true,
      };

    case "rss":
      return {
        source: "RSS",
        title: item.title,
        fields: [
          ["Feed", item.subtitle],
          ["Author", item.authorName && item.authorName !== item.subtitle ? item.authorName : null],
          ["Published", fullDate(item.publishedAt)],
        ],
        text: excerpt(item.snippet, item.title),
        url,
        thirdParty: true,
      };

    default: {
      // A cached run from a source this build doesn't know: keep what every item has.
      const other = item as TrendItem;
      return {
        source: trendSourceLabel(other),
        title: other.title,
        fields: [["Signal", other.metric]],
        text: excerpt(other.snippet, other.title),
        url,
        thirdParty: true,
      };
    }
  }
}
