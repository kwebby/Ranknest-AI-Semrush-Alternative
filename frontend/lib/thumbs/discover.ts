/**
 * "Find top-performing videos and use their thumbnails as templates."
 *
 * Uses the DataForSEO YouTube SERP endpoint that this app already pays for and already
 * parses (lib/serp/api.ts) rather than adding a provider. It returns thumbnail URLs and
 * exact view counts in one call, which is precisely what the picker needs.
 *
 * TWO THINGS WORTH KNOWING
 * ------------------------
 * 1. DataForSEO hands back a RESIZED thumbnail: the `?sqp=…&rs=…` query is a signed
 *    server-side crop. Stripping it yields the original — measured on one video at 283KB
 *    against 65KB for the sqp'd version, byte-identical in size to that video's
 *    maxresdefault. Templates are reference art, so we always want the original.
 * 2. "Top-performing" here means YouTube's own ranking for the keyword, re-sorted by
 *    absolute views. That is a different question from "highest CTR", which no public API
 *    exposes — the UI says "most viewed" rather than implying CTR data we do not have.
 *
 * Server-only.
 */

import { dfsPost } from "@/lib/dataforseo/client";
import type { ThumbCandidate } from "./types";

interface YtItem {
  type?: string;
  title?: string;
  url?: string;
  video_id?: string;
  thumbnail_url?: string;
  channel_name?: string;
  views_count?: number;
  duration_time?: string;
  publication_date?: string;
}

/**
 * Drop the signed resize params so we get the full-resolution original.
 *
 * Strip-first, do NOT synthesise `maxresdefault.jpg`: that variant only exists for videos
 * uploaded above 720p, so constructing it blindly 404s on older and low-res uploads.
 * Whatever variant DataForSEO points at is guaranteed to exist, and without the `?sqp=`
 * crop it is already the full-size original.
 */
export function fullResThumb(url: string | undefined, videoId?: string): string {
  if (url) {
    const cut = url.indexOf("?");
    return cut === -1 ? url : url.slice(0, cut);
  }
  return videoId ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : "";
}

/** Progressively smaller variants, for when the preferred one is missing. */
export function thumbFallbacks(videoId: string): string[] {
  return ["maxresdefault", "sddefault", "hqdefault", "mqdefault"].map(
    (v) => `https://i.ytimg.com/vi/${videoId}/${v}.jpg`,
  );
}

function viewsLabel(n: number | undefined): string | null {
  if (typeof n !== "number" || !isFinite(n)) return null;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M views`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}K views`;
  return `${n} views`;
}

export async function discoverThumbnails(opts: {
  keyword: string;
  locationName?: string;
  languageCode?: string;
  limit?: number;
}): Promise<ThumbCandidate[]> {
  const result = await dfsPost<{ items?: YtItem[] }>("/serp/youtube/organic/live/advanced", {
    keyword: opts.keyword,
    location_name: opts.locationName ?? "United States",
    language_code: opts.languageCode ?? "en",
  });

  const seen = new Set<string>();
  const out: ThumbCandidate[] = [];
  for (const item of result.items ?? []) {
    if (item.type !== "youtube_video") continue;
    const videoId = item.video_id;
    if (!videoId || seen.has(videoId)) continue;
    const thumbnail = fullResThumb(item.thumbnail_url, videoId);
    if (!thumbnail) continue;
    seen.add(videoId);
    out.push({
      videoId,
      title: (item.title ?? "").trim() || "Untitled",
      channel: item.channel_name ?? null,
      thumbnail,
      videoUrl: item.url ?? `https://www.youtube.com/watch?v=${videoId}`,
      views: typeof item.views_count === "number" ? item.views_count : null,
      viewsLabel: viewsLabel(item.views_count),
      duration: item.duration_time ?? null,
      published: item.publication_date ?? null,
    });
  }

  // Most-viewed first: the picker is for finding what performs, not what ranks.
  out.sort((a, b) => (b.views ?? 0) - (a.views ?? 0));
  return out.slice(0, Math.min(Math.max(opts.limit ?? 24, 1), 60));
}
