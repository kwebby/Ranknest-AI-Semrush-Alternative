/**
 * Catalog entries for the "trends" tool family — Google Trends, News, YouTube, RSS and trend-to-plan.
 * Client-safe (the chat UI imports the catalog): metadata only, no server imports. Spread into
 * AI_TOOLS by ../catalog.ts; the implementations live in ../trends.ts.
 *
 * What spends, as on the Trends page: Explore and Google News are DataForSEO calls (asked first);
 * trending searches and RSS are free; YouTube runs on the user's own Google API key, whose daily
 * quota is free and never billed, so it shows no card. X trends stay with the X tools (X chats).
 */

import type { ToolMeta } from "../types";

export const TRENDS_META: ToolMeta[] = [
  {
    name: "trends_now",
    label: "Trending now",
    description:
      "Today's trending Google searches for a country (default United States; a name or a 2-letter code): each search with its approximate search volume, when it started trending and the news stories behind it. Free (Google's public Trends feed). Follow with trend_to_plan to turn one into a content plan.",
    group: "web",
    icon: "TrendingUp",
    navHref: "/dashboard/trends",
    propertyScoped: false,
  },
  {
    name: "trends_explore",
    label: "Explore a trend",
    description:
      "Google Trends for one keyword over time: the interest curve (0-100) summarised — average, latest, peaks, low, direction — plus the top and rising related searches. range: past_day, past_7_days, past_30_days, past_90_days, past_12_months (default) or past_5_years; country (name or 2-letter code; default worldwide). One DataForSEO Google Trends call; the user is asked first.",
    group: "web",
    icon: "LineChart",
    navHref: "/dashboard/trends",
    propertyScoped: false,
    cost: "dataforseo",
  },
  {
    name: "trends_news",
    label: "Google News",
    description:
      "Google News articles for a query with their publish dates, publisher and snippet. period: hour, today (default, as the Trends page), week, month, year or any; sort: newest (default) or relevance; country (default United States). Up to 30 articles. One DataForSEO Google News call; the user is asked first.",
    group: "web",
    icon: "FileText",
    navHref: "/dashboard/trends",
    propertyScoped: false,
    cost: "dataforseo",
  },
  {
    name: "trends_youtube",
    label: "YouTube trends",
    description:
      "YouTube's trending chart for a country (no query), or a video search (query, with order: relevance, date or views; duration: short, medium, long; published_within: day, week, month, year): title, channel, views, length, date and link, up to 24 videos. Runs on the user's own Google API key (YouTube Data API v3): no credits, it uses that key's free daily quota (a search about 100 of 10,000 units, the chart 1).",
    group: "web",
    icon: "MonitorPlay",
    navHref: "/dashboard/trends",
    propertyScoped: false,
  },
  {
    name: "rss_read",
    label: "Read RSS feeds",
    description:
      "The latest posts of the user's subscribed RSS feeds (the Trends page's RSS tab): every feed, or one (feed = its id, address or words of its title). Refreshes them first (public feeds only), then lists each feed's newest posts with dates and links. limit = posts per feed (default 10, max 25). Free.",
    group: "web",
    icon: "BookOpen",
    navHref: "/dashboard/trends",
    propertyScoped: false,
  },
  {
    name: "rss_subscribe",
    label: "Subscribe to a feed",
    description:
      "Subscribe to an RSS or Atom feed (url) so it shows on the Trends page's RSS tab and rss_read reads it. The feed is read once to check it (public addresses only), then the user approves the subscription on a card. Subscriptions are one list for the whole app, not per property. Free.",
    group: "web",
    icon: "Library",
    navHref: "/dashboard/trends",
    propertyScoped: false,
  },
  {
    name: "rss_unsubscribe",
    label: "Unsubscribe from a feed",
    description:
      "Remove one RSS subscription (feed = its id, address or words of its title, as rss_read lists them), together with the posts archived from it, after the user approves it on a card. Free.",
    group: "web",
    icon: "Library",
    navHref: "/dashboard/trends",
    propertyScoped: false,
  },
  {
    name: "trend_to_plan",
    label: "Trend to content plan",
    description:
      "Turn a trend into a content plan: why it is trending, 3-5 angles, blog, video and newsletter ideas, and ready-to-edit X posts, threads, carousel and LinkedIn ideas, grounded on the news behind it. trend = the title of an item a trends tool listed in this chat (its news comes with it), or topic = any topic. Uses the user's AI model, plus one DataForSEO Google News call when the item has too little news; each is asked first.",
    group: "web",
    icon: "Lightbulb",
    navHref: "/dashboard/trends",
    propertyScoped: false,
    cost: "ai",
  },
];
