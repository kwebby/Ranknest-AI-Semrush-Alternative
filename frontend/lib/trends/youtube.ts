/**
 * YouTube Data API v3 — the "most popular" chart, keyword search, and video categories.
 *
 * Needs the user's own GOOGLE_API_KEY (Settings); without one every call throws
 * `youtube_not_configured` and the routes turn that into a "add your key" note rather
 * than an error, since YouTube is an optional Trends source.
 *
 * search.list is cheap but returns no statistics or duration, so a hit is followed by a
 * single batched videos.list to hydrate the results. That hydration is best-effort — if
 * it fails (quota, transient 5xx) we still render the search hits without view counts.
 *
 * Server-only.
 */

import { envValue } from "@/lib/env-file";
import type { TrendItem } from "./types";

const API = "https://www.googleapis.com/youtube/v3";

export interface YouTubeCategory {
  id: string;
  title: string;
}

export interface PopularOptions {
  regionCode?: string;
  categoryId?: string;
  pageToken?: string;
}

export interface VideoSearchOptions {
  q: string;
  regionCode?: string;
  order?: string;
  /** "any" | "short" | "medium" | "long" — "any" is dropped, it isn't a valid value. */
  duration?: string;
  categoryId?: string;
  /** RFC 3339 timestamp. */
  publishedAfter?: string;
  pageToken?: string;
}

export interface VideoListResult {
  items: TrendItem[];
  nextPageToken: string | null;
}

interface Thumbnails {
  default?: { url?: string };
  medium?: { url?: string };
  high?: { url?: string };
}

interface RawVideo {
  /** videos.list returns a plain id; search.list returns { videoId }. */
  id?: string | { videoId?: string };
  snippet?: {
    title?: string;
    description?: string;
    channelTitle?: string;
    publishedAt?: string;
    thumbnails?: Thumbnails;
  };
  statistics?: { viewCount?: string };
  contentDetails?: { duration?: string };
}

async function apiKey(): Promise<string | null> {
  return (await envValue("GOOGLE_API_KEY")) || null;
}

function videoId(video: RawVideo): string {
  return typeof video.id === "string" ? video.id : (video.id?.videoId ?? "");
}

function viewsLabel(viewCount: string | undefined): string | null {
  if (!viewCount) return null;
  const n = Number(viewCount);
  if (!Number.isFinite(n)) return null;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M views`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K views`;
  return `${n} views`;
}

/** ISO-8601 "PT1H2M11S" → "1:02:11" (or "2:11" when under an hour). */
function durationLabel(iso: string | undefined): string | null {
  if (!iso) return null;
  const m = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!m) return null;
  const hours = Number(m[1] || 0);
  const minutes = Number(m[2] || 0);
  const seconds = Number(m[3] || 0);
  if (!hours && !minutes && !seconds) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  return hours ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

function toTrendItem(video: RawVideo, index: number): TrendItem {
  const id = videoId(video);
  const thumbs = video.snippet?.thumbnails;
  return {
    id: `yt-${id || index}`,
    source: "youtube",
    title: (video.snippet?.title ?? "").trim(),
    subtitle: video.snippet?.channelTitle,
    url: id ? `https://www.youtube.com/watch?v=${id}` : undefined,
    image: thumbs?.high?.url ?? thumbs?.medium?.url ?? thumbs?.default?.url ?? null,
    publishedAt: video.snippet?.publishedAt ?? null,
    metric: viewsLabel(video.statistics?.viewCount),
    metricValue: video.statistics?.viewCount ? Number(video.statistics.viewCount) : null,
    snippet: video.snippet?.description ?? null,
    duration: durationLabel(video.contentDetails?.duration),
  };
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`youtube ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
  return res.json() as Promise<T>;
}

/** The mostPopular chart for a region — YouTube's own "trending" tab. */
export async function fetchMostPopular(options: PopularOptions): Promise<VideoListResult> {
  const key = await apiKey();
  if (!key) throw new Error("youtube_not_configured");

  const params = new URLSearchParams({
    part: "snippet,statistics,contentDetails",
    chart: "mostPopular",
    regionCode: options.regionCode || "US",
    maxResults: "24",
    key,
  });
  if (options.categoryId) params.set("videoCategoryId", options.categoryId);
  if (options.pageToken) params.set("pageToken", options.pageToken);

  const json = await getJson<{ items?: RawVideo[]; nextPageToken?: string }>(`${API}/videos?${params.toString()}`);
  return { items: (json.items ?? []).map(toTrendItem), nextPageToken: json.nextPageToken ?? null };
}

export async function searchVideos(options: VideoSearchOptions): Promise<VideoListResult> {
  const key = await apiKey();
  if (!key) throw new Error("youtube_not_configured");

  const params = new URLSearchParams({
    part: "snippet",
    q: options.q,
    type: "video",
    order: options.order || "relevance",
    maxResults: "24",
    key,
  });
  if (options.regionCode) params.set("regionCode", options.regionCode);
  if (options.duration && options.duration !== "any") params.set("videoDuration", options.duration);
  if (options.categoryId) params.set("videoCategoryId", options.categoryId);
  if (options.publishedAfter) params.set("publishedAfter", options.publishedAfter);
  if (options.pageToken) params.set("pageToken", options.pageToken);

  const json = await getJson<{ items?: RawVideo[]; nextPageToken?: string }>(`${API}/search?${params.toString()}`);

  // hydrate with statistics + duration in one extra call; failure just costs us metrics
  const ids = (json.items ?? []).map(videoId).filter((id): id is string => !!id);
  const hydrated = new Map<string, RawVideo>();
  if (ids.length) {
    try {
      const full = await getJson<{ items?: RawVideo[] }>(
        `${API}/videos?part=snippet,statistics,contentDetails&id=${ids.join(",")}&key=${key}`,
      );
      for (const video of full.items ?? []) hydrated.set(videoId(video), video);
    } catch {
      // keep the un-hydrated search results
    }
  }

  return {
    items: (json.items ?? []).map((video, index) => toTrendItem(hydrated.get(videoId(video)) ?? video, index)),
    nextPageToken: json.nextPageToken ?? null,
  };
}

/** Assignable video categories for a region — populates the category filter. */
export async function fetchCategories(regionCode: string): Promise<YouTubeCategory[]> {
  const key = await apiKey();
  if (!key) throw new Error("youtube_not_configured");

  const res = await fetch(
    `${API}/videoCategories?part=snippet&regionCode=${encodeURIComponent(regionCode || "US")}&key=${key}`,
    { signal: AbortSignal.timeout(15_000) },
  );
  if (!res.ok) throw new Error(`youtube ${res.status}`);

  const json = (await res.json()) as { items?: { id?: string; snippet?: { title?: string; assignable?: boolean } }[] };
  return (json.items ?? [])
    .filter(
      (c): c is { id: string; snippet: { title: string; assignable: boolean } } =>
        !!c.snippet?.assignable && !!c.id && !!c.snippet?.title,
    )
    .map((c) => ({ id: c.id, title: c.snippet.title }));
}
