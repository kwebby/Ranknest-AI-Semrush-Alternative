/**
 * The app services the "trends" tools call — spread into the one services() table (../services.ts)
 * so tests can stub them with setToolServiceOverrides like every other service. Each entry is the
 * very function the matching page or route calls, in-process: GET /api/trends (fetchTrendingSearches,
 * exploreKeyword, searchGoogleNews), /api/trends/youtube (fetchMostPopular, searchVideos), the RSS
 * routes (listFeeds, archiveEntries, firstPages, addFeed, removeFeed) and POST /api/trends/analyze
 * (analyzeTrend, its Google News top-up, recordTrend).
 *
 * Two are chat's own: fetchFeedPublic is fetchFeed through the public-only fetcher (a feed AI chat
 * reads or subscribes to must not redirect the server onto a private address), and youtubeConfigured
 * says whether a Google API key is set — a yes or no, never the key.
 *
 * Server-only.
 */

import { recordTrend } from "@/lib/brain/ingest";
import { envValue } from "@/lib/env-file";
import { analyzeTrend, topUpNews } from "@/lib/trends/analyze";
import { searchGoogleNews } from "@/lib/trends/google-news";
import { fetchTrendingSearches } from "@/lib/trends/google-trends";
import { fetchFeedPublic } from "@/lib/trends/rss";
import { addFeed, archiveEntries, firstPages, listFeeds, removeFeed } from "@/lib/trends/rss-store";
import { exploreKeyword } from "@/lib/trends/trends-explore";
import { fetchMostPopular, searchVideos } from "@/lib/trends/youtube";

export const TRENDS_SERVICES = {
  // Google Trends: the free "trending now" RSS feed, and Explore (a DataForSEO call)
  fetchTrendingSearches,
  exploreTrendKeyword: exploreKeyword,
  // Google News (a DataForSEO SERP call)
  searchGoogleNews,
  // YouTube Data API v3 on the user's own Google API key (quota, never credits)
  youtubeConfigured: async (): Promise<boolean> => !!(await envValue("GOOGLE_API_KEY")),
  youtubeMostPopular: fetchMostPopular,
  youtubeSearch: searchVideos,
  // RSS subscriptions and their archive
  listRssFeeds: listFeeds,
  rssFirstPages: firstPages,
  archiveRssEntries: archiveEntries,
  fetchRssFeedPublic: fetchFeedPublic,
  addRssFeed: addFeed,
  removeRssFeed: removeFeed,
  // trend → content plan
  trendNewsTopUp: topUpNews,
  analyzeTrend,
  recordTrend,
};
