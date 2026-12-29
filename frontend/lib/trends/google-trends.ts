/**
 * Google's "trending now" list, read from the public Trends RSS feed.
 *
 *   https://trends.google.com/trending/rss?geo=US
 *
 * There is no API key and no official API — the RSS feed is the only free source, and
 * it carries the interesting parts in a `ht:` namespace (approx traffic, the hero image,
 * and the news stories behind the spike) which rss-parser only surfaces if we register
 * them as customFields. `ht:news_item` repeats, hence keepArray.
 *
 * xml2js hands those fields back inconsistently — sometimes a string, sometimes an array,
 * sometimes `{ _: "value", $: {...} }` — so everything goes through firstString().
 *
 * Server-only.
 */

import Parser from "rss-parser";
import { OUR_AGENT } from "@/lib/http/agent";
import type { RelatedNews, TrendItem } from "./types";

/** Whatever xml2js decided to give us for one XML node. */
type XmlValue = string | XmlValue[] | { _?: unknown; [key: string]: unknown } | null | undefined;

interface TrendsFeedItem {
  title?: XmlValue;
  link?: XmlValue;
  pubDate?: XmlValue;
  isoDate?: XmlValue;
  approxTraffic?: XmlValue;
  picture?: XmlValue;
  pictureSource?: XmlValue;
  newsItems?: XmlValue[];
}

const parser = new Parser<Record<string, unknown>, TrendsFeedItem>({
  timeout: 15_000,
  headers: { "User-Agent": OUR_AGENT },
  customFields: {
    item: [
      ["ht:approx_traffic", "approxTraffic"],
      ["ht:picture", "picture"],
      ["ht:picture_source", "pictureSource"],
      ["ht:news_item", "newsItems", { keepArray: true }],
    ],
  },
});

/** Dig a plain string out of whatever xml2js produced (string | array | node object). */
function firstString(value: XmlValue): string | undefined {
  if (typeof value === "string") return value.trim() || undefined;
  if (Array.isArray(value)) return firstString(value[0]);
  if (value && typeof value === "object") return firstString((value._ ?? Object.values(value)[0]) as XmlValue);
  return undefined;
}

/** Both the namespaced and the stripped key spellings show up depending on the feed. */
function toNewsItem(raw: XmlValue): RelatedNews | null {
  const node = (raw ?? {}) as Record<string, XmlValue>;
  const title = firstString(node["ht:news_item_title"] ?? node.news_item_title ?? node.title);
  if (!title) return null;
  return {
    title,
    url: firstString(node["ht:news_item_url"] ?? node.news_item_url ?? node.url),
    source: firstString(node["ht:news_item_source"] ?? node.news_item_source ?? node.source),
    image: firstString(node["ht:news_item_picture"] ?? node.news_item_picture) ?? null,
  };
}

/** "20,000+" → 20000. */
function trafficValue(traffic: string | undefined): number | null {
  if (!traffic) return null;
  const n = parseInt(traffic.replace(/[+,\s]/g, ""), 10);
  return Number.isFinite(n) ? n : null;
}

/** Today's trending searches for an ISO-3166 country code. */
export async function fetchTrendingSearches(geo: string): Promise<TrendItem[]> {
  const url = `https://trends.google.com/trending/rss?geo=${encodeURIComponent(geo || "US")}`;
  const feed = await parser.parseURL(url);
  return (feed.items ?? []).map((item, index) => {
    const related = (item.newsItems ?? []).map(toNewsItem).filter((n): n is RelatedNews => !!n);
    const traffic = firstString(item.approxTraffic);
    return {
      id: `gt-${geo}-${index}`,
      source: "trends",
      title: firstString(item.title) ?? "",
      subtitle: firstString(item.pictureSource),
      // the feed's own <link> is a Trends search page; the top story is a better click
      url: related[0]?.url ?? firstString(item.link),
      image: firstString(item.picture) ?? null,
      publishedAt: firstString(item.isoDate) ?? firstString(item.pubDate) ?? null,
      metric: traffic ? `${traffic} searches` : null,
      metricValue: trafficValue(traffic),
      related,
    };
  });
}
