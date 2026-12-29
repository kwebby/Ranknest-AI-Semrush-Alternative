/**
 * Google News search via DataForSEO's live SERP endpoint.
 *
 * Powers the "News" tab of the Trends dashboard and also grounds /api/trends/analyze —
 * the LLM gets these headlines so it can explain WHY something is trending instead of
 * hallucinating a reason.
 *
 * Freshness/sort are not first-class parameters upstream: they ride along in
 * `search_param` as Google's own `tbs` operators (qdr:d = past day, sbd:1 = sort by
 * date), which is why the string starts with a bare "&".
 *
 * Server-only.
 */

import { dfsPost } from "@/lib/dataforseo/client";
import type { TrendItem } from "./types";

export type NewsDate = "hour" | "today" | "week" | "month" | "year";
export type NewsSort = "relevance" | "newest";

export interface NewsSearchOptions {
  keyword: string;
  /** DataForSEO location_name — defaults to the United States. */
  locationName?: string;
  date?: string;
  sort?: string;
  /** How deep into the SERP to read; clamped to 10..200. */
  depth?: number;
}

interface NewsResultItem {
  type?: string;
  items?: NewsResultItem[];
  rank_absolute?: number;
  title?: string;
  url?: string;
  domain?: string;
  source?: string;
  snippet?: string;
  image_url?: string;
  /** "2026-07-28 09:14:00 +00:00" */
  timestamp?: string;
  /** Google's own relative label, e.g. "5 hours ago". */
  date?: string;
}

/** Google's `tbs` operators, assembled in the order the UI offers them. */
function searchParam(opts: { date?: string; sort?: string }): string | undefined {
  const parts: string[] = [];
  if (opts.sort === "newest") parts.push("sbd:1");
  switch (opts.date) {
    case "hour":
      parts.push("qdr:h");
      break;
    case "today":
      parts.push("qdr:d");
      break;
    case "week":
      parts.push("qdr:w");
      break;
    case "month":
      parts.push("qdr:m");
      break;
    case "year":
      parts.push("qdr:y");
      break;
  }
  return parts.length ? `&tbs=${parts.join(",")}` : undefined;
}

function toIso(timestamp: string | undefined): string | null {
  if (!timestamp) return null;
  const d = new Date(timestamp.replace(" +00:00", "Z").replace(" ", "T"));
  return isNaN(d.getTime()) ? null : d.toISOString();
}

export async function searchGoogleNews(options: NewsSearchOptions): Promise<TrendItem[]> {
  const task: Record<string, unknown> = {
    keyword: options.keyword,
    language_code: "en",
    location_name: options.locationName ?? "United States",
    depth: Math.min(Math.max(options.depth ?? 50, 10), 200),
  };
  const param = searchParam({ date: options.date, sort: options.sort });
  if (param) task.search_param = param;

  const result = await dfsPost<{ items?: NewsResultItem[] }>("/serp/google/news/live/advanced", task);

  // "top_stories" is a carousel holding its own nested articles — flatten it in place
  const flat: NewsResultItem[] = [];
  for (const item of result.items ?? []) {
    if (item.type === "news_search") flat.push(item);
    else if (item.type === "top_stories" && Array.isArray(item.items)) flat.push(...item.items);
  }

  const seen = new Set<string>();
  const items: TrendItem[] = [];
  flat.forEach((article, index) => {
    if (!article.url || !article.title || seen.has(article.url)) return;
    seen.add(article.url);
    items.push({
      id: `news-${article.rank_absolute ?? index}`,
      source: "news",
      title: (article.title ?? "").trim(),
      subtitle: article.source ?? article.domain,
      url: article.url,
      image: article.image_url ?? null,
      snippet: article.snippet ?? null,
      publishedAt: toIso(article.timestamp),
      metric: article.date ?? null,
    });
  });
  return items;
}
